use std::path::Path;

use itsuka_comic_lib::startup_error::{
    StartupErrorAction, cleanup_stale_pages, render_startup_error_page,
    resolve_startup_error_action,
};

#[test]
fn escapes_message_and_data_dir() {
    let html = render_startup_error_page("<script>alert(\"x\")</script>", Path::new("/tmp/a&b<c>"));
    assert!(!html.contains("<script>alert"));
    assert!(html.contains("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;"));
    assert!(html.contains("/tmp/a&amp;b&lt;c&gt;"));
}

#[test]
fn routes_only_known_error_actions() {
    assert_eq!(
        resolve_startup_error_action("itsuka-error://open-data-dir"),
        Some(StartupErrorAction::OpenDataDir)
    );
    assert_eq!(
        resolve_startup_error_action("itsuka-error://quit"),
        Some(StartupErrorAction::Quit)
    );
    assert_eq!(resolve_startup_error_action("https://example.com"), None);
    assert_eq!(resolve_startup_error_action("itsuka-error://unknown"), None);
    assert_eq!(resolve_startup_error_action("not a url"), None);
}

#[test]
fn page_has_no_external_resources() {
    let html = render_startup_error_page("message", Path::new("/data"));
    assert!(html.contains(
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"
    ));
    assert!(!html.contains("<script"));
    assert!(!html.contains("<link"));
    assert!(!html.contains("<img"));
    assert!(!html.contains("http://"));
    assert!(!html.contains("https://"));
    assert!(html.contains("itsuka-error://open-data-dir"));
    assert!(html.contains("itsuka-error://quit"));
}

#[test]
fn removes_only_stale_error_pages() {
    let dir = tempfile::TempDir::new().unwrap();
    std::fs::write(dir.path().join("itsuka-startup-error-1.html"), b"old").unwrap();
    std::fs::write(dir.path().join("itsuka-startup-error-2.html"), b"old").unwrap();
    std::fs::write(dir.path().join("keep.html"), b"keep").unwrap();
    cleanup_stale_pages(dir.path());
    assert!(!dir.path().join("itsuka-startup-error-1.html").exists());
    assert!(!dir.path().join("itsuka-startup-error-2.html").exists());
    assert!(dir.path().join("keep.html").exists());
}
