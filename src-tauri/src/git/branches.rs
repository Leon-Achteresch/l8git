use super::*;

#[tauri::command]
pub async fn git_checkout(
    path: String,
    ref_name: String,
    create: bool,
    from_remote: Option<String>,
    base: Option<String>,
) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let coordination = repo_coordination_mutex(&repo)?;
        let _coordination = coordination.lock().map_err(|error| error.to_string())?;
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|error| error.to_string())?;
        let name = ref_name.trim();
        if name.is_empty() {
            return Err(required(Label::BranchOrRef));
        }
        reject_dash_arg(name, Label::BranchOrRef)?;
        if let Some(remote) = from_remote.filter(|s| !s.trim().is_empty()) {
            validate_branch_name(&repo, name)?;
            let r = remote.trim();
            reject_dash_arg(r, Label::RemoteTrackingRef)?;
            run_git(&repo, &["checkout", "-b", name, "--track", r])?;
            return Ok(());
        }
        if create {
            validate_branch_name(&repo, name)?;
            let mut args: Vec<String> = vec!["checkout".into(), "-b".into(), name.to_string()];
            if let Some(b) = base.filter(|s| !s.trim().is_empty()) {
                args.push(resolve_git_commit(&repo, &b)?);
            }
            let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            run_git(&repo, &refs)?;
            return Ok(());
        }
        run_git(&repo, &["checkout", name, "--"])?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn git_create_branch(
    path: String,
    name: String,
    base: Option<String>,
    checkout: bool,
) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let coordination = repo_coordination_mutex(&repo)?;
        let _coordination = coordination.lock().map_err(|error| error.to_string())?;
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|error| error.to_string())?;
        let n = name.trim();
        if n.is_empty() {
            return Err(required(Label::BranchName));
        }
        validate_branch_name(&repo, n)?;
        let base = base
            .filter(|s| !s.trim().is_empty())
            .map(|value| resolve_git_commit(&repo, &value))
            .transpose()?;
        if checkout {
            let mut args: Vec<String> = vec!["checkout".into(), "-b".into(), n.to_string()];
            if let Some(b) = base {
                args.push(b);
            }
            let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
            run_git(&repo, &refs)?;
            return Ok(());
        }
        let mut args: Vec<String> = vec!["branch".into(), n.to_string()];
        if let Some(b) = base {
            args.push(b);
        }
        let refs: Vec<&str> = args.iter().map(|s| s.as_str()).collect();
        run_git(&repo, &refs)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn delete_branch(path: String, name: String, force: bool) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let coordination = repo_coordination_mutex(&repo)?;
        let _coordination = coordination.lock().map_err(|error| error.to_string())?;
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|error| error.to_string())?;
        let n = name.trim();
        if n.is_empty() {
            return Err(required(Label::BranchName));
        }
        let flag = if force { "-D" } else { "-d" };
        run_git(&repo, &["branch", flag, "--", n])?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn rename_branch(path: String, old_name: String, new_name: String) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let coordination = repo_coordination_mutex(&repo)?;
        let _coordination = coordination.lock().map_err(|error| error.to_string())?;
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|error| error.to_string())?;
        rename_branch_in(&repo, &old_name, &new_name)
    })
    .await
}

fn rename_branch_in(repo: &PathBuf, old_name: &str, new_name: &str) -> Result<(), String> {
    let old = old_name.trim();
    let new = new_name.trim();
    if old.is_empty() || new.is_empty() {
        return Err(required(Label::BranchName));
    }
    reject_dash_arg(old, Label::BranchName)?;
    validate_branch_name(repo, new)?;
    run_git(repo, &["branch", "-m", old, new])?;
    Ok(())
}

#[tauri::command]
pub async fn delete_remote_branch(path: String, remote_ref: String) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let s = remote_ref.trim();
        let slash = s
            .find('/')
            .ok_or_else(|| coded!(GitInvalidRemoteRef))?;
        let remote = s[..slash].trim();
        let branch = s[slash + 1..].trim();
        if remote.is_empty() || branch.is_empty() {
            return Err(coded!(GitInvalidRemoteRef));
        }
        let remote = normalized_remote(&repo, Some(remote))?
            .ok_or_else(|| coded!(GitInvalidRemoteRef))?;
        reject_dash_arg(branch, Label::BranchName)?;
        let out = run_git_merged_output(&repo, &["push", &remote, "--delete", "--", branch])?;
        let _ = run_git_merged_output(&repo, &["fetch", "--prune", "--", &remote]);
        Ok(out)
    })
    .await
}

fn parse_behind_from_track(track: &str) -> Option<u32> {
    // %(upstream:track) yields strings like "[ahead 2, behind 3]", "[behind 1]", "[gone]" or ""
    let idx = track.find("behind ")?;
    let rest = &track[idx + "behind ".len()..];
    let end = rest
        .find(|c: char| !c.is_ascii_digit())
        .unwrap_or(rest.len());
    rest[..end].parse::<u32>().ok()
}

pub(super) fn list_branches(repo: &PathBuf) -> Result<Vec<Branch>, String> {
    let sep = "\x1f";
    let format = format!("%(HEAD){sep}%(refname){sep}%(objectname){sep}%(upstream:track){sep}%(upstream:trackshort){sep}%(upstream)");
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
            &format!("--format={format}"),
            "refs/heads",
            "refs/remotes",
        ],
    )?;
    // Git can leave every upstream atom empty when a configured merge ref
    // has no local mapping. Only absence of the merge key proves no setup.
    let undecided = out.lines().any(|line| {
        let mut parts = line.splitn(6, sep).skip(1);
        parts.next().is_some_and(|refname| refname.starts_with("refs/heads/"))
            && parts.skip(1).all(|part| part.trim().is_empty())
    });
    let config = undecided
        .then(|| run_git(repo, &["config", "--null", "--name-only", "--list"]).ok())
        .flatten();
    let configured = config.as_ref().map(|keys| {
        keys.split('\0')
            .filter_map(|key| key.strip_prefix("branch.")?.strip_suffix(".merge"))
            .collect::<std::collections::HashSet<_>>()
    });

    let branches = out
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(6, sep);
            let head = parts.next()?;
            let refname = parts.next()?;
            let tip = parts.next()?.trim().to_string();
            if tip.is_empty() {
                return None;
            }
            let track = parts.next().unwrap_or("").trim();
            let track_short = parts.next();
            let upstream = parts.next();
            let behind = parse_behind_from_track(track);
            let is_current = head.trim() == "*";

            let (name, is_remote) = if let Some(rest) = refname.strip_prefix("refs/heads/") {
                (rest.to_string(), false)
            } else if let Some(rest) = refname.strip_prefix("refs/remotes/") {
                if rest.ends_with("/HEAD") {
                    return None;
                }
                (rest.to_string(), true)
            } else {
                return None;
            };

            let upstream_status = (!is_remote).then(|| match (track, track_short, upstream) {
                ("[gone]", Some(""), Some(refname)) if !refname.is_empty() => {
                    BranchUpstreamStatus::Gone
                }
                (_, Some("=" | "<" | ">" | "<>"), Some(refname)) if !refname.is_empty() => {
                    BranchUpstreamStatus::Resolved
                }
                ("", Some(""), Some(""))
                    if configured
                        .as_ref()
                        .is_some_and(|names| !names.contains(name.as_str())) =>
                {
                    BranchUpstreamStatus::Unconfigured
                }
                _ => BranchUpstreamStatus::Unknown,
            });
            Some(Branch {
                name,
                is_current,
                is_remote,
                tip,
                behind,
                upstream_status,
            })
        })
        .collect();

    Ok(branches)
}

#[derive(Serialize)]
pub struct BranchActivity {
    pub name: String,
    pub is_remote: bool,
    pub last_commit_at: String,
}

fn collect_branch_activity(repo: &PathBuf) -> Result<Vec<BranchActivity>, String> {
    let sep = "\x1f";
    let format = format!("%(refname){sep}%(committerdate:iso-strict)");
    let out = run_git(
        repo,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            &format!("--format={format}"),
            "refs/heads",
            "refs/remotes",
        ],
    )?;

    let branches = out
        .lines()
        .filter_map(|line| {
            let mut parts = line.splitn(2, sep);
            let refname = parts.next()?;
            let last_commit_at = parts.next().unwrap_or("").trim().to_string();
            if last_commit_at.is_empty() {
                return None;
            }

            let (name, is_remote) = if let Some(rest) = refname.strip_prefix("refs/heads/") {
                (rest.to_string(), false)
            } else if let Some(rest) = refname.strip_prefix("refs/remotes/") {
                if rest.ends_with("/HEAD") {
                    return None;
                }
                (rest.to_string(), true)
            } else {
                return None;
            };

            Some(BranchActivity {
                name,
                is_remote,
                last_commit_at,
            })
        })
        .collect();

    Ok(branches)
}

#[tauri::command]
pub async fn repo_branch_activity(path: String) -> Result<Vec<BranchActivity>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        collect_branch_activity(&repo)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn git(repo: &PathBuf, args: &[&str]) -> String {
        run_git(repo, args).unwrap_or_else(|error| panic!("git {args:?} failed: {error}"))
    }

    #[test]
    fn rename_branch_moves_the_ref_and_rejects_bad_names() {
        let repo = std::env::temp_dir().join(format!("l8git-rename-branch-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&repo);
        std::fs::create_dir_all(&repo).unwrap();
        git(&repo, &["-c", "init.defaultBranch=main", "init", "-q", "."]);
        git(&repo, &["-c", "user.name=Test", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "init"]);
        git(&repo, &["branch", "feature/old"]);

        rename_branch_in(&repo, "feature/old", "feature/new").unwrap();
        let branches = git(&repo, &["branch", "--format=%(refname:short)"]);
        assert!(branches.lines().any(|line| line == "feature/new"));
        assert!(!branches.lines().any(|line| line == "feature/old"));

        assert!(rename_branch_in(&repo, "feature/new", "bad name").is_err());
        assert!(rename_branch_in(&repo, "feature/new", "-x").is_err());
        assert!(rename_branch_in(&repo, "feature/new", "main").is_err());
        assert!(rename_branch_in(&repo, "", "next").is_err());

        rename_branch_in(&repo, "main", "trunk").unwrap();
        assert_eq!(git(&repo, &["symbolic-ref", "--short", "HEAD"]).trim(), "trunk");
        let _ = std::fs::remove_dir_all(&repo);
    }
}
