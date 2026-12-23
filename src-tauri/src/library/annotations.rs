//! EPUB 文字批注/高亮：按卷保存 CFI 范围、摘录、笔记与颜色。

use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};

use super::error::LibraryError;
use crate::clock::now_iso;

const MAX_CFI_LENGTH: usize = 4096;
const MAX_EXCERPT_LENGTH: usize = 1200;
const MAX_NOTE_LENGTH: usize = 4000;
const MAX_COLOR_LENGTH: usize = 32;
const DEFAULT_COLOR: &str = "#E9C46A";

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubAnnotation {
    pub id: i64,
    pub volume_path: String,
    pub cfi: String,
    pub excerpt: String,
    pub note: Option<String>,
    pub color: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EpubAnnotationInput {
    pub cfi: String,
    #[serde(default)]
    pub excerpt: String,
    #[serde(default)]
    pub note: Option<String>,
    #[serde(default)]
    pub color: Option<String>,
}

fn invalid(code: &str) -> LibraryError {
    LibraryError::InvalidInput(code.to_string())
}

fn truncate_chars(value: &str, max: usize) -> String {
    value.chars().take(max).collect()
}

fn normalize_color(raw: Option<&str>) -> Result<String, LibraryError> {
    let Some(raw) = raw else {
        return Ok(DEFAULT_COLOR.to_string());
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(DEFAULT_COLOR.to_string());
    }
    if trimmed.chars().count() > MAX_COLOR_LENGTH
        || !trimmed
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '#' || ch == '-' || ch == '_')
    {
        return Err(invalid("invalid-color"));
    }
    Ok(trimmed.to_string())
}

fn normalize_note(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(truncate_chars(trimmed, MAX_NOTE_LENGTH))
}

fn normalize_input(
    input: &EpubAnnotationInput,
) -> Result<(String, String, Option<String>, String), LibraryError> {
    let cfi = input.cfi.trim();
    if cfi.is_empty() || cfi.chars().count() > MAX_CFI_LENGTH {
        return Err(invalid("invalid-cfi"));
    }
    let excerpt = truncate_chars(input.excerpt.trim(), MAX_EXCERPT_LENGTH);
    if excerpt.is_empty() {
        return Err(invalid("empty-excerpt"));
    }
    let note = normalize_note(input.note.as_deref());
    let color = normalize_color(input.color.as_deref())?;
    Ok((cfi.to_string(), excerpt, note, color))
}

fn row_to_annotation(row: &rusqlite::Row<'_>) -> rusqlite::Result<EpubAnnotation> {
    Ok(EpubAnnotation {
        id: row.get(0)?,
        volume_path: row.get(1)?,
        cfi: row.get(2)?,
        excerpt: row.get(3)?,
        note: row.get(4)?,
        color: row.get(5)?,
        created_at: row.get(6)?,
        updated_at: row.get(7)?,
    })
}

pub fn get_annotations(
    conn: &Connection,
    volume_path: &str,
) -> Result<Vec<EpubAnnotation>, LibraryError> {
    let mut statement = conn.prepare(
        "SELECT id, volume_path, cfi, excerpt, note, color, created_at, updated_at
         FROM epub_annotations
         WHERE volume_path = ?1
         ORDER BY created_at ASC, id ASC",
    )?;
    let rows = statement.query_map(params![volume_path], row_to_annotation)?;
    Ok(rows.collect::<Result<Vec<_>, _>>()?)
}

pub fn save_annotation(
    conn: &Connection,
    volume_path: &str,
    input: &EpubAnnotationInput,
) -> Result<EpubAnnotation, LibraryError> {
    let exists: Option<i64> = conn
        .query_row(
            "SELECT 1 FROM comics WHERE folder_path = ?1",
            params![volume_path],
            |row| row.get(0),
        )
        .optional()?;
    if exists.is_none() {
        return Err(invalid("unknown-volume"));
    }
    let (cfi, excerpt, note, color) = normalize_input(input)?;
    let now = now_iso();
    conn.execute(
        "INSERT INTO epub_annotations(volume_path, cfi, excerpt, note, color, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(volume_path, cfi) DO UPDATE SET
           excerpt = excluded.excerpt,
           note = excluded.note,
           color = excluded.color,
           updated_at = excluded.updated_at",
        params![volume_path, cfi, excerpt, note, color, now],
    )?;
    let annotation = conn.query_row(
        "SELECT id, volume_path, cfi, excerpt, note, color, created_at, updated_at
         FROM epub_annotations
         WHERE volume_path = ?1 AND cfi = ?2",
        params![volume_path, cfi],
        row_to_annotation,
    )?;
    Ok(annotation)
}

pub fn delete_annotation(conn: &Connection, id: i64) -> Result<bool, LibraryError> {
    let removed = conn.execute("DELETE FROM epub_annotations WHERE id = ?1", params![id])?;
    Ok(removed > 0)
}
