use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};
use sha2::{Digest, Sha256};

use itsuka_comic_lib::update::service::{UpdateOptions, UpdatePhase, UpdateService};
use itsuka_comic_lib::update::transport::{BoxFuture, CancelToken, DownloadError, UpdateTransport};

const NOW: u128 = 1_700_000_000_000;

#[derive(Clone)]
enum DownloadMode {
    Bytes(Vec<u8>),
    Hang(Vec<u8>),
    Status(u16),
}

struct FakeTransport {
    json: Mutex<VecDeque<Result<Value, String>>>,
    text: Mutex<VecDeque<Result<Option<String>, String>>>,
    downloads: Mutex<VecDeque<DownloadMode>>,
    json_calls: AtomicUsize,
    json_delay_ms: AtomicUsize,
}

impl FakeTransport {
    fn new(
        json: Vec<Result<Value, String>>,
        text: Vec<Result<Option<String>, String>>,
        downloads: Vec<DownloadMode>,
    ) -> Arc<Self> {
        Arc::new(Self {
            json: Mutex::new(json.into()),
            text: Mutex::new(text.into()),
            downloads: Mutex::new(downloads.into()),
            json_calls: AtomicUsize::new(0),
            json_delay_ms: AtomicUsize::new(0),
        })
    }
}

impl UpdateTransport for FakeTransport {
    fn fetch_json<'a>(&'a self, _url: &'a str) -> BoxFuture<'a, Result<Value, String>> {
        self.json_calls.fetch_add(1, Ordering::SeqCst);
        let next = self.json.lock().unwrap().pop_front();
        let delay = self.json_delay_ms.load(Ordering::Relaxed);
        Box::pin(async move {
            if delay > 0 {
                tokio::time::sleep(Duration::from_millis(delay as u64)).await;
            }
            next.unwrap_or_else(|| Err("no canned response".to_string()))
        })
    }

    fn fetch_text<'a>(&'a self, _url: &'a str) -> BoxFuture<'a, Result<Option<String>, String>> {
        let next = self.text.lock().unwrap().pop_front();
        Box::pin(async move { next.unwrap_or(Err("no canned response".to_string())) })
    }

    fn download<'a>(
        &'a self,
        _url: &'a str,
        part: &'a Path,
        cancel: CancelToken,
        progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>> {
        let mode = self
            .downloads
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or(DownloadMode::Bytes(Vec::new()));
        Box::pin(async move {
            match mode {
                DownloadMode::Bytes(bytes) => {
                    std::fs::write(part, &bytes).unwrap();
                    progress(bytes.len() as u64, Some(bytes.len() as u64));
                    Ok(())
                }
                DownloadMode::Hang(bytes) => {
                    std::fs::write(part, &bytes).unwrap();
                    progress(bytes.len() as u64, None);
                    for _ in 0..5_000 {
                        if cancel.is_cancelled() {
                            return Err(DownloadError {
                                cancelled: true,
                                status: None,
                                message: "更新已取消".to_string(),
                            });
                        }
                        tokio::time::sleep(Duration::from_millis(1)).await;
                    }
                    Err(DownloadError::new("hang timeout"))
                }
                DownloadMode::Status(status) => Err(DownloadError::status(
                    status,
                    "更新文件已失效，请重新检查更新",
                )),
            }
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
            {
                "name": "ItsukaComic-mac-arm64.dmg",
                "browser_download_url": format!("https://github.com/ItsukaKotori/ItsukaComic/releases/download/{tag}/ItsukaComic-mac-arm64.dmg")
            },
            {
                "name": "ItsukaComic-mac-arm64.dmg.sha256",
                "browser_download_url": format!("https://github.com/ItsukaKotori/ItsukaComic/releases/download/{tag}/ItsukaComic-mac-arm64.dmg.sha256")
            }
        ]
    })
}

fn checksum(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("{:x}", hasher.finalize())
}

fn options(transport: Arc<FakeTransport>, dir: &Path) -> UpdateOptions {
    UpdateOptions {
        current_version: "0.6.0".to_string(),
        state_path: dir.join("update-state.json"),
        downloads_dir: dir.join("downloads"),
        repo: ("ItsukaKotori".to_string(), "ItsukaComic".to_string()),
        packaged: true,
        now: Arc::new(|| NOW),
        transport,
    }
}

fn service(transport: Arc<FakeTransport>, dir: &Path) -> UpdateService {
    UpdateService::new(options(transport, dir))
}

async fn available_service(transport: Arc<FakeTransport>, dir: &Path, tag: &str) -> UpdateService {
    // The first JSON response belongs to the initial check.
    let service = service(transport, dir);
    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::Available, "for {tag}");
    assert_eq!(status.latest.unwrap().tag, tag);
    service
}

fn target(dir: &Path, tag: &str) -> PathBuf {
    dir.join("downloads")
        .join(format!("ItsukaComic-{tag}-mac-arm64.dmg"))
}

#[tokio::test]
async fn downloads_verifies_and_renames() {
    let dir = tempfile::TempDir::new().unwrap();
    let bytes = b"dmg bytes".to_vec();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0"))],
        vec![Ok(Some(format!("{}  dmg\n", checksum(&bytes))))],
        vec![DownloadMode::Bytes(bytes.clone())],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::Downloaded);
    assert_eq!(
        status.downloaded.as_ref().unwrap().tag,
        "v0.7.0",
        "downloaded tag"
    );
    let path = service.downloaded_path().unwrap();
    assert_eq!(path, target(dir.path(), "v0.7.0"));
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    assert!(!dir.path().join("downloads").join("x.part").exists());
    assert_eq!(
        status.latest.unwrap().release_url,
        "https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.7.0"
    );
}

#[tokio::test]
async fn rejects_checksum_mismatch_and_removes_part() {
    let dir = tempfile::TempDir::new().unwrap();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0"))],
        vec![Ok(Some(checksum(b"other bytes")))],
        vec![DownloadMode::Bytes(b"dmg bytes".to_vec())],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::Available);
    assert_eq!(status.error.as_deref(), Some("更新文件校验失败"));
    assert!(!target(dir.path(), "v0.7.0").exists());
    let part = dir
        .path()
        .join("downloads")
        .join("ItsukaComic-v0.7.0-mac-arm64.dmg.part");
    assert!(!part.exists());
}

#[tokio::test]
async fn cancel_stops_download_and_cleans_up() {
    let dir = tempfile::TempDir::new().unwrap();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0"))],
        vec![Ok(Some(checksum(b"partial")))],
        vec![DownloadMode::Hang(b"partial".to_vec())],
    );
    let service = Arc::new(available_service(transport, dir.path(), "v0.7.0").await);

    let download = {
        let service = service.clone();
        tokio::spawn(async move { service.download().await })
    };
    for _ in 0..500 {
        if service
            .get_status()
            .download
            .as_ref()
            .is_some_and(|progress| progress.received > 0)
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    service.cancel_download();
    let status = download.await.unwrap();
    assert_eq!(status.phase, UpdatePhase::Available);
    assert!(status.error.is_none());
    assert!(!target(dir.path(), "v0.7.0").exists());
    assert!(
        !dir.path()
            .join("downloads")
            .join("ItsukaComic-v0.7.0-mac-arm64.dmg.part")
            .exists()
    );
}

#[tokio::test]
async fn refreshes_once_when_assets_are_stale() {
    let dir = tempfile::TempDir::new().unwrap();
    let bytes = b"new dmg".to_vec();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0")), Ok(release_payload("v0.7.1"))],
        vec![Ok(Some(checksum(&bytes))), Ok(Some(checksum(&bytes)))],
        vec![
            DownloadMode::Status(404),
            DownloadMode::Bytes(bytes.clone()),
        ],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::Downloaded);
    assert_eq!(status.downloaded.unwrap().tag, "v0.7.1");
    assert_eq!(std::fs::read(target(dir.path(), "v0.7.1")).unwrap(), bytes);
}

#[tokio::test]
async fn checksum_404_refreshes_release() {
    let dir = tempfile::TempDir::new().unwrap();
    let bytes = b"refreshed".to_vec();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0")), Ok(release_payload("v0.7.1"))],
        vec![Ok(None), Ok(Some(checksum(&bytes)))],
        vec![DownloadMode::Bytes(bytes.clone())],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::Downloaded);
    assert_eq!(status.downloaded.unwrap().tag, "v0.7.1");
    assert_eq!(std::fs::read(target(dir.path(), "v0.7.1")).unwrap(), bytes);
}

#[tokio::test]
async fn stale_twice_errors_and_exposes_release_url() {
    let dir = tempfile::TempDir::new().unwrap();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0")), Ok(release_payload("v0.7.1"))],
        vec![Ok(None), Ok(None)],
        vec![DownloadMode::Bytes(b"unused".to_vec())],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::Available);
    assert_eq!(
        status.error.as_deref(),
        Some("更新文件已失效，请重新检查更新")
    );
    assert_eq!(
        service.latest_release_url().as_deref(),
        Some("https://github.com/ItsukaKotori/ItsukaComic/releases/tag/v0.7.1")
    );
}

#[tokio::test]
async fn collision_uses_suffix() {
    let dir = tempfile::TempDir::new().unwrap();
    std::fs::create_dir_all(dir.path().join("downloads")).unwrap();
    std::fs::write(target(dir.path(), "v0.7.0"), b"old").unwrap();
    let bytes = b"second".to_vec();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0"))],
        vec![Ok(Some(checksum(&bytes)))],
        vec![DownloadMode::Bytes(bytes.clone())],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::Downloaded);
    let path = service.downloaded_path().unwrap();
    assert!(path.to_string_lossy().ends_with("-mac-arm64-2.dmg"));
    assert_eq!(std::fs::read(path).unwrap(), bytes);
    assert_eq!(std::fs::read(target(dir.path(), "v0.7.0")).unwrap(), b"old");
}

#[tokio::test]
async fn startup_removes_old_part_files() {
    let dir = tempfile::TempDir::new().unwrap();
    let downloads = dir.path().join("downloads");
    std::fs::create_dir_all(&downloads).unwrap();
    std::fs::write(downloads.join("ItsukaComic-old.zip.part"), b"x").unwrap();
    std::fs::write(downloads.join("ItsukaComic-old.dmg.part"), b"x").unwrap();
    std::fs::write(downloads.join("other.part"), b"x").unwrap();

    let transport = FakeTransport::new(vec![], vec![], vec![]);
    let _service = service(transport, dir.path());

    assert!(!downloads.join("ItsukaComic-old.zip.part").exists());
    assert!(!downloads.join("ItsukaComic-old.dmg.part").exists());
    assert!(downloads.join("other.part").exists());
}

#[tokio::test]
async fn refresh_with_no_newer_release_returns_to_up_to_date() {
    let dir = tempfile::TempDir::new().unwrap();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0")), Ok(release_payload("v0.5.0"))],
        vec![Ok(None)],
        vec![DownloadMode::Bytes(b"unused".to_vec())],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(status.phase, UpdatePhase::UpToDate);
    assert!(status.latest.is_none());
    assert!(status.error.is_none());
}

#[tokio::test]
async fn cancel_during_refresh_is_cancelled() {
    let dir = tempfile::TempDir::new().unwrap();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0")), Ok(release_payload("v0.7.1"))],
        vec![Ok(None)],
        vec![],
    );
    transport
        .json_delay_ms
        .store(500, std::sync::atomic::Ordering::Relaxed);
    let service = Arc::new(available_service(transport.clone(), dir.path(), "v0.7.0").await);
    transport
        .json_delay_ms
        .store(500, std::sync::atomic::Ordering::Relaxed);

    let download = {
        let service = service.clone();
        tokio::spawn(async move { service.download().await })
    };
    for _ in 0..400 {
        if transport.json_calls.load(Ordering::Relaxed) >= 2 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    service.cancel_download();
    let status = download.await.unwrap();
    assert_eq!(status.phase, UpdatePhase::Available);
    assert!(status.error.is_none(), "{status:?}");
}

#[tokio::test]
async fn concurrent_downloads_share_one_file() {
    let dir = tempfile::TempDir::new().unwrap();
    let bytes = b"one file".to_vec();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0"))],
        vec![Ok(Some(checksum(&bytes)))],
        vec![DownloadMode::Bytes(bytes.clone())],
    );
    let service = Arc::new(available_service(transport, dir.path(), "v0.7.0").await);

    let (first, second) = tokio::join!(service.download(), service.download());
    assert_eq!(first.phase, UpdatePhase::Downloaded);
    assert_eq!(second.phase, UpdatePhase::Downloaded);
    assert_eq!(std::fs::read(target(dir.path(), "v0.7.0")).unwrap(), bytes);
}

#[tokio::test]
async fn checksum_network_failure_is_not_stale() {
    let dir = tempfile::TempDir::new().unwrap();
    let transport = FakeTransport::new(
        vec![Ok(release_payload("v0.7.0")), Ok(release_payload("v0.7.1"))],
        vec![Ok(None), Err("boom".to_string())],
        vec![],
    );
    let service = available_service(transport, dir.path(), "v0.7.0").await;

    let status = service.download().await;
    assert_eq!(
        status.error.as_deref(),
        Some("更新文件下载失败"),
        "network failure must not be reported as a stale release"
    );
}
