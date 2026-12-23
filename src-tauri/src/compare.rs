use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};

use serde::Serialize;

use crate::cmd::git_command;
use crate::git::{is_full_hash, resolve_git_commit_with, run_git_command};

const MAX_FILES: usize = 5_000;
const MAX_PATCH_BYTES: usize = 1_048_576;
const NO_COMMON_ANCESTOR: &str = "__COMPARE_NO_COMMON_ANCESTOR__";

#[derive(Serialize)]
pub struct CompareFile {
    pub path: String,
    pub previous_path: Option<String>,
    pub status: String,
    pub additions: u64,
    pub deletions: u64,
    pub binary: bool,
}

#[derive(Serialize)]
pub struct CompareSummary {
    pub base: String,
    pub head: String,
    pub base_hash: String,
    pub head_hash: String,
    pub merge_base: Option<String>,
    pub mode: String,
    pub ahead: u64,
    pub behind: u64,
    pub files: Vec<CompareFile>,
    pub total_files: usize,
    pub truncated: bool,
    pub additions: u64,
    pub deletions: u64,
}

#[derive(Serialize)]
pub struct CompareFileDiff {
    pub patch: String,
    pub truncated: bool,
    pub binary: bool,
}

fn validate_mode(mode: &str) -> Result<(), String> {
    if mode == "direct" || mode == "merge-base" {
        Ok(())
    } else {
        Err("__COMPARE_INVALID_MODE__".into())
    }
}

fn compare_git_command() -> Command {
    let mut command = git_command();
    command
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_OPTIONAL_LOCKS", "0");
    command
}

fn run_git(repo: &PathBuf, args: &[&str]) -> Result<String, String> {
    run_git_command(compare_git_command(), repo, args)
}

fn resolve_compare_commit(repo: &PathBuf, revision: &str) -> Result<String, String> {
    let revision = revision.trim();
    if ["refs/heads/", "refs/remotes/", "refs/tags/"]
        .iter()
        .any(|prefix| revision.starts_with(prefix))
        && !revision.contains(['~', '^', ':'])
        && !revision.contains("@{")
    {
        // rev-parse can fall back to e.g. refs/tags/refs/heads/main when
        // an explicitly named ref vanishes. Look up the exact ref first.
        let object = run_git(repo, &["show-ref", "--verify", "--hash", "--", revision])?;
        return resolve_git_commit_with(compare_git_command(), repo, object.trim());
    }
    resolve_git_commit_with(compare_git_command(), repo, revision)
}

fn resolve_pair(repo: &PathBuf, base: &str, head: &str) -> Result<(String, String), String> {
    let (base, head) = std::thread::scope(|scope| {
        let base = scope.spawn(|| resolve_compare_commit(repo, base));
        let head = resolve_compare_commit(repo, head);
        (base.join(), head)
    });
    Ok((base.map_err(|_| "base revision thread panicked")??, head?))
}

fn common_ancestor(repo: &PathBuf, base: &str, head: &str) -> Option<String> {
    run_git(repo, &["merge-base", base, head]).ok().map(|hash| hash.trim().to_string()).filter(|hash| !hash.is_empty())
}

fn diff_revisions(repo: &PathBuf, base: &str, head: &str, mode: &str) -> Result<(String, String), String> {
    validate_mode(mode)?;
    let (base, head) = if is_full_hash(base) && is_full_hash(head) {
        (format!("{base}^{{commit}}"), format!("{head}^{{commit}}"))
    } else {
        resolve_pair(repo, base, head)?
    };
    if mode == "direct" {
        return Ok((base, head));
    }
    match common_ancestor(repo, &base, &head) {
        Some(ancestor) => Ok((ancestor, head)),
        None => resolve_pair(repo, &base, &head).and(Err(NO_COMMON_ANCESTOR.into())),
    }
}

fn parse_changes(output: &str) -> Result<Vec<CompareFile>, String> {
    let mut fields = output.split_terminator('\0').peekable();
    let mut files = Vec::new();
    let mut indexes = HashMap::new();
    while let Some(record) = fields.next_if(|field| field.starts_with(':')) {
        let kind = record.rsplit(' ').next().and_then(|status| status.chars().next()).ok_or("Invalid diff status")?;
        let first = fields.next().ok_or("Incomplete diff file record")?;
        let (previous_path, path) = if kind == 'R' || kind == 'C' {
            (Some(first.to_string()), fields.next().ok_or("Incomplete diff rename record")?)
        } else { (None, first) };
        if path.is_empty() { return Err("Empty diff file path".into()); }
        indexes.insert(path, files.len());
        files.push(CompareFile { path: path.to_string(), previous_path, status: kind.to_string(), additions: 0, deletions: 0, binary: false });
    }
    let mut missing = indexes.len();
    while let Some(record) = fields.next() {
        let mut parts = record.splitn(3, '\t');
        let adds = parts.next().ok_or("Missing additions")?;
        let dels = parts.next().ok_or("Missing deletions")?;
        let mut path = parts.next().ok_or("Missing diff file path")?;
        if path.is_empty() {
            let _old = fields.next().ok_or("Missing old rename path")?;
            path = fields.next().ok_or("Missing new rename path")?;
        }
        let Some(index) = indexes.remove(path) else { continue };
        missing -= 1;
        let file = &mut files[index];
        file.binary = adds == "-" || dels == "-";
        if !file.binary {
            file.additions = adds.parse().map_err(|_| "Invalid additions count")?;
            file.deletions = dels.parse().map_err(|_| "Invalid deletions count")?;
        }
    }
    if missing > 0 { return Err("Incomplete comparison statistics".into()); }
    Ok(files)
}

fn validate_file(file: &str) -> Result<(), String> {
    if file.is_empty() || file.contains('\0') || Path::new(file).components().any(|component| !matches!(component, Component::Normal(_))) {
        return Err("__INVALID_TARGET_PATH__".into());
    }
    Ok(())
}

fn summary(repo: PathBuf, base: String, head: String, mode: String) -> Result<CompareSummary, String> {
    validate_mode(&mode)?;
    let (base_hash, head_hash) = resolve_pair(&repo, &base, &head)?;
    let range = format!("{base_hash}...{head_hash}");
    let proposed = match mode.as_str() {
        "merge-base" => Some(common_ancestor(&repo, &base_hash, &head_hash).ok_or(NO_COMMON_ANCESTOR)?),
        _ => None,
    };
    let diff_base = proposed.as_deref().unwrap_or(&base_hash);
    let (ancestor, changes, counts) = std::thread::scope(|scope| {
        let counts = scope.spawn(|| run_git(&repo, &["rev-list", "--left-right", "--count", &range, "--"]));
        let ancestor = proposed.is_none().then(|| scope.spawn(|| common_ancestor(&repo, &base_hash, &head_hash)));
        let changes = run_git(&repo, &["diff", "--no-ext-diff", "--no-textconv", "--raw", "--numstat", "-z", "--find-renames", "-l1000", diff_base, &head_hash, "--"]);
        (ancestor.map(|ancestor| ancestor.join()), changes, counts.join())
    });
    let merge_base = match ancestor {
        Some(ancestor) => ancestor.map_err(|_| "merge base thread panicked")?,
        None => proposed,
    };
    let mut files = parse_changes(&changes?)?;
    files.sort_by(|a, b| a.path.cmp(&b.path));
    let additions = files.iter().map(|file| file.additions).sum();
    let deletions = files.iter().map(|file| file.deletions).sum();
    let total_files = files.len();
    files.truncate(MAX_FILES);
    let counts = counts.map_err(|_| "comparison count thread panicked")??;
    let mut counts = counts.split_whitespace();
    let behind = counts.next().ok_or("Missing comparison count")?.parse().map_err(|_| "Invalid comparison count")?;
    let ahead = counts.next().ok_or("Missing comparison count")?.parse().map_err(|_| "Invalid comparison count")?;
    Ok(CompareSummary { base, head, base_hash, head_hash, merge_base, mode, ahead, behind, files, total_files, truncated: total_files > MAX_FILES, additions, deletions })
}

/// Read at most one MiB of patch output and stop Git when the limit is reached.
/// No external diff/textconv process or worktree write is allowed for this view.
fn file_patch(repo: PathBuf, base: String, head: String, mode: String, file: String, previous_file: Option<String>) -> Result<CompareFileDiff, String> {
    validate_file(&file)?;
    if let Some(previous) = &previous_file { validate_file(previous)?; }
    let (diff_base, head_hash) = diff_revisions(&repo, &base, &head, &mode)?;
    let mut args = vec!["--literal-pathspecs", "diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "-l1000", "--unified=3", &diff_base, &head_hash, "--", &file];
    if let Some(previous) = &previous_file { args.push(previous); }
    let span = crate::cmdlog::start(&repo.to_string_lossy(), &args);
    let mut child = compare_git_command().arg("-C").arg(&repo).args(&args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().map_err(|error| format!("Failed to run git: {error}"))?;
    let mut stdout = child.stdout.take().ok_or("Missing git output")?;
    let mut stderr = child.stderr.take().ok_or("Missing git error output")?;
    let errors = std::thread::spawn(move || {
        let mut retained = Vec::new();
        let _ = (&mut stderr).take(65_536).read_to_end(&mut retained);
        let _ = std::io::copy(&mut stderr, &mut std::io::sink());
        retained
    });
    let mut bytes = Vec::new();
    let read = (&mut stdout).take(MAX_PATCH_BYTES as u64 + 1).read_to_end(&mut bytes);
    let truncated = bytes.len() > MAX_PATCH_BYTES;
    // Closing our end makes Git fail its next write and exit. Killing alone is
    // not enough on Windows, where git.exe can be a launcher whose real Git
    // child keeps the pipes open and blocks on a full stdout forever.
    drop(stdout);
    if truncated || read.is_err() { let _ = child.kill(); }
    let status = child.wait().map_err(|error| format!("Failed to wait for git: {error}"))?;
    let errors = errors.join().unwrap_or_default();
    span.finish(status.success() || truncated);
    read.map_err(|error| format!("Failed to read git output: {error}"))?;
    if !status.success() && !truncated {
        resolve_pair(&repo, &base, &head)?;
        return Err(String::from_utf8_lossy(&errors).trim().to_string());
    }
    bytes.truncate(MAX_PATCH_BYTES);
    let mut patch = String::from_utf8_lossy(&bytes).to_string();
    if patch.is_empty() { return Err("__COMPARE_FILE_NOT_CHANGED__".into()); }
    if truncated {
        if let Some(end) = patch.rfind('\n') { patch.truncate(end + 1); }
    }
    let binary = patch.lines().any(|line| line.starts_with("Binary files ") || line.starts_with("GIT binary patch"));
    Ok(CompareFileDiff { patch, truncated, binary })
}

#[tauri::command]
pub async fn repo_compare_commits(path: String, base: String, head: String, mode: Option<String>) -> Result<CompareSummary, String> {
    tokio::task::spawn_blocking(move || summary(PathBuf::from(path), base, head, mode.unwrap_or_else(|| "direct".into()))).await.map_err(|error| format!("Comparison task failed: {error}"))?
}

#[tauri::command]
pub async fn repo_compare_file_diff(path: String, base: String, head: String, mode: Option<String>, file: String, previous_file: Option<String>) -> Result<CompareFileDiff, String> {
    tokio::task::spawn_blocking(move || file_patch(PathBuf::from(path), base, head, mode.unwrap_or_else(|| "direct".into()), file, previous_file)).await.map_err(|error| format!("Comparison task failed: {error}"))?
}

#[cfg(test)]
mod tests {
    use super::parse_changes;

    #[test]
    fn combined_raw_and_numstat_output_keeps_unusual_names_apart() {
        let output = ":100644 100644 a b M\0:odd\t1\n.txt\0:100644 100644 a b R090\0old name\0new name\0:000000 100644 0 b A\0pic.png\0\
            3\t1\t:odd\t1\n.txt\x002\t0\t\0old name\0new name\0-\t-\tpic.png\0";
        let files = parse_changes(output).unwrap();
        let summary: Vec<_> = files.iter()
            .map(|file| (file.path.as_str(), file.previous_path.as_deref(), file.status.as_str(), file.additions, file.deletions, file.binary))
            .collect();
        assert_eq!(summary, [
            (":odd\t1\n.txt", None, "M", 3, 1, false),
            ("new name", Some("old name"), "R", 2, 0, false),
            ("pic.png", None, "A", 0, 0, true),
        ]);
        assert!(parse_changes(":100644 100644 a b M\0missing stats\0").is_err());
        assert!(parse_changes("").unwrap().is_empty());
    }
}
