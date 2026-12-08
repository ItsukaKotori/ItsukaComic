//! 文件夹路径比较,对应 `folder_path.localeCompare(...)`。
//!
//! Electron 的 `localeCompare` 走 ICU,按系统语言的排序规则比较;这里用 ICU4X 的
//! collator 对齐,locale 取 `sys_locale::get_locale()`。collator 构造失败(系统 locale
//! 不可解析、ICU 数据不可用)时退回字节序,只影响同一系列里标题自然序打平的卷。

use std::cmp::Ordering;
use std::sync::OnceLock;

use icu::collator::options::CollatorOptions;
use icu::collator::{CollatorBorrowed, CollatorPreferences};
use icu::locale::Locale;

/// 整个进程共用一份 collator;构造一次,之后只做只读比较。
static COLLATOR: OnceLock<Option<CollatorBorrowed<'static>>> = OnceLock::new();

/// 按系统 locale 比较两条路径。系统 locale 解析不出来时退回 `en`;连 `en` 都构造
/// 失败才退回字节序。
pub fn compare_paths(a: &str, b: &str) -> Ordering {
    compare_with(collator(), a, b)
}

fn collator() -> Option<&'static CollatorBorrowed<'static>> {
    COLLATOR
        .get_or_init(|| {
            collator_for(sys_locale::get_locale().as_deref()).or_else(|| collator_for(Some("en")))
        })
        .as_ref()
}

/// 按给定的 BCP-47 tag 构造 collator。`None` 表示 `en`;tag 解析失败或 ICU 构造失败
/// 返回 `None`。与 [`collator`] 分开,方便测试退路。
fn collator_for(tag: Option<&str>) -> Option<CollatorBorrowed<'static>> {
    // sys-locale 在部分平台返回 `zh_CN` 这种下划线写法,ICU 只认 BCP-47 的连字符
    let tag = tag.unwrap_or("en").replace('_', "-");
    let locale: Locale = tag.parse().ok()?;
    let preferences: CollatorPreferences = locale.into();
    CollatorBorrowed::try_new(preferences, CollatorOptions::default()).ok()
}

fn compare_with(collator: Option<&CollatorBorrowed<'_>>, a: &str, b: &str) -> Ordering {
    match collator {
        Some(collator) => collator.compare(a, b),
        None => a.cmp(b),
    }
}

#[cfg(test)]
mod tests {
    use super::{collator_for, compare_with};
    use std::cmp::Ordering::{Greater, Less};

    #[test]
    fn orders_english_case_insensitively() {
        let collator = collator_for(None);
        assert_eq!(compare_with(collator.as_ref(), "a", "B"), Less);
        assert_eq!(compare_with(collator.as_ref(), "B", "a"), Greater);
        // 只有大小写不同时,collator 让全小写的在前;字节序恰好相反
        assert_eq!(compare_with(collator.as_ref(), "vol 1", "Vol 1"), Less);
        assert_eq!(compare_with(collator.as_ref(), "Vol 1", "vol 1"), Greater);
    }

    #[test]
    fn orders_chinese_by_pinyin() {
        let collator = collator_for(Some("zh"));
        assert_eq!(compare_with(collator.as_ref(), "阿", "北"), Less);
        assert_eq!(compare_with(collator.as_ref(), "北", "阿"), Greater);
    }

    #[test]
    fn falls_back_to_bytewise_on_unknown_locale() {
        let collator = collator_for(Some("not a locale @@@"));
        assert!(collator.is_none());
        // 字节序:'a'(0x61)在'B'(0x42)之后,与 collator 相反
        assert_eq!(compare_with(collator.as_ref(), "a", "B"), Greater);
    }
}
