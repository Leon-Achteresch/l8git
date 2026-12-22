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

fn contains_folded(text: &str, needle: &str) -> bool {
    if !text.is_ascii() {
        return text.to_lowercase().contains(needle);
    }
    let (text, needle) = (text.as_bytes(), needle.as_bytes());
    let Some(first) = needle.first() else {
        return true;
    };
    memchr::memchr2_iter(*first, first.to_ascii_uppercase(), text).any(|start| {
        text.get(start..start + needle.len())
            .is_some_and(|window| window.eq_ignore_ascii_case(needle))
    })
}

fn record_matches<'a>(
    needle: &str,
    record: &CommitFields<'_>,
    mut paths: impl Iterator<Item = &'a str>,
) -> bool {
    record.hash.contains(needle)
        || contains_folded(record.author, needle)
        || contains_folded(record.email, needle)
        || contains_folded(record.subject, needle)
        || contains_folded(record.body, needle)
        || paths.any(|path| contains_folded(path, needle))
}

fn matched_paths<'a>(needle: &str, paths: impl Iterator<Item = &'a str>) -> Vec<String> {
    const MAX_PATHS: usize = 12;
    let mut matched: Vec<&str> = paths.filter(|path| contains_folded(path, needle)).collect();
    matched.sort_unstable();
    matched.dedup();
    matched.truncate(MAX_PATHS);
    matched.into_iter().map(str::to_owned).collect()
}

fn record_paths<'a, 'r, I: Iterator<Item = &'a str>>(
    records: &'r mut I,
) -> impl Iterator<Item = &'a str> + use<'a, 'r, I> {
    records
        .take_while(|token| !token.is_empty())
        .enumerate()
        .map(|(index, raw)| {
            if index == 0 {
                raw.strip_prefix('\n').unwrap_or(raw)
            } else {
                raw
            }
        })
        .filter(|path| !path.is_empty())
}

struct SearchHits {
    log: Arc<String>,
    offsets: Vec<usize>,
    tags: HashMap<usize, Vec<String>>,
}

impl SearchHits {
    fn page(
        &self,
        paths_for: Option<&str>,
        skip: usize,
        limit: usize,
    ) -> Result<Vec<CommitSearchResult>, String> {
        self.offsets
            .iter()
            .skip(skip)
            .take(limit)
            .map(|offset| {
                let mut records = self.log[*offset..].split_terminator('\0');
                let hash = records.next().ok_or("Missing commit search record")?;
                let record = CommitFields::read(hash, &mut records)?;
                Ok(CommitSearchResult {
                    commit: record.into_commit(self.tags.get(offset).cloned().unwrap_or_default()),
                    matched_paths: paths_for
                        .map(|needle| matched_paths(needle, record_paths(&mut records)))
                        .unwrap_or_default(),
                })
            })
            .collect()
    }

    fn cacheable(self) -> Option<Self> {
        if self.offsets.len() > MAX_CACHED_HITS {
            return None;
        }
        let hits = if self.log.len() > SCAN_CACHE_BYTES { self.compact() } else { self };
        (hits.log.len() <= SCAN_CACHE_BYTES).then_some(hits)
    }

    fn compact(&self) -> Self {
        let mut log = String::new();
        let mut offsets = Vec::with_capacity(self.offsets.len());
        let mut tags = HashMap::new();
        for offset in &self.offsets {
            let record = &self.log[*offset..];
            let paths = record.match_indices('\0').nth(7).map_or(record.len(), |(at, _)| at + 1);
            let end = if record[paths..].starts_with('\0') {
                paths + 1
            } else {
                record[paths..].find("\0\0").map_or(record.len(), |at| paths + at + 2)
            };
            if let Some(names) = self.tags.get(offset) {
                tags.insert(log.len(), names.clone());
            }
            offsets.push(log.len());
            log.push_str(&record[..end]);
        }
        Self { log: Arc::new(log), offsets, tags }
    }
}

fn prune_results(results: &mut SearchCache) {
    results.retain(|_, (at, _)| at.elapsed() < RESULT_TTL);
    loop {
        let logs: HashMap<_, _> = results
            .values()
            .map(|(_, hits)| (Arc::as_ptr(&hits.log), hits.log.len()))
            .collect();
        if results.len() <= MAX_CACHED_SEARCHES && logs.values().sum::<usize>() <= SCAN_CACHE_BYTES {
            return;
        }
        let oldest = results.iter().min_by_key(|(_, (at, _))| *at).map(|(key, _)| key.clone());
        let Some(oldest) = oldest else { return };
        results.remove(&oldest);
    }
}

const SEARCH_MIN_QUERY_LEN: usize = 2;
const SCAN_TTL: Duration = Duration::from_secs(60);
const RESULT_TTL: Duration = Duration::from_secs(30);
const SCAN_CACHE_BYTES: usize = 64 << 20;
const MAX_CACHED_HITS: usize = 100_000;
const MAX_CACHED_SEARCHES: usize = 8;

type Scans = HashMap<String, (Instant, Instant, Arc<String>)>;
type Gate = Mutex<Option<Arc<String>>>;
type SearchCache = HashMap<String, (Instant, Arc<SearchHits>)>;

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
            prune_results(&mut results);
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
        let paths_for = (!exact_oid).then_some(needle.as_str());
        let cached = results().lock().ok().and_then(|cache| {
            cache
                .get(&cache_key)
                .filter(|(at, _)| at.elapsed() < RESULT_TTL)
                .map(|(_, hits)| hits.clone())
        });
        if let Some(hits) = cached {
            return hits.page(paths_for, skip, capped);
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
        let mut offsets = Vec::new();
        let mut tags = HashMap::new();
        while let Some(hash) = records.next() {
            let record = CommitFields::read(hash, &mut records)?;
            if !is_full_oid(hash, width) {
                return Err("Invalid Git object ID in commit search record".into());
            }
            // With pretty=format (not tformat), the empty NUL token is the
            // boundary between commits. Filenames can contain US and look
            // like metadata, so only read metadata at a record boundary.
            let mut paths = record_paths(&mut records);
            let matched = if exact_oid {
                hash.eq_ignore_ascii_case(&needle)
            } else {
                record_matches(&needle, &record, &mut paths)
            };
            paths.for_each(drop);
            if matched {
                let offset = hash.as_ptr() as usize - out.as_ptr() as usize;
                if let Some(names) = tag_map.get(hash) {
                    tags.insert(offset, names.clone());
                }
                offsets.push(offset);
            }
        }
        let hits = SearchHits { log: out.clone(), offsets, tags };
        let page = hits.page(paths_for, skip, capped)?;
        if let Some(hits) = stable.then(|| hits.cacheable()).flatten() {
            if let Ok(mut cache) = results().lock() {
                cache.insert(cache_key, (Instant::now(), Arc::new(hits)));
                prune_results(&mut cache);
            }
            release_caches_when_idle();
        }
        Ok(page)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::{cached_scan, contains_folded, repo_state, SearchHits};
    use std::collections::HashMap;
    use std::path::Path;
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    #[test]
    fn folding_matches_a_full_lowercase_search() {
        let texts = [
            "", "a", "Fix PARSER", "fix parser", "İstanbul", "STRASSE Straße", "\u{212A}elvin",
            "ÄÖÜ mixed ASCII", "aaab", "ΑΣ ΟΔΟΣ", "x\ty_Z-9",
        ];
        for text in texts {
            for needle in ["", "a", "parser", "i\u{307}", "straße", "k", "äöü", "aab", "ος", "_z", "zz"] {
                assert_eq!(
                    contains_folded(text, needle),
                    text.to_lowercase().contains(needle),
                    "{text:?} {needle:?}"
                );
            }
        }
    }

    #[test]
    fn a_compacted_result_pages_like_the_full_log() {
        let hash = |digit: &str| digit.repeat(40);
        let record = |digit: &str, body: &str, paths: &[&str]| {
            let paths: String = paths.iter().map(|path| format!("{path}\0")).collect();
            let paths = if paths.is_empty() { paths } else { format!("\n{paths}") };
            format!(
                "{}\0abc\0Ann\0a@e\02020-01-01T00:00:00Z\0{}\0subject {digit}\0{body}\0{paths}\0",
                hash(digit),
                hash("f"),
            )
        };
        let log = [
            record("1", "", &["src/one.rs", "src/two.rs"]),
            record("2", "body\nmore", &[]),
            record("3", "", &["src/three.rs"]),
            record("4", "", &[]),
        ]
        .concat();
        let offsets: Vec<_> = ["2", "3", "4"].map(|digit| log.find(&hash(digit)).unwrap()).into();
        let tags = HashMap::from([(offsets[1], vec!["v3".to_string()])]);
        let hits = SearchHits { log: Arc::new(log), offsets, tags };
        let small = hits.compact();
        assert!(small.log.len() < hits.log.len());
        for (skip, limit) in [(0, 3), (1, 1), (2, 5), (3, 1)] {
            let page = |hits: &SearchHits| {
                serde_json::to_value(hits.page(Some("src/t"), skip, limit).unwrap()).unwrap()
            };
            assert_eq!(page(&hits), page(&small));
        }
        let page = small.page(Some("src/t"), 0, 3).unwrap();
        assert_eq!(page[1].matched_paths, ["src/three.rs"]);
        assert_eq!(page[1].commit.tags, ["v3"]);
        assert!(page[0].matched_paths.is_empty() && page[2].matched_paths.is_empty());
    }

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
