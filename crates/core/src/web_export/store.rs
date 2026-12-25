//! Saved website exports. The sign-in is not here: it stays in the folder of
//! the window, on this computer.

use super::{check, id_ok, Reading, Stop, WebsiteExport, Why, MAX_NAME};
use crate::db::SqliteDb;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

pub(crate) const TABLE: &str = "CREATE TABLE IF NOT EXISTS website_exports (
   id TEXT PRIMARY KEY,
   name TEXT NOT NULL,
   definition TEXT NOT NULL,
   last TEXT,
   updated_at TEXT NOT NULL
 );";

const MAX_EXPORTS: usize = 100;

/// Set when a backup came back. The sign-ins on this computer can then belong
/// to another account than the exports in it, which have the same ids.
pub(crate) const OLD_SIGN_INS: &str = "websites.oldSignIns";

/// How the last time went. Never what was read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LastRead {
    pub at: String,
    pub rows: usize,
    pub pages: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stopped: Option<Stop>,
}

impl LastRead {
    /// Of an attempt that ends now.
    pub fn of(result: &Result<Reading, Stop>) -> Self {
        let read = result.as_ref().ok();
        Self {
            at: chrono::Utc::now().to_rfc3339(),
            rows: read.map_or(0, |reading| reading.rows.len()),
            pages: read.map_or(0, |reading| reading.pages),
            stopped: result.as_ref().err().cloned(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedExport {
    #[serde(flatten)]
    pub export: WebsiteExport,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<LastRead>,
}

/// What a list of the exports shows, also in a paired browser.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportInfo {
    pub id: String,
    pub name: String,
    pub site: String,
    /// The names in the result.
    pub columns: Vec<String>,
    pub steps: Vec<String>,
    pub max_pages: u32,
    pub max_rows: u32,
    pub updated_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last: Option<LastRead>,
}

impl SavedExport {
    pub fn info(&self) -> ExportInfo {
        let export = &self.export;
        ExportInfo {
            id: export.id.clone(),
            name: export.name.clone(),
            site: super::site_name(&export.start),
            columns: super::follow::columns_of(export),
            steps: export.steps.iter().map(super::showing::told).collect(),
            max_pages: export.max_pages,
            max_rows: export.max_rows,
            updated_at: self.updated_at.clone(),
            last: self.last.clone(),
        }
    }
}

type Stored<T> = Result<T, String>;

fn text(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn saved(row: &rusqlite::Row<'_>) -> rusqlite::Result<Option<SavedExport>> {
    let (id, name): (String, String) = (row.get(0)?, row.get(1)?);
    let definition: String = row.get(2)?;
    let last: Option<String> = row.get(3)?;
    Ok(serde_json::from_str::<WebsiteExport>(&definition)
        .ok()
        .map(|export| SavedExport {
            export: WebsiteExport { id, name, ..export },
            updated_at: row.get(4).unwrap_or_default(),
            last: last.and_then(|last| serde_json::from_str(&last).ok()),
        }))
}

const ALL: &str = "SELECT id, name, definition, last, updated_at FROM website_exports";

impl SqliteDb {
    pub fn website_exports(&self) -> Stored<Vec<SavedExport>> {
        let conn = self.connection().map_err(text)?;
        let sql = format!("{ALL} ORDER BY lower(name), id");
        let mut statement = conn.prepare(&sql).map_err(text)?;
        let rows = statement.query_map([], saved).map_err(text)?;
        let all: rusqlite::Result<Vec<_>> = rows.collect();
        Ok(all.map_err(text)?.into_iter().flatten().collect())
    }

    pub fn website_export(&self, id: &str) -> Stored<Option<SavedExport>> {
        let conn = self.connection().map_err(text)?;
        let sql = format!("{ALL} WHERE id = ?1");
        let row = conn.query_row(&sql, [id], saved).optional();
        Ok(row.map_err(text)?.flatten())
    }

    /// Save a new export, or what was shown again for an earlier one.
    pub fn save_website_export(&self, export: &WebsiteExport) -> Stored<SavedExport> {
        check(export)?;
        let all = self.website_exports()?;
        let mut others = all.iter().filter(|other| other.export.id != export.id);
        if others.any(|other| same(&other.export.name, &export.name)) {
            return Err(taken(&export.name));
        }
        let known = all.iter().any(|other| other.export.id == export.id);
        if !known && all.len() >= MAX_EXPORTS {
            return Err(format!("Up to {MAX_EXPORTS} website exports can be saved."));
        }
        let definition = serde_json::to_string(export).map_err(text)?;
        let now = chrono::Utc::now().to_rfc3339();
        self.connection()
            .map_err(text)?
            .execute(
                "INSERT INTO website_exports (id, name, definition, last, updated_at)
                 VALUES (?1, ?2, ?3, NULL, ?4)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, last = NULL,
                   definition = excluded.definition, updated_at = excluded.updated_at",
                params![export.id, export.name, definition, now],
            )
            .map_err(text)?;
        Ok(SavedExport {
            export: export.clone(),
            updated_at: now,
            last: None,
        })
    }

    pub fn rename_website_export(&self, id: &str, name: &str) -> Stored<()> {
        let name = name.trim();
        if name.is_empty() {
            return Err("Give the export a name.".into());
        }
        if name.chars().count() > MAX_NAME || name.contains(char::is_control) {
            return Err(format!("A name has up to {MAX_NAME} characters."));
        }
        let all = self.website_exports()?;
        if all
            .iter()
            .any(|o| o.export.id != id && same(&o.export.name, name))
        {
            return Err(taken(name));
        }
        let changed = self
            .connection()
            .map_err(text)?
            .execute(
                "UPDATE website_exports SET name = ?2 WHERE id = ?1",
                [id, name],
            )
            .map_err(text)?;
        if changed == 0 {
            return Err(GONE.into());
        }
        Ok(())
    }

    /// Forget an export. The app removes the folder with its sign-in.
    pub fn delete_website_export(&self, id: &str) -> Stored<()> {
        self.connection()
            .map_err(text)?
            .execute("DELETE FROM website_exports WHERE id = ?1", [id])
            .map_err(text)?;
        Ok(())
    }

    /// Whether the sign-ins on this computer are from before a restored backup.
    /// Nothing is read with them.
    pub fn old_website_sign_ins(&self) -> Stored<bool> {
        let old = self.get_setting(OLD_SIGN_INS).map_err(text)?;
        Ok(old.as_deref() == Some("1"))
    }

    pub fn forgot_old_website_sign_ins(&self) -> Stored<()> {
        self.set_setting(OLD_SIGN_INS, "0").map_err(text)
    }

    pub fn remember_website_read(&self, id: &str, last: &LastRead) -> Stored<()> {
        let last = serde_json::to_string(last).map_err(text)?;
        self.connection()
            .map_err(text)?
            .execute(
                "UPDATE website_exports SET last = ?2 WHERE id = ?1",
                [id, &last],
            )
            .map_err(text)?;
        Ok(())
    }

    /// The export of a step, ready to be repeated.
    pub(crate) fn website_export_for(&self, id: &str, name: &str) -> Result<WebsiteExport, Stop> {
        let failed = |message: String| Stop::new(Why::Failed, message);
        let found = if id_ok(id) {
            self.website_export(id).map_err(failed)?
        } else {
            None
        };
        found
            .map(|saved| saved.export)
            .ok_or_else(|| failed(not_here(name)))
    }
}

const GONE: &str = "This website export is not saved any more.";

pub(crate) fn not_here(name: &str) -> String {
    let name = name.trim();
    let which = if name.is_empty() {
        String::new()
    } else {
        format!(" “{name}”")
    };
    format!("The website export{which} is not saved on this computer. Show it here, or choose another one in the step.")
}

fn same(a: &str, b: &str) -> bool {
    a.trim().to_lowercase() == b.trim().to_lowercase()
}

fn taken(name: &str) -> String {
    format!(
        "There is already an export called “{}”. Choose another name.",
        name.trim()
    )
}
