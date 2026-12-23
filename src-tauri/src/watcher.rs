use crate::coded;
use crate::error::{required, Label};
use std::collections::{HashMap, HashSet};
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};

use notify::event::{AccessKind, AccessMode, ModifyKind};
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};

#[derive(Default)]
struct Registration {
    started: OnceLock<Result<(), String>>,
    stopped: Mutex<bool>,
}

fn registry() -> &'static Mutex<HashMap<String, Arc<Registration>>> {
    static REG: OnceLock<Mutex<HashMap<String, Arc<Registration>>>> = OnceLock::new();
    REG.get_or_init(|| Mutex::new(HashMap::new()))
}

const IGNORED_DIR_NAMES: &[&str] = &[
    "node_modules",
    "bower_components",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".svelte-kit",
    ".astro",
    ".turbo",
    ".parcel-cache",
    ".cache",
    ".yarn",
    ".pnpm-store",
    "coverage",
    "vendor",
    ".venv",
    "venv",
    "__pycache__",
    ".mypy_cache",
    ".pytest_cache",
    ".ruff_cache",
    ".tox",
    ".gradle",
    ".idea",
    ".terraform",
    "DerivedData",
    "Pods",
    ".angular",
    ".dart_tool",
    "Debug",
    "Release",
    "cmake-build-debug",
    "cmake-build-release",
];

#[cfg(target_os = "linux")]
const MAX_SPLIT_DEPTH: usize = usize::MAX;
#[cfg(not(target_os = "linux"))]
#[cfg_attr(target_os = "macos", allow(dead_code))]
const MAX_SPLIT_DEPTH: usize = 2;
const DEBOUNCE: Duration = Duration::from_millis(600);
const IGNORE_CHECK_LIMIT: usize = 1024;
const IGNORE_CACHE_TTL: Duration = Duration::from_secs(300);
const CATALOG_PROBE_INTERVAL: Duration = Duration::from_secs(3);
const COVERED_CATALOG_PROBE_INTERVAL: Duration = Duration::from_secs(30);
pub const WORKTREE_CATALOG_EVENT: &str = "repo-worktrees-changed";

fn is_ignored_dir_name(name: &str) -> bool {
    IGNORED_DIR_NAMES
        .iter()
        .any(|d| d.eq_ignore_ascii_case(name))
}

fn relative_to_roots<'a>(roots: &[PathBuf], path: &'a Path) -> Option<&'a Path> {
    roots.iter().find_map(|root| path.strip_prefix(root).ok())
}

fn is_ignored_path(roots: &[PathBuf], path: &Path) -> bool {
    let Some(rel) = relative_to_roots(roots, path) else {
        return false;
    };
    if rel == Path::new(".git/FETCH_HEAD") {
        return true;
    }
    if rel.starts_with(".git/worktrees") {
        let depth = rel.components().count();
        if depth > 4 || (depth == 4 && rel.file_name() != Some(std::ffi::OsStr::new("HEAD"))) {
            return true;
        }
    }
    if let Ok(inside) = rel.strip_prefix(".git") {
        let mut names = inside.components();
        let first = names.next();
        if first == Some(Component::Normal("lfs".as_ref()))
            || inside.extension().is_some_and(|extension| extension == "lock")
        {
            return true;
        }
        // Only ignore `objects` / `logs` under `.git/modules/...` when its parent
        // directory is an actual submodule gitdir (contains `HEAD`), so a submodule
        // named e.g. `third_party/objects` does not have its git metadata ignored.
        if first == Some(Component::Normal("modules".as_ref())) {
            let mut cur = path;
            while let Some(parent) = cur.parent() {
                if parent.file_name().is_some_and(|n| n == "modules") {
                    break;
                }
                if cur
                    .file_name()
                    .is_some_and(|n| n == "objects" || n == "logs")
                {
                    if parent.exists() {
                        if parent.join("HEAD").is_file() {
                            return true;
                        }
                    } else {
                        // Synthetic / non-existent path fallback (e.g. unit tests):
                        // treat as git object/log storage unless metadata lives beneath it.
                        let child = path.strip_prefix(cur).ok().and_then(|p| p.components().next());
                        let looks_like_gitdir = matches!(
                            child,
                            Some(Component::Normal(n))
                                if n == "HEAD" || n == "refs" || n == "index" || n == "config"
                        );
                        if !looks_like_gitdir {
                            return true;
                        }
                    }
                }
                cur = parent;
            }
        }
    }
    let mut in_git_dir = false;
    for comp in rel.components() {
        let Component::Normal(raw) = comp else {
            continue;
        };
        let Some(name) = raw.to_str() else {
            continue;
        };
        if in_git_dir && (name == "objects" || name == "logs" || name.ends_with(".lock")) {
            return true;
        }
        if is_ignored_dir_name(name) {
            return true;
        }
        in_git_dir = name == ".git";
    }
    false
}

fn is_git_meta_path(roots: &[PathBuf], path: &Path) -> bool {
    let Some(rel) = relative_to_roots(roots, path) else {
        return false;
    };
    let mut comps = rel.components().filter_map(|c| match c {
        Component::Normal(raw) => raw.to_str(),
        _ => None,
    });
    if comps.next() != Some(".git") {
        return false;
    }
    !matches!(comps.next(), Some("index") | None)
}

// Status and diff reads can generate their own access events. Keep write-close
// notifications because some watchers use those to signal a completed save.
fn read_only_event(kind: EventKind) -> bool {
    matches!(
        kind,
        EventKind::Access(
            AccessKind::Read | AccessKind::Open(_) | AccessKind::Close(AccessMode::Read)
        )
    )
}

fn relevant_event(roots: &[PathBuf], event: &notify::Event) -> bool {
    event.need_rescan()
        || (!read_only_event(event.kind)
            && event.paths.iter().any(|path| {
                relative_to_roots(roots, path).is_none_or(|rel| rel.starts_with(".git/worktrees"))
                    || !is_ignored_path(roots, path)
            }))
}

// The common directory holds linked checkout paths and lock state.
fn is_catalog_change(catalog: &Path, path: &Path, kind: EventKind) -> bool {
    if matches!(kind, EventKind::Access(_)) {
        return false;
    }
    let Ok(relative) = path.strip_prefix(catalog) else {
        return false;
    };
    match relative.components().count() {
        0 | 1 => true,
        2 => relative.file_name().is_some_and(|name| name == "gitdir" || name == "locked"),
        _ => false,
    }
}

fn git_rel(path: &Path) -> Option<String> {
    let parts = path
        .components()
        .map(|part| match part {
            Component::Normal(raw) => raw.to_str(),
            _ => None,
        })
        .collect::<Option<Vec<_>>>()?;
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn check_ignore(root: &Path, input: Vec<u8>) -> Option<String> {
    use std::io::Write;
    let mut child = crate::cmd::local_git_command()
        .arg("-C")
        .arg(root)
        .args(["check-ignore", "-z", "--stdin", "--verbose", "--non-matching"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut stdin = child.stdin.take()?;
    let writer = std::thread::spawn(move || stdin.write_all(&input));
    let output = child.wait_with_output().ok()?;
    writer.join().ok()?.ok()?;
    matches!(output.status.code(), Some(0 | 1)).then(|| String::from_utf8_lossy(&output.stdout).into_owned())
}

struct GitDirs {
    private: Vec<PathBuf>,
    common: Vec<PathBuf>,
}

fn with_canonical(path: PathBuf) -> Vec<PathBuf> {
    match path.canonicalize() {
        Ok(canonical) if canonical != path => vec![path, canonical],
        _ => vec![path],
    }
}

#[derive(Debug, PartialEq)]
enum GitDirChange {
    Index,
    Meta,
}

fn outside_git_change(dirs: &GitDirs, path: &Path) -> Option<GitDirChange> {
    let noise = |rest: &Path| {
        rest.components().any(|part| matches!(part.as_os_str().to_str(), Some("objects" | "logs")))
            || rest.file_name().and_then(|name| name.to_str()).is_some_and(|name| name.ends_with(".lock"))
    };
    if let Some(rest) = dirs.private.iter().find_map(|dir| path.strip_prefix(dir).ok()) {
        if rest.as_os_str().is_empty() || rest.starts_with("worktrees") || noise(rest) {
            return None;
        }
        return Some(if rest == Path::new("index") { GitDirChange::Index } else { GitDirChange::Meta });
    }
    let rest = dirs.common.iter().find_map(|dir| path.strip_prefix(dir).ok())?;
    (!noise(rest) && (rest == Path::new("packed-refs") || rest.starts_with("refs") || rest.starts_with("reftable")))
        .then_some(GitDirChange::Meta)
}

fn worktree_changed(root: &Path, paths: HashSet<PathBuf>, cache: &mut HashMap<PathBuf, bool>) -> bool {
    let mut unknown = Vec::new();
    for path in paths {
        match cache.get(&path) {
            Some(true) => {}
            Some(false) => return true,
            None => unknown.push(path),
        }
    }
    if unknown.is_empty() {
        return false;
    }
    let Some(rels) = unknown.iter().map(|path| git_rel(path)).collect::<Option<Vec<_>>>() else {
        return true;
    };
    let input = rels.iter().flat_map(|rel| [rel.as_bytes(), b"\0"]).flatten().copied().collect();
    let Some(out) = check_ignore(root, input) else {
        return true;
    };
    let fields: Vec<&str> = out.split('\0').collect();
    let ignored: HashMap<&str, (bool, bool)> = fields
        .as_chunks::<4>()
        .0
        .iter()
        .map(|[source, _, pattern, path]| {
            let ignored = !source.is_empty() && !pattern.starts_with('!');
            let source = Path::new(source);
            let in_checkout = source == Path::new(".git/info/exclude")
                || (source.is_relative() && !source.starts_with("..") && source.ends_with(".gitignore"));
            (*path, (ignored, in_checkout))
        })
        .collect();
    if cache.len() > 4 * IGNORE_CHECK_LIMIT {
        cache.clear();
    }
    let mut changed = false;
    for (path, rel) in unknown.into_iter().zip(&rels) {
        let (ignored, in_checkout) = ignored.get(rel.as_str()).copied().unwrap_or((false, true));
        changed |= !ignored;
        if in_checkout || !ignored {
            cache.insert(path, ignored);
        }
    }
    changed
}

fn catalog_stamp(catalog: &Path) -> Result<Option<SystemTime>, std::io::ErrorKind> {
    match std::fs::metadata(catalog) {
        Ok(metadata) => metadata.modified().map(Some).map_err(|error| error.kind()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.kind()),
    }
}

#[derive(PartialEq, Eq)]
struct CatalogFile {
    modified: SystemTime,
    length: u64,
}

fn catalog_file(path: &Path) -> std::io::Result<Option<CatalogFile>> {
    match std::fs::metadata(path) {
        Ok(file) => Ok(Some(CatalogFile { modified: file.modified()?, length: file.len() })),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

type RegistrationFiles = (CatalogFile, Option<CatalogFile>);
type CatalogMember = (std::ffi::OsString, RegistrationFiles);

fn registration_files(path: &Path) -> std::io::Result<Option<RegistrationFiles>> {
    let Some(gitdir) = catalog_file(&path.join("gitdir"))? else {
        return Ok(None);
    };
    Ok(Some((gitdir, catalog_file(&path.join("locked"))?)))
}

fn catalog_snapshot(catalog: &Path) -> std::io::Result<Vec<CatalogMember>> {
    let mut members = Vec::new();
    let entries = match std::fs::read_dir(catalog) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(members),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let entry = entry?;
        if entry.file_type()?.is_dir() {
            if let Some(files) = registration_files(&entry.path())? {
                members.push((entry.file_name(), files));
            }
        }
    }
    members.sort_unstable_by(|a, b| a.0.cmp(&b.0));
    Ok(members)
}

// A move or lock can leave the catalog directory's own mtime unchanged.
// Bound the fallback I/O independently of how many linked checkouts exist.
fn registrations_changed(catalog: &Path, members: &[CatalogMember], cursor: &mut usize) -> bool {
    for _ in 0..members.len().min(16) {
        let index = *cursor % members.len();
        *cursor = index + 1;
        let (name, previous) = &members[index];
        match registration_files(&catalog.join(name)) {
            Ok(Some(current)) if current == *previous => {}
            _ => return true,
        }
    }
    false
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn depth_from_root(roots: &[PathBuf], path: &Path) -> Option<usize> {
    relative_to_roots(roots, path).map(|rel| rel.components().count())
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn attach_dir<W: Watcher>(
    watcher: &mut W,
    roots: &[PathBuf],
    dir: &Path,
    depth: usize,
    max_split_depth: usize,
    shallow: &mut HashSet<PathBuf>,
) {
    if depth >= max_split_depth {
        let _ = watcher.watch(dir, RecursiveMode::Recursive);
        return;
    }
    let Some(rel) = relative_to_roots(roots, dir) else {
        return;
    };
    let rel = rel.to_path_buf();
    if watcher.watch(dir, RecursiveMode::NonRecursive).is_err() {
        return;
    }
    shallow.insert(rel);
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in read.flatten() {
        let child = entry.path();
        if !entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
            continue;
        }
        let Some(name) = child.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name == ".git" || is_ignored_dir_name(name) {
            continue;
        }
        attach_dir(watcher, roots, &child, depth + 1, max_split_depth, shallow);
    }
}

#[cfg_attr(target_os = "macos", allow(dead_code))]
fn attach_git_dir<W: Watcher>(watcher: &mut W, root: &Path) {
    let git_dir = root.join(".git");
    if !git_dir.is_dir() {
        return;
    }
    let _ = watcher.watch(&git_dir, RecursiveMode::NonRecursive);
    for sub in ["refs", "info", "reftable"] {
        let p = git_dir.join(sub);
        if p.is_dir() {
            let _ = watcher.watch(&p, RecursiveMode::Recursive);
        }
    }
}

enum WatchJob {
    Watch(String),
    Unwatch(String),
}

fn watch_jobs() -> &'static std::sync::mpsc::Sender<WatchJob> {
    static JOBS: OnceLock<std::sync::mpsc::Sender<WatchJob>> = OnceLock::new();
    JOBS.get_or_init(|| {
        let (tx, rx) = channel::<WatchJob>();
        std::thread::spawn(move || {
            for job in rx {
                let result = match job {
                    WatchJob::Watch(path) => watch_repo_inner(path),
                    WatchJob::Unwatch(path) => unwatch_repo_inner(path),
                };
                if let Err(error) = result {
                    log::warn!("repo watcher: {error}");
                }
            }
        });
        tx
    })
}

#[tauri::command]
pub fn watch_repo(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err(required(Label::Path));
    }
    watch_jobs().send(WatchJob::Watch(path)).map_err(|err| err.to_string())
}

pub(crate) fn watch_repo_inner(path: String) -> Result<(), String> {
    if path.trim().is_empty() {
        return Err(required(Label::Path));
    }
    let registration = registry().lock().map_err(|err| err.to_string())?
        .entry(path.clone()).or_default().clone();
    let result = registration.started.get_or_init(|| start_watcher(&path, registration.clone()));
    if result.is_err() {
        let mut registrations = registry().lock().map_err(|err| err.to_string())?;
        if registrations.get(&path).is_some_and(|entry| Arc::ptr_eq(entry, &registration)) {
            registrations.remove(&path);
        }
    }
    result.clone()
}

fn start_watcher(key: &str, registration: Arc<Registration>) -> Result<(), String> {
    let repo_path = PathBuf::from(key);
    if !repo_path.exists() {
        return Err(coded!(PathNotFound, path = key));
    }

    let emit_key = key.to_owned();
    let mut roots: Vec<PathBuf> = vec![repo_path.clone()];
    if let Ok(canonical) = repo_path.canonicalize() {
        if canonical != repo_path {
            roots.push(canonical);
        }
    }

    let (tx, rx) = channel();
    let event_roots = roots.clone();
    let forward = move |event: notify::Result<notify::Event>| {
        if event.as_ref().map_or(true, |event| relevant_event(&event_roots, event)) {
            let _ = tx.send(event);
        }
    };
    let mut watcher = RecommendedWatcher::new(forward, notify::Config::default())
        .map_err(|e| format!("watcher init failed: {e}"))?;

    #[allow(unused_mut)]
    let mut shallow: HashSet<PathBuf> = HashSet::new();
    let mut extra: Vec<(PathBuf, RecursiveMode)> = Vec::new();
    #[cfg(not(target_os = "macos"))]
    {
        attach_dir(&mut watcher, &roots, &repo_path, 0, MAX_SPLIT_DEPTH, &mut shallow);
        if shallow.is_empty() {
            return Err("watcher attach failed".into());
        }
        attach_git_dir(&mut watcher, &repo_path);
    }

    let catalog_path = crate::git::repo_common_dir(&repo_path)
        .ok()
        .map(|common| common.join("worktrees"));
    let stamp = catalog_path.as_deref().map(catalog_stamp);
    let catalog = catalog_path.map(|catalog| {
        let common = catalog.parent().expect("catalog has a common directory");
        let inside_root = roots.iter().any(|root| common.starts_with(root));
        let attach_catalog = !cfg!(target_os = "macos") || !inside_root;
        if attach_catalog {
            // Keep watching the parent when Git removes the last worktree
            // and later creates the catalog directory again.
            let already_watched =
                !cfg!(target_os = "macos") && roots.iter().any(|root| common == root.join(".git"));
            if !already_watched {
                extra.push((common.to_path_buf(), RecursiveMode::NonRecursive));
            }
            if catalog.is_dir() {
                extra.push((catalog.clone(), RecursiveMode::Recursive));
            }
        }
        (catalog, attach_catalog)
    });
    let covered = catalog
        .as_ref()
        .is_some_and(|(catalog, _)| roots.iter().any(|root| catalog.starts_with(root)));
    // On Windows (\\?\ canonical prefix) and symlinked Linux repos, catalog_path
    // is canonicalized while .git may be watched under the non-canonical repo_path,
    // so create events for a newly created .git/worktrees directory may not match
    // is_catalog_change. Only stretch the probe interval when event paths align.
    let events_match = cfg!(target_os = "macos")
        || catalog.as_ref().is_some_and(|(catalog, _)| catalog.starts_with(&repo_path));
    let probe_interval = if covered && events_match {
        COVERED_CATALOG_PROBE_INTERVAL
    } else {
        CATALOG_PROBE_INTERVAL
    };
    let outside = catalog.as_ref().filter(|_| !covered).and_then(|(catalog, _)| {
        let common = catalog.parent()?.to_path_buf();
        let private = crate::git::private_git_dir(&repo_path).ok()?;
        extra.push((private.clone(), RecursiveMode::Recursive));
        extra.push((common.join("refs"), RecursiveMode::Recursive));
        if common.join("reftable").is_dir() {
            extra.push((common.join("reftable"), RecursiveMode::Recursive));
        }
        Some(GitDirs { private: with_canonical(private), common: with_canonical(common) })
    });
    let mut paths = watcher.paths_mut();
    // ponytail: FSEvents streams are always recursive; notify emulates
    // NonRecursive by filtering, so split watches only multiply events.
    #[cfg(target_os = "macos")]
    paths
        .add(&repo_path, RecursiveMode::Recursive)
        .map_err(|e| format!("watcher attach failed: {e}"))?;
    for (path, mode) in &extra {
        let _ = paths.add(path, *mode);
    }
    paths.commit().map_err(|e| format!("watcher attach failed: {e}"))?;
    let members = catalog
        .as_ref()
        .and_then(|(path, _)| catalog_snapshot(path).ok());

    std::thread::spawn(move || {
        let mut watcher = watcher;
        let mut shallow = shallow;
        let mut members = members;
        let mut stamp = stamp;
        let mut probe_cursor = 0;
        let mut next_probe = Instant::now() + probe_interval;
        let mut flush_at: Option<Instant> = None;
        let mut meaningful = false;
        let mut git_meta = false;
        let mut catalog_changed = false;
        let mut worktree_paths: HashSet<PathBuf> = HashSet::new();
        let mut ignore_cache: HashMap<PathBuf, bool> = HashMap::new();
        let mut ignore_cache_reset = Instant::now() + IGNORE_CACHE_TTL;
        loop {
            let wake_at = flush_at.map_or(next_probe, |at| at.min(next_probe));
            let event = match rx.recv_timeout(wake_at.saturating_duration_since(Instant::now())) {
                Ok(Ok(event)) => Some(event),
                Ok(Err(_)) | Err(RecvTimeoutError::Timeout) => None,
                Err(RecvTimeoutError::Disconnected) => break,
            };
            if *registration.stopped.lock().unwrap_or_else(|err| err.into_inner()) {
                break;
            }
            if let Some(ev) = event.filter(|ev| !read_only_event(ev.kind)) {
                if ev.need_rescan() {
                    meaningful = true;
                    git_meta = true;
                    catalog_changed = true;
                }
                for p in &ev.paths {
                    if let Some((catalog_path, attach_catalog)) = &catalog {
                        if is_catalog_change(catalog_path, p, ev.kind) {
                            catalog_changed = true;
                            if *attach_catalog && p == catalog_path && catalog_path.is_dir() {
                                let _ = watcher
                                    .watch(catalog_path, RecursiveMode::Recursive);
                            }
                        }
                    }
                    let Some(rel) = relative_to_roots(&roots, p) else {
                        match outside.as_ref().and_then(|dirs| outside_git_change(dirs, p)) {
                            Some(GitDirChange::Index) => {
                                meaningful = true;
                                ignore_cache.clear();
                            }
                            Some(GitDirChange::Meta) => {
                                meaningful = true;
                                git_meta = true;
                            }
                            None => {}
                        }
                        continue;
                    };
                    if is_ignored_path(&roots, p) {
                        continue;
                    }
                    if rel.file_name().is_some_and(|name| name == ".gitignore")
                        || rel == Path::new(".git/index")
                        || rel == Path::new(".git/config")
                        || rel == Path::new(".git/info/exclude")
                    {
                        ignore_cache.clear();
                    }
                    if rel.starts_with(".git") || worktree_paths.len() >= IGNORE_CHECK_LIMIT {
                        meaningful = true;
                    } else {
                        worktree_paths.insert(rel.to_path_buf());
                    }
                    if is_git_meta_path(&roots, p) {
                        git_meta = true;
                    }
                    if !matches!(ev.kind, EventKind::Create(_) | EventKind::Modify(ModifyKind::Name(_))) {
                        continue;
                    }
                    if !p.is_dir() {
                        continue;
                    }
                    let covered = p
                        .parent()
                        .and_then(|parent| relative_to_roots(&roots, parent))
                        .map(|rel| shallow.contains(rel))
                        .unwrap_or(false);
                    if !covered {
                        continue;
                    }
                    let Some(depth) = depth_from_root(&roots, p) else {
                        continue;
                    };
                    attach_dir(&mut watcher, &roots, p, depth, MAX_SPLIT_DEPTH, &mut shallow);
                }
            }
            // Recover coalesced events without spawning Git or notifying the
            // renderer until the catalog actually changes.
            let now = Instant::now();
            if now >= ignore_cache_reset {
                ignore_cache_reset = now + IGNORE_CACHE_TTL;
                ignore_cache.clear();
            }
            if now >= next_probe {
                next_probe = now + probe_interval;
                if let Some((path, attach_catalog)) = &catalog {
                    let next = Some(catalog_stamp(path));
                    if next != stamp {
                        catalog_changed = true;
                        if *attach_catalog && stamp == Some(Ok(None)) && path.is_dir() {
                            let _ = watcher.watch(path, RecursiveMode::Recursive);
                        }
                    }
                    if !catalog_changed {
                        catalog_changed = members.as_ref().is_none_or(|known| {
                            registrations_changed(path, known, &mut probe_cursor)
                        });
                    }
                    stamp = next;
                }
            }
            if meaningful || git_meta || catalog_changed || !worktree_paths.is_empty() {
                flush_at.get_or_insert(now + DEBOUNCE);
            }
            if flush_at.is_none_or(|at| now < at) {
                continue;
            }
            flush_at = None;
            let notify_catalog = if let Some((path, _)) = catalog.as_ref().filter(|_| catalog_changed) {
                // One filesystem burst can arrive as multiple debounced batches.
                // Check membership, moves and lock changes once per relevant batch.
                let current = catalog_snapshot(path).ok();
                let changed = current != members;
                members = current;
                changed
            } else {
                false
            };
            catalog_changed = false;
            let paths = std::mem::take(&mut worktree_paths);
            let meaningful = std::mem::take(&mut meaningful)
                || (!paths.is_empty() && worktree_changed(&repo_path, paths, &mut ignore_cache));
            let git_meta = std::mem::take(&mut git_meta);
            if !notify_catalog && !meaningful && !git_meta {
                continue;
            }
            // Stop and publish are ordered for this registration only. A
            // replaced watcher cannot emit into a later visit to the same path.
            let stopped = registration.stopped.lock().unwrap_or_else(|err| err.into_inner());
            if *stopped {
                break;
            }
            if notify_catalog {
                crate::sink::emit(WORKTREE_CATALOG_EVENT, &emit_key);
            }
            if meaningful {
                crate::sink::emit("repo-changed", &emit_key);
            }
            if git_meta {
                crate::sink::emit("repo-git-changed", &emit_key);
            }
        }
    });

    Ok(())
}

#[tauri::command]
pub fn unwatch_repo(path: String) -> Result<(), String> {
    watch_jobs().send(WatchJob::Unwatch(path)).map_err(|err| err.to_string())
}

pub(crate) fn unwatch_repo_inner(path: String) -> Result<(), String> {
    let registration = registry().lock().map_err(|err| err.to_string())?.remove(&path);
    if let Some(registration) = registration {
        *registration.stopped.lock().unwrap_or_else(|err| err.into_inner()) = true;
        crate::git::release_repo_caches(&path);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linked_git_dirs_report_index_and_ref_changes_but_skip_noise() {
        let dirs = GitDirs {
            private: vec![PathBuf::from("/c/.git/worktrees/wt")],
            common: vec![PathBuf::from("/c/.git")],
        };
        let change = |path: &str| outside_git_change(&dirs, Path::new(path));
        assert_eq!(change("/c/.git/worktrees/wt/index"), Some(GitDirChange::Index));
        assert_eq!(change("/c/.git/worktrees/wt/HEAD"), Some(GitDirChange::Meta));
        assert_eq!(change("/c/.git/worktrees/wt/rebase-merge/done"), Some(GitDirChange::Meta));
        assert_eq!(change("/c/.git/refs/stash"), Some(GitDirChange::Meta));
        assert_eq!(change("/c/.git/packed-refs"), Some(GitDirChange::Meta));
        assert_eq!(change("/c/.git/reftable/tables.list"), Some(GitDirChange::Meta));
        assert_eq!(change("/c/.git/worktrees/wt/index.lock"), None);
        assert_eq!(change("/c/.git/worktrees/wt/logs/HEAD"), None);
        assert_eq!(change("/c/.git/worktrees/other/index"), None);
        assert_eq!(change("/c/.git/objects/ab/cd"), None);
        assert_eq!(change("/c/.git/index"), None);
        let separate = GitDirs { private: vec![PathBuf::from("/g")], common: vec![PathBuf::from("/g")] };
        assert_eq!(outside_git_change(&separate, Path::new("/g/worktrees/x/HEAD")), None);
        assert_eq!(outside_git_change(&separate, Path::new("/g/refs/heads/main")), Some(GitDirChange::Meta));
    }

    #[test]
    fn catalog_probe_checks_later_registrations_without_a_directory_change() {
        let root = std::env::temp_dir().join(format!("l8git-catalog-probe-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(root.clone());
        for index in 0..20 {
            let entry = root.join(format!("tree-{index:02}"));
            std::fs::create_dir(&entry).unwrap();
            std::fs::write(entry.join("gitdir"), "first location").unwrap();
        }
        let members = catalog_snapshot(&root).unwrap();
        let stamp = catalog_stamp(&root);
        std::fs::write(root.join("tree-19/gitdir"), "a different location").unwrap();
        assert_eq!(catalog_stamp(&root), stamp);
        let mut cursor = 0;
        assert!(!registrations_changed(&root, &members, &mut cursor));
        assert!(registrations_changed(&root, &members, &mut cursor));
        let refreshed = catalog_snapshot(&root).unwrap();
        assert!(!registrations_changed(&root, &refreshed, &mut cursor));
        assert!(!registrations_changed(&root, &[], &mut cursor));
    }

    #[test]
    fn native_reads_do_not_queue_refreshes_but_saves_do() {
        for kind in [
            AccessKind::Read,
            AccessKind::Open(AccessMode::Read),
            AccessKind::Close(AccessMode::Read),
        ] {
            assert!(read_only_event(EventKind::Access(kind)));
        }
        assert!(!read_only_event(EventKind::Access(AccessKind::Close(
            AccessMode::Write
        ))));
        assert!(!read_only_event(EventKind::Modify(ModifyKind::Any)));
    }

    #[test]
    fn ignores_git_noise_but_keeps_index_and_refs() {
        let roots = vec![PathBuf::from("/r")];
        assert!(is_ignored_path(&roots, Path::new("/r/.git/index.lock")));
        assert!(is_ignored_path(&roots, Path::new("/r/.git/FETCH_HEAD")));
        assert!(is_ignored_path(&roots, Path::new("/r/.git/objects/ab/cd")));
        assert!(is_ignored_path(&roots, Path::new("/r/node_modules/x/y.js")));
        assert!(!is_ignored_path(&roots, Path::new("/r/.git/index")));
        assert!(!is_ignored_path(&roots, Path::new("/r/Cargo.lock")));
        assert!(!is_ignored_path(
            &roots,
            Path::new("/r/.git/refs/heads/main")
        ));
        assert!(!is_ignored_path(&roots, Path::new("/r/src/main.rs")));
        assert!(is_ignored_path(&roots, Path::new("/r/.git/worktrees/wt/index")));
        assert!(is_ignored_path(&roots, Path::new("/r/.git/worktrees/wt/index.lock")));
        assert!(is_ignored_path(&roots, Path::new("/r/.git/worktrees/wt/logs/HEAD")));
        assert!(!is_ignored_path(&roots, Path::new("/r/.git/worktrees/wt/HEAD")));
        assert!(!is_ignored_path(&roots, Path::new("/r/.git/worktrees/wt")));
    }

    #[test]
    fn ignores_nested_lock_files_lfs_data_and_submodule_objects() {
        let roots = vec![PathBuf::from("/r")];
        let ignored = |path: &str| is_ignored_path(&roots, Path::new(path));
        assert!(ignored("/r/.git/refs/heads/main.lock"));
        assert!(ignored("/r/.git/lfs/objects/ab/cd"));
        assert!(ignored("/r/.git/modules/libs/one/objects/ab/cd"));
        assert!(ignored("/r/.git/modules/one/index.lock"));
        assert!(ignored("/r/nested/.git/index.lock"));
        assert!(!ignored("/r/.git/modules/one/HEAD"));
        assert!(!ignored("/r/.git/modules/objects/HEAD"));
        assert!(!ignored("/r/.git/modules/one/refs/heads/main"));
        assert!(!ignored("/r/lfs/readme.txt"));
        assert!(!ignored("/r/src/yarn.lock"));
    }

    #[test]
    fn noise_is_dropped_before_it_is_queued_but_rescans_and_catalog_changes_pass() {
        let roots = vec![PathBuf::from("/r")];
        let event = |paths: &[&str]| {
            paths.iter().fold(notify::Event::new(EventKind::Modify(ModifyKind::Any)), |event, path| {
                event.add_path(PathBuf::from(path))
            })
        };
        assert!(!relevant_event(&roots, &event(&["/r/target/debug/a.o", "/r/node_modules/x.js"])));
        assert!(!relevant_event(&roots, &event(&["/r/.git/objects/ab/cd"])));
        assert!(relevant_event(&roots, &event(&["/r/target/debug/a.o", "/r/src/main.rs"])));
        assert!(relevant_event(&roots, &event(&["/r/.git/worktrees/wt/locked"])));
        assert!(relevant_event(&roots, &event(&["/other/.git/refs/heads/main"])));
        assert!(relevant_event(&roots, &event(&["/r/target"]).set_flag(notify::event::Flag::Rescan)));
        assert!(!relevant_event(&roots, &notify::Event::new(EventKind::Access(AccessKind::Read)).add_path("/r/src/main.rs".into())));
    }

    #[test]
    fn split_attach_skips_ignored_directories_at_every_depth() {
        #[derive(Default)]
        struct Recorder(Vec<(PathBuf, RecursiveMode)>);
        impl Watcher for Recorder {
            fn new<F: notify::EventHandler>(_: F, _: notify::Config) -> notify::Result<Self> {
                Ok(Self::default())
            }
            fn watch(&mut self, path: &Path, mode: RecursiveMode) -> notify::Result<()> {
                self.0.push((path.to_path_buf(), mode));
                Ok(())
            }
            fn unwatch(&mut self, _: &Path) -> notify::Result<()> {
                Ok(())
            }
            fn kind() -> notify::WatcherKind {
                notify::WatcherKind::NullWatcher
            }
        }
        let root = std::env::temp_dir().join(format!("l8git-watch-split-{}", std::process::id()));
        std::fs::create_dir_all(root.join("packages/app/src/view")).unwrap();
        std::fs::create_dir_all(root.join("packages/app/node_modules/react/lib")).unwrap();
        let roots = vec![root.clone()];
        let mut watcher = Recorder::default();
        let mut shallow = HashSet::new();
        attach_dir(&mut watcher, &roots, &root, 0, usize::MAX, &mut shallow);
        std::fs::remove_dir_all(&root).unwrap();
        let mut watched: Vec<_> = watcher.0.iter().map(|(path, mode)| {
            assert_eq!(*mode, RecursiveMode::NonRecursive);
            path.strip_prefix(&root).unwrap().to_path_buf()
        }).collect();
        watched.sort();
        assert_eq!(watched, ["", "packages", "packages/app", "packages/app/src", "packages/app/src/view"].map(PathBuf::from));
        assert_eq!(shallow.len(), watched.len());
    }

    #[test]
    fn worktree_changes_skip_gitignored_paths_but_keep_tracked_ones() {
        let root = std::env::temp_dir().join(format!("l8git-watch-ignore-{}", std::process::id()));
        std::fs::create_dir(&root).unwrap();
        struct Cleanup(PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(root.clone());
        let git = |args: &[&str]| {
            assert!(crate::cmd::git_command().arg("-C").arg(&root).args(args).output().unwrap().status.success());
        };
        git(&["init", "-q"]);
        std::fs::write(root.join(".gitignore"), "reports/\n*.log\n!keep.log\n").unwrap();
        std::fs::write(root.join("forced.log"), "x").unwrap();
        git(&["add", "-f", "forced.log"]);
        let paths = |list: &[&str]| list.iter().map(PathBuf::from).collect::<HashSet<_>>();
        let mut cache = HashMap::new();
        assert!(!worktree_changed(&root, paths(&["reports/run/a.png", "debug.log"]), &mut cache));
        assert_eq!(cache.get(Path::new("debug.log")), Some(&true));
        assert!(worktree_changed(&root, paths(&["forced.log"]), &mut cache));
        assert!(worktree_changed(&root, paths(&["keep.log"]), &mut cache));
        assert!(worktree_changed(&root, paths(&["reports/b.png", "src/main.rs"]), &mut cache));
        assert!(!worktree_changed(&root, paths(&["debug.log"]), &mut HashMap::from([(PathBuf::from("debug.log"), true)])));

        let excludes = root.join(".git").join("global-excludes");
        std::fs::write(&excludes, "scratch/\n").unwrap();
        git(&["config", "core.excludesFile", excludes.to_str().unwrap()]);
        assert!(!worktree_changed(&root, paths(&["scratch/a.txt"]), &mut cache));
        assert_eq!(cache.get(Path::new("scratch/a.txt")), None);
        std::fs::write(&excludes, "").unwrap();
        assert!(worktree_changed(&root, paths(&["scratch/a.txt"]), &mut cache));
    }

    #[test]
    fn git_meta_covers_refs_and_head_but_not_index_or_worktree() {
        let roots = vec![PathBuf::from("/r")];
        assert!(is_git_meta_path(&roots, Path::new("/r/.git/HEAD")));
        assert!(is_git_meta_path(
            &roots,
            Path::new("/r/.git/refs/heads/main")
        ));
        assert!(is_git_meta_path(&roots, Path::new("/r/.git/packed-refs")));
        assert!(!is_git_meta_path(&roots, Path::new("/r/.git/index")));
        assert!(!is_git_meta_path(&roots, Path::new("/r/.git")));
        assert!(!is_git_meta_path(&roots, Path::new("/r/src/main.rs")));
    }
}
