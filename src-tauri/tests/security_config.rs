use std::path::PathBuf;

fn config_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
}

fn read_json(path: &str) -> serde_json::Value {
    serde_json::from_slice(&std::fs::read(config_dir().join(path)).unwrap()).unwrap()
}

#[test]
fn csp_is_locked_down() {
    let config = read_json("tauri.conf.json");
    assert_eq!(
        config["app"]["security"]["csp"],
        "default-src 'self'; img-src 'self' comic: blob: data:; connect-src ipc: http://ipc.localhost comic:; style-src 'self' 'unsafe-inline'"
    );
}

#[test]
fn capabilities_grant_only_dialog_and_opener() {
    let capabilities = read_json("capabilities/default.json");
    let permissions: Vec<&str> = capabilities["permissions"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert!(permissions.contains(&"core:default"));
    assert!(permissions.contains(&"dialog:allow-open"));
    assert!(permissions.contains(&"opener:allow-open-url"));
    assert!(permissions.contains(&"opener:allow-reveal-item-in-dir"));
    assert!(
        permissions
            .iter()
            .all(|permission| !permission.starts_with("fs:") && !permission.contains("asset")),
        "unexpected file permission: {permissions:?}"
    );
}

#[test]
fn macos_bundle_uses_entitlements_and_pdfium() {
    let config = read_json("tauri.conf.json");
    assert_eq!(config["bundle"]["macOS"]["minimumSystemVersion"], "13.3");
    assert_eq!(
        config["bundle"]["macOS"]["entitlements"],
        "entitlements.plist"
    );
    let resources: Vec<&str> = config["bundle"]["resources"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert!(resources.contains(&"resources/libpdfium.dylib"));
    assert!(resources.contains(&"resources/PDFIUM-LICENSE"));
    let targets: Vec<&str> = config["bundle"]["targets"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    assert_eq!(targets, vec!["app", "dmg"]);

    let entitlements = std::fs::read_to_string(config_dir().join("entitlements.plist")).unwrap();
    for key in [
        "com.apple.security.cs.allow-jit",
        "com.apple.security.cs.allow-unsigned-executable-memory",
        "com.apple.security.cs.disable-library-validation",
    ] {
        assert!(entitlements.contains(key), "missing {key}");
    }
}
