use super::commit_scan::stream_git;
use super::*;
use std::collections::HashSet;
use std::io::BufRead;

const BULK_STAGE_COST: u64 = 64 * 1024 * 1024;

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
    let none_indexed = file_snapshot::path_batches(&claimed_untracked)
        .into_iter()
        .all(|batch| indexed_entries(repo, batch).is_ok_and(|entries| entries.is_empty()));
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
    if !tracked.is_empty() {
        let mut args = vec!["--literal-pathspecs", "restore"];
        if from_head {
            args.extend(["--source=HEAD", "--staged"]);
        }
        args.extend(["--worktree", "--"]);
        args.extend(tracked);
        run_git(repo, &args)?;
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

fn nul_terminated(files: &[String]) -> String {
    let mut list = String::with_capacity(files.iter().map(|file| file.len() + 1).sum());
    for file in files {
        list.push_str(file);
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

fn is_bulk(repo: &Path, files: &[String]) -> bool {
    std::env::var_os("GIT_INDEX_FILE").is_none()
        && private_git_dir(repo).is_ok_and(|dir| {
            std::fs::metadata(dir.join("index")).is_ok_and(|index| index.len() * files.len() as u64 >= BULK_STAGE_COST)
                && !dir.join("info/sparse-checkout").exists()
        })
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
    let plain = if is_bulk(repo, files) {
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

#[tauri::command]
pub async fn unstage_files(path: String, files: Vec<String>) -> Result<(), String> {
    spawn_git(move || {
        if files.is_empty() {
            return Ok(());
        }
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        run_index_paths(&repo, &["reset"], &files)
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
        assert!(is_bulk(&bulk.path, &files));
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
        assert!(is_bulk(&bulk.path, &mixed_fail));
        let bulk_err = stage_files(bulk.s(), mixed_fail.clone()).await.unwrap_err();
        let plain_err = run_index_paths(&plain.path, &["add"], &mixed_fail).unwrap_err();
        assert_eq!(bulk_err, plain_err);
        assert_eq!(index(&bulk), index(&plain));
        assert!(!index(&bulk).contains("new-untracked.txt"));
    }
}
