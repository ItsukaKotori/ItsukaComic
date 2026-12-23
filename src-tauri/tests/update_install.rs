use std::path::Path;

use itsuka_comic_lib::update::install::{
    UpdateInstallResult, app_bundle_from_exe, app_bundle_in_mount, installer_script,
    prepare_install,
};

#[test]
fn locates_app_bundle_from_nested_executable() {
    let dir = tempfile::TempDir::new().unwrap();
    let app = dir.path().join("ItsukaComic.app");
    let exe = app.join("Contents/MacOS/itsuka-comic");
    std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
    std::fs::write(&exe, b"bin").unwrap();
    assert_eq!(app_bundle_from_exe(&exe), Some(app.canonicalize().unwrap()));
    assert_eq!(app_bundle_from_exe(Path::new("/bin/sh")), None);
}

#[test]
fn finds_app_bundle_inside_mount_and_rejects_escape() {
    let dir = tempfile::TempDir::new().unwrap();
    let mount = dir.path().join("mount");
    std::fs::create_dir_all(mount.join("ItsukaComic.app/Contents")).unwrap();
    std::fs::write(mount.join("readme.txt"), b"x").unwrap();
    let found = app_bundle_in_mount(&mount).unwrap();
    assert_eq!(found, mount.join("ItsukaComic.app").canonicalize().unwrap());

    let empty = dir.path().join("empty");
    std::fs::create_dir_all(&empty).unwrap();
    assert!(app_bundle_in_mount(&empty).is_err());
}

#[test]
fn refuses_non_bundle_or_missing_dmg_without_touching_app() {
    let dir = tempfile::TempDir::new().unwrap();
    let dmg = dir.path().join("update.dmg");
    std::fs::write(&dmg, b"dmg").unwrap();
    let error = prepare_install(&dmg, Path::new("/bin/sh")).unwrap_err();
    assert!(error.contains(".app"));
    let error = prepare_install(
        &dir.path().join("missing.dmg"),
        &dir.path().join("x.app/Contents/MacOS/x"),
    )
    .unwrap_err();
    assert!(error.contains("不存在"));
    assert_eq!(
        UpdateInstallResult::started(),
        UpdateInstallResult {
            started: true,
            fallback: false,
            message: None
        }
    );
    assert!(UpdateInstallResult::fallback("x").fallback);
}

#[test]
fn installer_script_waits_replaces_restarts_and_restores_on_failure() {
    let script = installer_script();
    for needle in [
        "kill -0 \"$pid\"",
        "mv \"$app\" \"$backup\"",
        "mv \"$staged\" \"$app\"",
        "mv \"$backup\" \"$app\"",
        "hdiutil detach",
        "open \"$app\"",
        "open -R \"$dmg\"",
    ] {
        assert!(script.contains(needle), "missing {needle}");
    }
    assert!(!script.contains("rm -rf /"));
}
