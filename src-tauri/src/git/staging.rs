use super::commit_scan::stream_git;
use super::*;
use std::collections::HashSet;
use std::io::BufRead;

const BULK_STAGE_COST: u64 = 64 * 1024 * 1024;
const BULK_SCAN_FILES: usize = 400;
const BULK_SCAN_COST: u64 = 512 * 1024 * 1024;

#[tauri::command]
pub async fn git_discard_files(
    path: String,
    files: Vec<String>,
    untracked: Vec<bool>,
    expected_fingerprints: Option<Vec<String>>,
) -> Result<(), String> {
    spawn_git(move || {
        discard_files_impl(
            &PathBuf::from(&path),
            &files,
            &untracked,
            true,
            expected_fingerprints.as_deref(),
        )
    })
    .await
}

fn indexed_entries(repo: &PathBuf, files: &[&str]) -> Result<String, String> {
    let mut args = vec!["--literal-pathspecs", "ls-files", "--cached", "-z", "--"];
    args.extend_from_slice(files);
    run_git(repo, &args)
}

fn index_contains(repo: &PathBuf, files: &HashSet<&str>) -> Result<bool, String> {
    stream_git(repo, &["ls-files", "--cached", "-z"], |mut input| {
        let (mut record, mut found) = (Vec::new(), false);
        while let Some(path) = next_field(&mut input, &mut record)? {
            found = found || may_select(files, path);
        }
        Ok(found)
    })
}

fn none_indexed(repo: &PathBuf, mut files: Vec<&str>) -> bool {
    if scans_whole_index(repo, files.len()) {
        let all = files.clone();
        let mut plain = HashSet::new();
        for file in std::mem::take(&mut files) {
            let name = file.strip_suffix('/').unwrap_or(file);
            if file_snapshot::is_plain(name) {
                plain.insert(name);
            } else {
                files.push(file);
            }
        }
        if index_contains(repo, &plain) != Ok(false) {
            files = all;
        }
    }
    file_snapshot::path_batches(&files)
        .into_iter()
        .all(|batch| indexed_entries(repo, batch).is_ok_and(|entries| entries.is_empty()))
}

fn checkout_has_side_effects(repo: &PathBuf, files: &str) -> Result<bool, String> {
    let hooks = hooks::resolve_hooks_dir(repo)?;
    if ["post-checkout", "post-checkout.exe"].iter().any(|name| hooks.join(name).exists())
        || run_git(repo, &["config", "--name-only", "--get-regexp", "^hook\\."]).is_ok()
    {
        return Ok(true);
    }
    let filters = patch_batch::git_input(repo, &["check-attr", "-z", "--stdin", "filter"], files)?;
    Ok(filters.split(|byte| *byte == 0).skip(2).step_by(3).any(|value| value != b"unspecified"))
}

fn plain_index_entries(repo: &PathBuf, selected: &HashSet<&str>) -> Result<usize, String> {
    stream_git(repo, &["ls-files", "-v", "--stage", "-z"], |mut input| {
        let (mut record, mut plain) = (Vec::new(), 0);
        while let Some(record) = next_field(&mut input, &mut record)? {
            let entry = std::str::from_utf8(record).ok().and_then(|record| record.split_once(" 0\t"));
            plain += usize::from(entry.is_some_and(|(entry, path)| {
                entry.strip_prefix("H 100").is_some_and(|entry| !file_snapshot::EMPTY_BLOBS.iter().any(|oid| entry.ends_with(oid)))
                    && selected.contains(path)
            }));
        }
        Ok(plain)
    })
}

fn restore_in_bulk(repo: &PathBuf, files: &[&str], from_head: bool) -> Result<bool, String> {
    let selected: HashSet<&str> = files.iter().copied().collect();
    if selected.iter().any(|file| file.rsplit('/').next() == Some(".gitattributes"))
        || plain_index_entries(repo, &selected)? != selected.len()
    {
        return Ok(false);
    }
    let list = nul_terminated(files);
    if checkout_has_side_effects(repo, &list)? {
        return Ok(false);
    }
    if from_head {
        let (records, _) = index_records(repo, &selected)?;
        if records.split_terminator('\0').any(|record| !record.starts_with("100")) {
            return Ok(false);
        }
        if !records.is_empty() {
            patch_batch::git_input(repo, &["update-index", "-z", "--index-info"], &records)?;
        }
    }
    patch_batch::git_input(repo, &["checkout-index", "-f", "-u", "-z", "--stdin"], &list)?;
    Ok(true)
}

fn discard_files_impl(
    repo: &PathBuf,
    files: &[String],
    untracked: &[bool],
    from_head: bool,
    expected_fingerprints: Option<&[String]>,
) -> Result<(), String> {
    if files.len() != untracked.len() {
        return Err(coded!(GitDiscardListMismatch));
    }
    let lock = repo_mutation_mutex(repo)?;
    let _guard = lock.lock().map_err(|e| e.to_string())?;
    let guard = WorktreePathGuard::new(repo)?;
    if let Some(expected) = expected_fingerprints {
        if expected.len() != files.len() {
            return Err("expected_fingerprints must contain one token for every file".into());
        }
        // Check the entire reviewed batch before the first destructive action.
        let tokens = file_snapshot::FileTokens::read(repo, files);
        for (file, expected) in files.iter().zip(expected) {
            if tokens.token(&guard, repo, file)? != *expected {
                return Err(format!("__FILE_CHANGED__|{file}"));
            }
        }
    }
    let mut tracked = Vec::new();
    let mut to_clean = Vec::new();
    let claimed_untracked = files
        .iter()
        .zip(untracked)
        .filter(|(file, untracked)| **untracked && !file.is_empty())
        .map(|(file, _)| file.as_str())
        .collect::<Vec<_>>();
    let none_indexed = none_indexed(repo, claimed_untracked);
    // Validate every target before restoring or deleting any of them. Never
    // trust a stale frontend flag to classify an indexed file as untracked.
    for (file, is_untracked) in files.iter().zip(untracked) {
        if file.is_empty() {
            continue;
        }
        guard.path(file)?;
        if *is_untracked {
            if !none_indexed && !indexed_entries(repo, &[file])?.is_empty() {
                return Err(format!("__DISCARD_TRACKED_AS_UNTRACKED__|{file}"));
            }
            to_clean.push(file.as_str());
        } else {
            tracked.push(file.as_str());
        }
    }
    if !tracked.is_empty()
        && !(scans_whole_index(repo, tracked.len()) && restore_in_bulk(repo, &tracked, from_head) == Ok(true))
    {
        let mut args = vec!["--literal-pathspecs", "restore"];
        if from_head {
            args.extend(["--source=HEAD", "--staged"]);
        }
        args.push("--worktree");
        let path_bytes: usize = tracked.iter().map(|file| file.len() + 1).sum();
        if path_bytes <= 12 * 1024 {
            args.push("--");
            args.extend(tracked);
            run_git(repo, &args)?;
        } else {
            args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
            patch_batch::git_input(repo, &args, &nul_terminated(&tracked))?;
        }
    }
    if !to_clean.is_empty() {
        // Git clean protects ignored files and embedded repositories, and
        // unlinks a symlink instead of following it during recursive removal.
        let mut args = vec!["--literal-pathspecs", "clean", "-f", "-d", "--"];
        args.extend(to_clean);
        run_git(repo, &args)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn git_discard_worktree_changes(
    path: String,
    files: Vec<String>,
    untracked: Vec<bool>,
    expected_fingerprints: Option<Vec<String>>,
) -> Result<(), String> {
    spawn_git(move || {
        discard_files_impl(
            &PathBuf::from(&path),
            &files,
            &untracked,
            false,
            expected_fingerprints.as_deref(),
        )
    })
    .await
}

#[tauri::command]
pub async fn git_restore_files_at_commit(
    path: String,
    commit: String,
    files: Vec<String>,
) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        if commit.trim().is_empty() {
            return Err(required(Label::CommitHash));
        }
        let commit = file_reads::commit_revision(&repo, &commit)?;
        if files.is_empty() {
            return Ok(());
        }
        let guard = WorktreePathGuard::new(&repo)?;
        // Validate the complete batch before checkout updates either the index
        // or the working tree. Leaf links are safe: Git replaces the link itself.
        for file in &files {
            let absolute = guard.path(file)?;
            for parent in absolute.ancestors().skip(1) {
                if parent == guard.root {
                    break;
                }
                match std::fs::symlink_metadata(parent) {
                    Ok(metadata) if metadata.file_type().is_symlink() || !metadata.is_dir() => {
                        return Err(format!("__INVALID_WORKTREE_PATH__|{file}"));
                    }
                    Err(error) if error.kind() != std::io::ErrorKind::NotFound => {
                        return Err(error.to_string())
                    }
                    _ => {}
                }
            }
        }
        let mut args = vec!["--literal-pathspecs", "checkout", &commit, "--"];
        args.extend(files.iter().map(String::as_str));
        run_git(&repo, &args)?;
        Ok(())
    })
    .await
}

fn nul_terminated(files: &[impl AsRef<str>]) -> String {
    let mut list = String::with_capacity(files.iter().map(|file| file.as_ref().len() + 1).sum());
    for file in files {
        list.push_str(file.as_ref());
        list.push('\0');
    }
    list
}

fn run_index_paths(repo: &PathBuf, command: &[&str], files: &[String]) -> Result<(), String> {
    // Keep small selections readable in the command log. Large selections use
    // one Git index transaction regardless of the OS command-line size limit.
    let mut path_bytes = 0;
    for file in files {
        if file.is_empty() || file.as_bytes().contains(&0) {
            return Err(format!("__INVALID_WORKTREE_PATH__|{file}"));
        }
        path_bytes += file.len() + 1;
    }
    let mut args = vec!["--literal-pathspecs"];
    args.extend_from_slice(command);
    if path_bytes <= 12 * 1024 {
        args.push("--");
        args.extend(files.iter().map(String::as_str));
        run_git(repo, &args)?;
    } else {
        args.extend(["--pathspec-from-file=-", "--pathspec-file-nul"]);
        patch_batch::git_input(repo, &args, &nul_terminated(files))?;
    }
    Ok(())
}

fn is_bulk(repo: &Path, files: usize, cost: u64) -> bool {
    std::env::var_os("GIT_INDEX_FILE").is_none()
        && private_git_dir(repo).is_ok_and(|dir| {
            std::fs::metadata(dir.join("index")).is_ok_and(|index| index.len() * files as u64 >= cost)
                && !dir.join("info/sparse-checkout").exists()
        })
}

pub(super) fn scans_whole_index(repo: &Path, files: usize) -> bool {
    files >= BULK_SCAN_FILES && is_bulk(repo, files, BULK_SCAN_COST) && is_worktree_root(repo)
}

fn plain_index_files<'a>(repo: &PathBuf, files: &'a [String]) -> Result<HashSet<&'a str>, String> {
    let selected: HashSet<&str> = files.iter().map(String::as_str).collect();
    let mut plain = HashSet::new();
    stream_git(repo, &["ls-files", "--stage", "-v", "-z"], |mut input| {
        let mut record = Vec::new();
        while input.read_until(0, &mut record).map_err(|error| error.to_string())? > 0 {
            if let Some(path) = std::str::from_utf8(&record)
                .ok()
                .filter(|record| record.starts_with("H 100"))
                .and_then(|record| record.strip_suffix('\0')?.split_once(" 0\t"))
                .and_then(|(_, path)| selected.get(path))
            {
                plain.insert(*path);
            }
            record.clear();
        }
        Ok(())
    })?;
    plain.retain(|path| match std::fs::symlink_metadata(repo.join(path)) {
        Ok(metadata) => metadata.is_file(),
        Err(error) => matches!(error.kind(), std::io::ErrorKind::NotFound | std::io::ErrorKind::NotADirectory),
    });
    Ok(plain)
}

fn restore_index(index: &Path, before: &[u8]) -> std::io::Result<()> {
    if std::fs::read(index)? == before {
        return Ok(());
    }
    let lock = index.with_extension("lock");
    let write = (|| -> std::io::Result<()> {
        let mut file = std::fs::File::create_new(&lock)?;
        file.write_all(before)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(err) = write {
        let _ = std::fs::remove_file(&lock);
        return Err(err);
    }
    if let Err(err) = std::fs::rename(&lock, index) {
        let _ = std::fs::remove_file(&lock);
        return Err(err);
    }
    Ok(())
}

fn stage_paths(repo: &PathBuf, files: &[String]) -> Result<(), String> {
    let plain = if is_bulk(repo, files.len(), BULK_STAGE_COST) {
        plain_index_files(repo, files).unwrap_or_default()
    } else {
        HashSet::new()
    };
    if plain.is_empty() {
        return run_index_paths(repo, &["add"], files);
    }
    let (tracked, rest): (Vec<_>, Vec<_>) = files.iter().cloned().partition(|file| plain.contains(file.as_str()));
    let index = private_git_dir(repo)?.join("index");
    let before = if rest.is_empty() {
        None
    } else {
        Some(std::fs::read(&index).map_err(|e| e.to_string())?)
    };
    let staged = (rest.is_empty() || run_index_paths(repo, &["add"], &rest).is_ok())
        && patch_batch::git_input(repo, &["update-index", "--remove", "-z", "--stdin"], &nul_terminated(&tracked)).is_ok();
    if staged {
        return Ok(());
    }
    if let Some(before) = before {
        restore_index(&index, &before).map_err(|e| e.to_string())?;
    }
    run_index_paths(repo, &["add"], files)
}

#[tauri::command]
pub async fn stage_files(path: String, files: Vec<String>) -> Result<(), String> {
    spawn_git(move || {
        if files.is_empty() {
            return Ok(());
        }
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        stage_paths(&repo, &files)
    })
    .await
}

pub(super) fn selected_by<'a>(selected: &HashSet<&'a str>, path: &str) -> Option<&'a str> {
    let mut candidate = path;
    loop {
        if let Some(file) = selected.get(candidate) {
            return Some(file);
        }
        candidate = candidate.rsplit_once('/')?.0;
    }
}

fn may_select(selected: &HashSet<&str>, path: &[u8]) -> bool {
    std::str::from_utf8(path).map_or(true, |path| selected_by(selected, path).is_some())
}

pub(super) fn next_field<'a>(input: &mut impl BufRead, field: &'a mut Vec<u8>) -> Result<Option<&'a [u8]>, String> {
    field.clear();
    input.read_until(0, field).map_err(|error| error.to_string())?;
    Ok(field.strip_suffix(b"\0"))
}

fn has_skip_worktree(repo: &PathBuf, selected: &HashSet<&str>) -> Result<bool, String> {
    stream_git(repo, &["ls-files", "-v", "-z"], |mut input| {
        let (mut field, mut found) = (Vec::new(), false);
        while let Some(record) = next_field(&mut input, &mut field)? {
            found |= matches!(record, [b'S' | b's', b' ', path @ ..] if may_select(selected, path));
        }
        Ok(found)
    })
}

type Selection<'a> = (String, HashSet<&'a str>);

fn index_records<'a>(repo: &PathBuf, selected: &HashSet<&'a str>) -> Result<Selection<'a>, String> {
    let args = [
        "diff-index", "--cached", "--raw", "--no-abbrev", "--no-renames", "--ignore-submodules=none",
        "--ita-visible-in-index", "-z", "HEAD", "--",
    ];
    stream_git(repo, &args, |mut input| {
        let (mut entry, mut path) = (Vec::new(), Vec::new());
        let (mut records, mut matched) = (String::new(), HashSet::new());
        while let Some(entry) = next_field(&mut input, &mut entry)? {
            let path = next_field(&mut input, &mut path)?.ok_or("Truncated index comparison")?;
            let path = std::str::from_utf8(path).map_err(|error| error.to_string())?;
            let Some(file) = selected_by(selected, path) else {
                continue;
            };
            let entry = std::str::from_utf8(entry).map_err(|error| error.to_string())?;
            let [mode, _, oid, ..] = entry.trim_start_matches(':').split(' ').collect::<Vec<_>>()[..] else {
                return Err("Unexpected index comparison".into());
            };
            records.extend([mode, " ", oid, "\t", path, "\0"]);
            matched.insert(file);
        }
        Ok((records, matched))
    })
}

fn indexed_paths<'a>(repo: &PathBuf, selected: &HashSet<&'a str>) -> Result<Selection<'a>, String> {
    stream_git(repo, &["ls-files", "--cached", "-z"], |mut input| {
        let (mut path, mut paths, mut matched) = (Vec::new(), String::new(), HashSet::new());
        while let Some(path) = next_field(&mut input, &mut path)? {
            let path = std::str::from_utf8(path).map_err(|error| error.to_string())?;
            if let Some(file) = selected_by(selected, path) {
                paths.extend([path, "\0"]);
                matched.insert(file);
            }
        }
        Ok((paths, matched))
    })
}

fn unstage_in_bulk(repo: &PathBuf, files: &[String]) -> Result<bool, String> {
    let selected: HashSet<&str> = files.iter().map(String::as_str).collect();
    let (update, (input, matched)) = match index_records(repo, &selected) {
        Ok(_) if has_skip_worktree(repo, &selected)? => return Ok(false),
        Ok(changes) => (&["update-index", "-z", "--index-info"][..], changes),
        Err(error) => {
            repo_log::unborn_branch(repo, &error)?;
            (&["update-index", "--force-remove", "-z", "--stdin"][..], indexed_paths(repo, &selected)?)
        }
    };
    if selected.iter().any(|file| !matched.contains(file) && !file_snapshot::is_plain(file)) {
        return Ok(false);
    }
    patch_batch::git_input(repo, update, &input)?;
    let _ = run_git(repo, &["update-index", "-q", "--unmerged", "--refresh"]);
    Ok(true)
}

fn unstage_paths(repo: &PathBuf, files: &[String]) -> Result<(), String> {
    if scans_whole_index(repo, files.len()) && unstage_in_bulk(repo, files) == Ok(true) {
        return Ok(());
    }
    run_index_paths(repo, &["reset"], files)
}

#[tauri::command]
pub async fn unstage_files(path: String, files: Vec<String>) -> Result<(), String> {
    spawn_git(move || {
        if files.is_empty() {
            return Ok(());
        }
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        unstage_paths(&repo, &files)
    })
    .await
}

/// Apply a unified-diff patch to the git index (staging individual hunks/lines).
fn apply_patch_to_index(repo: &PathBuf, patch: &str, reverse: bool) -> Result<(), String> {
    let lock = repo_mutation_mutex(repo)?;
    let _guard = lock.lock().map_err(|e| e.to_string())?;
    let mut cmd = git_command();
    cmd.arg("-C").arg(repo);
    cmd.arg("apply");
    cmd.arg("--cached");
    cmd.arg("--whitespace=nowarn");
    if reverse {
        cmd.arg("--reverse");
    }
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| coded!(GitStartFailed, error = e))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(patch.as_bytes())
            .map_err(|e| coded!(GitPatchWriteFailed, error = e))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| coded!(GitWaitFailed, error = e))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            coded!(GitApplyFailed)
        } else {
            err
        });
    }
    Ok(())
}

/// Stage individual lines/hunks from the working tree into the index.
/// `patch` is a unified diff patch string (subset of `git diff` output).
#[tauri::command]
pub async fn stage_hunk(path: String, patch: String) -> Result<(), String> {
    spawn_git(move || apply_patch_to_index(&PathBuf::from(&path), &patch, false)).await
}

/// Unstage individual lines/hunks from the index (revert to HEAD).
/// `patch` is a unified diff patch string (subset of `git diff --cached` output).
#[tauri::command]
pub async fn unstage_hunk(path: String, patch: String) -> Result<(), String> {
    spawn_git(move || apply_patch_to_index(&PathBuf::from(&path), &patch, true)).await
}

fn apply_patch_to_worktree(repo: &PathBuf, patch: &str, reverse: bool) -> Result<(), String> {
    let lock = repo_mutation_mutex(repo)?;
    let _guard = lock.lock().map_err(|e| e.to_string())?;
    let mut cmd = git_command();
    cmd.arg("-C").arg(repo);
    cmd.arg("apply");
    cmd.arg("--whitespace=nowarn");
    if reverse {
        cmd.arg("--reverse");
    }
    cmd.stdin(Stdio::piped());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| coded!(GitStartFailed, error = e))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(patch.as_bytes())
            .map_err(|e| coded!(GitPatchWriteFailed, error = e))?;
    }

    let output = child
        .wait_with_output()
        .map_err(|e| coded!(GitWaitFailed, error = e))?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if err.is_empty() {
            coded!(GitApplyFailed)
        } else {
            err
        });
    }
    Ok(())
}

/// Discard individual lines/hunks from the working tree (revert to index state).
/// The frontend builds a discard-specific patch (not a reversed staging patch),
/// so this applies it normally (no --reverse) directly to the working tree.
#[tauri::command]
pub async fn discard_hunk(path: String, patch: String) -> Result<(), String> {
    spawn_git(move || apply_patch_to_worktree(&PathBuf::from(&path), &patch, false)).await
}

#[cfg(all(test, unix))]
#[path = "../../tests/common/mod.rs"]
mod common;

#[cfg(all(test, unix))]
mod tests {
    use super::common::TestRepo;
    use super::*;

    #[tokio::test]
    async fn bulk_staging_leaves_the_same_index_as_git_add() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let prepare = |tag: &str| {
            let repo = TestRepo::new(tag);
            for n in 0..1000 {
                repo.write(&format!("src/{n:04}.txt"), "old\n");
            }
            for file in ["crlf.dat", "gone.txt", "mode.sh", "link.txt", "dir.txt", "tree/leaf.txt", "assumed.txt", "-[a].txt", "ü.txt"] {
                repo.write(file, "old\n");
            }
            repo.write(".gitattributes", "*.dat text eol=crlf\n");
            repo.git(&["add", "."]);
            repo.git(&["commit", "-qm", "initial"]);
            for n in 0..900 {
                repo.write(&format!("src/{n:04}.txt"), "new\n");
            }
            for n in 900..950 {
                std::fs::remove_file(repo.path.join(format!("src/{n:04}.txt"))).unwrap();
            }
            for file in ["gone.txt", "link.txt", "dir.txt", "tree/leaf.txt"] {
                std::fs::remove_file(repo.path.join(file)).unwrap();
            }
            std::fs::remove_dir(repo.path.join("tree")).unwrap();
            std::fs::set_permissions(repo.path.join("mode.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
            symlink("gone.txt", repo.path.join("link.txt")).unwrap();
            repo.git(&["update-index", "--assume-unchanged", "assumed.txt"]);
            for (file, content) in [
                ("crlf.dat", "one\r\ntwo\r\n"),
                ("assumed.txt", "new\n"),
                ("-[a].txt", "new\n"),
                ("ü.txt", "new\n"),
                ("dir.txt/inner.txt", "new\n"),
                ("tree", "new\n"),
                ("untracked.txt", "new\n"),
                ("intent.txt", "new\n"),
                ("outside.txt", "not selected\n"),
            ] {
                repo.write(file, content);
            }
            repo.git(&["add", "--intent-to-add", "intent.txt"]);
            repo
        };
        let mut files: Vec<String> = (0..950).map(|n| format!("src/{n:04}.txt")).collect();
        files.extend(
            ["crlf.dat", "gone.txt", "mode.sh", "link.txt", "dir.txt", "tree/leaf.txt", "tree", "assumed.txt", "-[a].txt", "ü.txt", "untracked.txt", "intent.txt"]
                .map(String::from),
        );

        let (bulk, plain) = (prepare("stage-bulk"), prepare("stage-plain"));
        assert!(is_bulk(&bulk.path, files.len(), BULK_STAGE_COST));
        let eligible = plain_index_files(&bulk.path, &files).unwrap();
        let handed_to_git_add = files.iter().filter(|file| !eligible.contains(file.as_str())).collect::<Vec<_>>();
        assert_eq!(handed_to_git_add, ["link.txt", "dir.txt", "tree", "assumed.txt", "untracked.txt"]);
        stage_files(bulk.s(), files.clone()).await.unwrap();
        let mut add = vec!["--literal-pathspecs", "add", "--"];
        add.extend(files.iter().map(String::as_str));
        plain.git(&add);
        let index = |repo: &TestRepo| repo.git_out(&["ls-files", "--stage", "-v", "-z"]);
        assert_eq!(index(&bulk), index(&plain));
        assert_eq!(bulk.porcelain(), plain.porcelain());
        assert!(bulk.porcelain().contains("?? outside.txt"));

        for repo in [&bulk, &plain] {
            repo.write(".gitignore", "ignored.txt\n");
            repo.write("ignored.txt", "secret\n");
        }
        for (n, invalid) in ["missing.txt", "", "ignored.txt"].into_iter().enumerate() {
            let mut batch = files.clone();
            batch.push(invalid.into());
            for repo in [&bulk, &plain] {
                repo.write("src/0001.txt", &format!("round {n}\n"));
            }
            let bulk_error = stage_files(bulk.s(), batch.clone()).await.unwrap_err();
            let plain_error = run_index_paths(&plain.path, &["add"], &batch).unwrap_err();
            assert_eq!(bulk_error, plain_error, "{invalid}");
            assert_eq!(index(&bulk), index(&plain), "{invalid}");
            assert!(!index(&bulk).contains("ignored.txt"));
        }

        for repo in [&bulk, &plain] {
            repo.git(&["config", "core.autocrlf", "true"]);
            repo.git(&["config", "core.safecrlf", "true"]);
            repo.write("src/0002.txt", "lf\ncrlf\r\n");
            repo.write("new-untracked.txt", "clean\n");
        }
        let mut mixed_fail: Vec<String> = (0..900).map(|n| format!("src/{n:04}.txt")).collect();
        mixed_fail.push("new-untracked.txt".into());
        assert!(is_bulk(&bulk.path, mixed_fail.len(), BULK_STAGE_COST));
        let bulk_err = stage_files(bulk.s(), mixed_fail.clone()).await.unwrap_err();
        let plain_err = run_index_paths(&plain.path, &["add"], &mixed_fail).unwrap_err();
        for error in [bulk_err, plain_err] {
            assert!(error.contains("LF would be replaced by CRLF in src/"), "{error}");
        }
        assert_eq!(index(&bulk), index(&plain));
        assert!(!index(&bulk).contains("new-untracked.txt"));
    }

    #[tokio::test]
    async fn bulk_unstaging_leaves_the_same_index_as_git_reset() {
        let prepare = |tag: &str| {
            let repo = TestRepo::new(tag);
            for n in 0..40 {
                repo.write(&format!("src/{n:02}.txt"), "old\n");
            }
            for file in ["gone.txt", "mode.sh", "from.txt", "swap", "tree/leaf.txt", "both.txt", "hidden.txt", "[a].txt", "ü.txt", "stays.txt"] {
                repo.write(file, file);
            }
            repo.git(&["add", "."]);
            repo.git(&["commit", "-qm", "initial"]);
            for n in 0..30 {
                repo.write(&format!("src/{n:02}.txt"), "new\n");
            }
            for file in ["added.txt", "[a].txt", "ü.txt", "both.txt", "hidden.txt", "stays.txt"] {
                repo.write(file, "new\n");
            }
            repo.git(&["rm", "-q", "gone.txt", "swap", "tree/leaf.txt"]);
            repo.git(&["mv", "from.txt", "to.txt"]);
            repo.write("swap/inner.txt", "inner\n");
            repo.write("tree", "file\n");
            repo.git(&["add", "-A"]);
            repo.git(&["update-index", "--chmod=+x", "mode.sh"]);
            repo.git(&["update-index", "--assume-unchanged", "src/00.txt"]);
            let blob = repo.git(&["hash-object", "both.txt"]);
            let mut stages = String::new();
            for file in ["both.txt", "theirs.txt"] {
                stages.push_str(&format!("0 {}\t{file}\0", "0".repeat(40)));
                for stage in 1..=3 {
                    stages.push_str(&format!("100644 {blob} {stage}\t{file}\0"));
                }
            }
            patch_batch::git_input(&repo.path, &["update-index", "-z", "--index-info"], &stages).unwrap();
            repo.write("intent.txt", "later\n");
            repo.git(&["add", "--intent-to-add", "intent.txt"]);
            repo
        };
        let mut files: Vec<String> = (0..30).map(|n| format!("src/{n:02}.txt")).collect();
        files.extend(
            ["added.txt", "gone.txt", "mode.sh", "from.txt", "to.txt", "swap", "tree", "both.txt", "theirs.txt", "[a].txt", "ü.txt", "intent.txt"]
                .map(String::from),
        );
        let (bulk, plain) = (prepare("unstage-bulk"), prepare("unstage-plain"));
        let index = |repo: &TestRepo| repo.git_out(&["ls-files", "--stage", "-v", "-z"]);
        let staged = index(&bulk);
        assert_eq!(staged, index(&plain));

        for unmatched in ["./added.txt", ".", "", "tree/../tree"] {
            let mut batch = files.clone();
            batch.push(unmatched.into());
            assert_eq!(unstage_in_bulk(&bulk.path, &batch), Ok(false), "{unmatched}");
        }
        bulk.git(&["update-index", "--skip-worktree", "src/01.txt"]);
        assert_eq!(unstage_in_bulk(&bulk.path, &files), Ok(false));
        bulk.git(&["update-index", "--no-skip-worktree", "src/01.txt"]);
        std::fs::write(bulk.path.join(".git/index.lock"), "").unwrap();
        assert!(unstage_in_bulk(&bulk.path, &files).is_err());
        std::fs::remove_file(bulk.path.join(".git/index.lock")).unwrap();
        assert_eq!(index(&bulk), staged);

        files.extend(["src/39.txt", "missing.txt", "src/00.txt/below"].map(String::from));
        assert_eq!(unstage_in_bulk(&bulk.path, &files), Ok(true));
        run_index_paths(&plain.path, &["reset"], &files).unwrap();
        assert_ne!(index(&bulk), staged);
        assert_eq!(index(&bulk), index(&plain));
        assert_eq!(bulk.porcelain(), plain.porcelain());
        assert!(bulk.porcelain().contains("M  hidden.txt"));

        for repo in [&bulk, &plain] {
            repo.git(&["symbolic-ref", "HEAD", "refs/heads/unborn"]);
        }
        let folders = ["src", "mode.sh", "missing.txt"].map(String::from);
        assert_eq!(unstage_in_bulk(&bulk.path, &folders), Ok(true));
        run_index_paths(&plain.path, &["reset"], &folders).unwrap();
        assert_eq!(index(&bulk), index(&plain));
        assert!(!index(&bulk).contains("src/"));
        assert!(index(&bulk).contains("stays.txt"));
    }

    #[test]
    fn index_scan_finds_files_and_folders() {
        let repo = TestRepo::new("index-scan");
        repo.commit("dir/sub/a.txt", "one\n", "initial");
        for (file, indexed) in [("dir/sub/a.txt", true), ("dir", true), ("dir/sub", true), ("dir/su", false), ("a.txt", false), ("dir/sub/a.txt/b", false)] {
            assert_eq!(index_contains(&repo.path, &HashSet::from([file])), Ok(indexed), "{file}");
        }
    }

    #[test]
    fn bulk_discard_leaves_the_same_files_and_index_as_git_restore() {
        use std::os::unix::fs::{symlink, PermissionsExt};

        let names = ["edited.txt", "both.txt", "gone.txt", "folder/gone.txt", "swap.txt", "link.txt", "mode.sh", "crlf.dat", "[a].txt", "same.txt"];
        let prepare = |tag: &str| {
            let repo = TestRepo::new(tag);
            repo.write(".gitattributes", "*.dat text eol=crlf\n*.big filter=probe\n");
            for file in names.iter().chain(&["hidden.txt", "empty.txt", "outside.txt", "x.big", "removed.txt"]) {
                repo.write(file, if *file == "empty.txt" { "" } else { "one\ntwo\n" });
            }
            repo.git(&["add", "."]);
            repo.git(&["commit", "-qm", "initial"]);
            for file in ["both.txt", "mode.sh"] {
                repo.write(file, "staged\n");
                repo.git(&["add", file]);
            }
            for file in ["edited.txt", "both.txt", "crlf.dat", "[a].txt", "outside.txt", "hidden.txt", "x.big"] {
                repo.write(file, "edited\n");
            }
            for file in ["gone.txt", "folder/gone.txt", "swap.txt", "link.txt"] {
                std::fs::remove_file(repo.path.join(file)).unwrap();
            }
            std::fs::remove_dir(repo.path.join("folder")).unwrap();
            repo.write("swap.txt/inner.txt", "untracked\n");
            symlink("outside.txt", repo.path.join("link.txt")).unwrap();
            std::fs::set_permissions(repo.path.join("mode.sh"), std::fs::Permissions::from_mode(0o755)).unwrap();
            repo.write("added.txt", "new\n");
            repo.git(&["add", "added.txt"]);
            repo.git(&["rm", "-q", "--cached", "removed.txt"]);
            repo.git(&["update-index", "--assume-unchanged", "hidden.txt"]);
            repo
        };
        let state = |repo: &TestRepo| {
            let files = names.map(|file| {
                let path = repo.path.join(file);
                std::fs::symlink_metadata(&path).ok().map(|metadata| (metadata.file_type().is_file(), metadata.permissions().mode(), std::fs::read(&path).ok()))
            });
            (files, repo.git_out(&["ls-files", "--stage", "-v", "-z"]), repo.porcelain())
        };

        for from_head in [false, true] {
            let (bulk, plain) = (prepare("discard-bulk"), prepare("discard-plain"));
            let before = state(&bulk);
            let refused = |repo: &TestRepo, reason: &str| {
                assert_eq!(restore_in_bulk(&repo.path, &names, from_head), Ok(false), "{reason}");
                assert_eq!(state(repo), before, "{reason}");
            };
            for file in ["removed.txt", "hidden.txt", "empty.txt", "x.big", ".gitattributes", "missing.txt", "folder", "swap.txt/inner.txt"].into_iter().chain(from_head.then_some("added.txt")) {
                let mut batch = names.to_vec();
                batch.push(file);
                assert_eq!(restore_in_bulk(&bulk.path, &batch, from_head), Ok(false), "{file}");
                assert_eq!(state(&bulk), before, "{file}");
            }
            bulk.git(&["config", "hook.probe.command", "true"]);
            bulk.git(&["config", "hook.probe.event", "post-checkout"]);
            refused(&bulk, "configured hook");
            bulk.git(&["config", "--remove-section", "hook.probe"]);
            let hook = hooks::resolve_hooks_dir(&bulk.path).unwrap().join("post-checkout");
            std::fs::create_dir_all(hook.parent().unwrap()).unwrap();
            std::fs::write(&hook, "#!/bin/sh\n").unwrap();
            refused(&bulk, "hook file");
            std::fs::remove_file(&hook).unwrap();
            std::fs::write(bulk.path.join(".git/index.lock"), "").unwrap();
            assert!(restore_in_bulk(&bulk.path, &names, from_head).is_err());
            std::fs::remove_file(bulk.path.join(".git/index.lock")).unwrap();
            assert_eq!(state(&bulk), before);

            assert_eq!(restore_in_bulk(&bulk.path, &names, from_head), Ok(true));
            let mut restore = vec!["--literal-pathspecs", "restore", "--worktree"];
            if from_head {
                restore.extend(["--source=HEAD", "--staged"]);
            }
            restore.push("--");
            restore.extend(names);
            plain.git(&restore);
            assert_eq!(state(&bulk), state(&plain));
            assert_ne!(state(&bulk), before);
            assert_eq!(bulk.read("crlf.dat"), "one\r\ntwo\r\n");
            assert_eq!(bulk.read("both.txt"), if from_head { "one\ntwo\n" } else { "staged\n" });
            assert_eq!(bulk.read("outside.txt"), "edited\n");
        }
    }

    #[test]
    fn a_failed_bulk_discard_falls_back_to_the_git_restore_result() {
        use std::os::unix::fs::PermissionsExt;

        let repo = TestRepo::new("discard-denied");
        for file in ["locked/a.txt", "open.txt"] {
            repo.commit(file, "one\n", file);
            repo.write(file, "two\n");
        }
        let locked = repo.path.join("locked");
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o555)).unwrap();
        let failed = restore_in_bulk(&repo.path, &["locked/a.txt", "open.txt"], true);
        std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(failed.is_err());
        assert_eq!(repo.read("locked/a.txt"), "two\n");
    }
}
