use super::{digest, preview, safe_text, storage, Result, Selection, State};
use crate::{
    db::SqliteDb,
    schedule::{Schedule, ScheduleKind},
    workflow::Workflow,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Scope {
    pub workflows: bool,
    pub runs: bool,
    pub schedules: bool,
    pub preferences: bool,
}
impl Scope {
    pub const NONE: Self = Self {
        workflows: false,
        runs: false,
        schedules: false,
        preferences: false,
    };
    pub const ALL: Self = Self {
        workflows: true,
        runs: true,
        schedules: true,
        preferences: true,
    };
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Automatic {
    pub scope: Scope,
    pub only: Option<Vec<String>>,
}
impl Automatic {
    pub fn includes(&self, id: &str) -> bool {
        self.only
            .as_ref()
            .is_none_or(|ids| ids.iter().any(|v| v == id))
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Appearance {
    pub revision: u32,
    pub collapsed: bool,
    pub theme: String,
}
impl Appearance {
    pub fn from_local(db: &SqliteDb, revision: u32) -> Result<Self> {
        let theme = db
            .get_setting("ui.theme")
            .map_err(storage)?
            .unwrap_or_default();
        Ok(Self {
            revision,
            collapsed: db
                .get_setting("ui.sidebarCollapsed")
                .map_err(storage)?
                .as_deref()
                == Some("1"),
            theme: match theme.as_str() {
                "light" | "dark" => theme,
                _ => "system".to_owned(),
            },
        })
    }
    pub fn apply(&self, db: &SqliteDb) -> Result<()> {
        if !matches!(self.theme.as_str(), "dark" | "light" | "system") || self.revision == 0 {
            return Err("Invalid workspace appearance.".into());
        }
        db.set_setting("ui.theme", &self.theme).map_err(storage)?;
        db.set_setting(
            "ui.sidebarCollapsed",
            if self.collapsed { "1" } else { "0" },
        )
        .map_err(storage)
    }
}

pub fn schedule_version(device: &str, s: &Schedule, w: &Workflow) -> Result<String> {
    digest(&(device, s, super::execution_digest(w)?))
}
/// The service accepts 24 characters here. A longer zone name keeps its place,
/// the part people recognise: `America/Argentina/Buenos_Aires` is `Buenos_Aires`.
fn zone_label(timezone: &str) -> &str {
    if timezone.len() <= 24 {
        return timezone;
    }
    timezone.rsplit('/').next().unwrap_or(timezone)
}
fn timing(kind: &ScheduleKind) -> String {
    match kind {
        ScheduleKind::OneTime { at } => format!("Once · {}", at.to_rfc3339()),
        ScheduleKind::Interval { every_secs } => format!("Every {every_secs} seconds"),
        ScheduleKind::Daily { hour, minute } => format!("Daily at {hour:02}:{minute:02}"),
        ScheduleKind::Weekly {
            weekday,
            hour,
            minute,
        } => format!("{weekday:?} at {hour:02}:{minute:02}"),
        ScheduleKind::Cron { expr } => match crate::schedule::several_days(expr) {
            Some((days, hour, minute)) => {
                let days: Vec<String> = days.iter().map(ToString::to_string).collect();
                format!("{} at {hour:02}:{minute:02}", days.join(", "))
            }
            None => format!("Cron · {expr}"),
        },
    }
}

impl State {
    pub fn configure(&mut self, db: &SqliteDb, options: Automatic, now: i64) -> Result<()> {
        if self.device_id.is_empty() {
            return Err("Connect this computer first.".into());
        }
        // An explicit save replaces version-specific permissions. Preserve
        // stopped/restored workflows until the person includes them again.
        // A temporarily unshareable override can have no current link.
        self.exceptions.retain(|id| {
            !self.followed.contains_key(id) && !self.links.iter().any(|l| &l.local_id == id)
        });
        self.followed.clear();
        self.pause_checks();
        self.since = now;
        if !options.scope.preferences {
            self.appearance = None;
        }
        // Retry only on an explicit local save. Never bypass an online conflict.
        for link in &mut self.links {
            if link.suspended && !link.conflict && options.includes(&link.local_id) {
                link.suspended = false;
            }
        }
        self.automatic = Some(options);
        self.refresh_automatic(db, now)
    }

    pub fn exclude(&mut self, id: &str) {
        self.followed.remove(id);
        if !self.exceptions.iter().any(|s| s == id) {
            self.exceptions.push(id.into());
        }
    }

    // Refresh only links covered by an affirmative local selection. An online
    // conflict, rejected upload or per-workflow override always wins.
    pub(super) fn refresh_automatic(&mut self, db: &SqliteDb, now: i64) -> Result<()> {
        if self.automatic.is_none() && self.followed.is_empty() {
            return Ok(());
        }
        let options = self.automatic.clone().unwrap_or(Automatic {
            scope: Scope::NONE,
            only: Some(vec![]),
        });
        self.skipped = 0;
        let workflows = db.list_workflows().map_err(storage)?;
        self.exceptions
            .retain(|id| workflows.iter().any(|w| w.id == *id));
        self.followed
            .retain(|id, _| workflows.iter().any(|w| w.id == *id));
        self.links.retain(|l| {
            (self.automatic.is_none() && !self.followed.contains_key(&l.local_id))
                || self.exceptions.contains(&l.local_id)
                || (options.includes(&l.local_id)
                    && (options.scope.runs || options.scope.workflows)
                    && workflows.iter().any(|w| w.id == l.local_id))
        });
        for w in workflows {
            let id = &w.id;
            let scope = match self.followed.get(id) {
                Some(scope) => *scope,
                None if options.includes(id)
                    && !self.exceptions.contains(id)
                    && (options.scope.workflows || options.scope.runs) =>
                {
                    options.scope
                }
                None => continue,
            };
            if let Some(link) = self.links.iter_mut().find(|l| &l.local_id == id) {
                if link.suspended {
                    continue;
                }
                if link.conflict {
                    // Rebuild the comparison side without uploading it. Keep
                    // the remote revision, private bindings and conflict intact.
                    link.grant.can_watch &= scope.runs;
                    link.grant.can_edit &= scope.workflows;
                    link.grant.can_check = false;
                    if link.grant.can_edit {
                        if let Ok(mut p) = preview(db, id) {
                            if p.outline_available && p.fingerprint != link.fingerprint {
                                if p.graph
                                    .aliases(super::step_aliases(&p.node_ids, Some(link)))
                                    .is_err()
                                {
                                    // An unfinished local edit can temporarily repeat a
                                    // step ID. Keep its conflict and sync the other links.
                                    self.skipped += 1;
                                    continue;
                                }
                                if link.grant.can_watch {
                                    link.prior_versions.insert(0, link.fingerprint.clone());
                                    link.prior_versions.truncate(16);
                                }
                                link.graph = p.graph;
                                link.node_ids = p.node_ids;
                                link.fingerprint = p.fingerprint;
                            }
                        }
                    }
                    continue;
                }
            }
            let old = self.links.iter().find(|l| &l.local_id == id);
            if old.is_none() && self.links.len() >= 24 {
                self.skipped += 1;
                continue;
            }
            let Ok(p) = preview(db, id) else {
                self.links.retain(|l| &l.local_id != id);
                self.skipped += 1;
                continue;
            };
            let removed = old.is_some_and(|l| l.outline_removed);
            let edit = !removed && scope.workflows && p.outline_available;
            if !edit && !scope.runs {
                self.links.retain(|l| &l.local_id != id);
                self.skipped += 1;
                continue;
            }
            if old.is_some_and(|l| {
                l.fingerprint == p.fingerprint
                    && l.grant.can_watch == scope.runs
                    && l.grant.can_edit == edit
            }) {
                continue;
            }
            let since = old
                .filter(|l| l.grant.can_watch)
                .map(|l| l.shared_at)
                .unwrap_or(if self.since > 0 { self.since } else { now });
            let mut history = vec![];
            if let Some(link) = old.filter(|l| l.grant.can_watch && scope.runs) {
                history.clone_from(&link.prior_versions);
                if link.fingerprint != p.fingerprint {
                    history.insert(0, link.fingerprint.clone());
                    history.truncate(16);
                }
            }
            self.queue(
                db,
                Selection {
                    workflow_id: id.clone(),
                    fingerprint: p.fingerprint,
                    can_edit: edit,
                    can_watch: scope.runs,
                    can_check: false,
                    keep_both: false,
                },
                now,
            )?;
            if let Some(link) = self.links.last_mut() {
                link.shared_at = since;
                link.prior_versions = history;
                link.outline_removed = removed;
            }
        }
        Ok(())
    }
    pub(super) fn schedule_summaries(
        &self,
        db: &SqliteDb,
        options: &Automatic,
    ) -> Result<(Vec<Value>, usize)> {
        let mut rows = vec![];
        let mut selected = 0;
        for schedule in db.list_schedules().map_err(storage)? {
            let id = &schedule.workflow_id;
            if !options.includes(id) || self.exceptions.contains(id) {
                continue;
            }
            selected += 1;
            if rows.len() >= 64 || !safe_text(&schedule.name, 80) {
                continue;
            }
            let Some(workflow) = db.get_workflow(id).map_err(storage)? else {
                continue;
            };
            let when = timing(&schedule.kind);
            let zone = zone_label(&schedule.timezone);
            if !safe_text(&workflow.name, 80) || !safe_text(&when, 160) || !safe_text(zone, 24) {
                continue;
            }
            let mut row = json!({
                "id":digest(&(&self.device_id,"schedule",&schedule.id))?,
                "version":schedule_version(&self.device_id,&schedule,&workflow.definition)?,
                "workflow":workflow.name,"name":schedule.name,"enabled":schedule.enabled,
                "timing":when,"timezone":zone
            });
            if let Some(last) = schedule.last_run_at {
                row["lastRunAt"] = json!(last.timestamp_millis());
            }
            if let Some(next) = schedule.next_run_at {
                row["nextRunAt"] = json!(next.timestamp_millis());
            }
            rows.push(row);
        }
        let skipped = selected - rows.len();
        Ok((rows, skipped))
    }
}
