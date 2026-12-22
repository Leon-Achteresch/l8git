use super::tags::tags_by_target_with;
use super::{
    git_command, run_git_command, spawn_git, CommitFields, CommitSearchResult,
    COMMIT_PRETTY_FORMAT, COMMIT_TEXT_ENCODING,
};
use std::collections::hash_map::DefaultHasher;
use std::hash::{Hash, Hasher};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use std::time::{Duration, Instant};
use std::{collections::HashMap, path::PathBuf};

fn is_full_oid(hash: &str, width: usize) -> bool {
    hash.len() == width && hash.bytes().all(|byte| byte.is_ascii_hexdigit())
}

fn search_git_command() -> std::process::Command {
    let mut command = git_command();
    command
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_OPTIONAL_LOCKS", "0");
    command
}

fn match_commit_record<'a>(
    needle: &str,
    record: &CommitFields<'_>,
    paths: impl Iterator<Item = &'a str>,
) -> Option<Vec<String>> {
    let mut matched_paths = Vec::new();
    let mut matched = record.hash.contains(needle)
        || record.author.to_lowercase().contains(needle)
        || record.email.to_lowercase().contains(needle)
        || record.subject.to_lowercase().contains(needle)
        || record.body.to_lowercase().contains(needle);
    for p in paths {
        if p.to_lowercase().contains(needle) {
            matched = true;
            matched_paths.push(p);
        }
    }
    if !matched {
        return None;
    }
    matched_paths.sort();
    matched_paths.dedup();
    const MAX_PATHS: usize = 12;
    if matched_paths.len() > MAX_PATHS {
        matched_paths.truncate(MAX_PATHS);
    }
    Some(matched_paths.into_iter().map(str::to_owned).collect())
}

const SEARCH_MIN_QUERY_LEN: usize = 2;
const SCAN_TTL: Duration = Duration::from_secs(60);
const RESULT_TTL: Duration = Duration::from_secs(30);
const SCAN_CACHE_BYTES: usize = 64 << 20;

type Scans = HashMap<String, (Instant, Instant, Arc<String>)>;
type Gate = Mutex<Option<Arc<String>>>;
type SearchCache = HashMap<String, (Instant, Vec<CommitSearchResult>)>;

fn scans() -> &'static Mutex<Scans> {
    static SCANS: OnceLock<Mutex<Scans>> = OnceLock::new();
    SCANS.get_or_init(Default::default)
}

fn results() -> &'static Mutex<SearchCache> {
    static RESULTS: OnceLock<Mutex<SearchCache>> = OnceLock::new();
    RESULTS.get_or_init(Default::default)
}

fn prune_scans(scans: &mut Scans) {
    scans.retain(|_, (created, _, _)| created.elapsed() < SCAN_TTL);
    while scans.values().map(|(_, _, out)| out.len()).sum::<usize>() > SCAN_CACHE_BYTES {
        let Some(oldest) = scans
            .iter()
            .min_by_key(|(_, (_, used, _))| *used)
            .map(|(key, _)| key.clone())
        else {
            break;
        };
        scans.remove(&oldest);
    }
}

pub(super) fn release_search_cache(repo: &str) {
    let prefix = format!("{repo}|");
    let mut scans = scans().lock().unwrap_or_else(|e| e.into_inner());
    let mut results = results().lock().unwrap_or_else(|e| e.into_inner());
    scans.retain(|key, _| !key.starts_with(&prefix));
    results.retain(|key, _| !key.starts_with(&prefix));
}

fn release_caches_when_idle() {
    static RUNNING: AtomicBool = AtomicBool::new(false);
    if RUNNING.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("l8git-search-cache".into())
        .spawn(|| loop {
            std::thread::sleep(SCAN_TTL);
            let mut scans = scans().lock().unwrap_or_else(|e| e.into_inner());
            let mut results = results().lock().unwrap_or_else(|e| e.into_inner());
            prune_scans(&mut scans);
            results.retain(|_, (at, _)| at.elapsed() < RESULT_TTL);
            if scans.is_empty() && results.is_empty() {
                RUNNING.store(false, Ordering::SeqCst);
                return;
            }
        });
    if spawned.is_err() {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

fn repo_state(git: &dyn Fn(&[&str]) -> Result<String, String>, hide_t3: bool) -> u64 {
    let refs = git(&["show-ref", "--head"]).unwrap_or_default();
    let worktrees = git(&["worktree", "list", "--porcelain"]).unwrap_or_default();
    let mut hasher = DefaultHasher::new();
    refs.lines()
        .filter(|line| !(hide_t3 && line.contains(" refs/t3/")))
        .for_each(|line| line.hash(&mut hasher));
    worktrees.hash(&mut hasher);
    hasher.finish()
}

fn cached_scan(
    key: &str,
    scan: impl FnOnce() -> Result<(String, bool), String>,
) -> Result<Arc<String>, String> {
    static GATES: OnceLock<Mutex<HashMap<String, Weak<Gate>>>> = OnceLock::new();
    let lookup = || {
        let mut scans = scans().lock().unwrap_or_else(|e| e.into_inner());
        prune_scans(&mut scans);
        scans.get_mut(key).map(|(_, used, out)| {
            *used = Instant::now();
            out.clone()
        })
    };
    if let Some(out) = lookup() {
        return Ok(out);
    }
    let gate = {
        let mut gates = GATES
            .get_or_init(Default::default)
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        gates.retain(|_, gate| gate.strong_count() > 0);
        match gates.get(key).and_then(Weak::upgrade) {
            Some(gate) => gate,
            None => {
                let gate = Arc::new(Mutex::new(None));
                gates.insert(key.to_string(), Arc::downgrade(&gate));
                gate
            }
        }
    };
    let mut shared = gate.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(out) = shared.clone().or_else(lookup) {
        return Ok(out);
    }
    let (mut out, cacheable) = scan()?;
    out.shrink_to_fit();
    let out = Arc::new(out);
    *shared = Some(out.clone());
    if cacheable && out.len() <= SCAN_CACHE_BYTES {
        let mut scans = scans().lock().unwrap_or_else(|e| e.into_inner());
        let now = Instant::now();
        scans.insert(key.to_string(), (now, now, out.clone()));
        prune_scans(&mut scans);
        drop(scans);
        release_caches_when_idle();
    }
    Ok(out)
}
const SEARCH_MAX_SCAN_LIMIT: usize = 50_000;

#[tauri::command]
pub async fn repo_search_commits(
    path: String,
    query: String,
    skip: usize,
    limit: usize,
    hide_t3_checkpoints: Option<bool>,
    search_paths: Option<bool>,
    scan_limit: Option<usize>,
) -> Result<Vec<CommitSearchResult>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let git = |args: &[&str]| run_git_command(search_git_command(), &repo, args);
        let object_format = git(&["rev-parse", "--show-object-format"])
            .map_err(|_| format!("'{path}' is not a git repository"))?;
        let width = match object_format.trim() {
            // Older Git versions echo an unrecognized rev-parse option.
            // Those versions only supported SHA-1 repositories.
            "sha1" | "--show-object-format" => 40,
            "sha256" => 64,
            _ => return Err("Unsupported Git object format for commit search".into()),
        };
        let needle = query.trim().to_lowercase();
        if needle.chars().count() < SEARCH_MIN_QUERY_LEN {
            return Ok(Vec::new());
        }
        let hide_t3 = hide_t3_checkpoints.unwrap_or(true);
        let with_paths = search_paths.unwrap_or(true);
        let capped = limit.clamp(1, 500);
        let scan = scan_limit.map(|n| n.clamp(1, SEARCH_MAX_SCAN_LIMIT).saturating_add(skip));
        let exact_oid = is_full_oid(&needle, width);
        let state = repo_state(&git, hide_t3);
        let cache_key =
            format!("{path}|{width}|{state}|{needle}|{hide_t3}|{with_paths}|{scan:?}");
        if let Ok(cache) = results().lock() {
            if let Some((at, hits)) = cache.get(&cache_key) {
                if at.elapsed() < RESULT_TTL {
                    return Ok(hits.iter().skip(skip).take(capped).cloned().collect());
                }
            }
        }
        let tag_map = tags_by_target_with(&repo, search_git_command());
        let max_count = scan.map(|n| format!("--max-count={n}"));
        let mut search_args = vec!["log", "-z", "--no-show-signature", "--no-notes"];
        if let Some(ref max) = max_count {
            search_args.push(max);
        }
        let exclude_arg = "--exclude=refs/t3/*".to_string();
        if hide_t3 {
            search_args.push(&exclude_arg);
        }
        search_args.extend_from_slice(&[
            "--all",
            "--date-order",
            COMMIT_TEXT_ENCODING,
            COMMIT_PRETTY_FORMAT,
        ]);
        let names = with_paths && !exact_oid;
        if names {
            search_args.push("--name-only");
        }
        let scan_key = format!("{path}|{state}|{hide_t3}|{names}|{scan:?}");
        let mut stable = true;
        let out = cached_scan(&scan_key, || {
            let out = git(&search_args)?;
            stable = repo_state(&git, hide_t3) == state;
            Ok((out, stable))
        })?;
        let mut records = out.split_terminator('\0');
        let mut out_results: Vec<CommitSearchResult> = Vec::new();
        while let Some(hash) = records.next() {
            let record = CommitFields::read(hash, &mut records)?;
            if !is_full_oid(hash, width) {
                return Err("Invalid Git object ID in commit search record".into());
            }
            // With pretty=format (not tformat), the empty NUL token is the
            // boundary between commits. Filenames can contain US and look
            // like metadata, so only read metadata at a record boundary.
            let paths = records.by_ref().take_while(|token| !token.is_empty());
            let matched_paths = if exact_oid {
                paths.for_each(drop);
                if !hash.eq_ignore_ascii_case(&needle) {
                    continue;
                }
                Vec::new()
            } else {
                let paths = paths.enumerate().filter_map(|(index, raw)| {
                    let path = if index == 0 {
                        raw.strip_prefix('\n').unwrap_or(raw)
                    } else {
                        raw
                    };
                    (!path.is_empty()).then_some(path)
                });
                let Some(matched) = match_commit_record(&needle, &record, paths) else {
                    continue;
                };
                matched
            };
            let tags = tag_map.get(hash).cloned().unwrap_or_default();
            out_results.push(CommitSearchResult {
                commit: record.into_commit(tags),
                matched_paths,
            });
        }
        let page = out_results
            .iter()
            .skip(skip)
            .take(capped)
            .cloned()
            .collect();
        if stable && out_results.len() <= 10_000 {
            if let Ok(mut cache) = results().lock() {
                cache.retain(|_, (at, _)| at.elapsed() < RESULT_TTL);
                if cache.len() >= 8 {
                    cache.clear();
                }
                cache.insert(cache_key, (Instant::now(), out_results));
            }
            release_caches_when_idle();
        }
        Ok(page)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::{cached_scan, repo_state};
    use std::path::Path;
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[test]
    fn a_scan_is_reused_for_its_key_and_only_stable_scans_are_cached() {
        let runs = AtomicUsize::new(0);
        let scan = |out: &str, stable: bool| {
            runs.fetch_add(1, Ordering::SeqCst);
            Ok::<_, String>((out.to_string(), stable))
        };
        let key = format!("scan-test-{}", std::process::id());
        assert_eq!(*cached_scan(&key, || scan("a", true)).unwrap(), "a");
        assert_eq!(*cached_scan(&key, || scan("b", true)).unwrap(), "a");
        assert_eq!(runs.load(Ordering::SeqCst), 1);

        let moved = format!("{key}-moved");
        assert_eq!(*cached_scan(&moved, || scan("c", false)).unwrap(), "c");
        assert_eq!(*cached_scan(&moved, || scan("d", true)).unwrap(), "d");

        let failed = format!("{key}-failed");
        assert!(cached_scan(&failed, || Err("boom".to_string())).is_err());
        assert_eq!(*cached_scan(&failed, || scan("e", true)).unwrap(), "e");
        assert_eq!(runs.load(Ordering::SeqCst), 4);
    }

    #[test]
    fn waiters_share_a_scan_that_is_not_cached() {
        let runs = AtomicUsize::new(0);
        let key = format!("scan-shared-{}", std::process::id());
        std::thread::scope(|scope| {
            let first = scope.spawn(|| {
                cached_scan(&key, || {
                    runs.fetch_add(1, Ordering::SeqCst);
                    std::thread::sleep(std::time::Duration::from_millis(300));
                    Ok(("first".to_string(), false))
                })
            });
            std::thread::sleep(std::time::Duration::from_millis(100));
            let second = cached_scan(&key, || {
                runs.fetch_add(1, Ordering::SeqCst);
                Ok(("second".to_string(), false))
            });
            assert_eq!(*first.join().unwrap().unwrap(), "first");
            assert_eq!(*second.unwrap(), "first");
        });
        assert_eq!(runs.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn repo_state_changes_with_a_commit_on_another_worktrees_detached_head() {
        let root = std::env::temp_dir().join(format!("l8git-search-state-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let (main, linked) = (root.join("main"), root.join("linked"));
        std::fs::create_dir_all(&main).unwrap();
        let git = |dir: &Path, args: &[&str]| {
            let out = Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(["-c", "user.name=T", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false"])
                .args(args)
                .output()
                .map_err(|e| e.to_string())?;
            out.status
                .success()
                .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
                .ok_or_else(|| String::from_utf8_lossy(&out.stderr).into_owned())
        };
        git(&main, &["init", "-q"]).unwrap();
        git(&main, &["commit", "-q", "--allow-empty", "-m", "base"]).unwrap();
        git(&main, &["worktree", "add", "-q", "--detach", linked.to_str().unwrap()]).unwrap();
        let state = |hide_t3| repo_state(&|args: &[&str]| git(&main, args), hide_t3);
        let before = state(true);

        git(&linked, &["commit", "-q", "--allow-empty", "-m", "detached"]).unwrap();
        let after = state(true);
        assert_ne!(before, after);

        git(&main, &["update-ref", "refs/t3/checkpoint", "HEAD"]).unwrap();
        assert_eq!(state(true), after);
        assert_ne!(state(false), after);
        let _ = std::fs::remove_dir_all(&root);
    }
}
