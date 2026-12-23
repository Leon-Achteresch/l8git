use super::*;

#[derive(Serialize)]
pub struct FileDiffResponse {
    staged: Option<String>,
    unstaged: Option<String>,
    untracked_plain: Option<String>,
    is_binary: bool,
    fingerprint: Option<String>,
}

#[tauri::command]
pub async fn repo_staged_diff(path: String) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        run_git(&repo, &["diff", "--cached", "--no-color"])
    })
    .await
}

#[tauri::command]
pub async fn repo_file_diff(
    path: String,
    file: String,
    untracked: bool,
    include_fingerprint: Option<bool>,
) -> Result<FileDiffResponse, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        let paths = WorktreePathGuard::new(&repo)?;
        let before = if include_fingerprint.unwrap_or(false) {
            Some(file_snapshot::file_snapshot(&paths, &repo, &file)?)
        } else {
            None
        };
        let unstaged_only = before.as_ref().is_some_and(|before| before.index_matches_head());
        let mut response = file_diff_impl(&paths, &repo, &file, untracked, unstaged_only)?;
        if let Some(before) = before.map(|before| before.token) {
            if file_snapshot::guarded_fingerprint(&paths, &repo, &file)? != before {
                return Err(format!("__FILE_CHANGED__|{file}"));
            }
            response.fingerprint = Some(before);
        }
        Ok(response)
    })
    .await
}

const UNTRACKED_PREVIEW_BYTES: usize = 256 * 1024;
const UNTRACKED_PREVIEW_LINES: usize = 2000;

#[derive(Default, Serialize)]
pub struct UntrackedFilePreview {
    text: Option<String>,
    is_binary: bool,
    truncated: bool,
}

#[tauri::command]
pub async fn repo_untracked_file_preview(path: String, file: String) -> Result<UntrackedFilePreview, String> {
    spawn_git(move || read_untracked_file(&WorktreePathGuard::new(&PathBuf::from(path))?, &file, true)).await
}

fn read_untracked_file(guard: &WorktreePathGuard, file: &str, preview_only: bool) -> Result<UntrackedFilePreview, String> {
    use std::io::Read;

    let abs = guard.path(file)?;
    let metadata = std::fs::symlink_metadata(&abs).map_err(|e| coded!(FileReadFailed, error = e))?;
    let binary = || UntrackedFilePreview { is_binary: true, ..Default::default() };
    if metadata.is_dir() {
        return Ok(binary());
    }
    let bytes = if metadata.file_type().is_symlink() {
        file_reads::guarded_link_text(guard, file)?
    } else if metadata.is_file() {
        let mut input = file_reads::open_guarded_file(guard, file)?;
        let mut bytes = Vec::new();
        (&mut input).take(8000).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        if looks_binary(&bytes) {
            return Ok(binary());
        }
        let remaining = if preview_only { (UNTRACKED_PREVIEW_BYTES + 1 - bytes.len()) as u64 } else { u64::MAX };
        input.take(remaining).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
        bytes
    } else {
        return Err(format!("Cannot preview special file: {file}"));
    };
    let mut text = decode_git_text(bytes);
    let mut truncated = false;
    if preview_only {
        let mut end = text.len().min(UNTRACKED_PREVIEW_BYTES);
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        if let Some(newline) = memchr::memchr_iter(b'\n', &text.as_bytes()[..end]).nth(UNTRACKED_PREVIEW_LINES - 1) {
            end = newline + 1;
        }
        truncated = end < text.len();
        text.truncate(end);
    }
    Ok(UntrackedFilePreview { text: Some(text), is_binary: false, truncated })
}

fn file_diff_impl(
    guard: &WorktreePathGuard,
    repo: &PathBuf,
    file: &str,
    untracked: bool,
    unstaged_only: bool,
) -> Result<FileDiffResponse, String> {
    if untracked {
        let full = read_untracked_file(guard, file, false)?;
        return Ok(FileDiffResponse {
            staged: None,
            unstaged: None,
            untracked_plain: full.text,
            is_binary: full.is_binary,
            fingerprint: None,
        });
    }
    guard.path(file)?;
    let diff = |source: &[&str]| {
        let mut args = vec!["--literal-pathspecs", "diff"];
        args.extend(source);
        args.extend([
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
            "--submodule=short",
            "--",
            file,
        ]);
        run_git(repo, &args)
    };
    let (staged, unstaged) = std::thread::scope(|scope| {
        let staged = (!unstaged_only).then(|| scope.spawn(|| diff(&["--cached"])));
        let unstaged = diff(&[]);
        (staged.map(|staged| staged.join()), unstaged)
    });
    let staged = match staged {
        Some(staged) => staged.map_err(|_| "staged diff thread panicked")??,
        None => String::new(),
    };
    let unstaged = unstaged?;
    let staged_nonempty = (!staged.trim().is_empty()).then_some(staged);
    let unstaged_nonempty = (!unstaged.trim().is_empty()).then_some(unstaged);
    let is_binary = [staged_nonempty.as_deref(), unstaged_nonempty.as_deref()]
        .into_iter()
        .flatten()
        .any(diff_reports_binary);
    if is_binary {
        return Ok(FileDiffResponse {
            staged: None,
            unstaged: None,
            untracked_plain: None,
            is_binary: true,
            fingerprint: None,
        });
    }
    Ok(FileDiffResponse {
        staged: staged_nonempty,
        unstaged: unstaged_nonempty,
        untracked_plain: None,
        is_binary: false,
        fingerprint: None,
    })
}

#[tauri::command]
pub async fn repo_read_file(path: String, file: String) -> Result<String, String> {
    spawn_git(move || {
        use std::io::Read;
        let mut input = open_worktree_file(&PathBuf::from(&path), &file)?;
        let mut content = String::new();
        input
            .read_to_string(&mut content)
            .map_err(|e| coded!(FileReadFailed, error = e))?;
        Ok(content)
    })
    .await
}

#[derive(serde::Deserialize)]
pub struct WriteFilePrecondition {
    pub content: String,
    pub head: Option<String>,
    pub branch: Option<String>,
}

fn write_reviewed_file(
    repo: &PathBuf,
    file: &str,
    content: &str,
    expected: &WriteFilePrecondition,
) -> Result<(), String> {
    use std::io::{BufRead, BufReader, Seek, Write};

    if let Some(head) = &expected.head {
        if !resolve_git_commit(repo, "HEAD")?.eq_ignore_ascii_case(head) {
            return Err("__HEAD_CHANGED__".into());
        }
    }
    if let Some(branch) = &expected.branch {
        let current = run_git(repo, &["symbolic-ref", "--quiet", "HEAD"]).unwrap_or_default();
        if current.trim_end_matches(['\r', '\n']) != format!("refs/heads/{branch}") {
            return Err("__BRANCH_CHANGED__".into());
        }
    }
    let mut handle = file_reads::open_worktree_file_for_update(repo, file)?;
    let mut reader = BufReader::new(&mut handle);
    let mut remaining = expected.content.as_bytes();
    loop {
        let chunk = reader
            .fill_buf()
            .map_err(|e| coded!(FileReadFailed, error = e))?;
        if chunk.is_empty() {
            break;
        }
        let Some(rest) = remaining.strip_prefix(chunk) else {
            return Err(coded!(FileChangedMeanwhile));
        };
        remaining = rest;
        let length = chunk.len();
        reader.consume(length);
    }
    if !remaining.is_empty() {
        return Err(coded!(FileChangedMeanwhile));
    }
    if expected.content == content {
        return Ok(());
    }

    // Keep the verified handle, permissions and hard links through the write.
    let mut replace = |bytes: &[u8]| -> std::io::Result<()> {
        handle.rewind()?;
        handle.write_all(bytes)?;
        handle.set_len(bytes.len() as u64)
    };
    if let Err(error) = replace(content.as_bytes()) {
        replace(expected.content.as_bytes()).map_err(|e| coded!(FileWriteFailed, error = e))?;
        return Err(coded!(FileWriteFailed, error = error));
    }
    Ok(())
}

#[tauri::command]
pub async fn repo_write_file(
    path: String,
    file: String,
    content: String,
    expected: Option<WriteFilePrecondition>,
) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        if let Some(expected) = expected {
            return write_reviewed_file(&repo, &file, &content, &expected);
        }
        let abs = WorktreePathGuard::new(&repo)?.regular_file(&file)?;
        std::fs::write(&abs, content).map_err(|e| coded!(FileWriteFailed, error = e))
    })
    .await
}

#[tauri::command]
pub async fn repo_file_content_at(
    path: String,
    file: String,
    treeish: String,
) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let revision = (!treeish.is_empty()).then_some(treeish.as_str());
        if let Some(revision) = revision.filter(|revision| !revision.chars().any(char::is_control)) {
            let commit = format!("{}^{{commit}}", revision.trim());
            let literal = format!("./{}", file_reads::file_path(&file)?);
            match tree_blob(&repo, &commit, &literal, u64::MAX) {
                Some(TreeBlob::Found { bytes, .. }) => return Ok(decode_git_text(bytes)),
                Some(TreeBlob::Missing) => return Ok(String::new()),
                _ => {}
            }
        }
        match git_file_blob_oid(&repo, revision, &file)? {
            Some(oid) => run_git(&repo, &["cat-file", "-p", &oid]),
            None => Ok(String::new()),
        }
    })
    .await
}

#[derive(Serialize)]
pub struct CommitChangedFile {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub previous_path: Option<String>,
    pub untracked: bool,
    pub path: String,
    pub additions: u32,
    pub deletions: u32,
    pub binary: bool,
}

impl CommitChangedFile {
    pub(super) fn from_numstat((path, stat): (String, NumStat)) -> Self {
        Self {
            path,
            previous_path: stat.previous_path,
            additions: stat.additions,
            deletions: stat.deletions,
            binary: stat.binary,
            untracked: false,
        }
    }
}

#[derive(Serialize)]
pub struct CommitInspectResponse {
    pub header: String,
    pub files: Vec<CommitChangedFile>,
    pub file_stats_unavailable: bool,
}

fn run_local_git(repo: &PathBuf, args: &[&str]) -> Result<String, String> {
    run_git_command(crate::cmd::local_git_command(), repo, args)
}

pub(crate) fn is_full_hash(revision: &str) -> bool {
    matches!(revision.len(), 40 | 64) && revision.bytes().all(|byte| byte.is_ascii_hexdigit())
}

pub(crate) fn commit_with_parent(repo: &PathBuf, revision: &str) -> Result<(String, Option<String>), String> {
    let parents = |revision: &str| {
        let line = run_local_git(repo, &["rev-list", "--parents", "-n", "1", revision, "--"])?;
        let mut hashes = line.split_whitespace().map(str::to_owned);
        Ok::<_, String>((hashes.next(), hashes.next()))
    };
    if is_full_hash(revision) {
        if let Ok((Some(commit), parent)) = parents(&format!("{revision}^{{commit}}")) {
            return Ok((commit, parent));
        }
    }
    let commit = file_reads::commit_revision_with(crate::cmd::local_git_command(), repo, revision)?;
    let (_, parent) = parents(&commit)?;
    Ok((commit, parent))
}

fn show_commit(repo: &PathBuf, commit: &str, stats: &[&str]) -> Result<String, String> {
    let mut args = vec![
        "-c",
        "log.showRoot=true",
        "-c",
        "diff.algorithm=default",
        "-c",
        "diff.relative=false",
        "-c",
        "diff.ignoreSubmodules=none",
        "show",
        "--no-color",
        "--no-notes",
        "--no-ext-diff",
        "--no-textconv",
        COMMIT_TEXT_ENCODING,
        "--format=fuller",
    ];
    args.extend(stats);
    args.extend([commit, "--"]);
    run_local_git(repo, &args)
}

fn numstat_path(record: &str) -> Option<&str> {
    fn after_count(text: &str) -> Option<&str> {
        let digits = text.trim_start_matches(|c: char| c.is_ascii_digit());
        let rest = if digits.len() < text.len() { digits } else { text.strip_prefix('-')? };
        rest.strip_prefix('\t')
    }
    after_count(after_count(record)?)
}

fn split_numstat(raw: &str) -> Option<(String, &str)> {
    let mut start = 0;
    while numstat_path(&raw[start..]).is_none() {
        match raw[start..].find(['\n', '\0']) {
            Some(end) => start += end + 1,
            None => return Some((raw.replace('\0', "\n"), "")),
        }
    }
    let mut rest = &raw[start..];
    while let Some(path) = numstat_path(rest) {
        let names = if path.starts_with('\0') { 3 } else { 1 };
        rest = path.splitn(names + 1, '\0').nth(names)?;
    }
    let header = raw[..start].strip_suffix('\0').map_or_else(|| raw[..start].into(), |header| format!("{header}\n"));
    Some((header + rest, &raw[start..raw.len() - rest.len()]))
}

#[tauri::command]
pub async fn repo_commit_inspect(
    path: String,
    commit: String,
) -> Result<CommitInspectResponse, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        if commit.trim().is_empty() {
            return Err(required(Label::CommitRef));
        }
        let commit = if is_full_hash(&commit) {
            format!("{commit}^{{commit}}")
        } else {
            file_reads::commit_revision_with(crate::cmd::local_git_command(), &repo, &commit)?
        };
        let shown = show_commit(&repo, &commit, &["--stat=200", "--numstat", "-z", "-M"]);
        let (header, stats, file_stats_unavailable) = match shown {
            Ok(raw) => {
                let (header, numstat) = split_numstat(&raw).ok_or("Incomplete Git commit statistics")?;
                (header, parse_numstat(numstat), false)
            }
            Err(stat_error) => {
                // The trees can still name changes when Git cannot read their contents.
                // Skip similarity detection: it would need the same unavailable blobs.
                let commit = commit.trim_end_matches("^{commit}");
                let (commit, parent) = commit_with_parent(&repo, commit)?;
                let paths = run_local_git(
                    &repo,
                    &[
                        "diff-tree",
                        "-r",
                        "--no-commit-id",
                        "-z",
                        "--name-only",
                        "--no-renames",
                        parent.as_deref().unwrap_or("--root"),
                        &commit,
                    ],
                )
                .map_err(|_| stat_error)?;
                let stats = paths
                    .split_terminator('\0')
                    .map(|path| (path.to_string(), NumStat::default()))
                    .collect();
                (show_commit(&repo, &commit, &["--no-patch"])?, stats, true)
            }
        };
        let mut files: Vec<CommitChangedFile> = stats
            .into_iter()
            .map(CommitChangedFile::from_numstat)
            .collect();
        files.sort_by(|a, b| a.path.cmp(&b.path));
        Ok(CommitInspectResponse {
            header: header.trim().to_string(),
            files,
            file_stats_unavailable,
        })
    })
    .await
}

#[derive(Serialize)]
pub struct CommitFileDiffResponse {
    pub diff: Option<String>,
    pub is_binary: bool,
}

fn is_missing_promisor_blob(repo: &PathBuf, commit: &str, file: &str, oid: &str) -> bool {
    // A bare missing OID can be ignored as an input revision, even with
    // allow-promisor. Visit the blob through its pinned commit and literal path
    // so Git checks whether an unavailable object encountered there is promised.
    let probe = |mode| {
        run_git_command_output(
            crate::cmd::local_git_command(),
            repo,
            &[
                "--literal-pathspecs",
                "rev-list",
                "--objects",
                "--no-object-names",
                "--no-walk",
                mode,
                commit,
                "--",
                file,
            ],
        )
        .ok()
        .filter(|output| output.stderr.is_empty())
    };
    let missing = format!("?{oid}");
    probe("--missing=print").is_some_and(|out| {
        out.stdout
            .split(|&byte| byte == b'\n')
            .any(|line| line == missing.as_bytes())
    }) && probe("--missing=allow-promisor").is_some_and(|out| {
        out.stdout
            .split(|&byte| byte == b'\n')
            .any(|line| line == commit.as_bytes())
    })
}

fn commit_file_diff(
    repo: &PathBuf,
    revision: &str,
    file: &str,
    previous_file: Option<&str>,
) -> Result<CommitFileDiffResponse, String> {
    let file = file_reads::file_path(file)?;
    let previous = previous_file.map(file_reads::file_path).transpose()?;
    let read = |parent: &str, commit: &str| {
        // diff-tree avoids ambiguous empty --format handling on older Git for Windows.
        let mut args = vec![
            "--literal-pathspecs",
            "diff-tree",
            "-p",
            "--no-commit-id",
            "--no-color",
            "--no-ext-diff",
            "--no-textconv",
        ];
        if previous.is_some() {
            args.push("--find-renames");
        }
        args.extend([parent, commit, "--", &file]);
        args.extend(previous.as_deref());
        let output = run_git_command_output(crate::cmd::local_git_command(), repo, &args)?;
        // Git can return success with a partial patch and a read diagnostic.
        if !output.stderr.is_empty() {
            return Err(merged_failure_message(
                "",
                &String::from_utf8_lossy(&output.stderr),
            ));
        }
        Ok(decode_git_text(output.stdout))
    };
    let direct = is_full_hash(revision)
        .then(|| read(&format!("{revision}^1"), &format!("{revision}^{{commit}}")).ok())
        .flatten();
    let diff = match direct {
        Some(diff) => diff,
        None => {
            let (commit, parent) = commit_with_parent(repo, revision)?;
            read(parent.as_deref().unwrap_or("--root"), &commit).map_err(|error| {
                let missing = [
                    Some((commit.as_str(), file.as_str())),
                    parent
                        .as_deref()
                        .map(|rev| (rev, previous.as_deref().unwrap_or(&file))),
                ]
                .into_iter()
                .flatten()
                .any(|(rev, path)| {
                    let oid = file_reads::commit_tree_blob_oid(
                        crate::cmd::local_git_command(),
                        repo,
                        rev,
                        path,
                    );
                    matches!(oid, Ok(Some(oid)) if is_missing_promisor_blob(repo, rev, path, &oid))
                });
                if missing {
                    coded!(GitMissingLocalCommitFile)
                } else {
                    error
                }
            })?
        }
    };

    if diff_reports_binary(&diff) {
        return Ok(CommitFileDiffResponse {
            diff: None,
            is_binary: true,
        });
    }
    Ok(CommitFileDiffResponse {
        diff: (!diff.trim().is_empty()).then_some(diff),
        is_binary: false,
    })
}

#[tauri::command]
pub async fn repo_commit_file_diff(
    path: String,
    commit: String,
    file: String,
    previous_file: Option<String>,
) -> Result<CommitFileDiffResponse, String> {
    spawn_git(move || {
        commit_file_diff(
            &PathBuf::from(&path),
            &commit,
            &file,
            previous_file.as_deref(),
        )
    })
    .await
}

#[derive(Serialize)]
pub struct RangeCommitsResponse {
    pub commits: Vec<Commit>,
    pub files: Vec<CommitChangedFile>,
    pub total_commits: u32,
    pub additions: u32,
    pub deletions: u32,
    pub truncated: bool,
}

const RANGE_MAX_COMMITS: usize = 400;
const RANGE_MAX_FILES: usize = 500;

fn range_commits(repo: &PathBuf, spec: &str, limit: usize) -> Result<Vec<Commit>, String> {
    let format = "--format=%H%x00%h%x00%an%x00%ae%x00%cI%x00%P%x00%s%x00%b";
    let max_count = format!("--max-count={limit}");
    let out = run_git(repo, &["log", "-z", &max_count, format, spec])?;
    let fields: Vec<&str> = out.split_terminator('\0').collect();
    Ok(fields
        .chunks_exact(8)
        .map(|parts| {
            let parents = parts[5].split_whitespace().map(|s| s.to_string()).collect();
            Commit {
                hash: parts[0].to_string(),
                short_hash: parts[1].to_string(),
                author: parts[2].to_string(),
                email: parts[3].to_string(),
                date: parts[4].to_string(),
                subject: parts[6].to_string(),
                body: parts[7].to_string(),
                parents,
                tags: Vec::new(),
                author_avatar: None,
            }
        })
        .collect())
}

fn range_log_numstat(
    repo: &PathBuf,
    spec: &str,
    limit: usize,
) -> Result<Vec<CommitChangedFile>, String> {
    let max_count = format!("--max-count={limit}");
    let out = run_git(
        repo,
        &[
            "log",
            "--no-renames",
            "--numstat",
            "-z",
            "--format=",
            &max_count,
            spec,
        ],
    )?;
    Ok(parse_numstat(&out)
        .into_iter()
        .map(CommitChangedFile::from_numstat)
        .collect())
}

fn range_diff_numstat(
    repo: &PathBuf,
    base: &str,
    head: &str,
) -> Result<Vec<CommitChangedFile>, String> {
    let out = run_git(
        repo,
        &[
            "diff",
            "--numstat",
            "-z",
            "--no-renames",
            &format!("{base}...{head}"),
        ],
    )?;
    Ok(parse_numstat(&out)
        .into_iter()
        .map(CommitChangedFile::from_numstat)
        .collect())
}

#[tauri::command]
pub async fn repo_range_commits(
    path: String,
    base: Option<String>,
    head: String,
    limit: Option<u32>,
) -> Result<RangeCommitsResponse, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let head = head.trim().to_string();
        if head.is_empty() {
            return Err(required(Label::HeadRef));
        }
        let head = resolve_git_commit(&repo, &head)?;
        let base = base
            .map(|b| b.trim().to_string())
            .filter(|b| !b.is_empty())
            .map(|b| resolve_git_commit(&repo, &b))
            .transpose()?;
        let limit = (limit.unwrap_or(60) as usize).clamp(1, RANGE_MAX_COMMITS);
        let spec = match base.as_deref() {
            Some(b) => format!("{b}..{head}"),
            None => head.clone(),
        };

        let (total_commits, commits, files) = std::thread::scope(|scope| {
            let total = scope.spawn(|| run_git(&repo, &["rev-list", "--count", &spec]));
            let commits = scope.spawn(|| range_commits(&repo, &spec, limit));
            let files = match base.as_deref() {
                Some(b) => range_diff_numstat(&repo, b, &head),
                None => range_log_numstat(&repo, &spec, limit),
            };
            (total.join(), commits.join(), files)
        });
        let total_commits = total_commits
            .map_err(|_| "commit count thread panicked")??
            .trim()
            .parse::<u32>()
            .map_err(|error| format!("Invalid Git commit count: {error}"))?;
        let commits = commits.map_err(|_| "commit range thread panicked")??;
        let mut files = files?;
        files.sort_by(|a, b| {
            (b.additions.saturating_add(b.deletions))
                .cmp(&(a.additions.saturating_add(a.deletions)))
                .then_with(|| a.path.cmp(&b.path))
        });
        let files_truncated = files.len() > RANGE_MAX_FILES;
        files.truncate(RANGE_MAX_FILES);

        let additions = files
            .iter()
            .fold(0u32, |sum, file| sum.saturating_add(file.additions));
        let deletions = files
            .iter()
            .fold(0u32, |sum, file| sum.saturating_add(file.deletions));
        Ok(RangeCommitsResponse {
            truncated: files_truncated || total_commits as usize > commits.len(),
            commits,
            files,
            total_commits,
            additions,
            deletions,
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn utf8_output_reuses_the_git_buffer_and_preserves_lossy_decoding_for_other_bytes() {
        let bytes = "diff\0Änderung\r\n".as_bytes().repeat(1024);
        let buffer = bytes.as_ptr();
        let text = decode_git_text(bytes);
        assert_eq!(text.as_ptr(), buffer);
        assert!(text.ends_with("diff\0Änderung\r\n"));
        assert_eq!(decode_git_text(vec![0xff, b'a', 0xe2, 0x82]), "�a�");
    }
    use std::{collections::BTreeMap, fs, path::Path};

    #[tokio::test]
    async fn partial_clone_commit_file_diff_stays_local_and_classifies_only_promised_blobs() {
        struct Fixture(PathBuf);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let root = Fixture(std::env::temp_dir().join(format!(
            "l8git-f59-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        )));
        fs::create_dir(&root.0).unwrap();

        fn setup_git(repo: &PathBuf, args: &[&str]) -> String {
            let mut command = crate::cmd::git_command();
            command
                .env("GIT_CONFIG_NOSYSTEM", "1")
                .env("GIT_CONFIG_GLOBAL", repo.join("nonexistent-global-config"))
                .env("GIT_ALLOW_PROTOCOL", "file")
                .env("GIT_TERMINAL_PROMPT", "0")
                .args([
                    "-c",
                    "user.name=Fixture",
                    "-c",
                    "user.email=fixture@example.invalid",
                    "-c",
                    "commit.gpgSign=false",
                ]);
            run_git_command(command, repo, args).unwrap()
        }

        fn snapshot(path: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
            fn collect(root: &Path, path: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
                for entry in fs::read_dir(path).unwrap() {
                    let entry = entry.unwrap();
                    let path = entry.path();
                    if entry.file_type().unwrap().is_dir() {
                        collect(root, &path, files);
                    } else {
                        files.insert(
                            path.strip_prefix(root).unwrap().into(),
                            fs::read(&path).unwrap(),
                        );
                    }
                }
            }
            let mut files = BTreeMap::new();
            collect(path, path, &mut files);
            files
        }

        let source = root.0.join("source");
        let partial = root.0.join("partial");
        fs::create_dir(&source).unwrap();
        setup_git(&source, &["init", "-q"]);
        setup_git(&source, &["config", "uploadpack.allowFilter", "true"]);
        fs::write(
            source.join("missing.txt"),
            "previous large line\n".repeat(64),
        )
        .unwrap();
        fs::write(source.join("present.txt"), "first\n").unwrap();
        setup_git(&source, &["add", "."]);
        setup_git(&source, &["commit", "-qm", "Fixture base"]);
        fs::write(source.join("missing.txt"), "small head\n").unwrap();
        fs::write(source.join("present.txt"), "second\n").unwrap();
        setup_git(&source, &["commit", "-qam", "Fixture tip"]);
        setup_git(
            &root.0,
            &[
                "clone",
                "-q",
                "--no-local",
                "--no-checkout",
                "--filter=blob:limit=100",
                source.to_str().unwrap(),
                partial.to_str().unwrap(),
            ],
        );

        // The tree references an unavailable parent blob and an available head
        // blob. A file-only check of the selected commit would miss this case.
        let missing = setup_git(&source, &["rev-parse", "HEAD^:missing.txt"]);
        let missing = missing.trim();
        let known = run_local_git(
            &partial,
            &[
                "rev-list",
                "--objects",
                "--no-object-names",
                "--missing=print",
                missing,
            ],
        )
        .unwrap();
        assert_eq!(known.trim(), format!("?{missing}"));
        let before = snapshot(&root.0);
        let repo = partial.to_str().unwrap().to_string();
        let detail = repo_commit_inspect(repo.clone(), "HEAD".into())
            .await
            .unwrap();
        assert!(detail.header.contains("Fixture tip"));
        assert!(detail.file_stats_unavailable);
        assert_eq!(
            detail
                .files
                .iter()
                .map(|file| file.path.as_str())
                .collect::<Vec<_>>(),
            ["missing.txt", "present.txt"],
        );
        let readable = repo_commit_file_diff(repo.clone(), "HEAD".into(), "present.txt".into(), None)
            .await
            .unwrap();
        let diff = readable.diff.unwrap();
        assert!(diff.contains("-first\n+second"));
        assert_eq!(
            repo_commit_file_diff(repo.clone(), "HEAD".into(), "missing.txt".into(), None)
                .await
                .err()
                .unwrap(),
            coded!(GitMissingLocalCommitFile),
        );
        assert_eq!(
            repo_commit_file_diff(repo.clone(), "HEAD^".into(), "missing.txt".into(), None)
                .await
                .err()
                .unwrap(),
            coded!(GitMissingLocalCommitFile),
        );
        for (revision, path) in [
            ("no-such-revision", "missing.txt"),
            ("HEAD", "../missing.txt"),
        ] {
            assert_ne!(
                repo_commit_file_diff(repo.clone(), revision.into(), path.into(), None)
                    .await
                    .err()
                    .unwrap(),
                coded!(GitMissingLocalCommitFile),
            );
        }
        assert!(
            repo_commit_file_diff(repo, "HEAD".into(), "not-in-tree".into(), None)
                .await
                .unwrap()
                .diff
                .is_none()
        );
        assert_eq!(snapshot(&root.0), before);

        // Configuration alone cannot turn an ordinary missing loose object
        // into a promisor blob. Remove the local blob after committing it.
        setup_git(&source, &["config", "remote.origin.promisor", "true"]);
        fs::write(source.join("ordinary.txt"), "locally created blob\n").unwrap();
        setup_git(&source, &["add", "ordinary.txt"]);
        setup_git(&source, &["commit", "-qm", "Local only"]);
        let oid = setup_git(&source, &["rev-parse", "HEAD:ordinary.txt"]);
        let oid = oid.trim();
        fs::remove_file(source.join(".git/objects").join(&oid[..2]).join(&oid[2..])).unwrap();
        let before = snapshot(&root.0);
        assert_ne!(
            commit_file_diff(&source, "HEAD", "ordinary.txt", None)
                .err()
                .unwrap(),
            coded!(GitMissingLocalCommitFile),
        );
        assert_eq!(snapshot(&root.0), before);
    }
}
