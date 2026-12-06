use super::*;
use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

pub(super) fn ensure_in_background(repo: &Path) {
    static STARTED: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();
    let first = STARTED
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(repo.to_path_buf());
    if !first {
        return;
    }
    let repo = repo.to_path_buf();
    let spawned = std::thread::Builder::new()
        .name("l8git-commit-graph".into())
        .spawn(move || {
            if let Err(error) = write_if_missing(&repo) {
                log::debug!("commit-graph for {} skipped: {error}", repo.display());
            }
        });
    if let Err(error) = spawned {
        log::debug!("commit-graph thread failed to start: {error}");
    }
}

fn write_if_missing(repo: &Path) -> Result<bool, String> {
    let repo = repo.to_path_buf();
    let info = run_git(
        &repo,
        &[
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "objects/info",
        ],
    )?;
    let info = PathBuf::from(info.trim_end_matches(['\r', '\n']));
    if info.join("commit-graph").exists()
        || info
            .join("commit-graphs")
            .join("commit-graph-chain")
            .exists()
    {
        return Ok(false);
    }
    run_git(
        &repo,
        &["commit-graph", "write", "--reachable", "--no-progress"],
    )?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_a_missing_commit_graph_only_once() {
        let repo = std::env::temp_dir().join(format!("l8git-commit-graph-{}", std::process::id()));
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

        assert_eq!(write_if_missing(&repo), Ok(true));
        assert!(repo.join(".git/objects/info/commit-graph").is_file());
        assert_eq!(write_if_missing(&repo), Ok(false));
        let _ = std::fs::remove_dir_all(&repo);
    }
}
