//! 更新版本与校验解析，与 `src/shared/update.ts` 行为一致。

/// Release 正文的长度上限：抓取和缓存时都截断。
pub const MAX_RELEASE_NOTES_LENGTH: usize = 20_000;

/// 解析 `v?MAJOR.MINOR.PATCH[-|+suffix]`。
pub fn parse_version(value: &str) -> Option<[u64; 3]> {
    let value = value.strip_prefix('v').unwrap_or(value);
    let core = match value.find(['-', '+']) {
        Some(index) => &value[..index],
        None => value,
    };
    let mut parts = core.split('.');
    let mut parsed = [0u64; 3];
    for slot in &mut parsed {
        let part = parts.next()?;
        if part.is_empty() || !part.bytes().all(|byte| byte.is_ascii_digit()) {
            return None;
        }
        *slot = part.parse().ok()?;
    }
    if parts.next().is_some() {
        return None;
    }
    Some(parsed)
}

/// 比较两个版本；任一无法解析时视为相等（与 TS 实现一致）。
pub fn compare_versions(a: &str, b: &str) -> i32 {
    let (Some(left), Some(right)) = (parse_version(a), parse_version(b)) else {
        return 0;
    };
    for index in 0..3 {
        if left[index] != right[index] {
            return if left[index] < right[index] { -1 } else { 1 };
        }
    }
    0
}

pub fn is_newer_version(current: &str, latest: &str) -> bool {
    compare_versions(latest, current) > 0
}

/// 从 `.sha256` 文本里取出第一段 64 位十六进制并转小写。
pub fn parse_checksum(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        if !bytes[index].is_ascii_hexdigit() {
            index += 1;
            continue;
        }
        let start = index;
        while index < bytes.len() && bytes[index].is_ascii_hexdigit() {
            index += 1;
        }
        let run = &text[start..index];
        let before_ok = start == 0 || !is_word_byte(bytes[start - 1]);
        let after_ok = index == bytes.len() || !is_word_byte(bytes[index]);
        if run.len() == 64 && before_ok && after_ok {
            return Some(run.to_ascii_lowercase());
        }
    }
    None
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'_'
}

/// 只接受本仓库的 GitHub Release 资产/页面 URL。
pub fn is_repo_asset_url(value: &str) -> bool {
    let Ok(url) = url::Url::parse(value) else {
        return false;
    };
    url.scheme() == "https"
        && url.host_str() == Some("github.com")
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && url.path().starts_with("/ItsukaKotori/ItsukaComic/")
}

/// 只接受能解析、协议为 https 且带主机名的绝对 URL。
pub fn is_https_url(value: &str) -> bool {
    url::Url::parse(value)
        .map(|url| url.scheme() == "https" && url.host_str().is_some_and(|host| !host.is_empty()))
        .unwrap_or(false)
}
