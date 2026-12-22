use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::cmd::git_command;
use crate::coded;
use crate::error::{coded, required, ErrorCode, Label, Param};
use crate::git::{active_operation, is_full_hash, private_git_dir, repo_mutation_mutex, resolve_git_commit};

const ANALYSIS_DEPTH: u32 = 250;
const DEFAULT_LIMIT: u32 = 50;
const MAX_LIMIT: u32 = 1000;

#[derive(Serialize, Debug, Clone)]
pub struct ReflogEntry {
    pub selector: String,
    pub hash: String,
    pub short_hash: String,
    pub action: String,
    pub subject: String,
    pub message: String,
    pub date: String,
}

#[derive(Serialize, Debug)]
pub struct UndoResult {
    pub undone_action: String,
    pub from_hash: String,
    pub to_hash: String,
    pub head_name: Option<String>,
}

#[derive(Serialize, Debug)]
pub struct UndoPreview {
    pub action: String,
    pub supported: bool,
    pub target_hash: String,
    pub target_short_hash: String,
    pub target_subject: String,
    pub description_key: String,
    pub snapshot: String,
    pub current_hash: String,
    pub current_short_hash: String,
    pub head_name: Option<String>,
    pub mode: String,
}

#[derive(Serialize, Debug)]
pub struct RestoredBranch {
    pub name: String,
    pub hash: String,
    pub short_hash: String,
}

#[derive(PartialEq, Debug, Clone, Copy)]
enum UndoMode {
    Keep,
    Soft,
    None,
}

struct Analysis {
    action: String,
    mode: UndoMode,
    target_hash: String,
    target_short_hash: String,
    description_key: String,
    reflog_snapshot: String,
    logged_head: ReflogEntry,
}

async fn spawn_git<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> T {
    tokio::task::spawn_blocking(f)
        .await
        .expect("git blocking task panicked")
}

fn noop_env() -> Vec<(String, String)> {
    vec![
        ("GIT_EDITOR".to_string(), ":".to_string()),
        ("GIT_SEQUENCE_EDITOR".to_string(), ":".to_string()),
    ]
}

fn run_git_env(repo: &Path, args: &[&str], env: &[(String, String)]) -> (bool, String) {
    let mut cmd = git_command();
    cmd.arg("-C").arg(repo).args(args);
    for (key, value) in env {
        cmd.env(key, value);
    }
    match cmd.output() {
        Ok(output) => {
            let stdout = String::from_utf8_lossy(&output.stdout)
                .trim_end()
                .to_string();
            let stderr = String::from_utf8_lossy(&output.stderr)
                .trim_end()
                .to_string();
            let merged = match (stdout.is_empty(), stderr.is_empty()) {
                (false, false) => format!("{stdout}\n{stderr}"),
                (false, true) => stdout,
                (true, false) => stderr,
                (true, true) => String::new(),
            };
            (output.status.success(), merged)
        }
        Err(e) => (false, coded!(GitRunFailed, error = e)),
    }
}

fn run_git_raw(repo: &Path, args: &[&str]) -> (bool, String) {
    run_git_env(repo, args, &noop_env())
}

fn blocked_files(message: &str) -> Vec<String> {
    let mut files: Vec<String> = Vec::new();
    for line in message.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('\t') || line.starts_with('\t') {
            let name = trimmed.trim().to_string();
            if !name.is_empty() && !files.contains(&name) {
                files.push(name);
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("error: Entry '") {
            if let Some(end) = rest.find('\'') {
                let name = rest[..end].to_string();
                if !name.is_empty() && !files.contains(&name) {
                    files.push(name);
                }
            }
        }
    }
    files
}

fn map_error(message: String) -> String {
    let trimmed = message.trim().to_string();
    if trimmed.contains("not uptodate")
        || trimmed.contains("would be overwritten")
        || trimmed.contains("Your local changes to the following files")
        || trimmed.contains("Please commit your changes or stash them before you")
    {
        let files = blocked_files(&trimmed);
        return coded(ErrorCode::UndoLocalChanges, &[("files", Param::List(files))]);
    }
    if trimmed.is_empty() {
        return coded!(GitCommandFailed);
    }
    trimmed
}

fn nul_git_output(repo: &Path, args: &[&str]) -> Result<String, String> {
    let output = git_command()
        .arg("-C")
        .arg(repo)
        .args(args)
        .output()
        .map_err(|e| coded!(UndoSafetyCheckFailed, error = e))?;
    if !output.status.success() {
        return Err(map_error(
            String::from_utf8_lossy(&output.stderr).into_owned(),
        ));
    }
    String::from_utf8(output.stdout).map_err(|_| coded!(UndoNonUtf8Paths))
}

fn dirty_tracked_files(repo: &Path) -> Result<Vec<String>, String> {
    let out = nul_git_output(
        repo,
        &["status", "--porcelain=v1", "-z", "--untracked-files=no"],
    )?;
    let mut records = out.split('\0').filter(|record| !record.is_empty());
    let mut files = Vec::new();
    while let Some(record) = records.next() {
        if record.len() < 4 || !record.is_char_boundary(3) || record.as_bytes()[2] != b' ' {
            return Err(coded!(UndoStatusUnreadable));
        }
        let xy = &record[..2];
        if xy != "??" && xy != "!!" {
            files.push(record[3..].to_string());
        }
        // In porcelain -z, a rename/copy has the destination first, then its source.
        if xy.contains('R') || xy.contains('C') {
            if records.next().is_none() {
                return Err(coded!(UndoStatusUnreadable));
            }
        }
    }
    files.sort();
    files.dedup();
    Ok(files)
}

fn hard_reset_collisions(repo: &Path, target: &str) -> Result<Vec<String>, String> {
    let target_files = nul_git_output(repo, &["ls-tree", "-r", "--name-only", "-z", target])?;
    let indexed = nul_git_output(repo, &["ls-files", "-z"])?;
    let tracked: HashSet<&str> = indexed
        .split('\0')
        .filter(|path| !path.is_empty())
        .collect();
    let mut blocked = Vec::new();
    let mut directories: HashSet<&str> = HashSet::new();
    for file in target_files.split('\0').filter(|path| !path.is_empty()) {
        // Git tree paths must remain within the repository when checked on disk.
        let relative = Path::new(file);
        if relative
            .components()
            .any(|part| !matches!(part, std::path::Component::Normal(_)))
        {
            return Err(coded!(UndoPathUnchecked, path = file));
        }
        for name in file.match_indices('/').map(|(end, _)| &file[..end]).chain([file]) {
            if directories.contains(name) {
                continue;
            }
            let metadata = match std::fs::symlink_metadata(repo.join(name)) {
                Ok(metadata) => metadata,
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => break,
                Err(error) => {
                    return Err(coded!(UndoPathUnchecked, path = format!("{name} ({error})")))
                }
            };
            if metadata.is_dir() {
                if name == file {
                    // Only examine a directory which Git would replace with a file.
                    // No exclude rules: ignored content must be protected as well.
                    let directory = format!("{name}/");
                    let others = nul_git_output(
                        repo,
                        &[
                            "--literal-pathspecs",
                            "ls-files",
                            "--others",
                            "--directory",
                            "-z",
                            "--",
                            &directory,
                        ],
                    )?;
                    blocked.extend(
                        others
                            .split('\0')
                            .filter(|path| !path.is_empty())
                            .map(str::to_string),
                    );
                } else {
                    directories.insert(name);
                }
                continue;
            }
            if !tracked.contains(name) {
                blocked.push(name.to_string());
            }
            // A tracked ancestor file/symlink can be replaced; do not follow it.
            break;
        }
    }
    blocked.sort();
    blocked.dedup();
    Ok(blocked)
}

fn ensure_repo(repo: &Path) -> Result<PathBuf, String> {
    private_git_dir(repo).map_err(map_error)
}

fn pending_operation(repo: &Path) -> Result<Option<&'static str>, String> {
    let candidates = [
        ("rebase-merge", "rebase"),
        ("rebase-apply/applying", "am"),
        ("rebase-apply", "rebase"),
        ("MERGE_HEAD", "merge"),
        ("CHERRY_PICK_HEAD", "cherry-pick"),
        ("REVERT_HEAD", "revert"),
    ];
    let active = active_operation(repo, &candidates.map(|(name, _)| name))?;
    Ok(candidates
        .into_iter()
        .find(|(name, _)| Some(*name) == active)
        .map(|(_, label)| label))
}

fn resolve_commit(repo: &Path, rev: &str) -> Option<String> {
    resolve_git_commit(&repo.to_path_buf(), rev).ok()
}

fn short_hash(repo: &Path, rev: &str) -> String {
    let (ok, out) = run_git_raw(repo, &["rev-parse", "--short", rev]);
    if ok && !out.trim().is_empty() {
        out.trim().to_string()
    } else {
        rev.chars().take(7).collect()
    }
}

fn commit_subject(repo: &Path, rev: &str) -> String {
    let (ok, out) = run_git_raw(repo, &["log", "-1", "--format=%s", rev]);
    if ok {
        out.trim().to_string()
    } else {
        String::new()
    }
}

fn head_name(repo: &Path) -> Option<String> {
    let (ok, out) = run_git_raw(repo, &["symbolic-ref", "--short", "--quiet", "HEAD"]);
    if !ok {
        return None;
    }
    let trimmed = out.trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn parse_action(subject: &str) -> String {
    let head = subject.split(':').next().unwrap_or("").trim();
    if head.is_empty() {
        return String::new();
    }
    let first = head.split_whitespace().next().unwrap_or("").to_string();
    if head.ends_with(')') && !first.starts_with('(') {
        if let Some(open) = head.rfind('(') {
            let qualifier = head[open..].trim();
            if qualifier.len() > 2 {
                return format!("{first} {qualifier}");
            }
        }
    }
    first
}

fn parse_message(subject: &str) -> String {
    match subject.splitn(2, ':').nth(1) {
        Some(rest) => rest.trim().to_string(),
        None => subject.trim().to_string(),
    }
}

fn parse_date(selector: &str) -> String {
    let open = selector.find('{');
    let close = selector.rfind('}');
    match (open, close) {
        (Some(o), Some(c)) if c > o + 1 => selector[o + 1..c].to_string(),
        _ => String::new(),
    }
}

fn action_base(action: &str) -> String {
    action
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_lowercase()
}

fn action_qualifier(action: &str) -> String {
    match (action.find('('), action.rfind(')')) {
        (Some(o), Some(c)) if c > o + 1 => action[o + 1..c].to_lowercase(),
        _ => String::new(),
    }
}

fn read_reflog(repo: &Path, limit: u32, skip: u32) -> Result<Vec<ReflogEntry>, String> {
    let count = limit.to_string();
    let offset = format!("--skip={skip}");
    let args = [
        "reflog", "--no-show-signature", "--no-color", "--date=iso-strict",
        "--encoding=UTF-8", "-z", "--format=%H%x00%h%x00%gd%x00%gs", "-n", &count, &offset,
    ];
    let out = match crate::git::run_git(&repo.to_path_buf(), &args) {
        Ok(out) => out,
        Err(error) if error.starts_with("fatal: your current branch '")
            && error.ends_with("' does not have any commits yet") => return Ok(Vec::new()),
        Err(error) => return Err(map_error(error)),
    };
    let mut entries = Vec::new();
    let mut fields = out.split_terminator('\0');
    while let (Some(hash), Some(short), Some(selector), Some(subject)) =
        (fields.next(), fields.next(), fields.next(), fields.next())
    {
        entries.push(ReflogEntry {
            selector: format!("HEAD@{{{}}}", u64::from(skip) + entries.len() as u64),
            hash: hash.to_owned(),
            short_hash: short.to_owned(),
            action: parse_action(subject),
            message: parse_message(subject),
            date: parse_date(selector),
            subject: subject.to_owned(),
        });
    }
    Ok(entries)
}

fn description_key(action: &str, supported: bool) -> String {
    if !supported {
        return "undo.action.unsupported".into();
    }
    let key = match action_base(action).as_str() {
        "merge" => "merge",
        "rebase" => "rebase",
        "reset" => "reset",
        "cherry-pick" => "cherryPick",
        "am" => "am",
        "revert" => "revert",
        "commit" if action_qualifier(action) == "amend" => "amend",
        "commit" => "commit",
        _ => "unsupported",
    };
    format!("undo.action.{key}")
}

fn unsupported(logged_head: ReflogEntry, reflog_snapshot: String) -> Analysis {
    Analysis {
        action: logged_head.action.clone(),
        mode: UndoMode::None,
        target_hash: String::new(),
        target_short_hash: String::new(),
        description_key: description_key(&logged_head.action, false),
        reflog_snapshot,
        logged_head,
    }
}

fn analyze(repo: &Path) -> Result<Analysis, String> {
    let git_dir = ensure_repo(repo)?;
    if let Some(op) = pending_operation(repo)? {
        return Err(coded!(UndoOperationInProgress, operation = op));
    }
    let entries = read_reflog(repo, ANALYSIS_DEPTH, 0)?;
    let Some(head) = entries.first() else {
        return Err(coded!(UndoNothingToUndo));
    };
    // The file length also detects identical operations appended within one second.
    let log_metadata = std::fs::metadata(git_dir.join("logs/HEAD")).ok();
    let reflog_snapshot = serde_json::to_string(&(
        &entries,
        log_metadata.as_ref().map(|metadata| metadata.len()),
        log_metadata
            .and_then(|metadata| metadata.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|duration| duration.as_nanos().to_string()),
    ))
    .map_err(|error| coded!(UndoPreviewFailed, error = error))?;
    let action = head.action.clone();
    let base = action_base(&action);
    let qualifier = action_qualifier(&action);

    let (mode, target_index) = match base.as_str() {
        // `am --abort` already restored the pre-am HEAD; undoing it would bring the aborted commits back.
        "am" if head.subject.split(':').next().unwrap_or("").contains("--abort") => (UndoMode::None, None),
        "merge" | "reset" | "cherry-pick" | "revert" => (UndoMode::Keep, Some(1usize)),
        "am" => {
            // Consecutive imports have adjacent am entries; ORIG_HEAD marks only the latest series.
            let original = resolve_commit(repo, "ORIG_HEAD");
            let count = entries.iter().take_while(|entry| action_base(&entry.action) == "am").count();
            let target = original.and_then(|hash| entries.iter().take(count + 1).enumerate()
                .skip(1).find(|(_, entry)| entry.hash == hash).map(|(index, _)| index));
            (UndoMode::Keep, target)
        }
        "commit" if qualifier == "initial" => (UndoMode::None, None),
        "commit" => (UndoMode::Soft, Some(1usize)),
        "rebase" => {
            if qualifier != "finish" && qualifier != "abort" {
                (UndoMode::None, None)
            } else {
                let start = entries.iter().position(|e| {
                    action_base(&e.action) == "rebase" && action_qualifier(&e.action) == "start"
                });
                match start {
                    Some(k) => (UndoMode::Keep, Some(k + 1)),
                    None => (UndoMode::None, None),
                }
            }
        }
        _ => (UndoMode::None, None),
    };

    let Some(index) = target_index else {
        return Ok(unsupported(head.clone(), reflog_snapshot));
    };
    let Some(target) = entries.get(index) else {
        return Ok(unsupported(head.clone(), reflog_snapshot));
    };
    let Some(hash) = resolve_commit(repo, &target.hash) else {
        return Ok(unsupported(head.clone(), reflog_snapshot));
    };

    Ok(Analysis {
        description_key: description_key(&action, true),
        action,
        mode,
        target_hash: hash,
        target_short_hash: target.short_hash.clone(),
        reflog_snapshot,
        logged_head: head.clone(),
    })
}

fn mode_name(mode: UndoMode) -> &'static str {
    match mode {
        UndoMode::Keep => "keep",
        UndoMode::Soft => "soft",
        UndoMode::None => "none",
    }
}

fn undo_snapshot(
    repo: &PathBuf,
    analysis: &Analysis,
) -> Result<(String, String, Option<String>), String> {
    let (current_hash, name) = std::thread::scope(|scope| {
        let name = scope.spawn(|| head_name(repo));
        (resolve_git_commit(repo, "HEAD"), name.join())
    });
    let current_hash = current_hash?;
    let name = name.map_err(|_| "branch name thread panicked")?;
    let snapshot = serde_json::to_string(&(
        &current_hash,
        &name,
        &analysis.action,
        mode_name(analysis.mode),
        &analysis.target_hash,
        &analysis.reflog_snapshot,
    ))
    .map_err(|error| coded!(UndoPreviewFailed, error = error))?;
    Ok((snapshot, current_hash, name))
}

fn parse_selector(selector: &str) -> Result<String, String> {
    let trimmed = selector.trim();
    let inner = trimmed
        .strip_prefix("HEAD@{")
        .and_then(|s| s.strip_suffix('}'))
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()));
    match inner {
        Some(n) => Ok(format!("HEAD@{{{n}}}")),
        None => Err(coded!(UndoInvalidSelector, selector = trimmed)),
    }
}

#[tauri::command]
pub async fn reflog_list(path: String, limit: u32, skip: u32) -> Result<Vec<ReflogEntry>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let count = if limit == 0 {
            DEFAULT_LIMIT
        } else {
            limit.min(MAX_LIMIT)
        };
        read_reflog(&repo, count, skip)
    })
    .await
}

#[tauri::command]
pub async fn undo_preview(path: String) -> Result<UndoPreview, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let mutex = repo_mutation_mutex(&repo)?;
        let _guard = mutex
            .lock()
            .map_err(|_| coded!(UndoLockPoisoned))?;
        let analysis = analyze(&repo)?;
        let supported = analysis.mode != UndoMode::None;
        let (current, target_subject) = std::thread::scope(|scope| {
            let subject = supported.then(|| scope.spawn(|| commit_subject(&repo, &analysis.target_hash)));
            (undo_snapshot(&repo, &analysis), subject.map(|subject| subject.join()))
        });
        let (snapshot, current_hash, name) = current?;
        let target_subject = target_subject
            .transpose()
            .map_err(|_| "commit subject thread panicked")?
            .unwrap_or_default();
        Ok(UndoPreview {
            action: analysis.action,
            supported,
            target_hash: analysis.target_hash,
            target_short_hash: analysis.target_short_hash,
            target_subject,
            description_key: analysis.description_key,
            snapshot,
            current_short_hash: if analysis.logged_head.hash == current_hash {
                analysis.logged_head.short_hash
            } else {
                short_hash(&repo, &current_hash)
            },
            current_hash,
            head_name: name,
            mode: mode_name(analysis.mode).into(),
        })
    })
    .await
}

#[tauri::command]
pub async fn undo_last_operation(
    path: String,
    expected_snapshot: Option<String>,
) -> Result<UndoResult, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let mutex = repo_mutation_mutex(&repo)?;
        let _guard = mutex
            .lock()
            .map_err(|_| coded!(UndoLockPoisoned))?;
        let analysis = analyze(&repo)?;
        let (snapshot, from_hash, name) = undo_snapshot(&repo, &analysis)?;
        if expected_snapshot
            .as_deref()
            .is_some_and(|expected| expected != snapshot)
        {
            return Err(coded!(UndoChanged));
        }
        let flag = match analysis.mode {
            UndoMode::Keep => "--keep",
            UndoMode::Soft => "--soft",
            UndoMode::None => {
                return Err(coded!(UndoUnsupported, action = analysis.action));
            }
        };
        let (ok, out) = run_git_raw(&repo, &["reset", flag, &analysis.target_hash]);
        if !ok {
            return Err(map_error(out));
        }
        Ok(UndoResult {
            undone_action: analysis.action,
            from_hash,
            to_hash: analysis.target_hash,
            head_name: name,
        })
    })
    .await
}

#[tauri::command]
pub async fn reset_to_reflog_entry(
    path: String,
    selector: String,
    mode: String,
    expected_hash: Option<String>,
    expected_head: Option<String>,
) -> Result<UndoResult, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let mutex = repo_mutation_mutex(&repo)?;
        let _guard = mutex
            .lock()
            .map_err(|_| coded!(UndoLockPoisoned))?;
        ensure_repo(&repo)?;
        if let Some(op) = pending_operation(&repo)? {
            return Err(coded!(UndoResetBlockedByOperation, operation = op));
        }
        let selector = parse_selector(&selector)?;
        let flag = match mode.trim() {
            "hard" => "--hard",
            "keep" | "" => "--keep",
            other => return Err(coded!(UndoUnknownResetMode, mode = other)),
        };
        let Some(target) = resolve_commit(&repo, &selector) else {
            return Err(coded!(UndoUnknownReflogEntry, selector = selector));
        };
        if let Some(expected) = expected_hash {
            if expected.trim() != target {
                return Err(coded!(UndoReflogChanged));
            }
        }
        let from_hash = resolve_git_commit(&repo, "HEAD")?;
        if let Some(expected) = expected_head {
            if expected.trim() != from_hash {
                return Err(coded!(UndoHeadChanged));
            }
        }
        if flag == "--hard" {
            let dirty = dirty_tracked_files(&repo)?;
            if !dirty.is_empty() {
                return Err(coded(ErrorCode::UndoLocalChanges, &[("files", Param::List(dirty))]));
            }
            let collisions = hard_reset_collisions(&repo, &target)?;
            if !collisions.is_empty() {
                return Err(coded(ErrorCode::UndoPathsBlocked, &[("files", Param::List(collisions))]));
            }
        }
        let name = head_name(&repo);
        let (ok, out) = run_git_raw(&repo, &["reset", flag, &target]);
        if !ok {
            return Err(map_error(out));
        }
        Ok(UndoResult {
            undone_action: format!("reset {selector}"),
            from_hash,
            to_hash: target,
            head_name: name,
        })
    })
    .await
}

#[tauri::command]
pub async fn branch_restore(
    path: String,
    name: String,
    hash: String,
) -> Result<RestoredBranch, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        ensure_repo(&repo)?;
        let branch = name.trim().to_string();
        if branch.is_empty() {
            return Err(required(Label::BranchName));
        }
        let mutex = repo_mutation_mutex(&repo)?;
        let _guard = mutex
            .lock()
            .map_err(|_| coded!(UndoLockPoisoned))?;
        let full_ref = format!("refs/heads/{branch}");
        if branch.starts_with('-')
            || branch.chars().any(char::is_control)
            || !run_git_raw(&repo, &["check-ref-format", &full_ref]).0
        {
            return Err(coded!(UndoInvalidBranchName));
        }
        let rev = hash.trim().to_string();
        if rev.is_empty() {
            return Err(required(Label::Commit));
        }
        let Some(target) = resolve_commit(&repo, &rev) else {
            return Err(coded!(GitUnknownCommit, commit = rev));
        };
        let (exists, _) = run_git_raw(
            &repo,
            &[
                "rev-parse",
                "--verify",
                "--quiet",
                &format!("refs/heads/{branch}"),
            ],
        );
        if exists {
            return Err(coded!(GitBranchExists, branch = branch));
        }
        let (ok, out) = run_git_raw(&repo, &["branch", "--", &branch, &target]);
        if !ok {
            return Err(map_error(out));
        }
        Ok(RestoredBranch {
            short_hash: short_hash(&repo, &target),
            name: branch,
            hash: target,
        })
    })
    .await
}

#[tauri::command]
pub async fn commit_full_message(path: String, hash: String) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        ensure_repo(&repo)?;
        let rev = hash.trim().to_string();
        if rev.is_empty() {
            return Err(required(Label::Commit));
        }
        let message = |revision: &str| run_git_raw(&repo, &["log", "-1", "--format=%B", revision]);
        if is_full_hash(&rev) {
            let (ok, out) = message(&format!("{rev}^{{commit}}"));
            if ok {
                return Ok(out);
            }
        }
        let Some(target) = resolve_commit(&repo, &rev) else {
            return Err(coded!(GitUnknownCommit, commit = rev));
        };
        let (ok, out) = message(&target);
        if !ok {
            return Err(map_error(out));
        }
        Ok(out.trim_end().to_string())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    struct TestRepo {
        path: PathBuf,
    }

    impl Drop for TestRepo {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.path);
        }
    }

    impl TestRepo {
        fn new() -> TestRepo {
            let id = COUNTER.fetch_add(1, Ordering::SeqCst);
            let path =
                std::env::temp_dir().join(format!("l8git-undo-test-{}-{}", std::process::id(), id));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            let repo = TestRepo { path };
            repo.git(&["-c", "init.defaultBranch=main", "init", "-q", "."]);
            repo.git(&["config", "user.email", "test@example.com"]);
            repo.git(&["config", "user.name", "Test"]);
            repo.git(&["config", "commit.gpgsign", "false"]);
            // Keep fixture bytes stable when Git runs on Windows. Otherwise
            // core.autocrlf can turn the LF-based test contents into CRLF
            // during reset/checkout operations.
            repo.git(&["config", "core.autocrlf", "false"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            let (ok, out) = run_git_raw(&self.path, args);
            assert!(ok, "git {args:?} failed: {out}");
            out
        }

        fn str_path(&self) -> String {
            self.path.to_string_lossy().to_string()
        }

        fn commit(&self, file: &str, content: &str, message: &str) -> String {
            fs::write(self.path.join(file), content).unwrap();
            self.git(&["add", file]);
            self.git(&["commit", "-q", "-m", message]);
            self.head()
        }

        fn head(&self) -> String {
            self.git(&["rev-parse", "HEAD"]).trim().to_string()
        }

        fn subjects(&self) -> Vec<String> {
            self.git(&["log", "--format=%s"])
                .lines()
                .map(|l| l.to_string())
                .collect()
        }

        fn staged(&self) -> Vec<String> {
            self.git(&["diff", "--cached", "--name-only"])
                .lines()
                .map(|l| l.to_string())
                .filter(|l| !l.is_empty())
                .collect()
        }
    }

    #[tokio::test]
    async fn reflog_list_formats_entries_and_paginates() {
        let repo = TestRepo::new();
        for n in 1..=4 {
            repo.commit(&format!("f{n}.txt"), &format!("{n}\n"), &format!("c{n}"));
        }

        let all = reflog_list(repo.str_path(), 10, 0).await.unwrap();
        assert_eq!(all.len(), 4);
        assert_eq!(all[0].selector, "HEAD@{0}");
        assert_eq!(all[0].action, "commit");
        assert_eq!(all[0].message, "c4");
        assert_eq!(all[0].hash, repo.head());
        assert_eq!(all[0].short_hash.len(), 7);
        assert!(all[0].date.contains('T'), "{}", all[0].date);
        assert_eq!(all[3].action, "commit (initial)");
        assert_eq!(all[3].message, "c1");

        let page = reflog_list(repo.str_path(), 2, 1).await.unwrap();
        assert_eq!(page.len(), 2);
        assert_eq!(page[0].selector, "HEAD@{1}");
        assert_eq!(page[1].selector, "HEAD@{2}");
        assert_eq!(page[0].message, "c3");
        assert_eq!(page[1].message, "c2");
        assert_eq!(page[0].hash, all[1].hash);

        let tail = reflog_list(repo.str_path(), 10, 3).await.unwrap();
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0].selector, "HEAD@{3}");

        let empty = reflog_list(repo.str_path(), 10, 99).await.unwrap();
        assert!(empty.is_empty());
    }

    #[tokio::test]
    async fn reflog_preserves_message_delimiters_and_distinguishes_an_unborn_branch() {
        let repo = TestRepo::new();
        assert!(reflog_list(repo.str_path(), 10, 0).await.unwrap().is_empty());
        let outside = repo.path.join("does-not-exist");
        assert!(reflog_list(outside.to_string_lossy().into_owned(), 10, 0).await.is_err());
        repo.commit("first", "1", "fix: prefix\x1fafter separator");
        repo.commit("second", "2", "newest");
        let entries = reflog_list(repo.str_path(), 10, 1).await.unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].selector, "HEAD@{1}");
        assert_eq!(entries[0].message, "fix: prefix\x1fafter separator");
        assert_eq!(entries[0].subject, "commit (initial): fix: prefix\x1fafter separator");
    }

    #[tokio::test]
    async fn undo_after_fast_forward_merge() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        let before = repo.head();
        repo.git(&["checkout", "-q", "-b", "topic"]);
        repo.commit("b.txt", "b\n", "topic work");
        repo.git(&["checkout", "-q", "main"]);
        repo.git(&["merge", "-q", "--ff-only", "topic"]);
        assert_eq!(repo.head(), repo.git(&["rev-parse", "topic"]).trim());

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "merge");
        assert!(preview.supported);
        assert_eq!(preview.target_hash, before);
        assert_eq!(preview.target_subject, "c1");
        assert_eq!(preview.description_key, "undo.action.merge");

        let result = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(result.undone_action, "merge");
        assert_eq!(result.to_hash, before);
        assert_eq!(result.head_name.as_deref(), Some("main"));
        assert_eq!(repo.head(), before);
        assert_eq!(repo.subjects(), vec!["c1"]);
        assert!(!repo.path.join("b.txt").exists());
        assert_eq!(repo.git(&["rev-parse", "topic"]).trim(), result.from_hash);
    }

    #[tokio::test]
    async fn undo_after_no_ff_merge() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        repo.git(&["checkout", "-q", "-b", "topic"]);
        repo.commit("b.txt", "b\n", "topic work");
        repo.git(&["checkout", "-q", "main"]);
        let before = repo.commit("c.txt", "c\n", "main work");
        repo.git(&["merge", "-q", "--no-ff", "-m", "merge topic", "topic"]);
        assert_eq!(repo.subjects()[0], "merge topic");

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "merge");
        assert_eq!(preview.target_hash, before);
        assert_eq!(preview.target_short_hash, short_hash(&repo.path, &before));

        let result = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(result.to_hash, before);
        assert_eq!(repo.head(), before);
        assert_eq!(repo.subjects(), vec!["main work", "c1"]);
        assert!(!repo.path.join("b.txt").exists());
        assert!(repo.staged().is_empty());
    }

    #[tokio::test]
    async fn undo_after_finished_rebase() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        repo.git(&["checkout", "-q", "-b", "feature"]);
        repo.commit("f1.txt", "1\n", "feature one");
        let before = repo.commit("f2.txt", "2\n", "feature two");
        repo.git(&["checkout", "-q", "main"]);
        repo.commit("m.txt", "m\n", "main work");
        repo.git(&["checkout", "-q", "feature"]);
        repo.git(&["rebase", "main"]);
        assert_eq!(
            repo.subjects(),
            vec!["feature two", "feature one", "main work", "c1"]
        );

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "rebase (finish)");
        assert!(preview.supported);
        assert_eq!(preview.target_hash, before);
        assert_eq!(preview.description_key, "undo.action.rebase");

        let result = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(result.undone_action, "rebase (finish)");
        assert_eq!(result.to_hash, before);
        assert_eq!(result.head_name.as_deref(), Some("feature"));
        assert_eq!(repo.head(), before);
        assert_eq!(repo.subjects(), vec!["feature two", "feature one", "c1"]);
        assert!(!repo.path.join("m.txt").exists());
    }

    #[tokio::test]
    async fn undo_after_reset_hard_restores_commit() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        let before = repo.commit("b.txt", "b\n", "c2");
        repo.git(&["reset", "-q", "--hard", "HEAD~1"]);
        assert_eq!(repo.subjects(), vec!["c1"]);

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "reset");
        assert_eq!(preview.description_key, "undo.action.reset");

        let result = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(result.undone_action, "reset");
        assert_eq!(result.to_hash, before);
        assert_eq!(repo.head(), before);
        assert_eq!(repo.subjects(), vec!["c2", "c1"]);
        assert_eq!(fs::read_to_string(repo.path.join("b.txt")).unwrap(), "b\n");
    }

    #[tokio::test]
    async fn undo_after_commit_keeps_changes_staged() {
        let repo = TestRepo::new();
        let base = repo.commit("a.txt", "a\n", "c1");
        repo.commit("b.txt", "b\n", "c2");

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "commit");
        assert_eq!(preview.description_key, "undo.action.commit");
        assert_eq!(preview.target_hash, base);

        let result = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(result.undone_action, "commit");
        assert_eq!(result.to_hash, base);
        assert_eq!(repo.head(), base);
        assert_eq!(repo.subjects(), vec!["c1"]);
        assert_eq!(repo.staged(), vec!["b.txt".to_string()]);
        assert_eq!(fs::read_to_string(repo.path.join("b.txt")).unwrap(), "b\n");
    }

    #[tokio::test]
    async fn undo_after_amend_is_soft_and_keyed_separately() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        let before = repo.commit("b.txt", "b\n", "c2");
        fs::write(repo.path.join("c.txt"), "c\n").unwrap();
        repo.git(&["add", "c.txt"]);
        repo.git(&["commit", "-q", "--amend", "-m", "c2 amended"]);

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "commit (amend)");
        assert_eq!(preview.description_key, "undo.action.amend");

        let result = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(result.to_hash, before);
        assert_eq!(repo.subjects(), vec!["c2", "c1"]);
        assert_eq!(repo.staged(), vec!["c.txt".to_string()]);
    }

    #[tokio::test]
    async fn undo_reports_unsupported_actions() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        repo.git(&["checkout", "-q", "-b", "side"]);

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "checkout");
        assert!(!preview.supported);
        assert!(preview.target_hash.is_empty());
        assert_eq!(preview.description_key, "undo.action.unsupported");

        let err = undo_last_operation(repo.str_path(), None)
            .await
            .unwrap_err();
        assert_eq!(err, coded!(UndoUnsupported, action = "checkout"));
        assert_eq!(repo.subjects(), vec!["c1"]);

        let fresh = TestRepo::new();
        let initial = fresh.commit("a.txt", "a\n", "only");
        let err = undo_last_operation(fresh.str_path(), None)
            .await
            .unwrap_err();
        assert_eq!(err, coded!(UndoUnsupported, action = "commit (initial)"));
        assert_eq!(fresh.head(), initial);
    }

    #[tokio::test]
    async fn undo_blocks_on_conflicting_local_changes() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        repo.git(&["checkout", "-q", "-b", "topic"]);
        repo.commit("a.txt", "topic\n", "topic work");
        repo.git(&["checkout", "-q", "main"]);
        repo.git(&["merge", "-q", "--ff-only", "topic"]);
        let after_merge = repo.head();
        fs::write(repo.path.join("a.txt"), "local edit\n").unwrap();

        let err = undo_last_operation(repo.str_path(), None)
            .await
            .unwrap_err();
        assert!(err.contains("\"code\":\"undo.localChanges\""), "{err}");
        assert!(err.contains("a.txt"), "{err}");
        assert_eq!(repo.head(), after_merge);
        assert_eq!(
            fs::read_to_string(repo.path.join("a.txt")).unwrap(),
            "local edit\n"
        );
    }

    #[tokio::test]
    async fn undo_refuses_while_an_operation_is_in_progress() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "base\n", "c1");
        repo.git(&["checkout", "-q", "-b", "topic"]);
        repo.commit("a.txt", "topic\n", "topic work");
        repo.git(&["checkout", "-q", "main"]);
        repo.commit("a.txt", "main\n", "main work");
        let (ok, _) = run_git_raw(&repo.path, &["merge", "topic"]);
        assert!(!ok);

        let err = undo_last_operation(repo.str_path(), None)
            .await
            .unwrap_err();
        assert!(err.contains("in progress"), "{err}");
        let err = undo_preview(repo.str_path()).await.unwrap_err();
        assert!(err.contains("in progress"), "{err}");
        repo.git(&["merge", "--abort"]);
        assert!(undo_preview(repo.str_path()).await.is_ok());
    }

    #[test]
    fn hard_reset_collisions_find_every_untracked_path_in_shared_folders() {
        let repo = TestRepo::new();
        for file in ["a/b/one.txt", "a/b/two.txt", "a/c/three.txt", "d/four.txt", "e", "keep/x.txt"] {
            let path = repo.path.join(file);
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(path, "tracked").unwrap();
        }
        repo.git(&["add", "."]);
        repo.git(&["commit", "-qm", "all"]);
        let target = repo.git(&["rev-parse", "HEAD"]).trim().to_string();
        repo.git(&["rm", "-rq", "a", "d", "e"]);
        repo.git(&["commit", "-qm", "removed"]);
        fs::create_dir_all(repo.path.join("a/b")).unwrap();
        fs::write(repo.path.join("a/b/one.txt"), "mine").unwrap();
        fs::write(repo.path.join("a/b/two.txt"), "mine").unwrap();
        fs::write(repo.path.join("a/c"), "mine").unwrap();
        fs::write(repo.path.join("d"), "mine").unwrap();
        fs::create_dir_all(repo.path.join("e")).unwrap();
        fs::write(repo.path.join("e/inner.txt"), "mine").unwrap();
        assert_eq!(
            hard_reset_collisions(&repo.path, &target).unwrap(),
            ["a/b/one.txt", "a/b/two.txt", "a/c", "d", "e/"]
        );
    }

    #[tokio::test]
    async fn reset_to_reflog_entry_supports_keep_and_hard() {
        let repo = TestRepo::new();
        let base = repo.commit("a.txt", "a\n", "c1");
        repo.commit("b.txt", "b\n", "c2");
        repo.commit("c.txt", "c\n", "c3");

        let bad =
            reset_to_reflog_entry(repo.str_path(), "HEAD~1".into(), "keep".into(), None, None)
                .await
                .unwrap_err();
        assert!(bad.contains("Invalid reflog selector"), "{bad}");

        let bad = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{0}".into(),
            "nuke".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert!(bad.contains("Unknown reset mode"), "{bad}");

        let kept = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{2}".into(),
            "keep".into(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(kept.to_hash, base);
        assert_eq!(repo.head(), base);
        assert_eq!(repo.subjects(), vec!["c1"]);

        fs::write(repo.path.join("a.txt"), "dirty\n").unwrap();
        let blocked = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "hard".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert!(blocked.contains("\"code\":\"undo.localChanges\""), "{blocked}");
        assert!(blocked.contains("a.txt"), "{blocked}");
        assert_eq!(repo.head(), base);

        repo.git(&["checkout", "-q", "--", "a.txt"]);
        let hard = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "hard".into(),
            None,
            None,
        )
        .await
        .unwrap();
        assert_eq!(repo.head(), hard.to_hash);
        assert_eq!(repo.subjects(), vec!["c3", "c2", "c1"]);
    }

    #[tokio::test]
    async fn guarded_undo_executes_the_reviewed_snapshot() {
        let repo = TestRepo::new();
        let base = repo.commit("a.txt", "base\n", "base");
        let current = repo.commit("b.txt", "new\n", "new");
        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.current_hash, current);
        assert_eq!(preview.head_name.as_deref(), Some("main"));
        assert_eq!(preview.mode, "soft");
        let result = undo_last_operation(repo.str_path(), Some(preview.snapshot))
            .await
            .unwrap();
        assert_eq!(result.to_hash, base);
        assert_eq!(repo.staged(), vec!["b.txt"]);
    }

    #[tokio::test]
    async fn guarded_undo_rejects_a_new_operation_after_preview() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "base\n", "base");
        repo.commit("b.txt", "second\n", "second");
        let preview = undo_preview(repo.str_path()).await.unwrap();
        let newest = repo.commit("c.txt", "third\n", "third");
        let error = undo_last_operation(repo.str_path(), Some(preview.snapshot))
            .await
            .unwrap_err();
        assert_eq!(error, coded!(UndoChanged));
        assert_eq!(repo.head(), newest);
        assert!(repo.staged().is_empty());
    }

    #[tokio::test]
    async fn guarded_undo_detects_identical_repeated_reflog_entries() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "base\n", "base");
        let current = repo.commit("b.txt", "second\n", "second");
        repo.git(&["reset", "--soft", "HEAD"]);
        let preview = undo_preview(repo.str_path()).await.unwrap();
        repo.git(&["reset", "--soft", "HEAD"]);
        let error = undo_last_operation(repo.str_path(), Some(preview.snapshot))
            .await
            .unwrap_err();
        assert_eq!(error, coded!(UndoChanged));
        assert_eq!(repo.head(), current);
    }

    #[tokio::test]
    async fn guarded_undo_detects_switching_branches_at_the_same_commit() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "base\n", "base");
        let current = repo.commit("b.txt", "second\n", "second");
        let preview = undo_preview(repo.str_path()).await.unwrap();
        repo.git(&["checkout", "-b", "other"]);
        let error = undo_last_operation(repo.str_path(), Some(preview.snapshot))
            .await
            .unwrap_err();
        assert_eq!(error, coded!(UndoChanged));
        assert_eq!(repo.head(), current);
        assert_eq!(head_name(&repo.path).as_deref(), Some("other"));
    }

    #[tokio::test]
    async fn guarded_reflog_reset_rejects_shifted_target() {
        let repo = TestRepo::new();
        let target = repo.commit("a.txt", "base\n", "base");
        let reviewed_head = repo.commit("b.txt", "second\n", "second");
        let current = repo.commit("c.txt", "third\n", "third");
        let error = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "keep".into(),
            Some(target),
            Some(reviewed_head),
        )
        .await
        .unwrap_err();
        assert_eq!(error, coded!(UndoReflogChanged));
        assert_eq!(repo.head(), current);
    }

    #[tokio::test]
    async fn guarded_reflog_reset_checks_current_head_even_if_target_is_unchanged() {
        let repo = TestRepo::new();
        let target = repo.commit("a.txt", "base\n", "base");
        let current = repo.commit("b.txt", "second\n", "second");
        let error = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "keep".into(),
            Some(target.clone()),
            Some(target),
        )
        .await
        .unwrap_err();
        assert_eq!(error, coded!(UndoHeadChanged));
        assert_eq!(repo.head(), current);
    }

    #[tokio::test]
    async fn hard_reset_preserves_untracked_and_ignored_target_collisions() {
        for ignored in [false, true] {
            let repo = TestRepo::new();
            let base = repo.commit(".gitignore", "secret.txt\n", "base");
            repo.commit("incoming.txt", "tracked\n", "incoming");
            if ignored {
                fs::write(repo.path.join("secret.txt"), "tracked secret\n").unwrap();
                repo.git(&["add", "-f", "secret.txt"]);
                repo.git(&["commit", "-m", "secret"]);
            }
            repo.git(&["reset", "--hard", &base]);
            let name = if ignored {
                "secret.txt"
            } else {
                "incoming.txt"
            };
            fs::write(repo.path.join(name), "irreplaceable local work\n").unwrap();
            let error = reset_to_reflog_entry(
                repo.str_path(),
                "HEAD@{1}".into(),
                "hard".into(),
                None,
                None,
            )
            .await
            .unwrap_err();
            assert!(error.contains("\"code\":\"undo.pathsBlocked\""), "{error}");
            assert!(error.contains(name), "{error}");
            assert_eq!(repo.head(), base);
            assert_eq!(
                fs::read_to_string(repo.path.join(name)).unwrap(),
                "irreplaceable local work\n"
            );
        }
    }

    #[tokio::test]
    async fn hard_reset_allows_noncolliding_untracked_files_in_shared_directories() {
        let repo = TestRepo::new();
        let base = repo.commit(".gitignore", "src/secret.txt\n", "base");
        fs::create_dir(repo.path.join("src")).unwrap();
        let target = repo.commit("src/incoming.txt", "tracked\n", "incoming");
        repo.git(&["reset", "--hard", &base]);
        fs::create_dir_all(repo.path.join("src")).unwrap();
        fs::write(repo.path.join("src/notes.txt"), "notes\n").unwrap();
        fs::write(repo.path.join("src/secret.txt"), "secret\n").unwrap();
        let result = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "hard".into(),
            Some(target.clone()),
            Some(base),
        )
        .await
        .unwrap();
        assert_eq!(result.to_hash, target);
        assert_eq!(
            fs::read_to_string(repo.path.join("src/notes.txt")).unwrap(),
            "notes\n"
        );
        assert_eq!(
            fs::read_to_string(repo.path.join("src/secret.txt")).unwrap(),
            "secret\n"
        );
        assert_eq!(
            fs::read_to_string(repo.path.join("src/incoming.txt")).unwrap(),
            "tracked\n"
        );
    }

    #[tokio::test]
    async fn hard_reset_protects_ignored_contents_when_target_file_replaces_directory() {
        let repo = TestRepo::new();
        let base = repo.commit(".gitignore", "bundle/\n", "base");
        repo.commit("bundle", "tracked file\n", "bundle file");
        repo.git(&["reset", "--hard", &base]);
        fs::create_dir_all(repo.path.join("bundle/nested")).unwrap();
        fs::write(repo.path.join("bundle/nested/local.txt"), "local\n").unwrap();
        let error = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "hard".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert!(error.contains("\"code\":\"undo.pathsBlocked\""), "{error}");
        assert_eq!(repo.head(), base);
        assert_eq!(
            fs::read_to_string(repo.path.join("bundle/nested/local.txt")).unwrap(),
            "local\n"
        );
    }

    #[tokio::test]
    async fn hard_reset_can_replace_a_clean_tracked_directory_with_a_file() {
        let repo = TestRepo::new();
        fs::create_dir(repo.path.join("bundle")).unwrap();
        let directory = repo.commit("bundle/old.txt", "old\n", "directory");
        repo.git(&["rm", "bundle/old.txt"]);
        repo.commit("bundle", "new file\n", "file");
        let file = repo.head();
        repo.git(&["reset", "--hard", &directory]);
        let result = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "hard".into(),
            Some(file.clone()),
            Some(directory),
        )
        .await
        .unwrap();
        assert_eq!(result.to_hash, file);
        assert_eq!(
            fs::read_to_string(repo.path.join("bundle")).unwrap(),
            "new file\n"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn hard_reset_does_not_follow_untracked_symlink_ancestors() {
        let repo = TestRepo::new();
        let base = repo.commit("a.txt", "base\n", "base");
        fs::create_dir(repo.path.join("incoming")).unwrap();
        repo.commit("incoming/file.txt", "tracked\n", "incoming");
        repo.git(&["reset", "--hard", &base]);
        let outside = TestRepo::new();
        fs::write(outside.path.join("local.txt"), "outside\n").unwrap();
        std::os::unix::fs::symlink(&outside.path, repo.path.join("incoming")).unwrap();
        let error = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{1}".into(),
            "hard".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert!(error.contains("\"code\":\"undo.pathsBlocked\""), "{error}");
        assert!(repo.path.join("incoming").is_symlink());
        assert_eq!(
            fs::read_to_string(outside.path.join("local.txt")).unwrap(),
            "outside\n"
        );
        assert_eq!(repo.head(), base);
    }

    #[tokio::test]
    async fn dirty_status_preserves_literal_filenames_and_rename_records() {
        let repo = TestRepo::new();
        repo.commit("a,b.txt", "base\n", "base");
        repo.git(&["mv", "a,b.txt", " spaced, name.txt"]);
        let names = dirty_tracked_files(&repo.path).unwrap();
        assert_eq!(names, vec![" spaced, name.txt"]);
        let error = reset_to_reflog_entry(
            repo.str_path(),
            "HEAD@{0}".into(),
            "hard".into(),
            None,
            None,
        )
        .await
        .unwrap_err();
        assert_eq!(error, coded(ErrorCode::UndoLocalChanges, &[("files", Param::List(vec![" spaced, name.txt".into()]))]));
    }

    #[tokio::test]
    async fn branch_restore_recreates_a_deleted_branch() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        repo.git(&["checkout", "-q", "-b", "gone"]);
        let tip = repo.commit("g.txt", "g\n", "gone work");
        repo.git(&["checkout", "-q", "main"]);
        repo.git(&["branch", "-D", "gone"]);
        let (exists, _) = run_git_raw(&repo.path, &["rev-parse", "--verify", "refs/heads/gone"]);
        assert!(!exists);

        let restored = branch_restore(repo.str_path(), "gone".into(), tip.clone())
            .await
            .unwrap();
        assert_eq!(restored.name, "gone");
        assert_eq!(restored.hash, tip);
        assert_eq!(restored.short_hash, short_hash(&repo.path, &tip));
        assert_eq!(repo.git(&["rev-parse", "gone"]).trim(), tip);

        let dup = branch_restore(repo.str_path(), "gone".into(), tip.clone())
            .await
            .unwrap_err();
        assert!(dup.contains("already exists"), "{dup}");

        let unknown = branch_restore(repo.str_path(), "other".into(), "deadbee".into())
            .await
            .unwrap_err();
        assert!(unknown.contains("Unknown commit"), "{unknown}");

        let empty = branch_restore(repo.str_path(), "  ".into(), tip)
            .await
            .unwrap_err();
        assert!(empty.contains("must not be empty"), "{empty}");
    }

    #[tokio::test]
    async fn rescue_branch_never_changes_head_index_or_local_files() {
        let repo = TestRepo::new();
        let old = repo.commit("a.txt", "old\n", "old");
        let current = repo.commit("a.txt", "new\n", "new");
        fs::write(repo.path.join("a.txt"), "local work\n").unwrap();
        fs::write(repo.path.join("staged.txt"), "staged work\n").unwrap();
        repo.git(&["add", "staged.txt"]);
        let before = nul_git_output(&repo.path, &["status", "--porcelain=v1", "-z"]).unwrap();
        let log = read_reflog(&repo.path, 50, 0).unwrap();
        let result = branch_restore(repo.str_path(), "rescue/old".into(), old.clone())
            .await
            .unwrap();
        assert_eq!(result.hash, old);
        assert_eq!(repo.head(), current);
        assert_eq!(head_name(&repo.path).as_deref(), Some("main"));
        assert_eq!(
            nul_git_output(&repo.path, &["status", "--porcelain=v1", "-z"]).unwrap(),
            before
        );
        assert_eq!(read_reflog(&repo.path, 50, 0).unwrap().len(), log.len());
        assert_eq!(
            fs::read_to_string(repo.path.join("a.txt")).unwrap(),
            "local work\n"
        );
    }

    #[tokio::test]
    async fn rescue_branch_rejects_options_invalid_refs_and_checkout_shorthand() {
        let repo = TestRepo::new();
        let current = repo.commit("a.txt", "base\n", "base");
        for name in ["-M", "bad..name", "bad\nname", "@{-1}", "refs/../unsafe"] {
            let error = branch_restore(repo.str_path(), name.into(), current.clone())
                .await
                .unwrap_err();
            assert_eq!(error, coded!(UndoInvalidBranchName), "{name}");
            assert_eq!(head_name(&repo.path).as_deref(), Some("main"));
        }
        assert_eq!(repo.git(&["branch", "--format=%(refname:short)"]), "main");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn recovery_preserves_repository_paths_with_trailing_spaces() {
        let repo = TestRepo::new();
        let old = repo.commit("a.txt", "old\n", "old");
        repo.commit("a.txt", "new\n", "new");
        let moved = PathBuf::from(format!("{} ", repo.path.to_string_lossy()));
        fs::rename(&repo.path, &moved).unwrap();
        let spaced = TestRepo { path: moved };
        let preview = undo_preview(spaced.str_path()).await.unwrap();
        let result = undo_last_operation(spaced.str_path(), Some(preview.snapshot))
            .await
            .unwrap();
        assert_eq!(result.to_hash, old);
        assert_eq!(spaced.head(), old);
    }

    #[tokio::test]
    async fn commit_full_message_returns_body() {
        let repo = TestRepo::new();
        fs::write(repo.path.join("a.txt"), "a\n").unwrap();
        repo.git(&["add", "a.txt"]);
        repo.git(&["commit", "-q", "-m", "subject line", "-m", "body line one"]);
        let hash = repo.head();

        let message = commit_full_message(repo.str_path(), hash.clone())
            .await
            .unwrap();
        assert_eq!(message, "subject line\n\nbody line one");

        let short = commit_full_message(repo.str_path(), short_hash(&repo.path, &hash))
            .await
            .unwrap();
        assert_eq!(short, message);

        let err = commit_full_message(repo.str_path(), "deadbee".into())
            .await
            .unwrap_err();
        assert!(err.contains("Unknown commit"), "{err}");
    }

    #[tokio::test]
    async fn undo_after_cherry_pick_and_revert() {
        let repo = TestRepo::new();
        repo.commit("a.txt", "a\n", "c1");
        repo.git(&["checkout", "-q", "-b", "topic"]);
        repo.commit("t.txt", "t\n", "topic work");
        repo.git(&["checkout", "-q", "main"]);
        let base = repo.head();
        repo.git(&["cherry-pick", "topic"]);
        let picked = repo.head();

        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "cherry-pick");
        assert_eq!(preview.description_key, "undo.action.cherryPick");
        assert_eq!(preview.target_hash, base);

        repo.git(&["revert", "--no-edit", "HEAD"]);
        let preview = undo_preview(repo.str_path()).await.unwrap();
        assert_eq!(preview.action, "revert");
        assert_eq!(preview.description_key, "undo.action.revert");
        assert_eq!(preview.target_hash, picked);

        let undone = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(undone.undone_action, "revert");
        assert_eq!(undone.to_hash, picked);
        assert_eq!(repo.head(), picked);
        assert_eq!(repo.subjects(), vec!["topic work", "c1"]);

        repo.git(&["reset", "-q", "--hard", &base]);
        repo.git(&["cherry-pick", "topic"]);
        let undone = undo_last_operation(repo.str_path(), None).await.unwrap();
        assert_eq!(undone.undone_action, "cherry-pick");
        assert_eq!(undone.to_hash, base);
        assert_eq!(repo.head(), base);
        assert_eq!(repo.subjects(), vec!["c1"]);
    }

    #[test]
    fn reflog_subjects_are_split_into_action_and_message() {
        assert_eq!(parse_action("merge topic: Fast-forward"), "merge");
        assert_eq!(parse_message("merge topic: Fast-forward"), "Fast-forward");
        assert_eq!(
            parse_action("rebase (finish): returning to refs/heads/x"),
            "rebase (finish)"
        );
        assert_eq!(
            parse_action("rebase -i (finish): returning"),
            "rebase (finish)"
        );
        assert_eq!(parse_action("commit (amend): msg"), "commit (amend)");
        assert_eq!(parse_action("commit: msg"), "commit");
        assert_eq!(parse_message("commit: msg: with colon"), "msg: with colon");
        assert_eq!(parse_action("reset: moving to HEAD~1"), "reset");
        assert_eq!(parse_action("cherry-pick"), "cherry-pick");
        assert_eq!(parse_message("cherry-pick"), "cherry-pick");
        assert_eq!(parse_action(""), "");
        assert_eq!(action_qualifier("rebase (start)"), "start");
        assert_eq!(action_qualifier("merge"), "");
        assert_eq!(
            parse_date("HEAD@{2026-08-15T20:30:01+02:00}"),
            "2026-08-15T20:30:01+02:00"
        );
        assert_eq!(parse_date("HEAD@{}"), "");
        assert_eq!(parse_date("broken"), "");
    }

    #[test]
    fn selectors_and_block_messages_are_parsed_strictly() {
        assert_eq!(parse_selector(" HEAD@{12} ").unwrap(), "HEAD@{12}");
        assert!(parse_selector("HEAD@{x}").is_err());
        assert!(parse_selector("HEAD@{}").is_err());
        assert!(parse_selector("HEAD~1").is_err());
        assert!(parse_selector("stash@{0}").is_err());
        assert_eq!(
            map_error("error: Entry 'a.txt' not uptodate. Cannot merge.\nfatal: nope".into()),
            coded(ErrorCode::UndoLocalChanges, &[("files", Param::List(vec!["a.txt".into()]))])
        );
        assert_eq!(
            map_error("error: Entry 'x/y.txt' would be overwritten by merge. Cannot merge.".into()),
            coded(ErrorCode::UndoLocalChanges, &[("files", Param::List(vec!["x/y.txt".into()]))])
        );
        assert_eq!(map_error("fatal: bad object".into()), "fatal: bad object");
        assert_eq!(map_error("  ".into()), coded!(GitCommandFailed));
    }
}
