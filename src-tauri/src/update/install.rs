//! macOS 应用内更新安装：挂载 dmg、暂存新版应用，退出后由独立脚本替换并重启。
//! 任何一步失败都回退到 Finder 中显示安装包，不破坏当前应用。

use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallResult {
    pub started: bool,
    pub fallback: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

impl UpdateInstallResult {
    pub fn started() -> Self {
        Self {
            started: true,
            fallback: false,
            message: None,
        }
    }

    pub fn fallback(message: impl Into<String>) -> Self {
        Self {
            started: false,
            fallback: true,
            message: Some(message.into()),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InstallPlan {
    pub app: PathBuf,
    pub staged_app: PathBuf,
    pub backup: PathBuf,
    pub mount_dir: PathBuf,
    pub staging_root: PathBuf,
    pub dmg: PathBuf,
}

impl InstallPlan {
    pub fn cleanup(&self) {
        let _ = Command::new("/usr/bin/hdiutil")
            .args(["detach", "-force"])
            .arg(&self.mount_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
        let _ = std::fs::remove_dir_all(&self.staging_root);
    }
}

/// 从可执行文件路径向上找到所属的 `.app` 包。
pub fn app_bundle_from_exe(exe: &Path) -> Option<PathBuf> {
    let canonical = exe.canonicalize().ok()?;
    for ancestor in canonical.ancestors() {
        if ancestor
            .extension()
            .and_then(|ext| ext.to_str())
            .is_some_and(|ext| ext.eq_ignore_ascii_case("app"))
        {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

/// 在挂载点顶层寻找 `.app` 包，按名称排序保证结果稳定。
pub fn app_bundle_in_mount(mount: &Path) -> Result<PathBuf, String> {
    let root = mount
        .canonicalize()
        .map_err(|_| "无法读取更新磁盘映像".to_string())?;
    let mut candidates: Vec<PathBuf> = std::fs::read_dir(&root)
        .map_err(|_| "无法读取更新磁盘映像".to_string())?
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let path = entry.path();
            let is_app = path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("app"));
            if !is_app {
                return None;
            }
            let file_type = entry.file_type().ok()?;
            if file_type.is_symlink() || !path.is_dir() {
                return None;
            }
            let canonical = path.canonicalize().ok()?;
            canonical.starts_with(&root).then_some(canonical)
        })
        .collect();
    candidates.sort();
    candidates
        .into_iter()
        .next()
        .ok_or_else(|| "更新安装包中没有找到 ItsukaComic.app".to_string())
}

fn command_output(program: &str, args: &[&std::ffi::OsStr]) -> Result<(), String> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "无法启动系统安装工具".to_string())?;
    if output.status.success() {
        Ok(())
    } else {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let line = stderr
            .lines()
            .rev()
            .find(|line| !line.trim().is_empty())
            .unwrap_or("未知错误");
        Err(line.trim().to_string())
    }
}

/// 挂载 dmg 并把新版应用复制到当前应用同目录的暂存区。
/// 返回的 plan 已持有挂载，失败时调用方负责清理（函数内部失败会自行清理）。
pub fn prepare_install(dmg: &Path, current_exe: &Path) -> Result<InstallPlan, String> {
    if !dmg.is_file() {
        return Err("更新安装包不存在或已被移除".to_string());
    }
    let app = app_bundle_from_exe(current_exe)
        .ok_or_else(|| "当前不是从 .app 应用包运行，无法自动替换".to_string())?;
    let parent = app
        .parent()
        .ok_or_else(|| "应用所在目录无效".to_string())?
        .to_path_buf();
    let token = uuid::Uuid::new_v4();
    let staging_root = parent.join(format!(".itsuka-update-{token}"));
    std::fs::create_dir(&staging_root).map_err(|_| {
        "应用所在目录不可写，无法自动安装；请将应用移动到「应用程序」后重试".to_string()
    })?;

    let mount_dir = std::env::temp_dir().join(format!("itsuka-update-mount-{token}"));
    let fail = |message: String, mount: Option<&Path>| -> String {
        if let Some(mount) = mount {
            let _ = Command::new("/usr/bin/hdiutil")
                .args(["detach", "-force"])
                .arg(mount)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
        }
        let _ = std::fs::remove_dir_all(&staging_root);
        message
    };

    if let Err(error) = std::fs::create_dir(&mount_dir) {
        return Err(fail(format!("无法创建临时挂载点：{error}"), None));
    }
    let attach = Command::new("/usr/bin/hdiutil")
        .args([
            "attach",
            "-nobrowse",
            "-readonly",
            "-noautoopen",
            "-mountpoint",
        ])
        .arg(&mount_dir)
        .arg(dmg)
        .stdin(Stdio::null())
        .output();
    let attach_ok = attach.as_ref().is_ok_and(|output| output.status.success());
    if !attach_ok {
        let detail = attach
            .ok()
            .map(|output| String::from_utf8_lossy(&output.stderr).trim().to_string())
            .unwrap_or_default();
        let message = if detail.contains("already mounted") {
            "更新安装包已挂载，请先推出后重试".to_string()
        } else {
            "无法挂载更新安装包，可能已损坏".to_string()
        };
        return Err(fail(message, Some(&mount_dir)));
    }

    let source_app = match app_bundle_in_mount(&mount_dir) {
        Ok(path) => path,
        Err(error) => return Err(fail(error, Some(&mount_dir))),
    };
    let app_name = app
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| fail("应用名称无效".to_string(), Some(&mount_dir)))?;
    let staged_app = staging_root.join(app_name);
    if let Err(error) = command_output(
        "/usr/bin/ditto",
        &[source_app.as_os_str(), staged_app.as_os_str()],
    ) {
        return Err(fail(format!("复制新版应用失败：{error}"), Some(&mount_dir)));
    }
    let backup = parent.join(format!(".itsuka-update-backup-{token}"));
    Ok(InstallPlan {
        app,
        staged_app,
        backup,
        mount_dir,
        staging_root,
        dmg: dmg.to_path_buf(),
    })
}

/// 退出后执行的替换脚本：等待旧进程结束，原子替换应用包并重启；失败则恢复旧版并显示安装包。
pub fn installer_script() -> &'static str {
    r#"pid="$1"
app="$2"
staged="$3"
backup="$4"
mount="$5"
stage_root="$6"
dmg="$7"
while kill -0 "$pid" 2>/dev/null; do sleep 0.25; done
failed=0
if mv "$app" "$backup" 2>/dev/null; then
  if mv "$staged" "$app" 2>/dev/null; then
    rm -rf "$backup"
  else
    mv "$backup" "$app" 2>/dev/null
    failed=1
  fi
else
  failed=1
fi
hdiutil detach "$mount" -force >/dev/null 2>&1
rm -rf "$stage_root" >/dev/null 2>&1
if [ "$failed" -eq 0 ]; then
  open "$app"
else
  open -R "$dmg"
fi
"#
}

pub fn spawn_installer(plan: &InstallPlan, pid: u32) -> Result<(), String> {
    Command::new("/bin/sh")
        .arg("-c")
        .arg(installer_script())
        .arg("itsuka-update-installer")
        .arg(pid.to_string())
        .arg(&plan.app)
        .arg(&plan.staged_app)
        .arg(&plan.backup)
        .arg(&plan.mount_dir)
        .arg(&plan.staging_root)
        .arg(&plan.dmg)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map(|_| ())
        .map_err(|_| "无法启动安装脚本".to_string())
}
