use super::*;

#[derive(Serialize)]
pub struct StatusEntry {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_path: Option<String>,
    index_status: char,
    worktree_status: char,
    staged: bool,
    unstaged: bool,
    untracked: bool,
    additions_staged: u32,
    deletions_staged: u32,
    additions_unstaged: u32,
    deletions_unstaged: u32,
    binary: bool,
    embedded_repo: bool,
}

pub(super) fn diff_reports_binary(diff: &str) -> bool {
    diff.lines()
        .any(|line| line.starts_with("Binary files ") && line.ends_with(" differ"))
}

#[derive(Default)]
pub(super) struct NumStat {
    pub(super) additions: u32,
    pub(super) deletions: u32,
    pub(super) binary: bool,
    pub(super) previous_path: Option<String>,
}

pub(super) fn parse_numstat(out: &str) -> HashMap<String, NumStat> {
    let mut map = HashMap::new();
    let mut iter = out.split('\0').filter(|s| !s.is_empty());
    while let Some(part) = iter.next() {
        let mut fields = part.splitn(3, '\t');
        let adds_s = fields.next().unwrap_or("");
        let dels_s = fields.next().unwrap_or("");
        let path_part = fields.next().unwrap_or("");
        let binary = adds_s == "-" || dels_s == "-";
        let adds: u32 = adds_s.parse().unwrap_or(0);
        let dels: u32 = dels_s.parse().unwrap_or(0);
        let (path, previous) = if path_part.is_empty() {
            let previous = iter.next();
            (iter.next().unwrap_or(""), previous)
        } else {
            (path_part, None)
        };
        if !path.is_empty() {
            let entry: &mut NumStat = map.entry(path.to_owned()).or_default();
            entry.additions = entry.additions.saturating_add(adds);
            entry.deletions = entry.deletions.saturating_add(dels);
            entry.binary |= binary;
            if let Some(previous) = previous {
                entry.previous_path = Some(previous.to_owned());
            }
        }
    }
    map
}

pub(super) fn looks_binary(content: &[u8]) -> bool {
    content.iter().take(8000).any(|&b| b == 0)
}

/// Sniff up to 8 KB of a file to decide whether it is binary and count
/// newlines for text files, without slurping the entire file into memory.
/// Returns `(is_binary, line_count_if_text)`.
fn sniff_untracked(path: &std::path::Path, chunk: &mut Vec<u8>) -> Option<(bool, u32)> {
    use std::fs::OpenOptions;
    use std::io::Read;

    let mut options = OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let mut file = options.open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    chunk.resize(32 * 1024, 0);
    let n = file.read(&mut chunk[..8192]).ok()?;
    let head = &chunk[..n];

    if head.contains(&0) {
        return Some((true, 0));
    }

    // Full line count without a second read: start with what we have,
    // then stream the rest counting newlines only.
    let mut newlines = memchr::memchr_iter(b'\n', head).count() as u32;
    let mut last_byte = head.last().copied();
    loop {
        let r = match file.read(chunk) {
            Ok(0) => break,
            Ok(r) => r,
            Err(_) => return None,
        };
        newlines = newlines.saturating_add(memchr::memchr_iter(b'\n', &chunk[..r]).count() as u32);
        last_byte = Some(chunk[r - 1]);
    }

    let lines = if last_byte.is_none() {
        0
    } else if last_byte == Some(b'\n') {
        newlines
    } else {
        newlines.saturating_add(1)
    };
    Some((false, lines))
}

// Git refs cannot contain "..", spaces or "[". These delimiters belong to
// porcelain v1's branch header, even if a filename contains the same text.
fn tracking_from_header(header: &str) -> Option<(bool, UpstreamSyncCounts)> {
    let branch = header.strip_prefix("## ")?;
    let Some((local, tracking)) = branch.split_once("...") else {
        return Some((false, UpstreamSyncCounts::default()));
    };
    let Some((_, status)) = tracking.split_once(" [") else {
        return Some((true, UpstreamSyncCounts::default()));
    };
    let status = status.strip_suffix(']')?;
    if status == "gone" {
        // On an unborn branch Git also prints "[gone]" for a live upstream
        // because HEAD has no commit to compare. Resolve the ref separately.
        if local.contains(' ') {
            return None;
        }
        return Some((false, UpstreamSyncCounts::default()));
    }
    let mut counts = UpstreamSyncCounts::default();
    for field in status.split(", ") {
        let (direction, count) = field.split_once(' ')?;
        match direction {
            "ahead" => counts.ahead = count.parse().ok()?,
            "behind" => counts.behind = count.parse().ok()?,
            _ => return None,
        }
    }
    Some((true, counts))
}

const STATUS_PATH_ARGS: &[&str] = &[
    "--no-optional-locks", "status", "--porcelain=v1", "-z", "--untracked-files=all",
];

#[derive(Serialize)]
pub struct StatusPathEntry {
    path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_path: Option<String>,
    index_status: char,
    worktree_status: char,
    untracked: bool,
}

fn status_paths<'a>(mut records: impl Iterator<Item = &'a str>) -> impl Iterator<Item = StatusPathEntry> {
    std::iter::from_fn(move || loop {
        let raw = records.next()?;
        let Some(path) = raw.get(3..) else { continue };
        let xy = raw.as_bytes();
        if xy[2] != b' ' || xy[0] == b'#' || path.is_empty() { continue; }
        let previous_path = if matches!(xy[0], b'R' | b'C') || matches!(xy[1], b'R' | b'C') {
            records.next().map(str::to_owned)
        } else {
            None
        };
        return Some(StatusPathEntry {
            path: path.to_owned(),
            previous_path,
            index_status: char::from(xy[0]),
            worktree_status: char::from(xy[1]),
            untracked: xy[..2] == *b"??",
        });
    })
}

type SniffStamp = (u64, Option<std::time::SystemTime>);
type SniffCache = HashMap<String, (SniffStamp, (bool, u32))>;

fn sniff_cache() -> &'static std::sync::Mutex<HashMap<PathBuf, SniffCache>> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<HashMap<PathBuf, SniffCache>>> =
        std::sync::OnceLock::new();
    CACHE.get_or_init(Default::default)
}

pub(super) fn release_status_cache(repo: &str) {
    if let Ok(mut cache) = sniff_cache().lock() {
        cache.remove(Path::new(repo));
    }
}

fn numstat(repo: &PathBuf, args: &[&str]) -> HashMap<String, NumStat> {
    run_git(repo, args)
        .map(|out| parse_numstat(&out))
        .unwrap_or_default()
}

const NUMSTAT_PATHSPEC_BYTES: usize = 12 * 1024;
const NUMSTAT_PATHSPECS: usize = 256;

fn unstaged_numstat(repo: &PathBuf, paths: &[String]) -> HashMap<String, NumStat> {
    if paths.is_empty() {
        return HashMap::new();
    }
    // Skip literal pathspecs for non-ASCII paths: on macOS, git status may emit
    // precomposed/decomposed Unicode forms that do not byte-match literal pathspecs.
    let pathspecs: Vec<String> = if paths.len() <= NUMSTAT_PATHSPECS
        && paths.iter().map(String::len).sum::<usize>() <= NUMSTAT_PATHSPEC_BYTES
        && paths.iter().all(|path| path.is_ascii())
    {
        paths.iter().map(|path| format!(":(top,literal){path}")).collect()
    } else {
        Vec::new()
    };
    let mut args = vec!["-c", "diff.autoRefreshIndex=false", "diff", "--numstat", "-z", "--"];
    args.extend(pathspecs.iter().map(String::as_str));
    numstat(repo, &args)
}

fn collect_worktree_status(repo: &PathBuf, include_upstream: bool) -> Result<FullStatus, String> {
    let mut args = STATUS_PATH_ARGS.to_vec();
    if include_upstream {
        args.extend(["--branch", "--ahead-behind"]);
    }
    let out = run_git(repo, &args)?;
    let mut any_staged = false;
    let mut unstaged_paths = Vec::new();
    let mut records = out.split_terminator('\0').peekable();
    if include_upstream {
        records.next_if(|record| record.starts_with("## "));
    }
    for entry in status_paths(records).filter(|entry| !entry.untracked) {
        any_staged |= entry.index_status != ' ';
        if entry.worktree_status != ' ' {
            unstaged_paths.push(entry.path);
            unstaged_paths.extend(entry.previous_path);
        }
    }
    let (staged_numstat, unstaged_numstat) = std::thread::scope(|scope| {
        let staged = any_staged.then(|| {
            scope.spawn(|| numstat(repo, &["diff", "--cached", "--numstat", "-z"]))
        });
        let unstaged = unstaged_numstat(repo, &unstaged_paths);
        let staged = staged
            .map(|staged| staged.join().map_err(|_| "staged diff thread panicked"))
            .transpose()?
            .unwrap_or_default();
        Ok::<_, String>((staged, unstaged))
    })?;

    let previous = sniff_cache().lock().ok().and_then(|mut cache| cache.remove(repo)).unwrap_or_default();
    let mut sniffed = SniffCache::new();
    let mut entries = Vec::new();
    let mut chunk = Vec::new();
    let mut iter = out.split_terminator('\0').peekable();
    let (has_upstream, upstream_sync) = if include_upstream {
        iter.next_if(|record| record.starts_with("## "))
            .and_then(tracking_from_header)
            .unwrap_or_else(|| (compute_has_upstream(repo), compute_upstream_sync(repo)))
    } else {
        (false, UpstreamSyncCounts::default())
    };
    for StatusPathEntry { path: file_path, previous_path, index_status, worktree_status, untracked } in status_paths(iter) {
        let staged = !untracked && index_status != ' ' && index_status != '?';
        let unstaged = !untracked && worktree_status != ' ' && worktree_status != '?';

        let (additions_staged, deletions_staged, staged_binary) = staged_numstat
            .get(&file_path)
            .map(|stat| (stat.additions, stat.deletions, stat.binary))
            .unwrap_or((0, 0, false));
        let (mut additions_unstaged, mut deletions_unstaged, unstaged_binary) = unstaged_numstat
            .get(&file_path)
            .map(|stat| (stat.additions, stat.deletions, stat.binary))
            .unwrap_or((0, 0, false));

        let mut binary = staged_binary || unstaged_binary;
        let mut embedded_repo = false;

        if untracked {
            let abs = repo.join(file_path.trim_end_matches('/'));
            let meta = std::fs::symlink_metadata(&abs).ok();
            let kind = meta.as_ref().map(|meta| meta.file_type());
            if kind.is_some_and(|kind| kind.is_symlink()) {
                // Git stores the link text itself. Its target can be huge or a device.
                if let Ok(target) = std::fs::read_link(&abs) {
                    let text = target.as_os_str().as_encoded_bytes();
                    additions_unstaged = memchr::memchr_iter(b'\n', text).count() as u32
                        + u32::from(!text.is_empty() && !text.ends_with(b"\n"));
                }
            } else if kind.is_some_and(|kind| kind.is_dir()) {
                embedded_repo = abs.join(".git").exists();
            } else if let Some((is_binary, lines)) = meta.and_then(|meta| {
                let settled = meta.modified().ok().filter(|mtime| {
                    mtime
                        .elapsed()
                        .is_ok_and(|age| age > std::time::Duration::from_secs(2))
                });
                let stamp = (meta.len(), settled);
                let result = match previous.get(&file_path) {
                    Some((known, result)) if *known == stamp => Some(*result),
                    _ => sniff_untracked(&abs, &mut chunk),
                };
                if let (Some(result), Some(_)) = (result, settled) {
                    sniffed.insert(file_path.clone(), (stamp, result));
                }
                result
            }) {
                if is_binary {
                    binary = true;
                } else {
                    additions_unstaged = lines;
                    deletions_unstaged = 0;
                }
            }
        }

        entries.push(StatusEntry {
            path: file_path,
            previous_path,
            index_status,
            worktree_status,
            staged,
            unstaged,
            untracked,
            additions_staged,
            deletions_staged,
            additions_unstaged,
            deletions_unstaged,
            binary,
            embedded_repo,
        });
    }

    if let Ok(mut cache) = sniff_cache().lock() {
        cache.insert(repo.clone(), sniffed);
    }
    Ok(FullStatus {
        entries,
        has_upstream,
        upstream_sync,
    })
}

pub(super) fn compute_upstream_sync(repo: &PathBuf) -> UpstreamSyncCounts {
    let Ok(out) = run_git(
        repo,
        &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"],
    ) else {
        return UpstreamSyncCounts {
            ahead: 0,
            behind: 0,
        };
    };
    let mut parts = out.split_whitespace();
    let behind = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    let ahead = parts.next().and_then(|s| s.parse().ok()).unwrap_or(0);
    UpstreamSyncCounts { ahead, behind }
}

pub(super) fn compute_has_upstream(repo: &PathBuf) -> bool {
    git_command()
        .arg("-C")
        .arg(repo)
        .args([
            "rev-parse",
            "--abbrev-ref",
            "--symbolic-full-name",
            "@{upstream}",
        ])
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

/// Path and rename metadata for repository browsers that do not display line counts.
#[tauri::command]
pub async fn repo_status_paths(path: String) -> Result<Vec<StatusPathEntry>, String> {
    spawn_git(move || {
        let out = run_git(&PathBuf::from(path), STATUS_PATH_ARGS)?;
        Ok(status_paths(out.split_terminator('\0')).collect())
    })
    .await
}

#[tauri::command]
pub async fn repo_status(path: String) -> Result<Vec<StatusEntry>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        collect_worktree_status(&repo, false).map(|status| status.entries)
    })
    .await
}

/// Branch tracking and file states come from the same Git status snapshot.
#[tauri::command]
pub async fn repo_full_status(path: String) -> Result<FullStatus, String> {
    spawn_git(move || collect_worktree_status(&PathBuf::from(path), true)).await
}

#[derive(Serialize)]
struct CompactEntry(String, String, u32, u32, u32, u32, u8);

impl From<StatusEntry> for CompactEntry {
    fn from(entry: StatusEntry) -> Self {
        let flags = [
            entry.staged,
            entry.unstaged,
            entry.untracked,
            entry.binary,
            entry.embedded_repo,
        ]
        .iter()
        .enumerate()
        .fold(0, |flags, (bit, set)| flags | u8::from(*set) << bit);
        Self(
            entry.path,
            String::from_iter([entry.index_status, entry.worktree_status]),
            entry.additions_staged,
            entry.deletions_staged,
            entry.additions_unstaged,
            entry.deletions_unstaged,
            flags,
        )
    }
}

#[derive(Serialize)]
pub struct CompactStatus {
    rows: Vec<CompactEntry>,
    upstream_sync: UpstreamSyncCounts,
    has_upstream: bool,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum StatusView {
    Full(FullStatus),
    Compact(CompactStatus),
    Count(usize),
}

pub async fn repo_status_view(path: String, view: Option<String>) -> Result<StatusView, String> {
    if view.as_deref() == Some("count") {
        return spawn_git(move || {
            let out = run_git(&PathBuf::from(path), STATUS_PATH_ARGS)?;
            Ok(StatusView::Count(
                status_paths(out.split_terminator('\0')).count(),
            ))
        })
        .await;
    }
    let status = repo_full_status(path).await?;
    Ok(match view.as_deref() {
        Some("compact") => StatusView::Compact(CompactStatus {
            rows: status.entries.into_iter().map(CompactEntry::from).collect(),
            upstream_sync: status.upstream_sync,
            has_upstream: status.has_upstream,
        }),
        _ => StatusView::Full(status),
    })
}
