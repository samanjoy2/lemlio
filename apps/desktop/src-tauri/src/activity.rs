//! How much was written and when, by the user and by the assistant. Read from
//! the snapshots Lemlio already keeps of each project; nothing is recorded or
//! sent for this.
use git2::{DiffLineType, DiffOptions, Oid, Repository, Sort};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Mutex;

/// Some time zones are half or a quarter of an hour off, so whole hours would put
/// work done around midnight on the wrong day.
const QUARTER: i64 = 900;
/// One snapshot counts for this much at most, so that adding a finished document
/// does not hide every other day.
const MOST_LINES: u32 = 1500;
/// What people write. Styles, classes and data usually arrive ready-made.
const WRITING: [&str; 4] = ["*.tex", "*.bib", "*.md", "*.txt"];

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ActivityHour {
    project: String,
    /// Start of the quarter of an hour, in seconds since 1970.
    hour: i64,
    mine_added: u32,
    mine_removed: u32,
    ai_added: u32,
    ai_removed: u32,
}

#[derive(Clone, Copy, Default)]
struct Lines {
    added: u32,
    removed: u32,
}

/// Snapshots never change, so each is only compared once while Lemlio is open.
static COUNTED: Mutex<Option<HashMap<PathBuf, HashMap<Oid, Lines>>>> = Mutex::new(None);

fn lines_changed(repo: &Repository, commit: &git2::Commit) -> Result<Lines, git2::Error> {
    let parent = commit.parent(0)?.tree()?;
    let mut options = DiffOptions::new();
    options.context_lines(0).ignore_whitespace_eol(true);
    for pattern in WRITING {
        options.pathspec(pattern);
    }
    let diff = repo.diff_tree_to_tree(Some(&parent), Some(&commit.tree()?), Some(&mut options))?;
    let mut lines = Lines::default();
    diff.foreach(
        &mut |_, _| true,
        None,
        None,
        Some(&mut |_, _, line| {
            match line.origin_value() {
                DiffLineType::Addition => lines.added += 1,
                DiffLineType::Deletion => lines.removed += 1,
                _ => {}
            }
            true
        }),
    )?;
    lines.added = lines.added.min(MOST_LINES);
    lines.removed = lines.removed.min(MOST_LINES);
    Ok(lines)
}

fn read_project(
    project: &str,
    since: i64,
    known: &mut HashMap<Oid, Lines>,
) -> Result<Vec<ActivityHour>, git2::Error> {
    let repo = Repository::open(Path::new(project).join(".prismpro").join("history.git"))?;
    let mut walk = repo.revwalk()?;
    walk.push_head()?;
    walk.set_sorting(Sort::TOPOLOGICAL)?;
    let mut hours: BTreeMap<i64, ActivityHour> = BTreeMap::new();
    for oid in walk {
        let commit = repo.find_commit(oid?)?;
        let time = commit.time().seconds();
        if time < since {
            break;
        }
        let message = commit.message().unwrap_or("");
        // Opening a project or going back to an old version is not writing.
        if commit.parent_count() == 0 || message.starts_with("[restore]") {
            continue;
        }
        let lines = match known.get(&commit.id()) {
            Some(lines) => *lines,
            None => {
                let lines = lines_changed(&repo, &commit)?;
                known.insert(commit.id(), lines);
                lines
            }
        };
        if lines.added + lines.removed == 0 {
            continue;
        }
        let start = time.div_euclid(QUARTER) * QUARTER;
        let hour = hours.entry(start).or_insert_with(|| ActivityHour {
            project: project.to_string(),
            hour: start,
            ..Default::default()
        });
        // The user's own edits are saved as "Before" just ahead of each run.
        if message.starts_with("[codex] After") {
            hour.ai_added += lines.added;
            hour.ai_removed += lines.removed;
        } else {
            hour.mine_added += lines.added;
            hour.mine_removed += lines.removed;
        }
    }
    Ok(hours.into_values().collect())
}

fn read_known(project: &str, since: i64) -> Vec<ActivityHour> {
    let key = PathBuf::from(project);
    // Taken out while in use, so a long first read blocks nobody else.
    let mut known = COUNTED
        .lock()
        .ok()
        .and_then(|mut all| all.get_or_insert_with(HashMap::new).remove(&key))
        .unwrap_or_default();
    // A project without history yet simply has no activity.
    let hours = read_project(project, since, &mut known).unwrap_or_default();
    if let Ok(mut all) = COUNTED.lock() {
        all.get_or_insert_with(HashMap::new).insert(key, known);
    }
    hours
}

/// A few projects at a time: quick, and the computer stays usable.
fn read_all(projects: &[String], since: i64) -> Vec<ActivityHour> {
    let next = AtomicUsize::new(0);
    let threads = std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).clamp(1, 4));
    std::thread::scope(|scope| {
        let readers: Vec<_> = (0..threads.min(projects.len()))
            .map(|_| {
                scope.spawn(|| {
                    let mut hours = Vec::new();
                    while let Some(project) = projects.get(next.fetch_add(1, Ordering::Relaxed)) {
                        hours.extend(read_known(project, since));
                    }
                    hours
                })
            })
            .collect();
        readers
            .into_iter()
            .flat_map(|reader| reader.join().unwrap_or_default())
            .collect()
    })
}

#[tauri::command]
pub async fn project_activity(
    project_paths: Vec<String>,
    since: i64,
) -> Result<Vec<ActivityHour>, String> {
    tokio::task::spawn_blocking(move || read_all(&project_paths, since))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_the_users_lines_from_the_assistants() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().to_string_lossy().to_string();
        let write = |name: &str, text: &str| std::fs::write(dir.path().join(name), text).unwrap();
        let save = |message: &str| {
            crate::history::history_snapshot(root.clone(), message.into()).unwrap();
        };
        write("main.tex", "one\ntwo\n");
        crate::history::history_init(root.clone()).unwrap();
        write("main.tex", "one\ntwo\nthree\n");
        save("[manual] Save");
        write("main.tex", "one\ntwo\nthree\nfour\n");
        save("[codex] Before Codex edit");
        write("main.tex", "one\nthree\nfour\nfive\nsix\n");
        write("ready-made.sty", "a\nb\nc\n");
        save("[codex] After Codex edit");
        write("main.tex", "one\n");
        save("[restore] Restored to abc");

        let sum = |known: &mut HashMap<Oid, Lines>| {
            read_project(&root, 0, known)
                .unwrap()
                .iter()
                .fold((0, 0, 0, 0), |t, h| {
                    (
                        t.0 + h.mine_added,
                        t.1 + h.mine_removed,
                        t.2 + h.ai_added,
                        t.3 + h.ai_removed,
                    )
                })
        };
        let mut known = HashMap::new();
        assert_eq!(sum(&mut known), (2, 0, 2, 1));
        assert_eq!(known.len(), 3);
        assert_eq!(sum(&mut known), (2, 0, 2, 1));
        assert!(read_project(&root, i64::MAX, &mut known)
            .unwrap()
            .is_empty());
        assert!(read_project("C:/no/such/project", 0, &mut known).is_err());
        let all = [root.clone(), "C:/no/such/project".to_string()];
        assert_eq!(
            read_all(&all, 0),
            read_project(&root, 0, &mut known).unwrap()
        );
    }
}
