//! 书架快照,对应 `libraryStore.ts` 的 `getSnapshot` / `rowToSummary` /
//! `rowToSeriesMeta` / `loadEffectiveTagsBySeries`。
//!
//! JSON 字段名与 `src/shared/types.ts` 的 `LibrarySnapshot` 完全一致(camelCase,
//! 可空字段显式写成 `null`)。隐藏页的可见值折算属于 Plan 2:这里字段照抄原始值。

use std::collections::HashMap;

use rusqlite::Connection;
use serde::{Serialize, Serializer};

use super::collation::compare_paths;
use super::hidden::{
    load_hidden_pages, load_page_refs, visible_index_for_raw, visible_page_count, visible_page_refs,
};
use super::natural_sort::natural_compare;

/// 书架快照使用的卷摘要,不携带全部页路径。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicSummary {
    pub folder_path: String,
    /// 所属系列文件夹
    pub series_path: String,
    pub title: String,
    pub custom_title: Option<String>,
    pub comic_title: Option<String>,
    pub comic_series: Option<String>,
    pub number: Option<String>,
    pub count: Option<String>,
    pub volume: Option<String>,
    pub author: String,
    pub kind: String,
    pub epub_mode: Option<String>,
    pub issue: Option<String>,
    pub cover_path: Option<String>,
    pub page_count: i64,
    pub last_page_index: i64,
    #[serde(serialize_with = "serialize_progress")]
    pub progress: f64,
    pub last_read_at: Option<String>,
    pub is_finished: bool,
    pub is_missing: bool,
    pub added_at: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hidden_at: Option<String>,
}

/// 系列元数据,不含卷列表。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesMeta {
    pub series_path: String,
    pub title: String,
    pub custom_title: Option<String>,
    pub author: String,
    pub year: Option<i64>,
    pub status: Option<String>,
    pub tags: Vec<String>,
}

/// 系列摘要 = 元数据 + 排序后的卷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesSummary {
    #[serde(flatten)]
    pub meta: SeriesMeta,
    pub volumes: Vec<ComicSummary>,
}

/// `LibrarySnapshot`:监控目录、全部卷、以及只保留有卷系列的系列摘要。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub watched_folders: Vec<String>,
    pub comics: Vec<ComicSummary>,
    pub series: Vec<SeriesSummary>,
}

/// 取整个书架的只读快照。卷按 `rowid` 顺序返回;系列内的卷按 `sort_order`、标题自然序、
/// 文件夹路径依次比较。
pub fn get_snapshot(conn: &Connection) -> rusqlite::Result<LibrarySnapshot> {
    let watched_folders = {
        let mut select = conn.prepare("SELECT path FROM watched_folders ORDER BY rowid")?;
        let rows = select.query_map([], |row| row.get::<_, String>(0))?;
        rows.collect::<Result<Vec<_>, _>>()?
    };
    let comics = load_comics(conn)?;
    let series_rows = load_series(conn)?;
    let mut tags_by_series = load_effective_tags_by_series(conn)?;

    let hidden_counts = load_hidden_counts(conn)?;
    let visible_by_volume: HashMap<String, VisibleSummary> = comics
        .iter()
        .filter(|row| hidden_counts.get(&row.folder_path).copied().unwrap_or(0) > 0)
        .map(|row| (row.folder_path.clone(), visible_summary(conn, row)))
        .collect();
    let summaries: Vec<ComicSummary> = comics
        .iter()
        .map(|row| row.summary(visible_by_volume.get(&row.folder_path)))
        .collect();

    let mut by_series: HashMap<&str, Vec<usize>> = HashMap::new();
    for (index, comic) in comics.iter().enumerate() {
        by_series
            .entry(comic.series_path.as_str())
            .or_default()
            .push(index);
    }

    let mut series = Vec::with_capacity(series_rows.len());
    for row in &series_rows {
        let Some(mut indices) = by_series.remove(row.series_path.as_str()) else {
            continue;
        };
        indices.sort_by(|&a, &b| {
            let left = &comics[a];
            let right = &comics[b];
            left.sort_order
                .cmp(&right.sort_order)
                .then_with(|| natural_compare(&left.title, &right.title))
                .then_with(|| compare_paths(&left.folder_path, &right.folder_path))
        });
        let volumes = indices
            .into_iter()
            .map(|index| summaries[index].clone())
            .collect();
        let tags = tags_by_series.remove(&row.series_path).unwrap_or_default();
        series.push(SeriesSummary {
            meta: row.meta(tags),
            volumes,
        });
    }

    Ok(LibrarySnapshot {
        watched_folders,
        comics: summaries,
        series,
    })
}

/// `comics` 表的列;只取快照用得到的那些。
struct ComicRow {
    folder_path: String,
    series_path: String,
    title: String,
    custom_title: Option<String>,
    comic_title: Option<String>,
    comic_series: Option<String>,
    number: Option<String>,
    count: Option<String>,
    volume: Option<String>,
    author: String,
    kind: String,
    epub_mode: Option<String>,
    issue: Option<String>,
    cover_path: Option<String>,
    page_count: i64,
    last_page_index: i64,
    progress: f64,
    last_read_at: Option<String>,
    is_finished: i64,
    is_missing: i64,
    added_at: String,
    sort_order: i64,
    hidden_at: Option<String>,
}

struct VisibleSummary {
    page_count: i64,
    last_page_index: i64,
    cover_path: Option<String>,
}

fn load_hidden_counts(conn: &Connection) -> rusqlite::Result<HashMap<String, i64>> {
    let mut select =
        conn.prepare("SELECT volume_path, COUNT(*) FROM hidden_pages GROUP BY volume_path")?;
    let rows = select.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    Ok(rows.filter_map(Result::ok).collect())
}

fn visible_summary(conn: &Connection, row: &ComicRow) -> VisibleSummary {
    let pages = load_page_refs(conn, &row.folder_path);
    let (hidden, _) = load_hidden_pages(conn, &row.folder_path);
    if pages.is_empty() {
        return VisibleSummary {
            page_count: row.page_count,
            last_page_index: row.last_page_index,
            cover_path: row.cover_path.clone(),
        };
    }
    let visible = visible_page_refs(&pages, &hidden);
    VisibleSummary {
        page_count: visible_page_count(&pages, &hidden) as i64,
        last_page_index: visible_index_for_raw(&pages, &hidden, row.last_page_index),
        cover_path: if row
            .cover_path
            .as_ref()
            .is_some_and(|cover| hidden.contains(cover))
        {
            visible.first().cloned()
        } else {
            row.cover_path.clone()
        },
    }
}

impl ComicRow {
    /// `rowToSummary`,有隐藏页时折算可见值。
    fn summary(&self, visible: Option<&VisibleSummary>) -> ComicSummary {
        ComicSummary {
            folder_path: self.folder_path.clone(),
            series_path: self.series_path.clone(),
            title: self.title.clone(),
            custom_title: self.custom_title.clone(),
            comic_title: self.comic_title.clone(),
            comic_series: self.comic_series.clone(),
            number: self.number.clone(),
            count: self.count.clone(),
            volume: self.volume.clone(),
            author: self.author.clone(),
            kind: self.kind.clone(),
            epub_mode: self.epub_mode.clone(),
            issue: self.issue.clone(),
            cover_path: visible
                .map(|value| value.cover_path.clone())
                .unwrap_or_else(|| self.cover_path.clone()),
            page_count: visible.map_or(self.page_count, |value| value.page_count),
            last_page_index: visible.map_or(self.last_page_index, |value| value.last_page_index),
            progress: self.progress,
            last_read_at: self.last_read_at.clone(),
            is_finished: self.is_finished == 1,
            is_missing: self.is_missing == 1,
            added_at: self.added_at.clone(),
            hidden_at: self.hidden_at.clone(),
        }
    }
}

fn load_comics(conn: &Connection) -> rusqlite::Result<Vec<ComicRow>> {
    let mut select = conn.prepare(
        "SELECT folder_path, series_path, title, custom_title,
                comic_title, comic_series, comic_number, comic_count, comic_volume,
                author, kind, epub_mode, issue, cover_path, page_count, last_page_index,
                progress, last_read_at, is_finished, is_missing, added_at, sort_order, hidden_at
         FROM comics
         ORDER BY rowid",
    )?;
    let rows = select.query_map([], |row| {
        Ok(ComicRow {
            folder_path: row.get(0)?,
            series_path: row.get(1)?,
            title: row.get(2)?,
            custom_title: row.get(3)?,
            comic_title: row.get(4)?,
            comic_series: row.get(5)?,
            number: row.get(6)?,
            count: row.get(7)?,
            volume: row.get(8)?,
            author: row.get(9)?,
            kind: row.get(10)?,
            epub_mode: row.get(11)?,
            issue: row.get(12)?,
            cover_path: row.get(13)?,
            page_count: row.get(14)?,
            last_page_index: row.get(15)?,
            progress: row.get(16)?,
            last_read_at: row.get(17)?,
            is_finished: row.get(18)?,
            is_missing: row.get(19)?,
            added_at: row.get(20)?,
            sort_order: row.get(21)?,
            hidden_at: row.get(22)?,
        })
    })?;
    rows.collect()
}

/// `series` 表的列;只取元数据用得到的那些。
struct SeriesRow {
    series_path: String,
    title: String,
    custom_title: Option<String>,
    author: String,
    author_auto: String,
    year: Option<i64>,
    year_auto: Option<i64>,
    status: Option<String>,
}

impl SeriesRow {
    /// `rowToSeriesMeta`:作者为空串时用自动作者,年份优先手填。
    fn meta(&self, tags: Vec<String>) -> SeriesMeta {
        let author = if self.author.trim().is_empty() {
            self.author_auto.clone()
        } else {
            self.author.clone()
        };
        let status = match self.status.as_deref() {
            Some("ongoing") => Some("ongoing".to_owned()),
            Some("completed") => Some("completed".to_owned()),
            _ => None,
        };
        SeriesMeta {
            series_path: self.series_path.clone(),
            title: self.title.clone(),
            custom_title: self.custom_title.clone(),
            author,
            year: self.year.or(self.year_auto),
            status,
            tags,
        }
    }
}

fn load_series(conn: &Connection) -> rusqlite::Result<Vec<SeriesRow>> {
    let mut select = conn.prepare(
        "SELECT series_path, title, custom_title, author, author_auto, year, year_auto, status
         FROM series
         ORDER BY rowid",
    )?;
    let rows = select.query_map([], |row| {
        Ok(SeriesRow {
            series_path: row.get(0)?,
            title: row.get(1)?,
            custom_title: row.get(2)?,
            author: row.get(3)?,
            author_auto: row.get(4)?,
            year: row.get(5)?,
            year_auto: row.get(6)?,
            status: row.get(7)?,
        })
    })?;
    rows.collect()
}

/// `loadEffectiveTagsBySeries`:每个系列只取当前生效来源的标签——手填过就只用手填,
/// 否则只用自动标签,按 `t.name COLLATE NOCASE` 排序。
fn load_effective_tags_by_series(
    conn: &Connection,
) -> rusqlite::Result<HashMap<String, Vec<String>>> {
    let mut select = conn.prepare(
        "SELECT st.series_path, t.name
         FROM series_tags st
         JOIN tags t ON t.id = st.tag_id
         JOIN series s ON s.series_path = st.series_path
         WHERE st.source = CASE WHEN s.tags_manual = 1 THEN 'manual' ELSE 'auto' END
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = select.query_map([], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
    })?;
    let mut by_series: HashMap<String, Vec<String>> = HashMap::new();
    for row in rows {
        let (series_path, name) = row?;
        by_series.entry(series_path).or_default().push(name);
    }
    Ok(by_series)
}

/// `JSON.stringify` 把整数值的浮点数写成 `0`,而 `serde_json` 会写 `0.0`。
/// 快照要与 Electron 逐字一致,整数就按整数序列化。
fn serialize_progress<S: Serializer>(value: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    if value.is_finite() && value.fract() == 0.0 && value.abs() <= 9_007_199_254_740_992.0 {
        serializer.serialize_i64(*value as i64)
    } else {
        serializer.serialize_f64(*value)
    }
}
