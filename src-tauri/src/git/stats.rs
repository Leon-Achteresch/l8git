use super::commit_scan::{CommitScan, MAX_SHARED_DAYS, Progress, ScanCommit};
use super::*;
use std::{
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, Mutex, OnceLock, PoisonError,
    },
    time::{Duration, Instant},
};

#[derive(Serialize, Clone)]
pub struct ContributorStat {
    pub name: String,
    pub email: String,
    pub commits: u32,
    pub insertions: u32,
    pub deletions: u32,
}

#[derive(Serialize, Clone)]
pub struct ActivityBucket {
    pub bucket: String,
    pub commits: u32,
    pub insertions: u32,
    pub deletions: u32,
}

pub(super) struct AggEntry<T> {
    head: String,
    recorded: Instant,
    value: T,
}

impl<T> AggEntry<T> {
    fn is_fresh(&self, head: &str, now: Instant) -> bool {
        self.head == head && now.duration_since(self.recorded) < AGG_CACHE_TTL
    }
}

pub(super) type AggCache<T> = HashMap<String, AggEntry<T>>;

const AGG_CACHE_MAX: usize = 8;
// The sliding --since window changes even while HEAD stays fixed.
const AGG_CACHE_TTL: Duration = Duration::from_secs(5 * 60);

const ROUND_COLLECTS_FOR: Duration = Duration::from_millis(8);

fn scan_cache() -> &'static Mutex<AggCache<Arc<CommitScan>>> {
    static CACHE: OnceLock<Mutex<AggCache<Arc<CommitScan>>>> = OnceLock::new();
    CACHE.get_or_init(Default::default)
}

struct ScanRound {
    days: AtomicU32,
    scan: OnceLock<Result<Arc<CommitScan>, String>>,
}

fn start_or_reuse_scan(path: &str, head: String, days: u32) -> Arc<CommitScan> {
    if let Some(scan) =
        agg_cache_get(scan_cache(), path, &head).filter(|scan| scan.covers(days))
    {
        return scan;
    }
    let scan = CommitScan::start(PathBuf::from(path), head.clone(), days);
    agg_cache_put(scan_cache(), path.to_string(), head, scan.clone());
    crate::cache_sweep::schedule();
    scan
}

pub(crate) fn sweep_stats_cache() -> bool {
    let mut cache = scan_cache().lock().unwrap_or_else(PoisonError::into_inner);
    cache.retain(|_, entry| entry.recorded.elapsed() < AGG_CACHE_TTL);
    !cache.is_empty()
}

fn shared_scan(path: &str, days: u32) -> Result<Arc<CommitScan>, String> {
    if days > MAX_SHARED_DAYS {
        let head = agg_head_oid(&PathBuf::from(path))?;
        return Ok(CommitScan::start(PathBuf::from(path), head, days));
    }
    static ROUNDS: OnceLock<Mutex<HashMap<String, Arc<ScanRound>>>> = OnceLock::new();
    let rounds = ROUNDS.get_or_init(Default::default);
    let lock = || rounds.lock().unwrap_or_else(PoisonError::into_inner);
    let joined = {
        let mut open = lock();
        match open.get(path) {
            Some(round) => {
                round.days.fetch_max(days, Ordering::Relaxed);
                Some(round.clone())
            }
            None => {
                let round = ScanRound { days: AtomicU32::new(days), scan: OnceLock::new() };
                open.insert(path.to_string(), Arc::new(round));
                None
            }
        }
    };
    if let Some(round) = joined {
        return round.scan.wait().clone();
    }
    let started = Instant::now();
    let head = agg_head_oid(&PathBuf::from(path));
    std::thread::sleep(ROUND_COLLECTS_FOR.saturating_sub(started.elapsed()));
    let round = lock().remove(path).ok_or("Commit statistics round is missing")?;
    let days = round.days.load(Ordering::Relaxed);
    let scan = head.map(|head| start_or_reuse_scan(path, head, days));
    round.scan.get_or_init(|| scan).clone()
}

fn window_commits(progress: &Progress, cutoff: i64, include_merges: bool) -> Vec<&ScanCommit> {
    let mut commits = progress.since(cutoff);
    commits.retain(|commit| include_merges || !commit.is_merge());
    commits
}

pub(super) fn agg_head_oid(repo: &PathBuf) -> Result<String, String> {
    run_git(repo, &["rev-parse", "HEAD"])
        .or_else(|_| run_git(repo, &["log", "-1", "--no-show-signature", "--format=%H"]))
        .map(|out| out.trim().to_string())
}

pub(super) fn agg_cache_get<T: Clone>(
    cache: &'static std::sync::Mutex<AggCache<T>>,
    key: &str,
    head: &str,
) -> Option<T> {
    let map = cache.lock().ok()?;
    let entry = map.get(key)?;
    entry
        .is_fresh(head, Instant::now())
        .then(|| entry.value.clone())
}

pub(super) fn agg_cache_put<T>(cache: &std::sync::Mutex<AggCache<T>>, key: String, head: String, value: T) {
    let Ok(mut map) = cache.lock() else { return };
    let now = Instant::now();
    map.retain(|_, entry| now.duration_since(entry.recorded) < AGG_CACHE_TTL);
    if map.len() >= AGG_CACHE_MAX && !map.contains_key(&key) {
        let oldest = map
            .iter()
            .min_by_key(|(_, entry)| entry.recorded)
            .map(|(key, _)| key.clone());
        if let Some(oldest) = oldest {
            map.remove(&oldest);
        }
    }
    map.insert(
        key,
        AggEntry {
            head,
            recorded: Instant::now(),
            value,
        },
    );
}

#[cfg(test)]
mod cache_tests {
    use super::*;

    #[test]
    fn contributor_summary_counts_every_author_and_only_transfers_the_leaders() {
        let stats: Vec<_> = (1..=70)
            .rev()
            .map(|commits| ContributorStat {
                name: commits.to_string(),
                email: String::new(),
                commits,
                insertions: 0,
                deletions: 0,
            })
            .collect();
        let summary = ContributorSummary::from_ranked(&stats);
        assert_eq!(summary.total, 70);
        assert_eq!(
            summary
                .leaders
                .iter()
                .map(|r| r.commits)
                .collect::<Vec<_>>(),
            [70, 69, 68, 67, 66]
        );
        assert_eq!(summary.other_commits, (1..=65u64).sum::<u64>());
        let empty = ContributorSummary::from_ranked(&[]);
        assert_eq!(
            (empty.total, empty.leaders.len(), empty.other_commits),
            (0, 0, 0)
        );
    }

    fn direct(repo: &PathBuf, days: u32, merges: bool) -> Vec<(i64, String, String, u32, u32)> {
        let since = format!("--since={days}.days.ago");
        let mut args =
            vec!["log", &since, "--numstat", "--pretty=format:%x00%ct%x00%aN%x00%aE", "HEAD"];
        if !merges {
            args.push("--no-merges");
        }
        run_git(repo, &args)
            .unwrap()
            .split('\0')
            .skip(1)
            .collect::<Vec<_>>()
            .chunks(3)
            .map(|fields| {
                let mut lines = fields[2].lines();
                let email = lines.next().unwrap_or_default().to_string();
                let (mut added, mut deleted) = (0, 0);
                for line in lines {
                    let mut counts = line.split('\t').map(|count| count.parse::<u32>().unwrap_or(0));
                    added += counts.next().unwrap_or(0);
                    deleted += counts.next().unwrap_or(0);
                }
                (fields[0].parse().unwrap(), fields[1].to_string(), email, added, deleted)
            })
            .collect()
    }

    fn assert_window_matches_git(repo: &PathBuf, scan: &CommitScan, days: u32, merges: bool) {
        let mut expected = direct(repo, days, merges);
        let mut actual = scan
            .window(days, |progress, cutoff| {
                window_commits(progress, cutoff, merges)
                    .iter()
                    .map(|commit| {
                        let (name, email) = progress.authors[commit.author].clone();
                        (commit.time, name, email, commit.insertions, commit.deletions)
                    })
                    .collect::<Vec<_>>()
            })
            .unwrap();
        expected.sort();
        actual.sort();
        assert_eq!(actual, expected, "{days} days, merges {merges}");
    }

    #[test]
    fn one_scan_answers_every_window_like_its_own_git_log() {
        let sandbox = git_dirs::tests::Sandbox::new();
        let repo = sandbox.main();
        assert!(sandbox.init(&[]));
        std::fs::write(
            repo.join(".mailmap"),
            "Ada Lovelace <ada@example.com> <countess@example.com>\n",
        )
        .unwrap();
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs() as i64;
        let commit = |message: &str, days: i64, author: &str, files: &[(&str, &[u8])]| {
            for (name, bytes) in files {
                std::fs::write(repo.join(name), bytes).unwrap();
            }
            sandbox.git(&repo, &["add", "-A"]);
            let status = std::process::Command::new("git")
                .arg("-C")
                .arg(&repo)
                .args(["-c", "commit.gpgsign=false", "-c", "user.name=T", "-c", "user.email=t@e"])
                .args(["commit", "-q", "--allow-empty", "-m", message, "--author", author])
                .args(["--date", "2001-02-03T04:05:06Z"])
                .env("GIT_COMMITTER_DATE", format!("{} +0530", now - days * 86_400 - 3_600))
                .status()
                .unwrap();
            assert!(status.success());
        };
        let (ada, countess, bob) = (
            "Ada <ada@example.com>",
            "Countess <countess@example.com>",
            "Bob <bob@example.com>",
        );
        commit("root", 500, ada, &[("a", b"1\n2\n")]);
        commit("old", 200, bob, &[("a", b"1\n"), ("bin", b"\0\x01")]);
        commit("skewed parent", 5, countess, &[("name with ümlaut", b"x\n")]);
        commit("behind the window", 90, bob, &[("a", b"9\n8\n")]);
        sandbox.git(&repo, &["checkout", "-q", "-b", "side", "HEAD~1"]);
        commit("side", 25, countess, &[("side", b"1\n2\n3\n")]);
        commit("empty", 12, ada, &[]);
        sandbox.git(&repo, &["checkout", "-q", "main"]);
        commit("main", 20, bob, &[("main", b"1\n")]);
        sandbox.git(&repo, &["merge", "-q", "--no-ff", "--no-commit", "side"]);
        commit("merge", 4, ada, &[]);
        commit("future", -3, bob, &[("a", b"")]);

        let head = agg_head_oid(&repo).unwrap();
        for widest in [30, 400, 9_000] {
            let scan = CommitScan::start(repo.clone(), head.clone(), widest);
            for days in [0, 3, 7, 15, 22, 30, 100, 300, 9_000] {
                if scan.covers(days) {
                    assert_window_matches_git(&repo, &scan, days, false);
                    assert_window_matches_git(&repo, &scan, days, true);
                }
            }
        }
    }

    #[test]
    fn views_loaded_together_share_a_scan_and_a_failure_is_not_kept() {
        let sandbox = git_dirs::tests::Sandbox::new();
        let repo = sandbox.main();
        let path = repo.to_string_lossy().to_string();
        assert!(sandbox.init(&[]));
        assert!(shared_scan(&path, 30).is_err());
        sandbox.commit(&repo, "one");
        let scans: Vec<_> = std::thread::scope(|scope| {
            let started: Vec<_> = [14, 365, 364, 7]
                .map(|days| scope.spawn({ let path = &path; move || shared_scan(path, days).unwrap() }))
                .into();
            started.into_iter().map(|view| view.join().unwrap()).collect()
        });
        let widest = shared_scan(&path, 365).unwrap();
        assert!(scans.iter().any(|scan| Arc::ptr_eq(scan, &widest)));
        assert!(Arc::ptr_eq(&widest, &shared_scan(&path, 7).unwrap()));
        assert_eq!(ranked_contributors(path.clone(), 7, false).unwrap()[0].commits, 1);

        sandbox.commit(&repo, "two");
        assert!(!Arc::ptr_eq(&widest, &shared_scan(&path, 7).unwrap()));
        assert_eq!(ranked_contributors(path, 7, false).unwrap()[0].commits, 2);

        let failed = CommitScan::start(repo, "0".repeat(40), 30);
        assert!(failed.window(30, |_, _| ()).is_err());
        assert!(!failed.covers(30));
    }

    #[test]
    fn dashboard_statistics_expire_for_an_unchanged_head() {
        let now = Instant::now();
        let entry = AggEntry {
            head: "a".into(),
            recorded: now,
            value: 1,
        };
        assert!(entry.is_fresh("a", now + AGG_CACHE_TTL - Duration::from_millis(1)));
        assert!(!entry.is_fresh("a", now + AGG_CACHE_TTL));
        assert!(!entry.is_fresh("b", now));
    }

    #[test]
    fn adding_a_dashboard_view_evicts_only_the_oldest_result() {
        let cache = std::sync::Mutex::new(HashMap::new());
        let start = Instant::now();
        for n in 0..AGG_CACHE_MAX {
            cache.lock().unwrap().insert(
                n.to_string(),
                AggEntry {
                    head: "a".into(),
                    recorded: start + Duration::from_millis(n as u64),
                    value: n,
                },
            );
        }
        agg_cache_put(&cache, "new".into(), "b".into(), 100);
        agg_cache_put(&cache, "1".into(), "c".into(), 200);
        let map = cache.lock().unwrap();
        assert_eq!(map.len(), AGG_CACHE_MAX);
        assert!(!map.contains_key("0"));
        assert_eq!(map["1"].value, 200);
        assert_eq!(map["new"].value, 100);
    }
}

#[derive(Serialize)]
pub struct RepoOverview {
    pub path: String,
    pub name: String,
    pub branch: String,
    pub ahead: u32,
    pub behind: u32,
    pub dirty_count: u32,
    pub last_commit_at: Option<i64>,
    pub commits_last_30d: Vec<u32>,
    pub error: Option<String>,
}

#[derive(Default)]
struct ChangeTotals {
    commits: u32,
    insertions: u32,
    deletions: u32,
}

impl ChangeTotals {
    fn record(&mut self, commit: &ScanCommit) {
        self.commits = self.commits.saturating_add(1);
        self.insertions = self.insertions.saturating_add(commit.insertions);
        self.deletions = self.deletions.saturating_add(commit.deletions);
    }
}

fn rank_contributors(progress: &Progress, commits: &[&ScanCommit]) -> Vec<ContributorStat> {
    let mut totals = HashMap::<usize, ChangeTotals>::new();
    for commit in commits {
        totals.entry(commit.author).or_default().record(commit);
    }
    let mut stats: Vec<ContributorStat> = totals
        .into_iter()
        .filter_map(|(author, totals)| {
            let (name, email) = &progress.authors[author];
            (!name.is_empty() || !email.is_empty()).then(|| ContributorStat {
                name: name.clone(),
                email: email.clone(),
                commits: totals.commits,
                insertions: totals.insertions,
                deletions: totals.deletions,
            })
        })
        .collect();
    stats.sort_by(|a, b| {
        b.commits
            .cmp(&a.commits)
            .then(b.insertions.cmp(&a.insertions))
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.email.cmp(&b.email))
    });
    stats
}

fn ranked_contributors(
    path: String,
    since_days: u32,
    merges: bool,
) -> Result<Vec<ContributorStat>, String> {
    shared_scan(&path, since_days)?.window(since_days, |progress, cutoff| {
        rank_contributors(progress, &window_commits(progress, cutoff, merges))
    })
}

#[tauri::command]
pub async fn repo_contributor_stats(
    path: String,
    since_days: u32,
    limit: Option<u32>,
    include_merges: Option<bool>,
) -> Result<Vec<ContributorStat>, String> {
    spawn_git(move || {
        let mut stats = ranked_contributors(path, since_days, include_merges.unwrap_or(false))?;
        stats.truncate(limit.map_or(usize::MAX, |n| n as usize));
        Ok(stats)
    })
    .await
}

#[derive(Serialize)]
pub struct ContributorSummary {
    total: usize,
    leaders: Vec<ContributorStat>,
    other_commits: u64,
}

impl ContributorSummary {
    fn from_ranked(stats: &[ContributorStat]) -> Self {
        let total = stats.len();
        let other_commits = stats.iter().skip(5).map(|row| u64::from(row.commits)).sum();
        let leaders = stats[..5.min(total)].to_vec();
        Self {
            total,
            leaders,
            other_commits,
        }
    }
}

#[tauri::command]
pub async fn repo_contributor_summary(
    path: String,
    since_days: u32,
) -> Result<ContributorSummary, String> {
    spawn_git(move || {
        let stats = ranked_contributors(path, since_days, false)?;
        Ok(ContributorSummary::from_ranked(&stats))
    })
    .await
}

fn days_since_epoch(ts: i64) -> i64 {
    ts.div_euclid(86_400)
}

fn ymd_from_days(z: i64) -> (i32, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 }.div_euclid(146_097);
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    (y as i32, m, d)
}

fn bucket_key(ts: i64, bucket: &str) -> String {
    let day = days_since_epoch(ts);
    match bucket {
        "month" => {
            let (y, m, _d) = ymd_from_days(day);
            format!("{y:04}-{m:02}-01")
        }
        "week" => {
            // epoch day 0 (1970-01-01) was a Thursday; Monday-aligned start.
            let weekday = (day + 3).rem_euclid(7);
            let monday = day - weekday;
            let (y, m, d) = ymd_from_days(monday);
            format!("{y:04}-{m:02}-{d:02}")
        }
        _ => {
            let (y, m, d) = ymd_from_days(day);
            format!("{y:04}-{m:02}-{d:02}")
        }
    }
}

fn collect_activity(commits: &[&ScanCommit], bucket: &str) -> Vec<ActivityBucket> {
    let mut by_key = std::collections::BTreeMap::<String, ChangeTotals>::new();
    for commit in commits.iter().filter(|commit| commit.time > 0) {
        by_key.entry(bucket_key(commit.time, bucket)).or_default().record(commit);
    }
    by_key
        .into_iter()
        .map(|(bucket, totals)| ActivityBucket {
            bucket,
            commits: totals.commits,
            insertions: totals.insertions,
            deletions: totals.deletions,
        })
        .collect()
}

#[tauri::command]
pub async fn repo_activity_buckets(
    path: String,
    since_days: u32,
    bucket: String,
    include_merges: Option<bool>,
) -> Result<Vec<ActivityBucket>, String> {
    spawn_git(move || {
        let merges = include_merges.unwrap_or(false);
        shared_scan(&path, since_days)?.window(since_days, |progress, cutoff| {
            collect_activity(&window_commits(progress, cutoff, merges), &bucket)
        })
    })
    .await
}

/// Porcelain v2 puts branch information and changes in one status snapshot.
fn overview_status(repo: &PathBuf) -> Result<(String, UpstreamSyncCounts, u32), String> {
    let status = run_git(
        repo,
        &[
            "--no-optional-locks",
            "status",
            "--porcelain=v2",
            "-z",
            "--branch",
            "--ahead-behind",
            "--untracked-files=normal",
        ],
    );
    let mut branch = String::new();
    let mut sync = UpstreamSyncCounts {
        ahead: 0,
        behind: 0,
    };
    let mut changed = 0u32;
    let raw = match status {
        Ok(raw) => raw,
        Err(error) => {
            // A bare repository still has branch/history data but no worktree status.
            if !run_git(repo, &["rev-parse", "--is-bare-repository"])
                .is_ok_and(|bare| bare.trim() == "true")
            {
                return Err(error);
            }
            let branch = run_git(repo, &["symbolic-ref", "--short", "HEAD"])
                .unwrap_or_else(|_| "HEAD".into());
            return Ok((branch.trim().into(), compute_upstream_sync(repo), 0));
        }
    };
    let mut records = raw.split_terminator('\0');
    while let Some(record) = records.next() {
        if let Some(name) = record.strip_prefix("# branch.head ") {
            branch = if name == "(detached)" { "HEAD" } else { name }.into();
        } else if let Some(counts) = record.strip_prefix("# branch.ab +") {
            if let Some((ahead, behind)) = counts.split_once(" -") {
                sync.ahead = ahead.parse().unwrap_or(0);
                sync.behind = behind.parse().unwrap_or(0);
            }
        } else if record.starts_with("2 ") {
            records.next(); // Previous name belongs to this rename/copy entry.
            changed += 1;
        } else if record.starts_with("1 ") || record.starts_with("? ") || record.starts_with("u ") {
            changed += 1;
        }
    }
    Ok((branch, sync, changed))
}

fn collect_repo_overview(path: String) -> RepoOverview {
    let repo = PathBuf::from(&path);
    let name = repo
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_string();

    let (branch, sync, dirty_count) = match overview_status(&repo) {
        Ok(status) => status,
        Err(error) => {
            return RepoOverview {
                path,
                name,
                branch: String::new(),
                ahead: 0,
                behind: 0,
                dirty_count: 0,
                last_commit_at: None,
                commits_last_30d: vec![0; 30],
                error: Some(error),
            }
        }
    };

    let last_commit_at = run_git(&repo, &["log", "-1", "--format=%ct"])
        .ok()
        .and_then(|s| s.trim().parse::<i64>().ok());

    let mut counts = vec![0u32; 30];
    if let Ok(out) = run_git(
        &repo,
        &[
            "log",
            "--no-merges",
            "--since=30.days.ago",
            "--pretty=format:%ct",
        ],
    ) {
        let now_secs = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs() as i64)
            .unwrap_or(0);
        let now_day = days_since_epoch(now_secs);
        for line in out.lines() {
            let ts: i64 = match line.trim().parse() {
                Ok(v) => v,
                Err(_) => continue,
            };
            let days_ago = now_day - days_since_epoch(ts);
            if (0..30).contains(&days_ago) {
                let idx = 29 - days_ago as usize;
                counts[idx] = counts[idx].saturating_add(1);
            }
        }
    }

    RepoOverview {
        path,
        name,
        branch,
        ahead: sync.ahead,
        behind: sync.behind,
        dirty_count,
        last_commit_at,
        commits_last_30d: counts,
        error: None,
    }
}

#[tauri::command]
pub async fn repos_overview(paths: Vec<String>) -> Result<Vec<RepoOverview>, String> {
    let semaphore = std::sync::Arc::new(tokio::sync::Semaphore::new(4));
    let mut handles = Vec::with_capacity(paths.len());
    for p in paths {
        let permit = semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| e.to_string())?;
        handles.push(tokio::task::spawn_blocking(move || {
            let _permit = permit;
            collect_repo_overview(p)
        }));
    }
    let mut out = Vec::with_capacity(handles.len());
    for h in handles {
        match h.await {
            Ok(ov) => out.push(ov),
            Err(_) => continue,
        }
    }
    Ok(out)
}
