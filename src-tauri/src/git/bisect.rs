use super::{private_git_dir, resolve_git_commit, run_git, run_git_merged_output, spawn_git};
use serde::Serialize;
use std::path::PathBuf;

// ── Git Bisect ────────────────────────────────────────────────────────────────

#[derive(Serialize)]
pub struct BisectStatus {
    pub active: bool,
    pub done: bool,
    pub current_hash: Option<String>,
    pub current_subject: Option<String>,
    pub steps_remaining: Option<i32>,
    pub log: String,
    pub result_hash: Option<String>,
    pub result_subject: Option<String>,
    pub marked_bad: Vec<String>,
    pub marked_good: Vec<String>,
}

fn bisect_parse_log_marks(log: &str) -> (Vec<String>, Vec<String>) {
    let mut bad: Vec<String> = Vec::new();
    let mut good: Vec<String> = Vec::new();
    for line in log.lines() {
        let line = line.trim();
        // Lines like: # bad: [abc1234] subject  or  # good: [abc1234] subject
        if let Some(rest) = line.strip_prefix("# bad: [") {
            if let Some(end) = rest.find(']') {
                let hash = rest[..end].to_string();
                if !bad.contains(&hash) {
                    bad.push(hash);
                }
            }
        } else if let Some(rest) = line.strip_prefix("# good: [") {
            if let Some(end) = rest.find(']') {
                let hash = rest[..end].to_string();
                if !good.contains(&hash) {
                    good.push(hash);
                }
            }
        }
    }
    (bad, good)
}

/// Older Git logs `# first bad commit: [<oid>] ...`; newer releases (e.g. 2.55) quote the
/// term (`# first 'bad' commit: [<oid>] ...`).
fn bisect_parse_result_line(line: &str) -> Option<String> {
    let rest = line.trim().strip_prefix("# first ")?;
    let (term, rest) = rest.split_once(" commit: [")?;
    if term != "bad" && term != "'bad'" {
        return None;
    }
    let (hash, _) = rest.split_once(']')?;
    Some(hash.to_string())
}

fn bisect_build_status(repo: &PathBuf) -> Result<BisectStatus, String> {
    let bisect_log_path = private_git_dir(repo)?.join("BISECT_LOG");
    if !bisect_log_path.exists() {
        return Ok(BisectStatus {
            active: false,
            done: false,
            current_hash: None,
            current_subject: None,
            steps_remaining: None,
            log: String::new(),
            result_hash: None,
            result_subject: None,
            marked_bad: vec![],
            marked_good: vec![],
        });
    }

    let log = std::fs::read_to_string(&bisect_log_path)
        .map_err(|e| format!("failed to read bisect state: {e}"))?;

    let (marked_bad, marked_good) = bisect_parse_log_marks(&log);
    // The result belongs to the worktree's persistent bisect log. Parsing only
    // command output loses the completed state on every refresh or app restart.
    let result_hash = log.lines().rev().find_map(bisect_parse_result_line);
    let done = result_hash.is_some();
    let labelled = |rev: &str| {
        let out = run_git(repo, &["log", "-1", "--no-show-signature", "--format=%H%x00%s", rev, "--"]).ok()?;
        let (hash, subject) = out.split_once('\0')?;
        Some((hash.to_string(), subject.trim().to_string()))
    };
    let (current, result, steps_remaining) = std::thread::scope(|scope| {
        let current = scope.spawn(|| labelled("HEAD"));
        let result = result_hash.as_deref().map(|hash| scope.spawn(move || labelled(hash)));
        let steps_remaining = if done || marked_good.is_empty() {
            None
        } else {
            marked_bad.last().and_then(|bad| {
                let mut args = vec!["rev-list", "--bisect-vars", bad.as_str(), "--not"];
                args.extend(marked_good.iter().map(String::as_str));
                run_git(repo, &args).ok().and_then(|vars| {
                    vars.lines()
                        .find_map(|line| line.strip_prefix("bisect_steps=")?.parse().ok())
                })
            })
        };
        (
            current.join().ok().flatten(),
            result.and_then(|result| result.join().ok().flatten()),
            steps_remaining,
        )
    });
    let (current_hash, current_subject) = current.unzip();
    let result_subject = result.map(|(_, subject)| subject);

    Ok(BisectStatus {
        active: true,
        done,
        current_hash,
        current_subject,
        steps_remaining,
        log,
        result_hash,
        result_subject,
        marked_bad,
        marked_good,
    })
}

fn bisect_resolve_commit(repo: &PathBuf, value: &str) -> Result<String, String> {
    resolve_git_commit(repo, value)
}

#[tauri::command]
pub async fn git_bisect_status(path: String) -> Result<BisectStatus, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        bisect_build_status(&repo)
    })
    .await
}

#[tauri::command]
pub async fn git_bisect_start(
    path: String,
    bad: String,
    good: String,
) -> Result<BisectStatus, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        if bisect_build_status(&repo)?.active {
            return Err("__BISECT_ALREADY_IN_PROGRESS__".into());
        }
        // Validate and pin both endpoints before Git changes branches or writes
        // BISECT_START, so an invalid revision cannot leave a partial session.
        let bad = bisect_resolve_commit(&repo, &bad)?;
        let good = bisect_resolve_commit(&repo, &good)?;
        if bad == good {
            return Err("The good and bad bisect revisions must be different.".into());
        }
        if let Err(error) = run_git_merged_output(&repo, &["bisect", "start", &bad, &good]) {
            return match run_git_merged_output(&repo, &["bisect", "reset"]) {
                Ok(_) => Err(error),
                Err(reset_error) => Err(format!(
                    "{error}\nFailed to reset the interrupted bisect: {reset_error}"
                )),
            };
        }
        bisect_build_status(&repo)
    })
    .await
}

#[tauri::command]
pub async fn git_bisect_mark(path: String, verdict: String) -> Result<BisectStatus, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let v = verdict.trim();
        if v != "good" && v != "bad" && v != "skip" {
            return Err(format!("Invalid verdict: {v}"));
        }
        run_git_merged_output(&repo, &["bisect", v])?;
        bisect_build_status(&repo)
    })
    .await
}

#[tauri::command]
pub async fn git_bisect_reset(path: String) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        run_git_merged_output(&repo, &["bisect", "reset"])?;
        Ok(())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::bisect_parse_result_line;

    #[test]
    fn result_line_accepts_old_and_quoted_term_formats() {
        assert_eq!(
            bisect_parse_result_line("# first bad commit: [abc123] subject").as_deref(),
            Some("abc123")
        );
        assert_eq!(
            bisect_parse_result_line("# first 'bad' commit: [abc123] subject").as_deref(),
            Some("abc123")
        );
        assert_eq!(bisect_parse_result_line("# bad: [abc123] subject"), None);
        assert_eq!(
            bisect_parse_result_line("# first 'new' commit: [abc123] subject"),
            None
        );
    }
}
