use super::*;
use std::collections::HashSet;
use std::sync::mpsc::{channel, Sender};
use std::sync::{Mutex, OnceLock};

const MIN_OBJECTS: u64 = 20_000;

pub(super) fn ensure_in_background(repo: &Path) {
    static SEEN: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let first = SEEN
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(repo.to_path_buf());
    if let (true, Some(jobs)) = (first, jobs()) {
        let _ = jobs.send(repo.to_path_buf());
    }
}

fn jobs() -> Option<&'static Sender<PathBuf>> {
    static JOBS: OnceLock<Option<Sender<PathBuf>>> = OnceLock::new();
    JOBS.get_or_init(|| {
        let (jobs, queue) = channel::<PathBuf>();
        std::thread::Builder::new()
            .name("l8git-commit-graph".into())
            .spawn(move || {
                let mut seen = HashSet::new();
                for repo in queue {
                    if let Err(error) = write_if_missing(&repo, &mut seen, MIN_OBJECTS) {
                        log::debug!("commit-graph for {} skipped: {error}", repo.display());
                    }
                }
            })
            .map_err(|error| log::debug!("commit-graph worker failed to start: {error}"))
            .ok()
            .map(|_| jobs)
    })
    .as_ref()
}

fn git(repo: &Path, args: &[&str]) -> Result<String, String> {
    run_git_command(crate::cmd::local_git_command(), &repo.to_path_buf(), args)
}

fn write_if_missing(
    repo: &Path,
    seen: &mut HashSet<PathBuf>,
    min_objects: u64,
) -> Result<bool, String> {
    let info = git(
        repo,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects/info",
        ],
    )?;
    let info = PathBuf::from(info.trim_end_matches(['\r', '\n']));
    let busy = info.join("commit-graph.lock").exists()
        || info
            .parent()
            .and_then(Path::parent)
            .is_some_and(|common| common.join("gc.pid").exists());
    if !seen.insert(info.clone())
        || busy
        || info.join("commit-graph").exists()
        || info
            .join("commit-graphs")
            .join("commit-graph-chain")
            .exists()
        || object_count(repo)? < min_objects
        || graphs_disabled(repo)
    {
        return Ok(false);
    }
    git(
        repo,
        &["commit-graph", "write", "--reachable", "--no-progress"],
    )?;
    Ok(true)
}

fn object_count(repo: &Path) -> Result<u64, String> {
    Ok(git(repo, &["count-objects", "-v"])?
        .lines()
        .filter_map(|line| {
            line.strip_prefix("count: ")
                .or_else(|| line.strip_prefix("in-pack: "))
        })
        .filter_map(|value| value.trim().parse::<u64>().ok())
        .sum())
}

fn graphs_disabled(repo: &Path) -> bool {
    git(
        repo,
        &[
            "config",
            "-z",
            "--type=bool",
            "--get-regexp",
            r"^(core\.commitgraph|gc\.writecommitgraph)$",
        ],
    )
    .unwrap_or_default()
    .split('\0')
    .filter_map(|entry| entry.split_once('\n'))
    .any(|(_, value)| value == "false")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn repo(tag: &str) -> PathBuf {
        let repo =
            std::env::temp_dir().join(format!("l8git-commit-graph-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&repo);
        std::fs::create_dir_all(&repo).unwrap();
        run_git(&repo, &["init", "-q"]).unwrap();
        run_git(
            &repo,
            &[
                "-c",
                "user.name=T",
                "-c",
                "user.email=t@example.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "base",
            ],
        )
        .unwrap();
        repo
    }

    #[test]
    fn writes_a_missing_commit_graph_once_per_object_directory() {
        let repo = repo("write");
        let graph = repo.join(".git/objects/info/commit-graph");

        assert_eq!(
            write_if_missing(&repo, &mut HashSet::new(), u64::MAX),
            Ok(false)
        );
        assert!(!graph.exists());

        let mut seen = HashSet::new();
        assert_eq!(write_if_missing(&repo, &mut seen, 0), Ok(true));
        assert!(graph.is_file());
        std::fs::remove_file(&graph).unwrap();
        assert_eq!(write_if_missing(&repo, &mut seen, 0), Ok(false));
        assert_eq!(write_if_missing(&repo, &mut HashSet::new(), 0), Ok(true));
        assert_eq!(write_if_missing(&repo, &mut HashSet::new(), 0), Ok(false));
        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn respects_repositories_that_turned_commit_graphs_off() {
        let repo = repo("disabled");
        run_git(&repo, &["config", "core.commitGraph", "false"]).unwrap();

        assert_eq!(write_if_missing(&repo, &mut HashSet::new(), 0), Ok(false));
        assert!(!repo.join(".git/objects/info/commit-graph").exists());
        let _ = std::fs::remove_dir_all(&repo);
    }
}
