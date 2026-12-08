//! 自然排序,对应 `src/shared/naturalSort.ts` 的 `naturalCompare`。
//!
//! 逐行照抄,不改动任何比较规则:先各自转小写;数字段按数值比较,数值相等时
//! 原始位数少(前导零少)者在前;其余按码元逐个比较。TypeScript 按 UTF-16 码元
//! 比较和计量长度,这里也先把两个字符串转成 `Vec<u16>`,结果才能逐位一致
//! (按码点比较时,U+E000–U+FFFF 与增补平面字符的先后会不一样)。

use std::cmp::Ordering;

/// 自然序比较:数字按数值,其余按小写后的码元顺序。
pub fn natural_compare(a: &str, b: &str) -> Ordering {
    let la: Vec<u16> = a.to_lowercase().encode_utf16().collect();
    let lb: Vec<u16> = b.to_lowercase().encode_utf16().collect();
    let mut i = 0;
    let mut j = 0;
    while i < la.len() && j < lb.len() {
        let ca = la[i];
        let cb = lb[j];
        if is_digit(ca) && is_digit(cb) {
            let mut i2 = i;
            let mut j2 = j;
            while i2 < la.len() && is_digit(la[i2]) {
                i2 += 1;
            }
            while j2 < lb.len() && is_digit(lb[j2]) {
                j2 += 1;
            }
            let na = strip_zeros(&la[i..i2]);
            let nb = strip_zeros(&lb[j..j2]);
            if na.len() != nb.len() {
                return na.len().cmp(&nb.len());
            }
            if na != nb {
                return na.cmp(nb);
            }
            // 数值相等:原始位数少(前导零少)者在前
            let raw_a = i2 - i;
            let raw_b = j2 - j;
            if raw_a != raw_b {
                return raw_a.cmp(&raw_b);
            }
            i = i2;
            j = j2;
        } else if ca != cb {
            return ca.cmp(&cb);
        } else {
            i += 1;
            j += 1;
        }
    }
    (la.len() - i).cmp(&(lb.len() - j))
}

fn is_digit(c: u16) -> bool {
    (b'0' as u16..=b'9' as u16).contains(&c)
}

/// 去掉前导零,至少留一位。
fn strip_zeros(s: &[u16]) -> &[u16] {
    let mut k = 0;
    while k < s.len().saturating_sub(1) && s[k] == b'0' as u16 {
        k += 1;
    }
    &s[k..]
}

#[cfg(test)]
mod tests {
    use super::natural_compare;
    use std::cmp::Ordering::{Equal, Greater, Less};

    #[test]
    fn orders_numbers_by_value() {
        assert_eq!(natural_compare("第2卷", "第10卷"), Less);
        assert_eq!(natural_compare("第10卷", "第2卷"), Greater);

        // 多位数与混合字母数字,用例同 tests/naturalSort.test.ts
        let mut pages = ["p10.jpg", "p100.jpg", "p1.jpg", "p9.jpg"];
        pages.sort_by(|a, b| natural_compare(a, b));
        assert_eq!(pages, ["p1.jpg", "p9.jpg", "p10.jpg", "p100.jpg"]);
        assert_eq!(natural_compare("ch2-3.jpg", "ch2-10.jpg"), Less);
    }

    #[test]
    fn prefixes_shorter_first() {
        assert_eq!(natural_compare("a", "a2"), Less);
        assert_eq!(natural_compare("a.jpg", "ab.jpg"), Less);
    }

    #[test]
    fn leading_zeros_break_ties() {
        assert_eq!(natural_compare("1", "01"), Less);
        assert_eq!(natural_compare("01", "1"), Greater);
        assert_eq!(natural_compare("a1.jpg", "a01.jpg"), Less);
        assert_eq!(natural_compare("001", "01"), Greater);
    }

    #[test]
    fn is_case_insensitive() {
        assert_eq!(natural_compare("A", "a"), Equal);
        assert_eq!(natural_compare("same.jpg", "same.jpg"), Equal);
        assert_eq!(natural_compare("B.jpg", "a.jpg"), Greater);
    }
}
