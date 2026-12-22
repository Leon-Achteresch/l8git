use super::{cmdlog, git_command, merged_failure_message};
use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{ChildStdout, Stdio};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::time::{SystemTime, UNIX_EPOCH};

pub(super) fn stream_git<T>(
    repo: &PathBuf,
    args: &[&str],
    read: impl FnOnce(BufReader<ChildStdout>) -> Result<T, String>,
) -> Result<T, String> {
    let span = cmdlog::start(&repo.to_string_lossy(), args);
    let mut child = match git_command()
        .arg("-C")
        .arg(repo)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
    {
        Ok(child) => child,
        Err(error) => {
            span.finish(false);
            return Err(format!("failed to run git: {error}"));
        }
    };
    let stdout = child.stdout.take().ok_or("Git output unavailable")?;
    let mut stderr = child.stderr.take().ok_or("Git output unavailable")?;
    let (parsed, errors) = std::thread::scope(|scope| {
        let errors = scope.spawn(move || {
            let mut errors = Vec::new();
            stderr.read_to_end(&mut errors).map(|_| errors)
        });
        (read(BufReader::with_capacity(64 * 1024, stdout)), errors.join())
    });
    let status = child.wait().map_err(|error| error.to_string());
    span.finish(matches!(&status, Ok(status) if status.success()) && parsed.is_ok());
    if !status?.success() {
        let errors = errors.ok().and_then(Result::ok).unwrap_or_default();
        return Err(merged_failure_message("", &String::from_utf8_lossy(&errors)));
    }
    parsed
}

const DAY: i64 = 86_400;
pub(super) const MAX_SHARED_DAYS: u32 = 10_000;
const PUBLISH_EVERY: usize = 128;

pub(super) struct ScanCommit {
    pub time: i64,
    pub author: usize,
    pub insertions: u32,
    pub deletions: u32,
    parents: Box<[u32]>,
}

impl ScanCommit {
    pub(super) fn is_merge(&self) -> bool {
        self.parents.len() > 1
    }

    fn record_file(&mut self, line: &str) {
        let mut fields = line.splitn(3, '\t');
        if let (Some(added), Some(deleted), Some(_path)) =
            (fields.next(), fields.next(), fields.next())
        {
            if let (Ok(added), Ok(deleted)) = (added.parse::<u32>(), deleted.parse::<u32>()) {
                self.insertions = self.insertions.saturating_add(added);
                self.deletions = self.deletions.saturating_add(deleted);
            }
        }
    }
}

type CommitKey = [u8; 32];

fn commit_key(hash: &str) -> CommitKey {
    let digit = |byte: u8| (byte & 0xf) + 9 * (byte >> 6);
    let mut key = [0; 32];
    for (byte, pair) in key.iter_mut().zip(hash.as_bytes().as_chunks::<2>().0) {
        *byte = digit(pair[0]) << 4 | digit(pair[1]);
    }
    key
}

#[derive(Default)]
struct CommitIds(HashMap<CommitKey, u32>);

impl CommitIds {
    fn id(&mut self, hash: &str) -> u32 {
        let next = self.0.len() as u32;
        *self.0.entry(commit_key(hash)).or_insert(next)
    }
}

#[derive(Default)]
pub(super) struct Progress {
    commits: Vec<Option<ScanCommit>>,
    pub authors: Vec<(String, String)>,
    passed: Option<i64>,
    finished: Option<Result<(), String>>,
}

impl Progress {
    fn publish(&mut self, batch: &mut Vec<(u32, ScanCommit)>) {
        for (id, commit) in batch.drain(..) {
            self.passed = Some(self.passed.map_or(commit.time, |time| time.min(commit.time)));
            let index = id as usize;
            if self.commits.len() <= index {
                self.commits.resize_with(index + 1, || None);
            }
            self.commits[index] = Some(commit);
        }
    }

    pub(super) fn since(&self, cutoff: i64) -> Vec<&ScanCommit> {
        let mut seen = vec![false; self.commits.len()];
        let mut open = vec![0u32];
        let mut found = Vec::new();
        while let Some(id) = open.pop() {
            let index = id as usize;
            let Some(commit) = self.commits.get(index).and_then(Option::as_ref) else {
                continue;
            };
            if commit.time < cutoff || std::mem::replace(&mut seen[index], true) {
                continue;
            }
            open.extend(commit.parents.iter());
            found.push(commit);
        }
        found
    }
}

pub(super) struct CommitScan {
    days: u32,
    progress: Mutex<Progress>,
    advanced: Condvar,
}

impl CommitScan {
    pub(super) fn start(repo: PathBuf, head: String, days: u32) -> Arc<Self> {
        let scan = Arc::new(Self {
            days,
            progress: Mutex::default(),
            advanced: Condvar::new(),
        });
        let worker = scan.clone();
        std::thread::spawn(move || {
            let result = worker.read_log(&repo, &head);
            worker.lock().finished = Some(result);
            worker.advanced.notify_all();
        });
        scan
    }

    fn lock(&self) -> MutexGuard<'_, Progress> {
        self.progress.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn covers(&self, days: u32) -> bool {
        (days == self.days || (days < self.days && self.days <= MAX_SHARED_DAYS))
            && !matches!(self.lock().finished, Some(Err(_)))
    }

    pub(super) fn window<T>(
        &self,
        days: u32,
        read: impl FnOnce(&Progress, i64) -> T,
    ) -> Result<T, String> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_secs() as i64;
        let cutoff = if days <= MAX_SHARED_DAYS {
            now - i64::from(days) * DAY
        } else {
            i64::MIN
        };
        let progress = self
            .advanced
            .wait_while(self.lock(), |progress| {
                progress.finished.is_none() && progress.passed.is_none_or(|time| time >= cutoff)
            })
            .unwrap_or_else(PoisonError::into_inner);
        if let Some(Err(error)) = &progress.finished {
            return Err(error.clone());
        }
        Ok(read(&progress, cutoff))
    }

    fn read_log(&self, repo: &PathBuf, head: &str) -> Result<(), String> {
        let since = format!("--since={}.days.ago", self.days);
        let args = [
            "log",
            "--no-show-signature",
            "--no-notes",
            &since,
            "--numstat",
            "--pretty=format:%x00%H%x00%ct%x00%P%x00%aN%x00%aE",
            head,
            "--",
        ];
        stream_git(repo, &args, |output| self.parse(output, head))
    }

    fn parse(&self, mut input: impl BufRead, head: &str) -> Result<(), String> {
        let mut ids = CommitIds::default();
        let mut authors = HashMap::<String, usize>::new();
        let mut batch: Vec<(u32, ScanCommit)> = Vec::with_capacity(PUBLISH_EVERY);
        ids.id(head);
        let mut buffer = Vec::new();
        loop {
            buffer.clear();
            let read = input
                .read_until(b'\n', &mut buffer)
                .map_err(|error| format!("Cannot read commit statistics: {error}"))?;
            if read == 0 {
                break;
            }
            let line = buffer.strip_suffix(b"\n").unwrap_or(&buffer);
            let line = line.strip_suffix(b"\r").unwrap_or(line);
            let line = String::from_utf8_lossy(line);
            let Some(header) = line.strip_prefix('\0') else {
                if let Some((_, commit)) = batch.last_mut() {
                    commit.record_file(&line);
                }
                continue;
            };
            if batch.len() >= PUBLISH_EVERY {
                self.lock().publish(&mut batch);
                self.advanced.notify_all();
            }
            let mut fields = header.splitn(4, '\0');
            let [Some(hash), Some(time), Some(parents), Some(identity)] =
                std::array::from_fn(|_| fields.next())
            else {
                return Err("Incomplete Git commit statistics record".into());
            };
            let author = match authors.get(identity) {
                Some(author) => *author,
                None => {
                    let (name, email) = identity
                        .split_once('\0')
                        .ok_or("Incomplete Git commit statistics record")?;
                    self.lock().authors.push((name.to_string(), email.to_string()));
                    authors.insert(identity.to_string(), authors.len());
                    authors.len() - 1
                }
            };
            batch.push((
                ids.id(hash),
                ScanCommit {
                    time: time.parse().unwrap_or(0),
                    author,
                    insertions: 0,
                    deletions: 0,
                    parents: parents
                        .split_whitespace()
                        .map(|parent| ids.id(parent))
                        .collect(),
                },
            ));
        }
        let mut progress = self.lock();
        progress.publish(&mut batch);
        progress.commits.shrink_to_fit();
        Ok(())
    }
}
