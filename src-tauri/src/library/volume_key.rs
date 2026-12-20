//! 卷显示标题与排序键，与 `src/shared/comicMeta.ts` / `src/shared/volumeSort.ts` 一一对应。

use std::cmp::Ordering;

use super::collation::compare_paths;
use super::natural_sort::natural_compare;
use super::snapshot::ComicSummary;
use crate::scanner::metadata::is_js_whitespace;

#[derive(Debug, Clone, Copy, Default)]
pub struct VolumeTitle<'a> {
    pub custom_title: Option<&'a str>,
    pub comic_title: Option<&'a str>,
    pub comic_series: Option<&'a str>,
    pub number: Option<&'a str>,
    pub volume: Option<&'a str>,
}

impl<'a> From<&'a ComicSummary> for VolumeTitle<'a> {
    fn from(value: &'a ComicSummary) -> Self {
        Self {
            custom_title: value.custom_title.as_deref(),
            comic_title: value.comic_title.as_deref(),
            comic_series: value.comic_series.as_deref(),
            number: value.number.as_deref(),
            volume: value.volume.as_deref(),
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub struct VolumeSortKey<'a> {
    pub title: &'a str,
    pub folder_path: &'a str,
    pub number: Option<&'a str>,
    pub volume: Option<&'a str>,
}

fn trim(value: Option<&str>) -> Option<&str> {
    value
        .map(|text| text.trim_matches(is_js_whitespace))
        .filter(|text| !text.is_empty())
}

pub fn effective_volume_number<'a>(
    number: Option<&'a str>,
    volume: Option<&'a str>,
) -> Option<&'a str> {
    trim(number).or_else(|| trim(volume))
}

fn is_numeric_volume(value: &str) -> bool {
    numeric_volume_value(value).is_some()
}

fn numeric_volume_value(value: &str) -> Option<f64> {
    let (whole, fraction) = match value.split_once('.') {
        Some((whole, fraction)) => (whole, Some(fraction)),
        None => (value, None),
    };
    if whole.is_empty() || !whole.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if let Some(fraction) = fraction {
        if fraction.is_empty() || !fraction.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
    }
    value.parse::<f64>().ok()
}

pub fn volume_display_title(
    volume: &VolumeTitle<'_>,
    index: usize,
    series_title: Option<&str>,
) -> String {
    if let Some(custom) = trim(volume.custom_title) {
        return custom.to_string();
    }
    let effective = effective_volume_number(volume.number, volume.volume);
    let base = match effective {
        None => format!("第 {} 卷", index + 1),
        Some(number) if is_numeric_volume(number) => format!("第 {number} 卷"),
        Some(number) => number.to_string(),
    };
    let Some(comic_title) = trim(volume.comic_title) else {
        return base;
    };
    let lower_title = comic_title.to_lowercase();
    if trim(volume.comic_series).is_some_and(|series| series.to_lowercase() == lower_title) {
        return base;
    }
    if trim(series_title).is_some_and(|series| series.to_lowercase() == lower_title) {
        return base;
    }
    format!("{base} · {comic_title}")
}

pub fn compare_volume_sort(a: &VolumeSortKey<'_>, b: &VolumeSortKey<'_>) -> Ordering {
    let ka = effective_volume_number(a.number, a.volume);
    let kb = effective_volume_number(b.number, b.volume);
    let na = ka.and_then(numeric_volume_value);
    let nb = kb.and_then(numeric_volume_value);
    let category = |raw: Option<&str>, numeric: Option<f64>| match (raw, numeric) {
        (Some(_), Some(_)) => 0u8,
        (Some(_), None) => 1,
        _ => 2,
    };
    let order = match (category(ka, na), category(kb, nb)) {
        (0, 0) => na
            .unwrap()
            .partial_cmp(&nb.unwrap())
            .unwrap_or(Ordering::Equal)
            .then_with(|| natural_compare(ka.unwrap(), kb.unwrap())),
        (1, 1) => natural_compare(ka.unwrap(), kb.unwrap()),
        (ca, cb) => ca.cmp(&cb),
    };
    order
        .then_with(|| natural_compare(a.title, b.title))
        .then_with(|| compare_paths(a.folder_path, b.folder_path))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn v<'a>(
        custom_title: Option<&'a str>,
        comic_title: Option<&'a str>,
        comic_series: Option<&'a str>,
        number: Option<&'a str>,
        volume: Option<&'a str>,
    ) -> VolumeTitle<'a> {
        VolumeTitle {
            custom_title,
            comic_title,
            comic_series,
            number,
            volume,
        }
    }

    #[test]
    fn display_title_matches_shared_cases() {
        assert_eq!(
            volume_display_title(
                &v(None, Some("作品"), Some("作品"), Some("1"), Some("1")),
                0,
                Some("作品")
            ),
            "第 1 卷"
        );
        assert_eq!(
            volume_display_title(
                &v(None, Some("番外"), Some("作品"), Some("1.5"), None),
                1,
                Some("作品")
            ),
            "第 1.5 卷 · 番外"
        );
        assert_eq!(
            volume_display_title(
                &v(None, Some("后日谈"), Some("作品"), Some("Extra"), None),
                3,
                Some("作品")
            ),
            "Extra · 后日谈"
        );
        assert_eq!(
            volume_display_title(&v(None, None, None, Some("Extra"), None), 3, None),
            "Extra"
        );
        assert_eq!(
            volume_display_title(&v(None, None, None, None, None), 2, None),
            "第 3 卷"
        );
        assert_eq!(
            volume_display_title(&v(None, None, None, Some("  "), Some("2.5")), 0, None),
            "第 2.5 卷"
        );
        assert_eq!(
            volume_display_title(&v(None, None, None, Some("01"), None), 0, None),
            "第 01 卷"
        );
        assert_eq!(
            volume_display_title(
                &v(None, Some(" 作品 "), Some("作品"), Some("1"), None),
                0,
                Some("系列文件夹")
            ),
            "第 1 卷"
        );
        assert_eq!(
            volume_display_title(
                &v(None, Some("Series"), Some("其他"), Some("1"), None),
                0,
                Some("series")
            ),
            "第 1 卷"
        );
        assert_eq!(
            volume_display_title(
                &v(Some(" 特别篇 "), Some("番外"), None, Some("1.5"), None),
                0,
                None
            ),
            "特别篇"
        );
    }

    fn key<'a>(
        title: &'a str,
        folder_path: &'a str,
        number: Option<&'a str>,
        volume: Option<&'a str>,
    ) -> VolumeSortKey<'a> {
        VolumeSortKey {
            title,
            folder_path,
            number,
            volume,
        }
    }

    #[test]
    fn sort_key_orders_numeric_special_missing() {
        let mut items = vec![
            key("missing-b", "/lib/missing-b", None, None),
            key("extra", "/lib/extra", Some("Extra"), None),
            key("ten", "/lib/ten", Some("10"), None),
            key("two", "/lib/two", Some("2.5"), None),
            key("one-and-half", "/lib/one-and-half", Some("1.5"), None),
            key("one", "/lib/one", Some("1"), None),
            key("one-padded", "/lib/one-padded", Some("01"), None),
            key("missing-a", "/lib/missing-a", None, None),
            key("special-zh", "/lib/special-zh", Some("番外"), None),
            key("two-vol", "/lib/two-vol", None, Some("2")),
        ];
        items.sort_by(|a, b| compare_volume_sort(a, b));
        let order: Vec<&str> = items.iter().map(|item| item.title).collect();
        assert_eq!(
            order,
            [
                "one",
                "one-padded",
                "one-and-half",
                "two-vol",
                "two",
                "ten",
                "extra",
                "special-zh",
                "missing-a",
                "missing-b"
            ]
        );
    }
}
