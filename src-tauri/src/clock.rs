//! 墙上时钟:`Date.now()` 与 `new Date().toISOString()`。
//!
//! 手写而不是引入日期 crate:格式只有一种,`libraryStore.ts` 各处写进库里的时间戳
//! 都是它(迁移、扫描、阅读进度),Plan 2 还会一直用。

use std::time::{SystemTime, UNIX_EPOCH};

/// `Date.now()`:自 1970-01-01 起的毫秒数。
pub(crate) fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|since_epoch| since_epoch.as_millis())
        .unwrap_or(0)
}

/// 当前 UTC 时间的 ISO 8601 文本,与 `new Date().toISOString()` 同格式。
pub(crate) fn now_iso() -> String {
    iso_8601(now_millis())
}

/// epoch 毫秒 → `YYYY-MM-DDTHH:mm:ss.sssZ`。
pub(crate) fn iso_8601(millis: u128) -> String {
    let seconds = (millis / 1000) as i64;
    let (year, month, day) = civil_from_days(seconds.div_euclid(86_400));
    let time = seconds.rem_euclid(86_400);
    format!(
        "{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z",
        time / 3600,
        time / 60 % 60,
        time % 60,
        millis % 1000
    )
}

/// 解析我们自己写出的 `YYYY-MM-DDTHH:mm:ss.sssZ`；其他格式返回 `None`。
pub(crate) fn parse_iso_millis(value: &str) -> Option<i64> {
    let bytes = value.as_bytes();
    if bytes.len() != 24 || bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' {
        return None;
    }
    if bytes[13] != b':' || bytes[16] != b':' || bytes[19] != b'.' || bytes[23] != b'Z' {
        return None;
    }
    let number = |start: usize, end: usize| -> Option<i64> {
        let text = value.get(start..end)?;
        if !bytes[start..end].iter().all(u8::is_ascii_digit) {
            return None;
        }
        text.parse().ok()
    };
    let year = number(0, 4)?;
    let month = number(5, 7)? as u32;
    let day = number(8, 10)? as u32;
    let hour = number(11, 13)?;
    let minute = number(14, 16)?;
    let second = number(17, 19)?;
    let millis = number(20, 23)?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&number(11, 13)?)
        || !(0..=59).contains(&number(14, 16)?)
        || !(0..=60).contains(&number(17, 19)?)
    {
        return None;
    }
    let days = days_from_civil(year, month, day);
    let seconds = days * 86_400 + hour * 3_600 + minute * 60 + second;
    Some(seconds * 1_000 + millis)
}

/// 公历日期 → 自 1970-01-01 起的天数(Hinnant 的 `days_from_civil`)。
fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = year.div_euclid(400);
    let yoe = year - era * 400;
    let mp = (month as i64 + 9) % 12;
    let doy = (153 * mp + 2) / 5 + day as i64 - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// 自 1970-01-01 起的天数 → 公历日期(Hinnant 的 `civil_from_days`)。
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

#[cfg(test)]
mod tests {
    use super::{iso_8601, now_iso, now_millis};

    /// 期望值取自 Node 的 `new Date(ms).toISOString()`。
    #[test]
    fn iso_8601_matches_to_iso_string() {
        for (millis, expected) in [
            (0, "1970-01-01T00:00:00.000Z"),
            (86_399_999, "1970-01-01T23:59:59.999Z"),
            (951_782_400_000, "2000-02-29T00:00:00.000Z"),
            (1_709_164_800_000, "2024-02-29T00:00:00.000Z"),
            (1_735_689_600_000, "2025-01-01T00:00:00.000Z"),
            (2_000_000_000_000, "2033-05-18T03:33:20.000Z"),
            (4_102_444_800_000, "2100-01-01T00:00:00.000Z"),
            (1_794_266_703_456, "2026-11-09T23:25:03.456Z"),
        ] {
            assert_eq!(iso_8601(millis), expected, "iso_8601({millis})");
        }
    }

    /// 写进库里的时间戳与 `new Date().toISOString()` 同格式:24 个字符,UTC,毫秒精度。
    #[test]
    fn now_iso_is_a_utc_timestamp() {
        let before = now_millis();
        let now = now_iso();
        let after = now_millis();
        assert_eq!(now.len(), 24);
        // 同一格式下字典序就是时间序
        assert!(
            iso_8601(before) <= now && now <= iso_8601(after),
            "now = {now}, taken between {before} and {after}"
        );
    }
}
