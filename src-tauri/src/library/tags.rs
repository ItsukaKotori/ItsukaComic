//! 标签管理：颜色、重命名、合并与删除。

use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;

use super::error::LibraryError;
use super::scan::with_immediate_tx;
use crate::clock::now_iso;
use crate::scanner::MAX_TAG_LENGTH;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagOverview {
    pub name: String,
    pub color: Option<String>,
    pub series_count: i64,
    pub volume_count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(untagged)]
pub enum TagMutationResult {
    Ok(TagMutationOk),
    Err(TagMutationErr),
}

#[derive(Debug, Clone, Serialize)]
pub struct TagMutationOk {
    pub ok: bool,
    pub tags: Vec<TagOverview>,
}

#[derive(Debug, Clone, Serialize)]
pub struct TagMutationErr {
    pub ok: bool,
    pub reason: String,
}

fn success(conn: &Connection) -> Result<TagMutationResult, LibraryError> {
    Ok(TagMutationResult::Ok(TagMutationOk {
        ok: true,
        tags: get_tag_overview(conn)?,
    }))
}

fn failure(reason: &str) -> TagMutationResult {
    TagMutationResult::Err(TagMutationErr {
        ok: false,
        reason: reason.to_string(),
    })
}

fn find_tag(conn: &Connection, name: &str) -> rusqlite::Result<Option<(i64, String)>> {
    conn.query_row(
        "SELECT id, name FROM tags WHERE name = ?1",
        params![name],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .optional()
}

fn validate_color(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 32 {
        return None;
    }
    if !trimmed
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '#' || ch == '-' || ch == '_')
    {
        return None;
    }
    Some(trimmed.to_string())
}

fn validate_name(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().count() > MAX_TAG_LENGTH {
        return None;
    }
    if trimmed.chars().any(|ch| ch.is_control()) {
        return None;
    }
    Some(trimmed.to_string())
}

/// 每个标签：颜色、使用该标签的有效系列数（手填时只看手填，自动时只看自动）与卷标签数。
pub fn get_tag_overview(conn: &Connection) -> Result<Vec<TagOverview>, LibraryError> {
    let mut statement = conn.prepare(
        "SELECT t.name,
                m.color,
                (SELECT COUNT(*) FROM series_tags st
                 JOIN series s ON s.series_path = st.series_path
                 WHERE st.tag_id = t.id
                   AND st.source = CASE WHEN s.tags_manual = 1 THEN 'manual' ELSE 'auto' END),
                (SELECT COUNT(*) FROM comic_tags ct WHERE ct.tag_id = t.id)
         FROM tags t
         LEFT JOIN tag_meta m ON m.name = t.name COLLATE NOCASE
         ORDER BY t.name COLLATE NOCASE",
    )?;
    let rows = statement.query_map([], |row| {
        Ok(TagOverview {
            name: row.get(0)?,
            color: row.get(1)?,
            series_count: row.get(2)?,
            volume_count: row.get(3)?,
        })
    })?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn set_tag_color(
    conn: &mut Connection,
    name: &str,
    color: Option<&str>,
) -> Result<TagMutationResult, LibraryError> {
    let normalized_color = match color {
        Some(raw) => match validate_color(raw) {
            Some(value) => Some(value),
            None => return Ok(failure("invalid-color")),
        },
        None => None,
    };
    with_immediate_tx(conn, |conn| {
        let Some((_, canonical)) = find_tag(conn, name)? else {
            return Ok(failure("not-found"));
        };
        match normalized_color {
            Some(value) => {
                conn.execute(
                    "INSERT INTO tag_meta(name, color, updated_at) VALUES (?1, ?2, ?3)
                     ON CONFLICT(name) DO UPDATE SET color = excluded.color, updated_at = excluded.updated_at",
                    params![canonical, value, now_iso()],
                )?;
            }
            None => {
                conn.execute("DELETE FROM tag_meta WHERE name = ?1", params![canonical])?;
            }
        }
        success(conn)
    })
}

pub fn rename_tag(
    conn: &mut Connection,
    old_name: &str,
    new_name: &str,
) -> Result<TagMutationResult, LibraryError> {
    let Some(next_name) = validate_name(new_name) else {
        return Ok(failure("invalid-name"));
    };
    with_immediate_tx(conn, |conn| {
        let Some((old_id, canonical)) = find_tag(conn, old_name)? else {
            return Ok(failure("not-found"));
        };
        if let Some((target_id, _)) = find_tag(conn, &next_name)?
            && target_id != old_id
        {
            return Ok(failure("duplicate"));
        }
        conn.execute(
            "UPDATE tags SET name = ?1 WHERE id = ?2",
            params![next_name, old_id],
        )?;
        conn.execute(
            "UPDATE tag_meta SET name = ?1, updated_at = ?2 WHERE name = ?3",
            params![next_name, now_iso(), canonical],
        )?;
        success(conn)
    })
}

pub fn merge_tags(
    conn: &mut Connection,
    from_name: &str,
    to_name: &str,
) -> Result<TagMutationResult, LibraryError> {
    with_immediate_tx(conn, |conn| {
        let Some((from_id, from_canonical)) = find_tag(conn, from_name)? else {
            return Ok(failure("not-found"));
        };
        let Some((to_id, to_canonical)) = find_tag(conn, to_name)? else {
            return Ok(failure("not-found"));
        };
        if from_id == to_id {
            return success(conn);
        }
        conn.execute(
            "INSERT OR IGNORE INTO series_tags(series_path, tag_id, source)
             SELECT series_path, ?1, source FROM series_tags WHERE tag_id = ?2",
            params![to_id, from_id],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO comic_tags(volume_path, tag_id)
             SELECT volume_path, ?1 FROM comic_tags WHERE tag_id = ?2",
            params![to_id, from_id],
        )?;
        conn.execute(
            "DELETE FROM series_tags WHERE tag_id = ?1",
            params![from_id],
        )?;
        conn.execute(
            "DELETE FROM comic_tags WHERE tag_id = ?1",
            params![from_id],
        )?;
        conn.execute(
            "INSERT OR IGNORE INTO tag_meta(name, color, updated_at)
             SELECT ?1, color, updated_at FROM tag_meta WHERE name = ?2",
            params![to_canonical, from_canonical],
        )?;
        conn.execute(
            "DELETE FROM tag_meta WHERE name = ?1",
            params![from_canonical],
        )?;
        conn.execute("DELETE FROM tags WHERE id = ?1", params![from_id])?;
        success(conn)
    })
}

pub fn delete_tag(
    conn: &mut Connection,
    name: &str,
) -> Result<TagMutationResult, LibraryError> {
    with_immediate_tx(conn, |conn| {
        let Some((tag_id, canonical)) = find_tag(conn, name)? else {
            return Ok(failure("not-found"));
        };
        conn.execute("DELETE FROM series_tags WHERE tag_id = ?1", params![tag_id])?;
        conn.execute("DELETE FROM comic_tags WHERE tag_id = ?1", params![tag_id])?;
        conn.execute("DELETE FROM tag_meta WHERE name = ?1", params![canonical])?;
        conn.execute("DELETE FROM tags WHERE id = ?1", params![tag_id])?;
        success(conn)
    })
}
