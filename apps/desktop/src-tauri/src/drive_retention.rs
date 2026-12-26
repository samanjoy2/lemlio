//! Which old backup revisions may be deleted, and in what order.
//!
//! Heads are found by following parent links, so removing a revision from the
//! middle of a history would expose its parents as false heads (a false conflict).
//! The plan therefore links survivors to their nearest surviving ancestors first,
//! and always deletes parents before children. Stopping at any point is safe.
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// The newest revisions of each project, always kept.
pub const KEEP_RECENT: usize = 10;
/// Older than those, the newest revision of each day is kept for this long.
pub const KEEP_DAYS: i64 = 30;
/// Every Lemlio version reads at most this many parents.
const MAX_PARENTS: usize = 16;

#[derive(Debug, Default, PartialEq)]
pub struct Plan {
    /// Revisions with no surviving ancestor: safe to delete before relinking, which
    /// makes room for the relinked records when the storage is completely full.
    pub oldest: Vec<String>,
    /// Survivors and the complete parent list each needs before `rest` is deleted.
    pub relink: Vec<(String, Vec<String>)>,
    pub rest: Vec<String>,
    pub bytes: u64,
    pub kept: usize,
}
impl Plan {
    pub fn ids(&self) -> impl Iterator<Item = &String> {
        self.oldest.iter().chain(&self.rest)
    }
}

fn text<'a>(file: &'a Value, key: &str) -> &'a str {
    file[key].as_str().unwrap_or_default()
}
fn saved(file: &Value) -> Option<chrono::DateTime<chrono::Utc>> {
    chrono::DateTime::parse_from_rfc3339(text(file, "modifiedTime"))
        .ok()
        .map(|time| time.with_timezone(&chrono::Utc))
}

/// Every project that has backups in the store.
pub fn projects(files: &[Value]) -> BTreeSet<String> {
    files
        .iter()
        .filter_map(|f| f["appProperties"]["lemlioProject"].as_str())
        .map(str::to_string)
        .collect()
}

/// `approved` limits deletion to revisions the user has seen in the preview.
pub fn plan(
    files: &[Value],
    project: &str,
    now: chrono::DateTime<chrono::Utc>,
    approved: Option<&BTreeSet<String>>,
) -> Plan {
    let mut revisions: Vec<&Value> = files
        .iter()
        .filter(|f| {
            f["appProperties"]["lemlioFormat"] == "zip-v2"
                && f["appProperties"]["lemlioProject"] == project
        })
        .collect();
    revisions.sort_by_key(|f| std::cmp::Reverse((saved(f), text(f, "id").to_string())));

    let heads: BTreeSet<&str> = crate::drive_sync::heads(files, project)
        .into_iter()
        .map(|f| text(f, "id"))
        .collect();
    let mut days = BTreeSet::new();
    let mut doomed: BTreeMap<&str, &Value> = BTreeMap::new();
    for (index, file) in revisions.iter().enumerate() {
        let id = text(file, "id");
        // A revision whose date cannot be read is never deleted.
        let Some(time) = saved(file) else { continue };
        let recent = index < KEEP_RECENT;
        let daily = !recent
            && now.signed_duration_since(time).num_days() < KEEP_DAYS
            && days.insert(time.date_naive());
        let allowed = approved.is_none_or(|ids| ids.contains(id));
        if !recent && !daily && !heads.contains(id) && allowed {
            doomed.insert(id, file);
        }
    }

    let known: BTreeSet<&str> = revisions.iter().map(|f| text(f, "id")).collect();
    let parents: BTreeMap<&str, Vec<&str>> = revisions
        .iter()
        .map(|f| {
            let list = (0..MAX_PARENTS)
                .filter_map(|i| f["appProperties"][format!("lemlioParent{i}")].as_str())
                .filter(|id| known.contains(id))
                .collect();
            (text(f, "id"), list)
        })
        .collect();
    // Nearest surviving ancestors, looking only through doomed revisions.
    let surviving = |start: &str| {
        let mut found = BTreeSet::new();
        let mut seen = BTreeSet::new();
        let mut queue = parents.get(start).cloned().unwrap_or_default();
        while let Some(id) = queue.pop() {
            if !doomed.contains_key(id) {
                found.insert(id);
            } else if seen.insert(id) {
                queue.extend(parents[id].iter().copied());
            }
        }
        found
    };

    let mut result = Plan {
        kept: revisions.len() - doomed.len(),
        ..Plan::default()
    };
    if doomed.is_empty() {
        return result;
    }
    for file in &revisions {
        let id = text(file, "id");
        if doomed.contains_key(id) {
            continue;
        }
        // Links to doomed revisions stay until those are really gone.
        let mut links = parents[id].clone();
        let before = links.len();
        for ancestor in surviving(id) {
            if !links.contains(&ancestor) {
                links.push(ancestor);
            }
        }
        if links.len() > before {
            if links.len() > MAX_PARENTS {
                // Too tangled to relink safely: leave this project alone.
                return Plan {
                    kept: revisions.len(),
                    ..Plan::default()
                };
            }
            result.relink.push((
                id.to_string(),
                links.iter().map(|l| l.to_string()).collect(),
            ));
        }
    }

    // Parents before children, starting from the oldest.
    let mut order: Vec<&str> = Vec::new();
    let mut entered = BTreeSet::new();
    for file in revisions.iter().rev() {
        let mut stack = vec![(text(file, "id"), false)];
        while let Some((id, parents_done)) = stack.pop() {
            if parents_done {
                order.push(id);
            } else if doomed.contains_key(id) && entered.insert(id) {
                stack.push((id, true));
                stack.extend(parents[id].iter().map(|p| (*p, false)));
            }
        }
    }
    for id in order {
        result.bytes += text(doomed[id], "size").parse::<u64>().unwrap_or(0);
        if surviving(id).is_empty() {
            result.oldest.push(id.to_string());
        } else {
            result.rest.push(id.to_string());
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn at(hours_ago: i64) -> String {
        (clock() - chrono::Duration::hours(hours_ago)).to_rfc3339()
    }
    fn clock() -> chrono::DateTime<chrono::Utc> {
        "2026-12-25T23:30:00Z".parse().unwrap()
    }
    fn revision(id: &str, hours_ago: i64, parents: &[&str]) -> Value {
        let mut value = json!({"id": id, "mimeType": "application/zip", "size": "100",
            "modifiedTime": at(hours_ago), "trashed": false,
            "appProperties": {"lemlioProject": "p", "lemlioFormat": "zip-v2"}});
        for (i, parent) in parents.iter().enumerate() {
            value["appProperties"][format!("lemlioParent{i}")] = json!(parent);
        }
        value
    }
    /// One edit every `step` hours, newest first: r0 is the head.
    fn chain(count: usize, step: i64) -> Vec<Value> {
        (0..count)
            .map(|i| {
                let parent = format!("r{}", i + 1);
                let parents: &[&str] = if i + 1 < count { &[&parent] } else { &[] };
                revision(&format!("r{i}"), i as i64 * step, parents)
            })
            .collect()
    }
    fn head_ids(files: &[Value]) -> Vec<String> {
        let mut ids: Vec<_> = crate::drive_sync::heads(files, "p")
            .iter()
            .map(|f| text(f, "id").to_string())
            .collect();
        ids.sort();
        ids
    }
    /// Carry the plan out one step at a time; the heads must never change.
    fn carry_out(files: &mut Vec<Value>, plan: &Plan) {
        let before = head_ids(files);
        let remove = |files: &mut Vec<Value>, id: &str| {
            files.retain(|f| f["id"] != id);
            assert_eq!(head_ids(files), before, "after deleting {id}");
        };
        for id in &plan.oldest {
            remove(files, id);
        }
        for (id, links) in &plan.relink {
            assert!(links.len() <= MAX_PARENTS);
            let file = files.iter_mut().find(|f| f["id"] == *id).unwrap();
            for (i, link) in links.iter().enumerate() {
                file["appProperties"][format!("lemlioParent{i}")] = json!(link);
            }
            assert_eq!(head_ids(files), before, "after relinking {id}");
        }
        for id in &plan.rest {
            remove(files, id);
        }
    }

    #[test]
    fn keeps_recent_and_daily_revisions_without_ever_changing_the_head() {
        let mut files = chain(400, 3);
        let plan = plan(&files, "p", clock(), None);
        assert!(!plan.oldest.is_empty() && !plan.rest.is_empty());
        assert_eq!(plan.bytes, plan.ids().count() as u64 * 100);
        carry_out(&mut files, &plan);
        assert_eq!(files.len(), plan.kept);
        for i in 0..KEEP_RECENT {
            assert!(files.iter().any(|f| f["id"] == format!("r{i}")));
        }
        // Ten recent ones span two days; each older day inside the window keeps one.
        let days: BTreeSet<_> = files
            .iter()
            .map(|f| saved(f).unwrap().date_naive())
            .collect();
        assert!((29..=31).contains(&days.len()), "{}", days.len());
        assert!(files.len() <= KEEP_RECENT + 30);
        let again = super::plan(&files, "p", clock(), None);
        assert_eq!(again.ids().count(), 0, "a second run has nothing to do");
    }

    #[test]
    fn repeated_cleanups_as_time_passes_stay_consistent() {
        let mut files = chain(60, 5);
        for day in 0..45 {
            let now = clock() + chrono::Duration::days(day);
            let head = head_ids(&files).remove(0);
            let mut next = revision(&format!("n{day:02}"), 0, &[&head]);
            next["modifiedTime"] = json!(now.to_rfc3339());
            files.insert(0, next);
            let plan = plan(&files, "p", now, None);
            carry_out(&mut files, &plan);
            assert!(files.len() <= KEEP_RECENT + 30);
        }
    }

    #[test]
    fn unresolved_versions_from_two_computers_are_both_kept() {
        let mut files = chain(40, 1);
        // Another PC branched off long ago and nobody resolved it.
        files.push(revision("branch", 24 * 90, &["r39"]));
        let plan = plan(&files, "p", clock(), None);
        assert!(!plan.ids().any(|id| id == "branch"));
        carry_out(&mut files, &plan);
        assert_eq!(head_ids(&files), ["branch", "r0"]);
    }

    #[test]
    fn merged_histories_and_missing_parents_are_handled() {
        let mut files = chain(30, 1);
        files.push(revision("left", 24 * 3, &["base"]));
        files.push(revision("right", 24 * 4, &["base"]));
        files.push(revision("base", 24 * 5, &["deleted-long-ago"]));
        files[29]["appProperties"]["lemlioParent0"] = json!("left");
        files[29]["appProperties"]["lemlioParent1"] = json!("right");
        let plan = plan(&files, "p", clock(), None);
        carry_out(&mut files, &plan);
        assert_eq!(head_ids(&files), ["r0"]);
        for daily in ["left", "right", "base"] {
            assert!(files.iter().any(|f| f["id"] == daily));
        }
    }

    #[test]
    fn small_histories_other_projects_and_unapproved_revisions_are_untouched() {
        assert_eq!(plan(&chain(10, 2000), "p", clock(), None).ids().count(), 0);
        let mut files = chain(30, 2000);
        assert_eq!(plan(&files, "other", clock(), None), Plan::default());
        let approved: BTreeSet<String> = ["r15".to_string(), "r2".to_string()].into();
        let plan = plan(&files, "p", clock(), Some(&approved));
        assert_eq!(plan.ids().collect::<Vec<_>>(), ["r15"]);
        carry_out(&mut files, &plan);
        assert_eq!(files.len(), 29);
        files[20]["modifiedTime"] = json!("unreadable");
        assert!(!super::plan(&files, "p", clock(), None)
            .ids()
            .any(|id| *id == text(&files[20], "id")));
    }
}
