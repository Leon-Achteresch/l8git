use super::*;
use std::{
    io::{BufRead, BufReader, Read},
    process::Child,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
};

const MAX_COMMITS: usize = 10_000;
const MAX_CHANGES: usize = 400_000;
const MAX_FILES: usize = 400_000;
const MAX_SUBJECT_CHARS: usize = 300;
const LATEST_DATE: i64 = 253_402_300_799;
const PROGRESS_STEP: usize = 250;
const CANCELED: &str = "__TIME_TRAVEL_CANCELED__";
const TOO_LARGE: &str = "__TIME_TRAVEL_TOO_LARGE__";

const MODIFIED: u32 = 0;
const ADDED: u32 = 1;
const DELETED: u32 = 2;

#[derive(Serialize, Debug)]
pub struct TravelCommit {
    hash: String,
    ts: i64,
    author: u32,
    subject: String,
    changes: Vec<u32>,
}

#[derive(Serialize, Debug, Default)]
pub struct TravelHistory {
    paths: Vec<String>,
    files: Vec<u32>,
    authors: Vec<String>,
    commits: Vec<TravelCommit>,
    truncated: bool,
}

#[derive(Clone, Copy)]
struct Limits {
    commits: usize,
    changes: usize,
    files: usize,
}

const LIMITS: Limits = Limits {
    commits: MAX_COMMITS,
    changes: MAX_CHANGES,
    files: MAX_FILES,
};

#[derive(Default)]
struct TravelJob {
    id: String,
    canceled: AtomicBool,
    child: Mutex<Option<Child>>,
}

impl TravelJob {
    fn child(&self) -> MutexGuard<'_, Option<Child>> {
        self.child.lock().unwrap_or_else(|error| error.into_inner())
    }

    fn kill(&self) {
        if let Some(child) = self.child().as_mut() {
            let _ = child.kill();
        }
    }

    fn cancel(&self) {
        self.canceled.store(true, Ordering::SeqCst);
        self.kill();
    }

    fn check(&self) -> Result<(), String> {
        if self.canceled.load(Ordering::SeqCst) {
            return Err(CANCELED.into());
        }
        Ok(())
    }
}

fn current_job() -> MutexGuard<'static, Option<Arc<TravelJob>>> {
    static CURRENT: Mutex<Option<Arc<TravelJob>>> = Mutex::new(None);
    CURRENT.lock().unwrap_or_else(|error| error.into_inner())
}

#[derive(Default)]
struct Interner {
    ids: HashMap<Vec<u8>, u32>,
    names: Vec<String>,
}

impl Interner {
    fn id(&mut self, name: &[u8]) -> u32 {
        if let Some(id) = self.ids.get(name) {
            return *id;
        }
        let id = self.names.len() as u32;
        self.names.push(String::from_utf8_lossy(name).into_owned());
        self.ids.insert(name.to_vec(), id);
        id
    }
}

fn read_records(
    job: &TravelJob,
    repo: &PathBuf,
    args: &[&str],
    mut on_record: impl FnMut(&[u8]) -> Result<bool, String>,
) -> Result<(), String> {
    job.check()?;
    let span = cmdlog::start(&repo.to_string_lossy(), args);
    let spawned = crate::cmd::local_git_command()
        .arg("-C")
        .arg(repo)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn();
    let mut child = match spawned {
        Ok(child) => child,
        Err(error) => {
            span.finish(false);
            return Err(format!("failed to run git: {error}"));
        }
    };
    let stdout = child.stdout.take();
    let stderr = child.stderr.take();
    *job.child() = Some(child);
    if job.canceled.load(Ordering::SeqCst) {
        job.kill();
    }
    let errors = std::thread::spawn(move || {
        let mut raw = Vec::new();
        if let Some(mut stderr) = stderr {
            let _ = stderr.read_to_end(&mut raw);
        }
        raw
    });

    let mut finished_early = false;
    let mut result = Ok(());
    if let Some(stdout) = stdout {
        let mut reader = BufReader::with_capacity(64 * 1024, stdout);
        let mut record = Vec::new();
        loop {
            record.clear();
            match reader.read_until(0, &mut record) {
                Ok(0) => break,
                Ok(_) => {}
                Err(error) => {
                    result = Err(error.to_string());
                    break;
                }
            }
            if record.last() == Some(&0) {
                record.pop();
            }
            match on_record(&record) {
                Ok(true) => {}
                Ok(false) => {
                    finished_early = true;
                    break;
                }
                Err(error) => {
                    result = Err(error);
                    break;
                }
            }
        }
    }
    if finished_early || result.is_err() {
        job.kill();
    }
    let child = job.child().take();
    let status = child.map(|mut child| child.wait());
    let stderr = errors.join().unwrap_or_default();
    let success = matches!(&status, Some(Ok(status)) if status.success());
    span.finish(success || finished_early);
    job.check()?;
    result?;
    if success || finished_early {
        return Ok(());
    }
    Err(merged_failure_message("", &String::from_utf8_lossy(&stderr)))
}

enum Expect {
    Header,
    Time,
    Author,
    Subject,
    Status,
    Path(u32),
}

fn is_shallow_boundary(repo: &PathBuf, hash: &str) -> bool {
    run_git(repo, &["rev-parse", "--git-path", "shallow"])
        .ok()
        .and_then(|path| std::fs::read_to_string(repo.join(path.trim_end())).ok())
        .is_some_and(|boundaries| boundaries.lines().any(|line| line == hash))
}

fn collect(
    job: &TravelJob,
    repo: &PathBuf,
    limits: Limits,
    mut on_progress: impl FnMut(usize),
) -> Result<TravelHistory, String> {
    let head = match resolve_git_commit_with(crate::cmd::local_git_command(), repo, "HEAD") {
        Ok(head) => head,
        Err(error) => {
            return match run_git(repo, &["symbolic-ref", "-q", "HEAD"]) {
                Ok(_) => Ok(TravelHistory::default()),
                Err(_) => Err(error),
            };
        }
    };

    let mut paths = Interner::default();
    let mut files = Vec::new();
    read_records(
        job,
        repo,
        &["ls-tree", "-r", "-z", "--name-only", "--full-tree", &head],
        |path| {
            if files.len() >= limits.files {
                return Err(TOO_LARGE.into());
            }
            files.push(paths.id(path));
            Ok(true)
        },
    )?;

    let mut authors = Interner::default();
    let mut commits: Vec<TravelCommit> = Vec::new();
    let mut total_changes = 0usize;
    let mut truncated = false;
    let mut expect = Expect::Header;
    let max_count = format!("--max-count={}", limits.commits + 1);
    read_records(
        job,
        repo,
        &[
            "-c",
            "log.showRoot=true",
            "-c",
            "log.diffMerges=separate",
            "log",
            "-z",
            "--first-parent",
            "-m",
            "--name-status",
            "--no-renames",
            "--no-relative",
            "--no-ext-diff",
            "--ignore-submodules=none",
            "--no-show-signature",
            "--no-notes",
            "--no-color",
            COMMIT_TEXT_ENCODING,
            &max_count,
            "--format=%x01%H%x00%ct%x00%aN%x00%s",
            &head,
            "--",
        ],
        |record| {
            if let Expect::Status = expect {
                let status = record.strip_prefix(b"\n").unwrap_or(record);
                match status.first() {
                    None => return Ok(true),
                    Some(1) => expect = Expect::Header,
                    Some(kind) => {
                        expect = Expect::Path(match kind {
                            b'A' => ADDED,
                            b'D' => DELETED,
                            _ => MODIFIED,
                        });
                        return Ok(true);
                    }
                }
            }
            match expect {
                Expect::Header => {
                    if commits.len() >= limits.commits {
                        truncated = true;
                        return Ok(false);
                    }
                    if commits.len() % PROGRESS_STEP == 0 {
                        on_progress(commits.len());
                    }
                    let hash = record
                        .strip_prefix(b"\x01")
                        .ok_or("Unexpected git log output")?;
                    commits.push(TravelCommit {
                        hash: String::from_utf8_lossy(hash).into_owned(),
                        ts: 0,
                        author: 0,
                        subject: String::new(),
                        changes: Vec::new(),
                    });
                    expect = Expect::Time;
                }
                Expect::Path(kind) => {
                    if total_changes >= limits.changes {
                        commits.pop();
                        if commits.is_empty() {
                            return Err(TOO_LARGE.into());
                        }
                        truncated = true;
                        return Ok(false);
                    }
                    total_changes += 1;
                    if let Some(commit) = commits.last_mut() {
                        commit.changes.push(paths.id(record) * 4 + kind);
                    }
                    expect = Expect::Status;
                }
                _ => {
                    let Some(commit) = commits.last_mut() else {
                        return Err("Unexpected git log output".into());
                    };
                    expect = match expect {
                        Expect::Time => {
                            commit.ts = String::from_utf8_lossy(record)
                                .parse::<i64>()
                                .unwrap_or(0)
                                .clamp(0, LATEST_DATE);
                            Expect::Author
                        }
                        Expect::Author => {
                            commit.author = authors.id(record);
                            Expect::Subject
                        }
                        _ => {
                            commit.subject = String::from_utf8_lossy(record)
                                .chars()
                                .take(MAX_SUBJECT_CHARS)
                                .collect();
                            Expect::Status
                        }
                    };
                }
            }
            Ok(true)
        },
    )?;
    if let Some(oldest) = commits.last_mut() {
        if !truncated && is_shallow_boundary(repo, &oldest.hash) {
            oldest.changes.clear();
            truncated = true;
        }
    }
    commits.reverse();
    Ok(TravelHistory {
        paths: paths.names,
        files,
        authors: authors.names,
        commits,
        truncated,
    })
}

#[tauri::command]
pub async fn repo_time_travel(
    path: String,
    op_id: String,
    progress: tauri::ipc::Channel<usize>,
) -> Result<TravelHistory, String> {
    let job = Arc::new(TravelJob {
        id: op_id,
        ..Default::default()
    });
    if let Some(previous) = current_job().replace(Arc::clone(&job)) {
        previous.cancel();
    }
    spawn_git(move || {
        let result = collect(&job, &PathBuf::from(path), LIMITS, |count| {
            let _ = progress.send(count);
        });
        let mut current = current_job();
        if current.as_ref().is_some_and(|active| Arc::ptr_eq(active, &job)) {
            *current = None;
        }
        result
    })
    .await
}

#[tauri::command]
pub async fn repo_time_travel_cancel(op_id: String) -> Result<bool, String> {
    let job = current_job().clone().filter(|job| job.id == op_id);
    if let Some(job) = &job {
        job.cancel();
    }
    Ok(job.is_some())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;
    use std::sync::atomic::AtomicUsize;

    struct Repo(PathBuf);

    impl Drop for Repo {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    impl Repo {
        fn new() -> Self {
            static COUNTER: AtomicUsize = AtomicUsize::new(0);
            let id = COUNTER.fetch_add(1, Ordering::SeqCst);
            let path = std::env::temp_dir()
                .join(format!("l8git-time-travel-{}-{id}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap();
            let repo = Self(path);
            repo.git(&["init", "-q", "-b", "main"]);
            repo.git(&["config", "user.name", "Ada"]);
            repo.git(&["config", "user.email", "ada@example.com"]);
            repo.git(&["config", "commit.gpgsign", "false"]);
            repo.git(&["config", "core.autocrlf", "false"]);
            repo
        }

        fn git(&self, args: &[&str]) -> String {
            run_git(&self.0, args).unwrap()
        }

        fn write(&self, path: &str, text: &str) {
            let target = self.0.join(path);
            std::fs::create_dir_all(target.parent().unwrap()).unwrap();
            std::fs::write(target, text).unwrap();
        }

        fn commit(&self, message: &str) {
            self.git(&["add", "-A"]);
            self.git(&["commit", "-q", "--allow-empty", "-m", message]);
        }

        fn tree(&self, hash: &str) -> BTreeSet<String> {
            self.git(&["ls-tree", "-r", "-z", "--name-only", hash])
                .split_terminator('\0')
                .map(String::from)
                .collect()
        }

        fn history(&self, limits: Limits) -> TravelHistory {
            collect(&TravelJob::default(), &self.0, limits, |_| {}).unwrap()
        }

        fn assert_every_step_matches_git(&self, history: &TravelHistory) {
            let mut live: BTreeSet<String> = history
                .files
                .iter()
                .map(|id| history.paths[*id as usize].clone())
                .collect();
            for commit in history.commits.iter().rev() {
                assert_eq!(live, self.tree(&commit.hash), "{}", commit.subject);
                for change in &commit.changes {
                    let path = &history.paths[(change / 4) as usize];
                    match change % 4 {
                        ADDED => assert!(live.remove(path)),
                        DELETED => assert!(live.insert(path.clone())),
                        _ => assert!(live.contains(path)),
                    }
                }
            }
            if !history.truncated {
                assert!(live.is_empty());
            }
        }
    }

    fn sample() -> Repo {
        let repo = Repo::new();
        repo.write("a.txt", "a");
        repo.write(if cfg!(windows) { "dir/ü name.txt" } else { "dir/ü \n name.txt" }, "b");
        repo.commit("root");
        repo.git(&["checkout", "-q", "-b", "side"]);
        repo.write("side.txt", "s");
        repo.commit("side work");
        repo.git(&["checkout", "-q", "main"]);
        repo.write("a.txt", "changed");
        repo.commit("change a");
        repo.commit("empty");
        repo.git(&["merge", "-q", "--no-ff", "-m", "merge side", "side"]);
        repo.git(&["mv", "a.txt", "renamed.txt"]);
        repo.commit("rename");
        repo
    }

    #[test]
    fn replayed_history_equals_the_git_tree_at_every_step() {
        let repo = sample();
        for config in [["log.showRoot", "false"], ["log.diffMerges", "combined"], ["diff.renames", "copies"]] {
            repo.git(&["config", config[0], config[1]]);
        }
        let history = repo.history(LIMITS);
        assert_eq!(
            history.commits.iter().map(|c| c.subject.as_str()).collect::<Vec<_>>(),
            ["root", "change a", "empty", "merge side", "rename"]
        );
        assert_eq!(history.authors, ["Ada"]);
        assert!(history.commits[2].changes.is_empty());
        assert_eq!(history.commits[3].changes.len(), 1);
        assert!(!history.truncated);
        repo.assert_every_step_matches_git(&history);
    }

    #[test]
    fn limits_drop_the_oldest_commits_and_keep_the_rest_exact() {
        let repo = sample();
        let by_commits = repo.history(Limits { commits: 2, ..LIMITS });
        assert_eq!(by_commits.commits.len(), 2);
        assert!(by_commits.truncated);
        repo.assert_every_step_matches_git(&by_commits);

        let by_changes = repo.history(Limits { changes: 5, ..LIMITS });
        assert_eq!(by_changes.commits.len(), 4);
        assert!(by_changes.truncated);
        repo.assert_every_step_matches_git(&by_changes);

        let exact = repo.history(Limits { commits: 5, ..LIMITS });
        assert!(!exact.truncated);

        let error = collect(&TravelJob::default(), &repo.0, Limits { files: 1, ..LIMITS }, |_| {});
        assert_eq!(error.unwrap_err(), TOO_LARGE);
        let error = collect(&TravelJob::default(), &repo.0, Limits { changes: 1, ..LIMITS }, |_| {});
        assert_eq!(error.unwrap_err(), TOO_LARGE);
    }

    #[test]
    fn a_shallow_boundary_does_not_pretend_to_add_every_file() {
        let repo = sample();
        let clone = Repo(repo.0.with_extension("shallow"));
        let source = repo.0.to_string_lossy().replace('\\', "/");
        let url = format!("file:///{}", source.trim_start_matches('/'));
        let target = clone.0.to_string_lossy().into_owned();
        repo.git(&["-c", "protocol.file.allow=always", "clone", "-q", "--depth", "2", &url, &target]);
        let history = clone.history(LIMITS);
        assert_eq!(history.commits.len(), 2);
        assert!(history.truncated);
        assert!(history.commits[0].changes.is_empty());
        clone.assert_every_step_matches_git(&history);
    }

    #[test]
    fn broken_commit_dates_stay_displayable() {
        let repo = sample();
        let raw = repo.git(&["cat-file", "commit", "HEAD"]);
        let broken: Vec<String> = raw
            .lines()
            .map(|line| match line.strip_prefix("committer ") {
                Some(_) => "committer Ada <ada@example.com> 99999999999999 +0000".into(),
                None => line.into(),
            })
            .collect();
        repo.write("commit.raw", &format!("{}\n", broken.join("\n")));
        let hash = repo.git(&["hash-object", "-t", "commit", "-w", "commit.raw"]);
        repo.git(&["update-ref", "HEAD", hash.trim()]);
        assert_eq!(repo.history(LIMITS).commits[4].ts, LATEST_DATE);
    }

    #[test]
    fn unborn_repositories_are_empty_and_missing_ones_fail() {
        let repo = Repo::new();
        assert!(repo.history(LIMITS).commits.is_empty());
        let missing = repo.0.join("missing");
        assert!(collect(&TravelJob::default(), &missing, LIMITS, |_| {}).is_err());
    }

    #[test]
    fn canceling_stops_before_and_during_a_run() {
        let repo = sample();
        let job = TravelJob::default();
        job.cancel();
        assert_eq!(collect(&job, &repo.0, LIMITS, |_| {}).unwrap_err(), CANCELED);

        let job = TravelJob::default();
        let result = collect(&job, &repo.0, LIMITS, |_| job.cancel());
        assert_eq!(result.unwrap_err(), CANCELED);
        assert!(job.child().is_none());
    }

    #[test]
    #[ignore]
    fn measure_repository_from_environment() {
        let path = PathBuf::from(std::env::var("TIME_TRAVEL_REPO").unwrap());
        let started = std::time::Instant::now();
        let history = collect(&TravelJob::default(), &path, LIMITS, |_| {}).unwrap();
        let elapsed = started.elapsed();
        let json = serde_json::to_string(&history).unwrap();
        println!(
            "{elapsed:?} commits={} files={} paths={} changes={} truncated={} json={} KiB",
            history.commits.len(),
            history.files.len(),
            history.paths.len(),
            history.commits.iter().map(|c| c.changes.len()).sum::<usize>(),
            history.truncated,
            json.len() / 1024
        );
        if let Ok(out) = std::env::var("TIME_TRAVEL_JSON") {
            std::fs::write(out, json).unwrap();
        }
    }
}
