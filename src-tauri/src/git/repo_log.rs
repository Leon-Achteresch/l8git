use super::*;

// Default page size for the initial open_repo fetch. Small enough to be
// cheap on weak PCs, large enough to render a useful graph. Additional
// pages arrive via `repo_log_page`.
const DEFAULT_INITIAL_COMMITS: usize = 80;

fn fetch_commits(
    repo: &PathBuf,
    skip: usize,
    limit: usize,
    hide_t3_checkpoints: bool,
) -> Result<Vec<Commit>, String> {
    let (tag_map, commits) = std::thread::scope(|scope| {
        let tags = scope.spawn(|| tags_by_target(repo));
        let read = |skip: usize, count: usize| {
            let head = scope.spawn(|| run_git(repo, &["rev-parse", "-q", "--verify", "HEAD"]));
            let log = run_git_command(
                git_command(),
                repo,
                &as_strs(&log_args(skip, count, hide_t3_checkpoints)),
            );
            if head.join().map_err(|_| "HEAD thread panicked")?.is_err() {
                return Ok(String::new());
            }
            log
        };
        let commits = if skip == 0 {
            read(skip, limit).and_then(|log| parse_commit_log(&log))
        } else {
            let query = if hide_t3_checkpoints { "log" } else { "log\0t3" };
            log_page(repo, query, skip, limit, READ_AHEAD, read)
        };
        (tags.join(), commits)
    });
    let mut commits = commits?;
    apply_tags(&mut commits, &tag_map.map_err(|_| "tag thread panicked")?);
    Ok(commits)
}

pub(super) const READ_AHEAD: usize = 1000;
const SLOW_WALK: std::time::Duration = std::time::Duration::from_millis(if cfg!(test) { 0 } else { 100 });
const LOG_WINDOWS: usize = 4;
const LOG_WINDOW_BYTES: usize = 4 << 20;
const FIELDS_PER_COMMIT: usize = 9;

struct LogWindow {
    key: String,
    state: Option<HistoryState>,
    start: usize,
    rows: usize,
    complete: bool,
    log: String,
    used: std::time::Instant,
}

impl LogWindow {
    fn covers(&self, skip: usize, limit: usize) -> bool {
        let end = self.start + self.rows;
        skip >= self.start && (skip.saturating_add(limit) <= end || (self.complete && skip <= end))
    }

    fn page(&self, skip: usize, limit: usize) -> Result<Vec<Commit>, String> {
        parse_commit_fields(
            self.log
                .split_terminator('\0')
                .skip((skip - self.start) * FIELDS_PER_COMMIT)
                .take(limit * FIELDS_PER_COMMIT),
        )
    }
}

#[cfg(test)]
static LOG_READS: std::sync::Mutex<Vec<String>> = std::sync::Mutex::new(Vec::new());

fn log_windows() -> &'static std::sync::Mutex<Vec<LogWindow>> {
    static WINDOWS: std::sync::Mutex<Vec<LogWindow>> = std::sync::Mutex::new(Vec::new());
    &WINDOWS
}

pub(super) fn release_log_windows(repo: &str) {
    let mut windows = log_windows().lock().unwrap_or_else(|error| error.into_inner());
    windows.retain(|window| window.key.split('\0').next() != Some(repo));
}

pub(super) fn sweep_log_windows() -> bool {
    let mut windows = log_windows().lock().unwrap_or_else(|error| error.into_inner());
    windows.retain(|window| window.used.elapsed() < crate::cache_sweep::UNUSED_FOR);
    !windows.is_empty()
}

pub(super) fn log_page(
    repo: &PathBuf,
    query: &str,
    skip: usize,
    limit: usize,
    ahead: usize,
    read: impl FnOnce(usize, usize) -> Result<String, String>,
) -> Result<Vec<Commit>, String> {
    let key = format!("{}\0{query}", repo.display());
    let slow = log_windows().lock().is_ok_and(|windows| windows.iter().any(|window| window.key == key));
    let state = if slow { history_state(repo) } else { None };
    if let (Some(_), Ok(mut windows)) = (&state, log_windows().lock()) {
        let window = windows
            .iter_mut()
            .find(|window| window.key == key && window.state == state && window.covers(skip, limit));
        if let Some(window) = window {
            window.used = std::time::Instant::now();
            return window.page(skip, limit);
        }
    }
    let count = if state.is_some() { limit.max(ahead) } else { limit };
    #[cfg(test)]
    LOG_READS.lock().unwrap().push(key.clone());
    let started = std::time::Instant::now();
    let log = read(skip, count)?;
    if started.elapsed() < SLOW_WALK {
        if slow {
            log_windows().lock().unwrap_or_else(|error| error.into_inner()).retain(|window| window.key != key);
        }
        return parse_commit_fields(log.split_terminator('\0').take(limit * FIELDS_PER_COMMIT));
    }
    let rows = (memchr::memchr_iter(0, log.as_bytes()).count() + 1) / FIELDS_PER_COMMIT;
    let mut window =
        LogWindow { key, state, start: skip, rows, complete: rows < count, log, used: std::time::Instant::now() };
    let page = window.page(skip, limit)?;
    if window.log.len() > LOG_WINDOW_BYTES || (state.is_some() && history_state(repo) != state) {
        window.state = None;
    }
    if window.state.is_none() {
        window.log = String::new();
    }
    let mut windows = log_windows().lock().unwrap_or_else(|error| error.into_inner());
    windows.retain(|other| other.key != window.key);
    if windows.len() >= LOG_WINDOWS {
        windows.remove(0);
    }
    windows.push(window);
    drop(windows);
    crate::cache_sweep::schedule();
    Ok(page)
}

/// Writes tag names onto the commits they point at.
pub(super) fn apply_tags(commits: &mut [Commit], tag_map: &HashMap<String, Vec<String>>) {
    if tag_map.is_empty() {
        return;
    }
    for commit in commits.iter_mut() {
        if let Some(names) = tag_map.get(&commit.hash) {
            commit.tags = names.clone();
        }
    }
}

fn as_strs(args: &[String]) -> Vec<&str> {
    args.iter().map(String::as_str).collect()
}

fn read_commits(
    command: std::process::Command,
    repo: &PathBuf,
    limit: usize,
    hide_t3_checkpoints: bool,
) -> Result<Vec<Commit>, String> {
    let args = log_args(0, limit, hide_t3_checkpoints);
    parse_commit_log(&run_git_command(command, repo, &as_strs(&args))?)
}

fn log_args(skip: usize, limit: usize, hide_t3_checkpoints: bool) -> Vec<String> {
    let max_count = format!("--max-count={limit}");
    let mut args: Vec<String> = vec!["log".into(), "-z".into(), max_count];
    if hide_t3_checkpoints {
        args.push("--exclude=refs/t3/*".into());
    }
    args.push("--all".into());
    args.push("--date-order".into());
    args.push(COMMIT_TEXT_ENCODING.into());
    args.extend([
        "--no-show-signature".into(),
        "--no-notes".into(),
        COMMIT_PRETTY_FORMAT.into(),
    ]);
    if skip > 0 {
        args.insert(3, format!("--skip={skip}"));
    }
    args
}

// With format (rather than tformat), -z separates commits. The extra NUL
// terminates the body even on the last commit and before any changed paths.
pub(super) const COMMIT_PRETTY_FORMAT: &str =
    "--pretty=format:%H%x00%h%x00%an%x00%ae%x00%cI%x00%P%x00%s%x00%b%x00";

pub(super) struct CommitFields<'a> {
    pub hash: &'a str,
    pub short_hash: &'a str,
    pub author: &'a str,
    pub email: &'a str,
    date: &'a str,
    parents: &'a str,
    pub subject: &'a str,
    pub body: &'a str,
}

impl<'a> CommitFields<'a> {
    pub(super) fn read(
        hash: &'a str,
        fields: &mut impl Iterator<Item = &'a str>,
    ) -> Result<Self, String> {
        let [Some(short_hash), Some(author), Some(email), Some(date), Some(parents), Some(subject), Some(body)] =
            std::array::from_fn(|_| fields.next())
        else {
            return Err("Incomplete Git commit log record".into());
        };
        Ok(Self {
            hash,
            short_hash,
            author,
            email,
            date,
            parents,
            subject,
            body,
        })
    }

    pub(super) fn into_commit(self, tags: Vec<String>) -> Commit {
        Commit {
            hash: self.hash.into(),
            short_hash: self.short_hash.into(),
            author: self.author.into(),
            email: self.email.into(),
            date: self.date.into(),
            subject: self.subject.into(),
            body: self.body.into(),
            parents: self.parents.split_whitespace().map(str::to_owned).collect(),
            tags,
            author_avatar: None,
        }
    }
}

pub(super) fn parse_commit_log(log: &str) -> Result<Vec<Commit>, String> {
    parse_commit_fields(log.split_terminator('\0'))
}

fn parse_commit_fields<'a>(mut fields: impl Iterator<Item = &'a str>) -> Result<Vec<Commit>, String> {
    let mut commits = Vec::new();
    while let Some(hash) = fields.next() {
        commits.push(CommitFields::read(hash, &mut fields)?.into_commit(Vec::new()));
        if fields.next().is_some_and(|separator| !separator.is_empty()) {
            return Err("Unexpected data between Git commit records".into());
        }
    }
    Ok(commits)
}

#[tauri::command]
pub async fn open_repo(
    path: String,
    hide_t3_checkpoints: Option<bool>,
) -> Result<RepoInfo, String> {
    open_repo_target(path, hide_t3_checkpoints, None, false).await
}

#[derive(Serialize)]
struct BranchRow(String, u8, String, Option<u32>, Option<i64>);

#[derive(Serialize)]
pub struct RepoRefs {
    #[serde(flatten)]
    info: RepoInfo,
    branch_rows: Vec<BranchRow>,
    upstream_sync: UpstreamSyncCounts,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum RepoView {
    Full(RepoInfo),
    Refs(RepoRefs),
}

pub async fn open_repo_view(
    path: String,
    hide_t3_checkpoints: Option<bool>,
    view: Option<String>,
) -> Result<RepoView, String> {
    if view.as_deref() != Some("refs") {
        return open_repo(path, hide_t3_checkpoints).await.map(RepoView::Full);
    }
    let repo = PathBuf::from(&path);
    let (info, rows) = tokio::join!(
        open_repo_target(path, hide_t3_checkpoints, None, true),
        spawn_git(move || branch_rows(&repo)),
    );
    let info = info?;
    let (branch_rows, upstream_sync) = rows?;
    Ok(RepoView::Refs(RepoRefs {
        info,
        branch_rows,
        upstream_sync,
    }))
}

fn branch_rows(repo: &PathBuf) -> Result<(Vec<BranchRow>, UpstreamSyncCounts), String> {
    let mut command = git_command();
    command
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "");
    let out = run_git_command(
        command,
        repo,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(HEAD)%1f%(refname)%1f%(objectname)%1f%(upstream:track,nobracket)%1f%(committerdate:unix)",
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    let mut sync = UpstreamSyncCounts::default();
    let rows = out
        .lines()
        .filter_map(|line| {
            let mut parts = line.split('\x1f');
            let current = parts.next()? == "*";
            let refname = parts.next()?;
            let (name, remote) = match refname.strip_prefix("refs/heads/") {
                Some(name) => (name, false),
                None => (refname.strip_prefix("refs/remotes/")?, true),
            };
            if remote && name.ends_with("/HEAD") {
                return None;
            }
            let tip = parts.next()?;
            let track = parts.next()?;
            let count = |side: &str| {
                track
                    .split(", ")
                    .find_map(|part| part.strip_prefix(side)?.parse().ok())
            };
            let behind = count("behind ");
            if current {
                sync = UpstreamSyncCounts {
                    ahead: count("ahead ").unwrap_or(0),
                    behind: behind.unwrap_or(0),
                };
            }
            Some(BranchRow(
                name.into(),
                u8::from(current) | u8::from(remote) << 1,
                tip.into(),
                behind,
                parts.next()?.parse().ok(),
            ))
        })
        .collect();
    Ok((rows, sync))
}

#[tauri::command]
pub async fn open_submodule_repo(
    path: String,
    submodule_path: String,
    hide_t3_checkpoints: Option<bool>,
) -> Result<RepoInfo, String> {
    open_repo_target(path, hide_t3_checkpoints, Some(submodule_path), false).await
}

/// Resolve only a direct, valid local branch whose ref is actually absent.
pub(super) fn unborn_branch(repo: &PathBuf, head_error: &str) -> Result<String, String> {
    let target = run_git_command_bytes(
        git_command(),
        repo,
        &["symbolic-ref", "--quiet", "--no-recurse", "HEAD"],
    )
    .map_err(|_| head_error.to_owned())?;
    let target = std::str::from_utf8(&target).map_err(|err| err.to_string())?;
    let target = target.trim_end_matches(['\r', '\n']);
    let name = target.strip_prefix("refs/heads/").ok_or(head_error)?;
    run_git(repo, &["check-ref-format", target]).map_err(|_| head_error.to_owned())?;

    let inspect = |args: &[&str]| {
        git_command()
            .arg("-C")
            .arg(repo)
            .args(args)
            .output()
            .map_err(|err| err.to_string())
    };
    let exists = inspect(&["show-ref", "--exists", target])?;
    let missing = match exists.status.code() {
        Some(2) => true,
        // Older Git lacks --exists. Verify that the target is neither another
        // symref nor a direct or broken ref reported by for-each-ref.
        Some(129) => {
            let symbolic = inspect(&["symbolic-ref", "--quiet", "--no-recurse", target])?;
            let refs = inspect(&["for-each-ref", "--format=%(refname)", "--", target])?;
            symbolic.status.code() == Some(1)
                && symbolic.stderr.is_empty()
                && refs.status.success()
                && refs.stderr.is_empty()
                && !String::from_utf8_lossy(&refs.stdout)
                    .lines()
                    .any(|line| line == target)
        }
        _ => false,
    };
    if missing {
        Ok(name.to_owned())
    } else {
        Err(head_error.into())
    }
}

async fn open_repo_target(
    path: String,
    hide_t3_checkpoints: Option<bool>,
    submodule_path: Option<String>,
    refs_only: bool,
) -> Result<RepoInfo, String> {
    spawn_git(move || {
        let mut repo = PathBuf::from(path);
        if let Some(selected) = submodule_path {
            repo = submodules::submodule_repo_path(&repo, &selected)?;
        }
        let hide_t3 = hide_t3_checkpoints.unwrap_or(true);

        // Keep the HEAD probe local, including when peeling a promisor object.
        let local_git = || {
            let mut command = git_command();
            command
                .env("GIT_NO_LAZY_FETCH", "1")
                .env("GIT_ALLOW_PROTOCOL", "");
            command
        };
        let probe = local_git();
        let early_git = local_git();
        let early_repo = repo.clone();
        let early_log = std::thread::spawn(move || {
            if refs_only {
                return Ok(Vec::new());
            }
            read_commits(early_git, &early_repo, DEFAULT_INITIAL_COMMITS, hide_t3)
        });
        let repo_branches = repo.clone();
        let branches_handle = std::thread::spawn(move || {
            if refs_only {
                return Vec::new();
            }
            list_branches(&repo_branches).unwrap_or_default()
        });
        // Invalid revisions must fail even if a worktree file is named HEAD.
        let (bare, shallow, branch, head_exists) = match run_git_command(
            probe,
            &repo,
            &[
                "rev-parse",
                "--is-bare-repository",
                "--abbrev-ref",
                "HEAD",
                "--is-shallow-repository",
                "HEAD^{commit}",
                "--",
            ],
        ) {
            Ok(out) => {
                let mut lines = out.lines();
                let bare = lines.next().unwrap_or_default().to_owned();
                let branch = lines
                    .next()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("HEAD")
                    .to_string();
                let shallow = lines.next().unwrap_or_default().to_owned();
                (bare, shallow, branch, true)
            }
            Err(head_error) => {
                let flags = run_git(
                    &repo,
                    &[
                        "rev-parse",
                        "--is-bare-repository",
                        "--is-shallow-repository",
                    ],
                )
                .map_err(|error| format!("Cannot open '{}': {error}", repo.display()))?;
                let mut lines = flags.lines();
                let bare = lines.next().unwrap_or_default().to_owned();
                let shallow = lines.next().unwrap_or_default().to_owned();
                let unborn = unborn_branch(&repo, &head_error)?;
                let branch = if bare == "true" {
                    "HEAD".into()
                } else {
                    unborn
                };
                (bare, shallow, branch, false)
            }
        };
        let is_bare = match bare.trim() {
            "true" => true,
            "false" => false,
            _ => return Err("Git returned an invalid bare repository flag".into()),
        };
        let is_shallow = match shallow.trim() {
            "true" => Some(true),
            "false" => Some(false),
            _ => None,
        };

        // Log, tags and branches are independent reads. Running them together
        // costs one round of process spawns instead of three — process
        // creation, not git itself, dominates opening a repository.
        let repo_tags = repo.clone();
        let tags_handle = std::thread::spawn(move || tag_refs(&repo_tags));

        let commits = if head_exists {
            match early_log.join() {
                Ok(Ok(commits)) => Ok(commits),
                _ => read_commits(git_command(), &repo, DEFAULT_INITIAL_COMMITS, hide_t3),
            }
        } else {
            Ok(Vec::new())
        };

        let tags = tags_handle
            .join()
            .map_err(|_| "tag thread panicked".to_string())?;
        let branches = branches_handle
            .join()
            .map_err(|_| "branch thread panicked".to_string())?;

        let mut commits = commits?;
        apply_tags(&mut commits, &tag_map_from_refs(&tags));

        Ok(RepoInfo {
            path: repo.to_string_lossy().to_string(),
            is_bare,
            is_shallow,
            is_unborn: !is_bare && !head_exists,
            branch,
            commits,
            branches,
            tags,
        })
    })
    .await
}

#[tauri::command]
pub async fn git_init_repo(path: String) -> Result<String, String> {
    spawn_git(move || {
        if path.trim().is_empty() {
            return Err(coded!(PathMissing));
        }
        let repo = PathBuf::from(&path);
        if repo.exists() {
            let meta = std::fs::metadata(&repo).map_err(|e| e.to_string())?;
            if !meta.is_dir() {
                return Err(coded!(PathNotFolderNamed, path = path));
            }
        } else {
            std::fs::create_dir_all(&repo).map_err(|e| coded!(FolderCreateFailed, error = e))?;
        }
        run_git_merged_output(&repo, &["init"])?;
        Ok(repo.to_string_lossy().to_string())
    })
    .await
}

pub const TAG_KIND_LIGHTWEIGHT: &str = "lightweight";
pub const TAG_KIND_ANNOTATED: &str = "annotated";
pub const TAG_KIND_SIGNED: &str = "signed";

/// Load additional commits beyond what `open_repo` returned. Used by the
/// frontend virtualiser for infinite-scroll.
#[tauri::command]
pub async fn repo_log_page(
    path: String,
    skip: usize,
    limit: usize,
    hide_t3_checkpoints: Option<bool>,
) -> Result<Vec<Commit>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let capped = limit.clamp(1, 500);
        let hide_t3 = hide_t3_checkpoints.unwrap_or(true);
        fetch_commits(&repo, skip, capped, hide_t3)
    })
    .await
}

#[derive(Serialize)]
pub struct CommitRow(String, usize, String, String, String, bool, Vec<String>);

#[derive(Serialize)]
#[serde(untagged)]
pub enum CommitView {
    Full(Commit),
    Row(CommitRow),
}

fn commit_view(commit: Commit, compact: bool) -> CommitView {
    if !compact {
        return CommitView::Full(commit);
    }
    CommitView::Row(CommitRow(
        commit.hash,
        commit.short_hash.len(),
        commit.author,
        commit.date,
        commit.subject,
        commit.parents.len() > 1,
        commit.tags,
    ))
}

pub async fn repo_log_view(
    path: String,
    skip: usize,
    limit: usize,
    hide_t3_checkpoints: Option<bool>,
    view: Option<String>,
) -> Result<Vec<CommitView>, String> {
    let compact = view.as_deref() == Some("compact");
    let commits = repo_log_page(path, skip, limit, hide_t3_checkpoints).await?;
    Ok(commits
        .into_iter()
        .map(|commit| commit_view(commit, compact))
        .collect())
}

#[derive(Serialize)]
pub struct CommitSearchView {
    commit: CommitView,
    matched_paths: Vec<String>,
}

pub fn search_view(hits: Vec<CommitSearchResult>, view: Option<String>) -> Vec<CommitSearchView> {
    let compact = view.as_deref() == Some("compact");
    hits.into_iter()
        .map(|hit| CommitSearchView {
            commit: commit_view(hit.commit, compact),
            matched_paths: hit.matched_paths,
        })
        .collect()
}

pub async fn branch_activity_view(
    path: String,
    view: Option<String>,
) -> Result<Vec<BranchActivity>, String> {
    let mut branches = repo_branch_activity(path).await?;
    if view.as_deref() == Some("local") {
        branches.retain(|branch| !branch.is_remote);
    }
    Ok(branches)
}

#[derive(Serialize)]
pub struct RepoHead {
    path: String,
    name: String,
    branch: String,
    ahead: u32,
    behind: u32,
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum OverviewView {
    Full(Vec<RepoOverview>),
    Heads(Vec<RepoHead>),
}

pub async fn repos_overview_view(
    paths: Vec<String>,
    view: Option<String>,
) -> Result<OverviewView, String> {
    if view.as_deref() == Some("head") {
        let repos = paths.clone();
        let heads = spawn_git(move || repos.into_iter().map(repo_head).collect()).await;
        if let Some(heads) = heads {
            return Ok(OverviewView::Heads(heads));
        }
    }
    repos_overview(paths).await.map(OverviewView::Full)
}

fn repo_head(path: String) -> Option<RepoHead> {
    let repo = PathBuf::from(&path);
    let status = run_git(
        &repo,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--ahead-behind",
            "--untracked-files=no",
            "--",
            ":(top,literal).git",
        ],
    )
    .ok()?;
    let header = |name: &str| status.split('\0').find_map(|line| line.strip_prefix(name));
    let branch = header("# branch.head ")?;
    let (ahead, behind) = header("# branch.ab +")
        .and_then(|counts| counts.split_once(" -"))
        .unwrap_or_default();
    Some(RepoHead {
        name: repo.file_name()?.to_str()?.into(),
        branch: if branch == "(detached)" { "HEAD" } else { branch }.into(),
        ahead: ahead.parse().unwrap_or(0),
        behind: behind.parse().unwrap_or(0),
        path,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn later_pages_reuse_one_read_until_the_history_moves() {
        let sandbox = git_dirs::tests::Sandbox::new();
        let (repo, linked) = (sandbox.main(), sandbox.0.join("linked"));
        assert!(sandbox.init(&[]));
        let path = repo.to_string_lossy().to_string();
        assert!(repo_log_page(path.clone(), 2, 2, None).await.unwrap().is_empty());
        for n in 0..12 {
            sandbox.commit(&repo, &n.to_string());
        }
        sandbox.git(&repo, &["worktree", "add", "-q", "--detach", linked.to_str().unwrap()]);
        let reads = || LOG_READS.lock().unwrap().iter().filter(|key| key.starts_with(&path)).count();
        let check = |skip: usize, limit: usize| {
            let (path, sandbox, repo) = (path.clone(), &sandbox, &repo);
            async move {
                let page = repo_log_page(path, skip, limit, None).await.unwrap();
                let hashes: Vec<_> = page.iter().map(|commit| commit.hash.clone()).collect();
                let (skip, count) = (format!("--skip={skip}"), format!("--max-count={limit}"));
                let direct =
                    sandbox.git(repo, &["log", "--exclude=refs/t3/*", "--all", "--date-order", &skip, &count, "--format=%H"]);
                assert_eq!(hashes.join("\n"), direct);
                page
            }
        };

        check(0, 3).await;
        let before = reads();
        for skip in [3, 3, 6, 9, 12, 4] {
            check(skip, 3).await;
        }
        assert_eq!(reads(), before + 1);

        sandbox.git(&repo, &["tag", "seen", "HEAD~4"]);
        assert_eq!(check(3, 3).await[1].tags, ["seen"]);
        assert_eq!(reads(), before + 2);
        sandbox.commit(&linked, "detached");
        check(3, 3).await;
        assert_eq!(reads(), before + 3);
        sandbox.git(&repo, &["reset", "-q", "--hard", "HEAD~3"]);
        check(3, 3).await;
        check(2, 3).await;
        assert_eq!(reads(), before + 5);
        sandbox.git(&repo, &["config", "core.abbrev", "12"]);
        assert_eq!(check(3, 3).await[0].short_hash.len(), 12);

        let filter = HistoryFilter { refs: vec!["main".into()], ..Default::default() };
        for skip in [1, 1, 2] {
            let main_only = repo_history_page(path.clone(), filter.clone(), skip, 2).await.unwrap();
            let hashes: Vec<_> = serde_json::to_value(&main_only).unwrap().as_array().unwrap().iter()
                .map(|entry| entry["hash"].as_str().unwrap().to_string()).collect();
            let skip = format!("--skip={skip}");
            assert_eq!(hashes.join("\n"), sandbox.git(&repo, &["log", &skip, "--max-count=2", "--format=%H", "main"]));
        }

        let cached = || log_windows().lock().unwrap().iter().any(|window| window.key.starts_with(&path));
        assert!(cached());
        release_repo_caches(&path);
        assert!(!cached());
    }
}
