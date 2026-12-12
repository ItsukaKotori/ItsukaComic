use std::collections::VecDeque;
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{Value, json};

use itsuka_comic_lib::update::service::{UpdateOptions, UpdatePhase, UpdateService, parse_release};
use itsuka_comic_lib::update::state::UpdateStateStore;
use itsuka_comic_lib::update::transport::{BoxFuture, CancelToken, DownloadError, UpdateTransport};

const NOW: u128 = 1_700_000_000_000;

#[derive(Default)]
struct FakeTransport {
    json: Mutex<VecDeque<Result<Value, String>>>,
    text: Mutex<VecDeque<Result<Option<String>, String>>>,
    json_calls: AtomicUsize,
}

impl FakeTransport {
    fn with_json(values: Vec<Result<Value, String>>) -> Arc<Self> {
        Arc::new(Self {
            json: Mutex::new(values.into()),
            text: Mutex::new(VecDeque::new()),
            json_calls: AtomicUsize::new(0),
        })
    }
}

impl UpdateTransport for FakeTransport {
    fn fetch_json<'a>(&'a self, _url: &'a str) -> BoxFuture<'a, Result<Value, String>> {
        self.json_calls.fetch_add(1, Ordering::SeqCst);
        let next = self.json.lock().unwrap().pop_front();
        Box::pin(async move {
            tokio::time::sleep(Duration::from_millis(5)).await;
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
        _part: &'a Path,
        _cancel: CancelToken,
        _progress: Arc<dyn Fn(u64, Option<u64>) + Send + Sync + 'a>,
    ) -> BoxFuture<'a, Result<(), DownloadError>> {
        Box::pin(async move { Err(DownloadError::new("unexpected download")) })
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
        "body": "release notes",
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

fn options(transport: Arc<FakeTransport>, state_path: &Path, packaged: bool) -> UpdateOptions {
    UpdateOptions {
        current_version: "0.6.0".to_string(),
        state_path: state_path.to_path_buf(),
        downloads_dir: state_path.parent().unwrap().join("downloads"),
        repo: ("ItsukaKotori".to_string(), "ItsukaComic".to_string()),
        packaged,
        now: Arc::new(|| NOW),
        transport,
    }
}

fn new_service(transport: Arc<FakeTransport>, state_path: &Path, packaged: bool) -> UpdateService {
    UpdateService::new(options(transport, state_path, packaged))
}

#[tokio::test]
async fn check_reports_newer_release_as_available() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let transport = FakeTransport::with_json(vec![Ok(release_payload("v0.7.0"))]);
    let service = new_service(transport.clone(), &state_path, true);

    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::Available);
    let latest = status.latest.clone().unwrap();
    assert_eq!(latest.tag, "v0.7.0");
    assert_eq!(latest.notes, "release notes");
    assert_eq!(transport.json_calls.load(Ordering::SeqCst), 1);

    let state = UpdateStateStore::new(state_path).get();
    assert_eq!(
        state.last_check_at.as_deref(),
        Some("2023-11-14T22:13:20.000Z")
    );
    assert_eq!(state.latest.unwrap().tag, "v0.7.0");
}

#[tokio::test]
async fn check_ignores_non_newer_and_records_up_to_date() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let transport = FakeTransport::with_json(vec![Ok(release_payload("v0.5.1"))]);
    let service = new_service(transport, &state_path, true);

    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::UpToDate);
    assert!(status.latest.is_none());
    assert!(UpdateStateStore::new(state_path).get().latest.is_none());
}

#[tokio::test]
async fn check_rejects_prerelease_and_missing_assets() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let mut prerelease = release_payload("v0.7.0");
    prerelease["prerelease"] = json!(true);
    assert_eq!(
        parse_release(&prerelease).unwrap_err(),
        "最新 Release 不是正式版本"
    );

    let mut missing = release_payload("v0.7.0");
    missing["assets"] = json!([]);
    assert_eq!(
        parse_release(&missing).unwrap_err(),
        "最新 Release 缺少更新文件"
    );

    let bad_tag = release_payload("next");
    assert_eq!(
        parse_release(&bad_tag).unwrap_err(),
        "Release 版本号无法解析"
    );

    let transport = FakeTransport::with_json(vec![Ok(prerelease)]);
    let service = new_service(transport, &state_path, true);
    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::Error);
    assert_eq!(status.error.as_deref(), Some("最新 Release 不是正式版本"));
}

#[tokio::test]
async fn auto_check_is_throttled_and_respects_toggle() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let store = UpdateStateStore::new(state_path.clone());
    store.record_check(None, "2023-11-14T21:13:20.000Z".to_string());

    let transport = FakeTransport::with_json(vec![Ok(release_payload("v0.7.0"))]);
    let service = new_service(transport.clone(), &state_path, true);
    let status = service.check(true).await;
    assert_eq!(status.phase, UpdatePhase::UpToDate);
    assert_eq!(transport.json_calls.load(Ordering::SeqCst), 0);

    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::Available);
    assert_eq!(transport.json_calls.load(Ordering::SeqCst), 1);

    service.set_auto_check(false);
    let transport = FakeTransport::with_json(vec![Err("unused".to_string())]);
    let service = new_service(transport.clone(), &state_path, true);
    let status = service.check(true).await;
    assert_ne!(status.phase, UpdatePhase::Checking);
    assert_eq!(transport.json_calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn auto_check_skips_unpackaged() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let transport = FakeTransport::with_json(vec![Ok(release_payload("v0.7.0"))]);
    let service = new_service(transport.clone(), &state_path, false);

    let status = service.check(true).await;
    assert_eq!(status.phase, UpdatePhase::Idle);
    assert_eq!(transport.json_calls.load(Ordering::SeqCst), 0);

    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::Available);
}

#[tokio::test]
async fn concurrent_checks_share_one_fetch() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let transport = FakeTransport::with_json(vec![Ok(release_payload("v0.7.0"))]);
    let service = Arc::new(new_service(transport.clone(), &state_path, true));

    let (first, second) = tokio::join!(service.check(false), service.check(false));
    assert_eq!(transport.json_calls.load(Ordering::SeqCst), 1);
    assert_eq!(first.phase, UpdatePhase::Available);
    assert!(matches!(
        second.phase,
        UpdatePhase::Checking | UpdatePhase::Available
    ));
}

#[tokio::test]
async fn check_failure_sets_error_phase() {
    let dir = tempfile::TempDir::new().unwrap();
    let state_path = dir.path().join("update-state.json");
    let transport = FakeTransport::with_json(vec![Err("无法连接 GitHub 检查更新".to_string())]);
    let service = new_service(transport, &state_path, true);

    let status = service.check(false).await;
    assert_eq!(status.phase, UpdatePhase::Error);
    assert_eq!(status.error.as_deref(), Some("无法连接 GitHub 检查更新"));
    assert!(
        UpdateStateStore::new(state_path)
            .get()
            .last_check_at
            .is_none()
    );
}

#[test]
fn idle_status_omits_empty_optional_fields() {
    let dir = tempfile::TempDir::new().unwrap();
    let service = new_service(
        FakeTransport::with_json(vec![]),
        &dir.path().join("update-state.json"),
        true,
    );
    let json = serde_json::to_value(service.get_status()).unwrap();
    assert_eq!(json["phase"], "idle");
    assert!(
        json.get("latest").is_none(),
        "latest must be absent: {json}"
    );
    assert!(
        json.get("download").is_none(),
        "download must be absent: {json}"
    );
    assert!(
        json.get("downloaded").is_none(),
        "downloaded must be absent: {json}"
    );
    assert!(json.get("error").is_none(), "error must be absent: {json}");
}

#[test]
fn parse_release_rejects_urls_outside_the_repo() {
    let mut payload = release_payload("v0.7.0");
    payload["assets"][0]["browser_download_url"] =
        json!("https://evil.example/ItsukaComic-mac-arm64.dmg");
    assert_eq!(
        parse_release(&payload).unwrap_err(),
        "最新 Release 缺少更新文件"
    );
}
