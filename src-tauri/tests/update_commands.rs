use std::collections::VecDeque;
use std::path::Path;

use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use itsuka_comic_lib::update::service::{UpdateOptions, UpdatePhase, UpdateService, UpdateStatus};
use itsuka_comic_lib::update::transport::{BoxFuture, CancelToken, DownloadError, UpdateTransport};

#[derive(Default)]
struct FakeTransport {
    json: Mutex<VecDeque<Value>>,
    text: Mutex<VecDeque<String>>,
    downloads: Mutex<VecDeque<Vec<u8>>>,
}

impl UpdateTransport for FakeTransport {
    fn fetch_json<'a>(&'a self, _url: &'a str) -> BoxFuture<'a, Result<Value, String>> {
        let next = self.json.lock().unwrap().pop_front();
        Box::pin(async move { next.ok_or_else(|| "no release".to_string()) })
    }

    fn fetch_text<'a>(&'a self, _url: &'a str) -> BoxFuture<'a, Result<Option<String>, String>> {
        let next = self.text.lock().unwrap().pop_front();
        Box::pin(async move { Ok(next) })
    }

    fn download<'a>(
        &'a self,
        _url: &'a str,
        part: &'a Path,
        _cancel: CancelToken,
        _progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>> {
        let bytes = self
            .downloads
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_default();
        Box::pin(async move {
            std::fs::write(part, bytes).map_err(|_| DownloadError::new("write failed"))
        })
    }
}

fn release_payload(tag: &str) -> Value {
    json!({
        "tag_name": tag,
        "name": tag,
        "draft": false,
        "prerelease": false,
        "html_url": format!("https://github.com/ItsukaKotori/ItsukaComic/releases/tag/{tag}"),
        "published_at": "2026-12-12T00:00:00.000Z",
        "assets": [
            {"name": "ItsukaComic-mac-arm64.dmg", "browser_download_url": "https://github.com/ItsukaKotori/ItsukaComic/releases/download/x/ItsukaComic-mac-arm64.dmg"},
            {"name": "ItsukaComic-mac-arm64.dmg.sha256", "browser_download_url": "https://github.com/ItsukaKotori/ItsukaComic/releases/download/x/ItsukaComic-mac-arm64.dmg.sha256"}
        ]
    })
}

fn new_service(
    dir: &Path,
    json: Vec<Value>,
    text: Vec<String>,
    downloads: Vec<Vec<u8>>,
) -> UpdateService {
    let transport = Arc::new(FakeTransport {
        json: Mutex::new(json.into()),
        text: Mutex::new(text.into()),
        downloads: Mutex::new(downloads.into()),
    });
    UpdateService::new(UpdateOptions {
        current_version: "0.6.0".to_string(),
        state_path: dir.join("update-state.json"),
        downloads_dir: dir.join("downloads"),
        repo: ("ItsukaKotori".to_string(), "ItsukaComic".to_string()),
        packaged: true,
        now: Arc::new(|| 1_700_000_000_000),
        transport,
    })
}

fn checksum(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

#[tokio::test]
async fn update_status_round_trips() {
    let dir = tempfile::TempDir::new().unwrap();
    let service = new_service(dir.path(), vec![release_payload("v0.7.0")], vec![], vec![]);
    let status = itsuka_comic_lib::commands::update::get_update_status_with(&service);
    assert_eq!(status.phase, UpdatePhase::Idle);

    let status = itsuka_comic_lib::commands::update::check_for_updates_with(&service).await;
    assert_eq!(status.phase, UpdatePhase::Available);
    assert_eq!(status.latest.unwrap().tag, "v0.7.0");

    let status = itsuka_comic_lib::commands::update::set_auto_check_updates_with(&service, false);
    assert!(!status.auto_check);
    let reloaded = new_service(dir.path(), vec![], vec![], vec![]);
    assert!(!reloaded.get_status().auto_check);
}

#[tokio::test]
async fn show_downloaded_update_requires_a_verified_file() {
    let dir = tempfile::TempDir::new().unwrap();
    let failed = new_service(
        dir.path(),
        vec![release_payload("v0.7.0")],
        vec![checksum(b"other")],
        vec![b"bytes".to_vec()],
    );
    itsuka_comic_lib::commands::update::check_for_updates_with(&failed).await;
    let status = itsuka_comic_lib::commands::update::download_update_with(&failed).await;
    assert_eq!(status.error.as_deref(), Some("更新文件校验失败"));
    assert!(itsuka_comic_lib::commands::update::reveal_target_for(&failed).is_none());

    let bytes = b"verified".to_vec();
    let ok = new_service(
        dir.path(),
        vec![release_payload("v0.7.0")],
        vec![checksum(&bytes)],
        vec![bytes.clone()],
    );
    itsuka_comic_lib::commands::update::check_for_updates_with(&ok).await;
    let status = itsuka_comic_lib::commands::update::download_update_with(&ok).await;
    assert_eq!(status.phase, UpdatePhase::Downloaded);
    let target = itsuka_comic_lib::commands::update::reveal_target_for(&ok).unwrap();
    assert_eq!(std::fs::read(target).unwrap(), bytes);
}

#[test]
fn open_release_rejects_non_github_url() {
    use itsuka_comic_lib::commands::update::{is_release_url_allowed, release_url_for};
    assert!(is_release_url_allowed(
        "https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.7.0"
    ));
    assert!(!is_release_url_allowed(
        "https://example.com/ItsukaKotori/ItsukaComic/releases"
    ));
    assert!(!is_release_url_allowed(
        "http://github.com/ItsukaKotori/ItsukaComic/releases"
    ));
    assert!(!is_release_url_allowed(
        "https://github.com/ItsukaKotori/ItsukaComic/../../attacker/repo"
    ));

    let dir = tempfile::TempDir::new().unwrap();
    let service = new_service(dir.path(), vec![], vec![], vec![]);
    assert_eq!(
        release_url_for(&service),
        "https://github.com/ItsukaKotori/ItsukaComic/releases"
    );
}

#[test]
fn reveals_only_a_newly_verified_download() {
    let base = UpdateStatus {
        phase: UpdatePhase::Available,
        current_version: "0.6.0".to_string(),
        auto_check: true,
        latest: None,
        download: None,
        downloaded: None,
        error: None,
    };
    let mut downloaded = base.clone();
    downloaded.phase = UpdatePhase::Downloaded;
    assert!(itsuka_comic_lib::commands::update::should_reveal(
        &base,
        &downloaded
    ));
    assert!(!itsuka_comic_lib::commands::update::should_reveal(
        &downloaded,
        &downloaded
    ));
}

#[test]
fn exposes_the_release_url_only_for_stale_assets() {
    let dir = tempfile::TempDir::new().unwrap();
    let service = new_service(dir.path(), vec![], vec![], vec![]);
    let mut status = UpdateStatus {
        phase: UpdatePhase::Available,
        current_version: "0.6.0".to_string(),
        auto_check: true,
        latest: None,
        download: None,
        downloaded: None,
        error: Some("更新文件已失效，请重新检查更新".to_string()),
    };
    assert_eq!(
        itsuka_comic_lib::commands::update::stale_release_url(&service, &status).as_deref(),
        Some("https://github.com/ItsukaKotori/ItsukaComic/releases")
    );
    status.error = Some("更新文件下载失败".to_string());
    assert!(itsuka_comic_lib::commands::update::stale_release_url(&service, &status).is_none());
}
