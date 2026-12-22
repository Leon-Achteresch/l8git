use super::commit_scan::stream_git;
use super::{
    repo_mutation_mutex, resolve_git_commit, run_git, run_git_merged_output, spawn_git,
    validate_branch_name, WorktreePathGuard,
};
use serde::Serialize;
use crate::cmd::local_git_command;
use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, ErrorKind},
    path::{Path, PathBuf},
};

fn local_git(repo: &PathBuf, args: &[&str]) -> Result<String, String> {
    super::run_git_command(local_git_command(), repo, args)
}

#[derive(Serialize, Clone)]
pub struct SubmoduleEntry {
    pub name: String,
    pub path: String,
    pub url: String,
    pub commit: String,
    pub status: String,
    pub description: Option<String>,
    pub branch: Option<String>,
    pub remote_commit: Option<String>,
    pub behind_count: Option<i32>,
    pub local_changes: Option<u32>,
    pub is_detached: bool,
    pub gitmodules_raw: String,
}

#[derive(Serialize, Clone)]
pub struct SubmoduleCommit {
    pub hash: String,
    pub short_hash: String,
    pub message: String,
    pub author: String,
    pub date: String,
    pub is_pinned: bool,
}

#[derive(Default)]
struct SubmoduleDefinition {
    name: String,
    path: String,
    url: String,
    branch: Option<String>,
}

#[derive(Default)]
struct Gitlink {
    commit: String,
    stage: u8,
    conflicted: bool,
}

struct SubmoduleRegistry {
    guard: WorktreePathGuard,
    raw: String,
    definitions: BTreeMap<String, SubmoduleDefinition>,
    gitlinks: BTreeMap<String, Gitlink>,
}

impl SubmoduleRegistry {
    fn read(repo: &PathBuf) -> Result<Self, String> {
        let guard = WorktreePathGuard::new(repo)?;
        let config_path = guard.regular_file(".gitmodules")?;
        let raw = match std::fs::read_to_string(config_path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(error) => return Err(format!("Cannot read .gitmodules: {error}")),
        };
        // Git decodes quoting, escapes, comments and repeated assignments.
        // The first newline separates key/value; values may contain newlines.
        let (index, config) = std::thread::scope(|scope| {
            let index = scope.spawn(|| gitlink_records(repo));
            let config = (!raw.is_empty()).then(|| {
                run_git(
                    repo,
                    &["config", "--null", "--file", ".gitmodules", "--list"],
                )
            });
            (index.join(), config.transpose())
        });
        let mut by_name: BTreeMap<String, SubmoduleDefinition> = BTreeMap::new();
        if let Some(config) = config? {
            for record in config.split_terminator('\0') {
                let (key, value) = record.split_once('\n').unwrap_or((record, ""));
                let Some(key) = key.strip_prefix("submodule.") else {
                    continue;
                };
                let Some((name, field)) = key.rsplit_once('.') else {
                    continue;
                };
                if !matches!(field, "path" | "url" | "branch") {
                    continue;
                }
                let definition =
                    by_name
                        .entry(name.into())
                        .or_insert_with(|| SubmoduleDefinition {
                            name: name.into(),
                            ..Default::default()
                        });
                match field {
                    "path" => definition.path = value.into(),
                    "url" => definition.url = value.into(),
                    "branch" => definition.branch = Some(value.into()),
                    _ => unreachable!(),
                }
            }
        }
        let mut definitions = BTreeMap::new();
        for (_, definition) in by_name {
            guard.regular_file(&definition.path)?;
            if definitions.contains_key(&definition.path) {
                return Err(format!(
                    "Duplicate submodule path in .gitmodules: {}",
                    definition.path
                ));
            }
            definitions.insert(definition.path.clone(), definition);
        }
        let mut gitlinks: BTreeMap<String, Gitlink> = BTreeMap::new();
        for record in index.map_err(|_| "submodule index thread panicked")?? {
            let Some((header, path)) = record.split_once('\t') else {
                return Err("Invalid Git index record".into());
            };
            let mut fields = header.split_whitespace();
            let (Some(_), Some(commit), Some(stage), None) =
                (fields.next(), fields.next(), fields.next(), fields.next())
            else {
                return Err("Invalid Git index entry".into());
            };
            guard.regular_file(path)?;
            let stage = stage
                .parse::<u8>()
                .map_err(|_| "Invalid Git index stage")?;
            let gitlink = gitlinks.entry(path.into()).or_default();
            gitlink.conflicted |= stage != 0;
            // Prefer ours for an unmerged gitlink, then theirs, then base.
            if gitlink.commit.is_empty()
                || stage == 0
                || stage == 2
                || (stage == 3 && gitlink.stage == 1)
            {
                gitlink.commit = commit.into();
                gitlink.stage = stage;
            }
        }
        Ok(Self {
            guard,
            raw,
            definitions,
            gitlinks,
        })
    }

    fn registered_path(&self, path: &str) -> Result<PathBuf, String> {
        let directory = self.guard.regular_file(path)?;
        if !self.gitlinks.contains_key(path) {
            return Err(format!("Not a registered submodule: {path}"));
        }
        Ok(directory)
    }

    fn selected_path(&self, selected: Option<&str>) -> Result<(), String> {
        if let Some(path) = selected {
            self.registered_path(path)?;
        }
        Ok(())
    }
}

fn gitlink_records(repo: &PathBuf) -> Result<Vec<String>, String> {
    stream_git(repo, &["ls-files", "--stage", "-z"], |mut input| {
        let mut gitlinks = Vec::new();
        let mut record = Vec::new();
        while input.read_until(0, &mut record).map_err(|error| error.to_string())? > 0 {
            if record.starts_with(b"160000 ") {
                let text = record.strip_suffix(b"\0").unwrap_or(&record);
                gitlinks.push(String::from_utf8_lossy(text).into_owned());
            }
            record.clear();
        }
        Ok(gitlinks)
    })
}

fn extract_gitmodules_block(content: &str, name: &str) -> String {
    let mut lines = Vec::new();
    let mut in_block = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') {
            if in_block {
                break;
            }
            in_block = gitmodules_section_name(trimmed).as_deref() == Some(name);
        }
        if in_block {
            lines.push(line);
        }
    }
    lines.join("\n")
}

// Configuration values are parsed by Git; this only identifies the matching
// original stanza for display, including escaped names and trailing comments.
fn gitmodules_section_name(header: &str) -> Option<String> {
    let rest = header.strip_prefix('[')?.trim_start();
    let section = rest.get(..9)?;
    if !section.eq_ignore_ascii_case("submodule") {
        return None;
    }
    let rest = &rest[9..];
    if let Some(rest) = rest.strip_prefix('.') {
        return Some(rest.split_once(']')?.0.to_ascii_lowercase());
    }
    if !rest.starts_with(char::is_whitespace) {
        return None;
    }
    let mut chars = rest.trim_start().strip_prefix('"')?.chars();
    let mut name = String::new();
    while let Some(ch) = chars.next() {
        match ch {
            '\\' => name.push(chars.next()?),
            '"' => return chars.as_str().trim_start().starts_with(']').then_some(name),
            _ => name.push(ch),
        }
    }
    None
}

struct SubmoduleExtra {
    head: String,
    is_detached: bool,
    remote_commit: Option<String>,
    behind_count: Option<i32>,
    local_changes: u32,
    description: Option<String>,
}

fn canonical_git_path(repo: &PathBuf, args: &[&str]) -> Result<PathBuf, String> {
    let path = local_git(repo, args)?;
    let path = path.strip_suffix('\n').unwrap_or(&path);
    #[cfg(windows)]
    let path = path.strip_suffix('\r').unwrap_or(path);
    let path = Path::new(path);
    if !path.is_absolute() {
        return Err("Git returned a relative repository path".into());
    }
    path.canonicalize().map_err(|error| error.to_string())
}

fn submodule_is_initialized(sub_dir: &PathBuf) -> Result<bool, String> {
    match fs::symlink_metadata(sub_dir.join(".git")) {
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.to_string()),
        _ => {}
    }
    let root = canonical_git_path(sub_dir, &["rev-parse", "--show-toplevel"])?;
    let expected = sub_dir.canonicalize().map_err(|error| error.to_string())?;
    if root != expected {
        return Err(format!("__INVALID_WORKTREE_PATH__|{}", sub_dir.display()));
    }
    Ok(true)
}

/// Resolve one exact index gitlink to its own local checkout.
pub(super) fn submodule_repo_path(repo: &PathBuf, selected: &str) -> Result<PathBuf, String> {
    let invalid = || crate::coded!(SubmoduleUnsafePath);
    let uninitialized = || crate::coded!(SubmoduleNotInitialized);
    let guard = WorktreePathGuard::new(repo)?;
    if guard.cwd != guard.root || super::file_reads::file_path(selected).as_deref() != Ok(selected)
    {
        return Err(invalid());
    }
    // Pathspecs can match descendants. Require the exact path and gitlink mode.
    let entries = local_git(
        &guard.root,
        &[
            "--literal-pathspecs",
            "ls-files",
            "--stage",
            "-z",
            "--",
            selected,
        ],
    )?;
    if !entries.split_terminator('\0').any(|record| {
        record
            .split_once('\t')
            .is_some_and(|(header, path)| path == selected && header.starts_with("160000 "))
    }) {
        return Err(crate::coded!(SubmoduleNotRegistered));
    }

    // Reject links along the selected route, including redirects within the parent.
    let mut component_path = guard.root.clone();
    for component in Path::new(selected).components() {
        component_path.push(component);
        match fs::symlink_metadata(&component_path) {
            Ok(metadata) if metadata.is_dir() && !metadata.file_type().is_symlink() => {}
            Ok(_) => return Err(invalid()),
            Err(error) if error.kind() == ErrorKind::NotFound => return Err(uninitialized()),
            Err(error) => return Err(error.to_string()),
        }
    }
    let child = component_path
        .canonicalize()
        .map_err(|error| error.to_string())?;
    if child.strip_prefix(&guard.root).ok() != Some(Path::new(selected)) || child.to_str().is_none()
    {
        return Err(invalid());
    }
    match fs::symlink_metadata(child.join(".git")) {
        Ok(metadata) if metadata.is_file() || metadata.is_dir() => {}
        Ok(_) => return Err(invalid()),
        Err(error) if error.kind() == ErrorKind::NotFound => return Err(uninitialized()),
        Err(error) => return Err(error.to_string()),
    }
    if canonical_git_path(&child, &["rev-parse", "--show-toplevel"])? != child {
        return Err(invalid());
    }
    // A gitfile can point at another worktree of the parent repository.
    let common_dir_args = ["rev-parse", "--path-format=absolute", "--git-common-dir"];
    if canonical_git_path(&child, &common_dir_args)?
        == canonical_git_path(&guard.root, &common_dir_args)?
    {
        return Err(invalid());
    }
    Ok(child)
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SubmodulePinDiff {
    SamePin,
    Diff { patch: String, truncated: bool },
}

fn local_object_error(error: String) -> String {
    if error.is_empty() {
        return crate::coded!(GitCommandFailed);
    }
    if error.lines().any(|line| {
        line.contains("could not get object info")
            || line.contains("unable to read ")
            || line.contains("Could not read ")
            || line.contains("bad tree object")
            || line.contains("from promisor remote")
            || line.contains("lazy fetching disabled")
    }) {
        crate::coded!(SubmoduleObjectsUnavailable, error = error)
    } else {
        error
    }
}

#[tauri::command]
pub async fn git_submodule_pin_diff(
    path: String,
    submodule_path: String,
    before: String,
    after: String,
) -> Result<SubmodulePinDiff, String> {
    spawn_git(move || {
        let is_oid = |pin: &str| {
            matches!(pin.len(), 40 | 64) && pin.bytes().all(|byte| byte.is_ascii_hexdigit())
        };
        if !is_oid(&before) || !is_oid(&after) {
            return Err(crate::coded!(SubmoduleInvalidPin));
        }
        let child = submodule_repo_path(&PathBuf::from(path), &submodule_path)?;
        let format = local_git(&child, &["rev-parse", "--show-object-format"])?;
        let oid_len = match format.trim() {
            "sha1" => 40,
            "sha256" => 64,
            _ => return Err(crate::coded!(SubmoduleInvalidPin)),
        };
        if before.len() != oid_len || after.len() != oid_len {
            return Err(crate::coded!(SubmoduleInvalidPin));
        }
        if before.eq_ignore_ascii_case(&after) {
            return Ok(SubmodulePinDiff::SamePin);
        }
        let before = before.to_ascii_lowercase();
        let after = after.to_ascii_lowercase();
        for pin in [&before, &after] {
            let kind = local_git(&child, &["cat-file", "-t", pin]).map_err(local_object_error)?;
            if kind.trim() != "commit" {
                return Err(crate::coded!(SubmoduleInvalidPin));
            }
        }
        let mut command = local_git_command();
        // An empty index path prevents diff-tree from substituting the
        // checked-out copy for a blob that should come from the object store.
        command.env("GIT_INDEX_FILE", "");
        let output = crate::diff_preview::read_diff_output(
            command,
            &child,
            &[
                "diff-tree",
                "-r",
                "-p",
                "--no-commit-id",
                "--no-color",
                "--no-ext-diff",
                "--no-textconv",
                "--no-renames",
                "--submodule=short",
                "--src-prefix=a/",
                "--dst-prefix=b/",
                &before,
                &after,
                "--",
            ],
        )
        .map_err(local_object_error)?;
        // Check diagnostics as well as the exit status before displaying a patch.
        if output.stderr.lines().any(|line| {
            line.starts_with("error: ")
                || line.starts_with("fatal: ")
                || line.contains("lazy fetching disabled")
        }) {
            return Err(local_object_error(output.stderr));
        }
        Ok(SubmodulePinDiff::Diff {
            patch: output.patch,
            truncated: output.truncated,
        })
    })
    .await
}

fn get_submodule_extra(sub_dir: &PathBuf) -> Result<Option<SubmoduleExtra>, String> {
    if !submodule_is_initialized(sub_dir)? {
        return Ok(None);
    }
    let (status, description) = std::thread::scope(|scope| {
        let description = scope.spawn(|| run_git(sub_dir, &["describe", "--all", "--always", "HEAD"]));
        let status = run_git(
            sub_dir,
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
        (status, description.join())
    });
    let status = status?;
    let mut head = String::new();
    let mut is_detached = false;
    let mut behind_count = None;
    let mut local_changes = 0u32;
    let mut records = status.split_terminator('\0');
    while let Some(record) = records.next() {
        let Some(header) = record.strip_prefix("# ") else {
            local_changes = local_changes.saturating_add(1);
            if record.starts_with("2 ") {
                records.next().ok_or("Missing submodule rename source")?;
            }
            continue;
        };
        match header.split_once(' ') {
            Some(("branch.oid", oid)) => head = oid.into(),
            Some(("branch.head", name)) => is_detached = name == "(detached)",
            Some(("branch.ab", counts)) => {
                let behind = counts.split_once(" -").and_then(|(_, behind)| behind.parse::<i32>().ok());
                behind_count = Some(behind.ok_or("Invalid submodule upstream count")?);
            }
            _ => {}
        }
    }
    if head.is_empty() || head.starts_with('(') {
        head = resolve_git_commit(sub_dir, "HEAD")?;
    }
    let remote_commit = behind_count
        .and_then(|_| resolve_git_commit(sub_dir, "@{u}").ok())
        .map(|hash| hash[..hash.len().min(7)].into());
    let description = description
        .map_err(|_| "submodule describe thread panicked")?
        .ok()
        .map(|description| description.trim().into());
    Ok(Some(SubmoduleExtra {
        head,
        is_detached,
        remote_commit,
        behind_count,
        local_changes,
        description,
    }))
}

const SUBMODULE_WORKERS: usize = 4;

fn submodule_extras(
    registry: &SubmoduleRegistry,
    paths: &[&String],
) -> Vec<Result<Option<SubmoduleExtra>, String>> {
    let next = std::sync::atomic::AtomicUsize::new(0);
    let slots: Vec<std::sync::OnceLock<_>> = paths.iter().map(|_| Default::default()).collect();
    std::thread::scope(|scope| {
        for _ in 0..SUBMODULE_WORKERS.min(paths.len()) {
            scope.spawn(|| {
                loop {
                    let index = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    let Some(path) = paths.get(index) else {
                        break;
                    };
                    let extra = registry.guard.regular_file(path).and_then(|sub_dir| {
                        if registry.gitlinks.contains_key(*path) {
                            get_submodule_extra(&sub_dir)
                        } else {
                            Ok(None)
                        }
                    });
                    let _ = slots[index].set(extra);
                }
            });
        }
    });
    slots
        .into_iter()
        .map(|slot| slot.into_inner().expect("every submodule was read"))
        .collect()
}

#[tauri::command]
pub async fn list_submodules(path: String) -> Result<Vec<SubmoduleEntry>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let registry = SubmoduleRegistry::read(&repo)?;
        let mut paths = registry
            .gitlinks
            .keys()
            .chain(registry.definitions.keys())
            .collect::<Vec<_>>();
        paths.sort();
        paths.dedup();
        let mut entries = Vec::new();
        for (path, extra) in paths.iter().copied().zip(submodule_extras(&registry, &paths)) {
            let definition = registry.definitions.get(path);
            let gitlink = registry.gitlinks.get(path);
            let extra = extra?;
            let commit = gitlink
                .map(|gitlink| gitlink.commit.clone())
                .unwrap_or_default();
            let status = if gitlink.is_some_and(|gitlink| gitlink.conflicted) {
                "conflict"
            } else if let Some(extra) = &extra {
                if extra.head == commit {
                    "initialized"
                } else {
                    "modified"
                }
            } else {
                "uninitialized"
            };
            let name = definition
                .map(|definition| definition.name.clone())
                .unwrap_or_else(|| path.clone());
            entries.push(SubmoduleEntry {
                gitmodules_raw: extract_gitmodules_block(&registry.raw, &name),
                name,
                path: path.clone(),
                url: definition
                    .map(|definition| definition.url.clone())
                    .unwrap_or_default(),
                commit,
                status: status.into(),
                description: extra.as_ref().and_then(|extra| extra.description.clone()),
                branch: definition.and_then(|definition| definition.branch.clone()),
                remote_commit: extra.as_ref().and_then(|extra| extra.remote_commit.clone()),
                behind_count: extra.as_ref().and_then(|extra| extra.behind_count),
                local_changes: extra.as_ref().map(|extra| extra.local_changes),
                is_detached: extra.is_some_and(|extra| extra.is_detached),
            });
        }
        Ok(entries)
    })
    .await
}

fn parse_submodule_commits(
    out: &str,
    pinned: Option<&str>,
) -> Result<Vec<SubmoduleCommit>, String> {
    let fields = out.split_terminator('\0').collect::<Vec<_>>();
    if fields.len() % 5 != 0 {
        return Err("Invalid submodule commit record".into());
    }
    Ok(fields
        .chunks_exact(5)
        .map(|fields| SubmoduleCommit {
            hash: fields[0].into(),
            short_hash: fields[1].into(),
            message: fields[2].into(),
            author: fields[3].into(),
            date: fields[4].into(),
            is_pinned: pinned == Some(fields[0]),
        })
        .collect())
}

#[tauri::command]
pub async fn get_submodule_commits(
    path: String,
    submodule_path: String,
    pinned_commit: String,
) -> Result<Vec<SubmoduleCommit>, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let registry = SubmoduleRegistry::read(&repo)?;
        let sub_dir = registry.registered_path(&submodule_path)?;
        if !submodule_is_initialized(&sub_dir)? {
            return Err(format!("Submodule is not initialized: {submodule_path}"));
        }
        if pinned_commit.chars().any(char::is_control) {
            return Err("Invalid pinned submodule commit".into());
        }
        let pinned = if pinned_commit.is_empty() {
            None
        } else {
            Some(resolve_git_commit(&sub_dir, &pinned_commit)?)
        };
        let out = run_git(
            &sub_dir,
            &[
                "log",
                "-z",
                "--format=%H%x00%h%x00%s%x00%an%x00%ar",
                "-10",
                "HEAD",
                "--",
            ],
        )?;
        let mut commits = parse_submodule_commits(&out, pinned.as_deref())?;
        // Keep the recorded pin visible beyond ten local commits or on another history.
        if let Some(pinned) = &pinned {
            if !commits.iter().any(|commit| commit.is_pinned) {
                let out = run_git(
                    &sub_dir,
                    &[
                        "log",
                        "-z",
                        "--format=%H%x00%h%x00%s%x00%an%x00%ar",
                        "-1",
                        pinned,
                        "--",
                    ],
                )?;
                commits.extend(parse_submodule_commits(&out, Some(pinned))?);
            }
        }
        Ok(commits)
    })
    .await
}

fn submodule_action(
    repo: &PathBuf,
    selected: Option<&str>,
    action: &str,
    flags: &[&str],
) -> Result<String, String> {
    let registry = SubmoduleRegistry::read(repo)?;
    registry.selected_path(selected)?;
    // A .git file with a changed core.worktree must not redirect operations to
    // a different working copy, even when the registered directory is safe.
    for path in registry
        .gitlinks
        .keys()
        .filter(|path| selected.is_none_or(|selected| path.as_str() == selected))
    {
        submodule_is_initialized(&registry.registered_path(path)?)?;
    }
    // On Windows `git submodule` runs through MSYS sh, whose runtime expands
    // glob characters in its argv before Git sees them, so `--literal-pathspecs`
    // alone let `libs/one[ab]` select `libs/onea`. The `:(literal)` magic keeps
    // the argument from matching any file and makes Git read the rest verbatim.
    let literal = selected.map(|path| format!(":(literal){path}"));
    let mut args = vec!["submodule", action];
    args.extend(flags);
    if let Some(literal) = &literal {
        args.extend(["--", literal.as_str()]);
    }
    run_git_merged_output(repo, &args)
}

#[tauri::command]
pub async fn git_submodule_init(
    path: String,
    submodule_path: Option<String>,
) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|_| "Git mutation lock poisoned")?;
        submodule_action(&repo, submodule_path.as_deref(), "init", &[])
    })
    .await
}

#[tauri::command]
pub async fn git_submodule_update(
    path: String,
    submodule_path: Option<String>,
    init: bool,
    recursive: bool,
) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|_| "Git mutation lock poisoned")?;
        let mut flags = Vec::new();
        if init {
            flags.push("--init");
        }
        if recursive {
            flags.push("--recursive");
        }
        submodule_action(&repo, submodule_path.as_deref(), "update", &flags)
    })
    .await
}

#[tauri::command]
pub async fn git_submodule_sync(
    path: String,
    submodule_path: Option<String>,
) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|_| "Git mutation lock poisoned")?;
        submodule_action(&repo, submodule_path.as_deref(), "sync", &[])
    })
    .await
}

fn validate_submodule_name(name: &str) -> Result<(), String> {
    use std::path::{Component, Path};
    let path = Path::new(name);
    if name.is_empty()
        || name.starts_with('-')
        || name.contains(['\0', '\n', '\r'])
        || !path
            .components()
            .any(|part| matches!(part, Component::Normal(_)))
        || path.components().any(|part| {
            matches!(
                part,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
        || path
            .components()
            .any(|part| part.as_os_str().eq_ignore_ascii_case(".git"))
    {
        return Err(format!("Invalid submodule name: {name}"));
    }
    Ok(())
}

#[tauri::command]
pub async fn git_submodule_add(
    path: String,
    url: String,
    subpath: String,
    name: Option<String>,
    branch: Option<String>,
) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|_| "Git mutation lock poisoned")?;
        let registry = SubmoduleRegistry::read(&repo)?;
        let sub_dir = registry.guard.regular_file(&subpath)?;
        submodule_is_initialized(&sub_dir)?;
        if registry.gitlinks.contains_key(&subpath) || registry.definitions.contains_key(&subpath) {
            return Err(format!("Submodule path already registered: {subpath}"));
        }
        if url.trim().is_empty() || url.starts_with('-') || url.contains('\0') {
            return Err("Invalid submodule URL".into());
        }
        let effective_name = name.as_deref().unwrap_or(&subpath);
        validate_submodule_name(effective_name)?;
        if registry
            .definitions
            .values()
            .any(|definition| definition.name == effective_name)
        {
            return Err(format!(
                "Submodule name already registered: {effective_name}"
            ));
        }
        if let Some(branch) = &branch {
            validate_branch_name(&repo, branch)?;
        }
        let mut args: Vec<String> = vec![
            "--literal-pathspecs".into(),
            "submodule".into(),
            "add".into(),
        ];
        if let Some(branch) = branch {
            args.extend(["-b".into(), branch]);
        }
        if let Some(name) = name {
            args.extend(["--name".into(), name]);
        }
        args.extend(["--".into(), url, subpath]);
        let args = args.iter().map(String::as_str).collect::<Vec<_>>();
        run_git_merged_output(&repo, &args)
    })
    .await
}

#[tauri::command]
pub async fn git_submodule_deinit(
    path: String,
    submodule_path: String,
    force: bool,
) -> Result<String, String> {
    spawn_git(move || {
        let repo = PathBuf::from(path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|_| "Git mutation lock poisoned")?;
        submodule_action(
            &repo,
            Some(&submodule_path),
            "deinit",
            if force { &["--force"] } else { &[] },
        )
    })
    .await
}
