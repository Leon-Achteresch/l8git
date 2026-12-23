use super::{git_command, run_git, run_git_command_bytes};
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};

const LOCATION_OVERRIDES: [&str; 3] = ["GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE"];
const REF_STORE_OVERRIDES: [&str; 2] = ["GIT_COMMON_DIR", "GIT_REFERENCE_BACKEND"];
const HEADS_IN_REF_STORE: [&str; 2] = ["CHERRY_PICK_HEAD", "REVERT_HEAD"];

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct GitDirs {
    pub(crate) private: PathBuf,
    pub(crate) common: PathBuf,
}

fn overridden(names: &[&str]) -> bool {
    names.iter().any(|name| std::env::var_os(name).is_some())
}

fn missing(path: &Path) -> bool {
    matches!(fs::symlink_metadata(path), Err(error) if error.kind() == ErrorKind::NotFound)
}

pub(super) fn path_from_git(raw: &[u8]) -> Result<PathBuf, String> {
    let raw = raw.strip_suffix(b"\n").unwrap_or(raw);
    #[cfg(windows)]
    let raw = raw.strip_suffix(b"\r").unwrap_or(raw);
    #[cfg(unix)]
    let path = {
        use std::os::unix::ffi::OsStrExt;
        PathBuf::from(std::ffi::OsStr::from_bytes(raw))
    };
    #[cfg(not(unix))]
    let path = PathBuf::from(std::str::from_utf8(raw).map_err(|error| error.to_string())?);
    if path.as_os_str().is_empty() {
        return Err("Not a git repository.".into());
    }
    Ok(path)
}

fn path_in_file(file: &Path, prefix: &[u8]) -> Option<PathBuf> {
    let content = fs::read(file).ok()?;
    let mut path = content.strip_prefix(prefix)?;
    while let [rest @ .., b'\n' | b'\r'] = path {
        path = rest;
    }
    path_from_git(path).ok()
}

#[cfg(not(windows))]
fn canonical(path: &Path) -> Option<PathBuf> {
    path.canonicalize().ok()
}

#[cfg(windows)]
fn canonical(path: &Path) -> Option<PathBuf> {
    let path = path.canonicalize().ok()?;
    let local = path.to_str()?.strip_prefix(r"\\?\")?;
    (local.as_bytes().get(1) == Some(&b':')).then(|| PathBuf::from(local.replace('\\', "/")))
}

#[cfg(unix)]
fn owned_by_user(paths: &[&Path]) -> bool {
    use std::os::unix::fs::MetadataExt;
    let user = unsafe { libc::geteuid() };
    paths
        .iter()
        .all(|path| fs::symlink_metadata(path).is_ok_and(|metadata| metadata.uid() == user))
}

#[cfg(not(unix))]
fn owned_by_user(_paths: &[&Path]) -> bool {
    true
}

fn valid_head(directory: &Path) -> bool {
    let head = directory.join("HEAD");
    if !fs::symlink_metadata(&head).is_ok_and(|metadata| metadata.is_file()) {
        return false;
    }
    let Ok(content) = fs::read(head) else {
        return false;
    };
    match content.strip_prefix(b"ref:") {
        Some(target) => target.trim_ascii_start().starts_with(b"refs/"),
        None => content
            .get(..40)
            .is_some_and(|oid| oid.iter().all(u8::is_ascii_hexdigit)),
    }
}

fn may_move_worktree(config_line: &[u8]) -> bool {
    let line = config_line.trim_ascii();
    let key = line
        .iter()
        .position(|byte| !byte.is_ascii_alphanumeric() && *byte != b'-')
        .map_or(line, |end| &line[..end]);
    match (key, line.first()) {
        (b"worktree", _) => true,
        (b"bare", _) => !line.iter().filter(|byte| !byte.is_ascii_whitespace()).eq(b"bare=false"),
        (b"", None | Some(b'#' | b';')) => false,
        (b"", _) if line.starts_with(b"[branch \"") && !line[1..].contains(&b'[') => false,
        (b"", _) => [&b"worktree"[..], b"bare"]
            .iter()
            .any(|name| memchr::memmem::find(line, name).is_some()),
        _ => false,
    }
}

impl GitDirs {
    fn from_private(private: PathBuf) -> Option<Self> {
        let link = private.join("commondir");
        let common = if missing(&link) {
            private.clone()
        } else {
            canonical(&private.join(path_in_file(&link, b"")?))?
        };
        Some(Self { private, common })
    }

    pub(crate) fn file_refs(&self) -> bool {
        !overridden(&REF_STORE_OVERRIDES)
            && missing(&self.common.join("reftable"))
            && fs::read(self.common.join("config")).is_ok_and(|config| {
                memchr::memmem::find(&config.to_ascii_lowercase(), b"refstorage").is_none()
            })
    }

    fn default_worktree(&self) -> bool {
        missing(&self.private.join("config.worktree"))
            && fs::read(self.common.join("config")).is_ok_and(|config| {
                !config
                    .to_ascii_lowercase()
                    .split(|byte| *byte == b'\n')
                    .any(may_move_worktree)
            })
    }

    pub(super) fn has_no_stash(&self) -> bool {
        self.file_refs()
            && missing(&self.common.join("refs/stash"))
            && match fs::read(self.common.join("packed-refs")) {
                Ok(refs) => memchr::memmem::find(&refs, b" refs/stash\n").is_none(),
                Err(error) => error.kind() == ErrorKind::NotFound,
            }
    }
}

pub(crate) fn git_dirs(repo: &Path) -> Option<GitDirs> {
    if overridden(&LOCATION_OVERRIDES) {
        return None;
    }
    let entry = repo.join(".git");
    let metadata = fs::symlink_metadata(&entry).ok()?;
    let directory = if metadata.is_dir() {
        entry.clone()
    } else if metadata.is_file() {
        repo.join(path_in_file(&entry, b"gitdir: ")?)
    } else {
        return None;
    };
    let dirs = GitDirs::from_private(canonical(&directory)?)?;
    (valid_head(&dirs.private)
        && dirs.common.join("objects").is_dir()
        && dirs.common.join("refs").is_dir()
        && owned_by_user(&[&canonical(repo)?, &entry, &dirs.private]))
    .then_some(dirs)
}

pub(crate) fn is_worktree_root(repo: &Path) -> bool {
    git_dirs(repo).is_some_and(|dirs| dirs.default_worktree())
}

pub(crate) fn private_git_dir(repo: &Path) -> Result<PathBuf, String> {
    if let Some(dirs) = git_dirs(repo) {
        return Ok(dirs.private);
    }
    let raw = run_git_command_bytes(
        git_command(),
        &repo.to_path_buf(),
        &["rev-parse", "--absolute-git-dir"],
    )?;
    path_from_git(&raw)
}

fn head_in_ref_store(repo: &Path, private: &Path, name: &str) -> Result<Option<String>, String> {
    if !HEADS_IN_REF_STORE.contains(&name)
        || GitDirs::from_private(private.to_path_buf()).is_some_and(|dirs| dirs.file_refs())
    {
        return Ok(None);
    }
    let hash = run_git(
        &repo.to_path_buf(),
        &["for-each-ref", "--include-root-refs", "--format=%(objectname)", name],
    )?;
    Ok(Some(hash.trim().to_string()).filter(|hash| !hash.is_empty()))
}

pub(crate) fn operation_head(repo: &Path, name: &str) -> Result<Option<String>, String> {
    let private = private_git_dir(repo)?;
    let head = fs::read_to_string(private.join(name))
        .ok()
        .map(|head| head.trim().to_string())
        .filter(|head| !head.is_empty());
    match head {
        Some(head) => Ok(Some(head)),
        None => head_in_ref_store(repo, &private, name),
    }
}

pub(crate) fn active_operation<'a>(
    repo: &Path,
    markers: &[&'a str],
) -> Result<Option<&'a str>, String> {
    let private = private_git_dir(repo)?;
    for marker in markers {
        match fs::symlink_metadata(private.join(marker)) {
            Ok(_) => return Ok(Some(marker)),
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error.to_string()),
        }
        if head_in_ref_store(repo, &private, marker)?.is_some() {
            return Ok(Some(marker));
        }
    }
    Ok(None)
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;
    use std::process::Command;
    use std::sync::atomic::{AtomicUsize, Ordering};

    static COUNTER: AtomicUsize = AtomicUsize::new(0);

    pub(crate) struct Sandbox(pub(crate) PathBuf);

    impl Drop for Sandbox {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    impl Sandbox {
        pub(crate) fn new() -> Self {
            let id = COUNTER.fetch_add(1, Ordering::SeqCst);
            let root = std::env::temp_dir().join(format!("l8git-dirs-{}-{id}", std::process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("main")).unwrap();
            Self(canonical(&root).unwrap())
        }

        pub(crate) fn main(&self) -> PathBuf {
            self.0.join("main")
        }

        pub(crate) fn init(&self, args: &[&str]) -> bool {
            let command = [&["-c", "init.defaultBranch=main", "init", "-q"], args].concat();
            self.try_git(&self.main(), &command).is_some()
        }

        pub(crate) fn try_git(&self, dir: &Path, args: &[&str]) -> Option<String> {
            let output = Command::new("git")
                .arg("-C")
                .arg(dir)
                .args(["-c", "user.name=T", "-c", "user.email=t@example.com"])
                .args(["-c", "commit.gpgsign=false", "-c", "core.autocrlf=false"])
                .args(args)
                .output()
                .unwrap();
            output
                .status
                .success()
                .then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
        }

        pub(crate) fn git(&self, dir: &Path, args: &[&str]) -> String {
            self.try_git(dir, args).unwrap_or_else(|| panic!("git {args:?} failed"))
        }

        pub(crate) fn commit(&self, dir: &Path, content: &str) -> String {
            fs::write(dir.join("file"), content).unwrap();
            self.git(dir, &["add", "file"]);
            self.git(dir, &["commit", "-q", "-m", content]);
            self.git(dir, &["rev-parse", "HEAD"])
        }

        fn assert_same_as_git(&self, dir: &Path) {
            let dirs = git_dirs(dir).expect("resolved without git");
            let ask = |flag| canonical(&dir.join(self.git(dir, &["rev-parse", flag]))).unwrap();
            assert_eq!(dirs.private, ask("--absolute-git-dir"));
            assert_eq!(dirs.common, ask("--git-common-dir"));
            assert_eq!(private_git_dir(dir).unwrap(), dirs.private);
        }
    }

    #[test]
    fn plain_and_linked_checkouts_resolve_like_git() {
        let sandbox = Sandbox::new();
        let (main, linked) = (sandbox.main(), sandbox.0.join("linked"));
        assert!(sandbox.init(&[]));
        sandbox.assert_same_as_git(&main);
        sandbox.commit(&main, "one");
        sandbox.git(&main, &["worktree", "add", "-q", linked.to_str().unwrap()]);
        sandbox.assert_same_as_git(&main);
        sandbox.assert_same_as_git(&linked);
        assert_ne!(git_dirs(&linked).unwrap().private, git_dirs(&linked).unwrap().common);
    }

    #[test]
    fn unusual_locations_are_left_to_git() {
        let sandbox = Sandbox::new();
        let main = sandbox.main();
        assert!(sandbox.init(&[]));
        fs::create_dir(main.join("nested")).unwrap();
        assert_eq!(git_dirs(&main.join("nested")), None);
        assert_eq!(
            private_git_dir(&main.join("nested")).unwrap().canonicalize().unwrap(),
            main.join(".git").canonicalize().unwrap()
        );

        let bare = sandbox.0.join("bare.git");
        sandbox.git(&main, &["init", "-q", "--bare", bare.to_str().unwrap()]);
        assert_eq!(git_dirs(&bare), None);
        assert!(private_git_dir(&bare).is_ok());

        fs::write(main.join(".git/HEAD"), "garbage\n").unwrap();
        assert_eq!(git_dirs(&main), None);
        assert!(private_git_dir(&main).is_err());

        #[cfg(unix)]
        {
            let link = sandbox.0.join("link");
            fs::create_dir(&link).unwrap();
            std::os::unix::fs::symlink(main.join(".git"), link.join(".git")).unwrap();
            assert_eq!(git_dirs(&link), None);
        }
    }

    #[test]
    fn operations_are_found_in_either_ref_store() {
        for format in ["files", "reftable"] {
            let sandbox = Sandbox::new();
            let (main, linked) = (sandbox.main(), sandbox.0.join("linked"));
            if !sandbox.init(&[&format!("--ref-format={format}")]) {
                continue;
            }
            sandbox.commit(&main, "one");
            sandbox.git(&main, &["worktree", "add", "-q", "-b", "side", linked.to_str().unwrap()]);
            let picked = sandbox.commit(&main, "two");
            sandbox.commit(&linked, "three");
            sandbox.assert_same_as_git(&main);
            sandbox.assert_same_as_git(&linked);
            assert_eq!(git_dirs(&main).unwrap().file_refs(), format == "files");

            let markers = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"];
            assert_eq!(active_operation(&linked, &markers), Ok(None), "{format}");
            assert_eq!(operation_head(&linked, "CHERRY_PICK_HEAD"), Ok(None), "{format}");
            assert!(sandbox.try_git(&linked, &["cherry-pick", &picked]).is_none());
            assert_eq!(active_operation(&linked, &markers), Ok(Some("CHERRY_PICK_HEAD")), "{format}");
            assert_eq!(operation_head(&linked, "CHERRY_PICK_HEAD"), Ok(Some(picked)), "{format}");
            assert_eq!(active_operation(&main, &markers), Ok(None), "{format}");
        }
    }

    #[test]
    fn worktree_roots_match_git_or_are_left_to_it() {
        let sandbox = Sandbox::new();
        let (main, linked) = (sandbox.main(), sandbox.0.join("linked"));
        assert!(sandbox.init(&[]));
        sandbox.commit(&main, "one");
        sandbox.git(&main, &["worktree", "add", "-q", "-b", "bare-worktree", linked.to_str().unwrap()]);
        for root in [&main, &linked] {
            assert!(is_worktree_root(root));
            let top = sandbox.git(root, &["rev-parse", "--show-toplevel"]);
            assert_eq!(canonical(Path::new(&top)), canonical(root));
        }
        fs::create_dir(main.join("nested")).unwrap();
        assert!(!is_worktree_root(&main.join("nested")));
        assert!(!is_worktree_root(&sandbox.0));

        let file = main.join(".git/config");
        let config = fs::read_to_string(&file).unwrap();
        for harmless in ["[branch \"worktree\"]\n\tmerge = refs/heads/bare\n", "# worktree = /x\n"] {
            fs::write(&file, format!("{config}{harmless}")).unwrap();
            assert!(is_worktree_root(&main), "{harmless}");
        }
        for moved in [
            "[core]\n\tworkTree = ../linked\n",
            "[core] worktree = ../linked\n",
            "[branch \"x\"][core] worktree = ../linked\n",
            "[core]\n\tbare = true\n",
            "[core]\n\tbare\n",
            "\u{feff}[core] worktree = ../linked\n",
        ] {
            fs::write(&file, format!("{config}{moved}")).unwrap();
            assert!(!is_worktree_root(&main), "{moved}");
        }
        fs::write(&file, &config).unwrap();
        fs::write(main.join(".git/config.worktree"), "").unwrap();
        assert!(!is_worktree_root(&main));
    }

    #[cfg(unix)]
    #[test]
    fn unreadable_markers_are_reported_instead_of_read_as_absent() {
        let sandbox = Sandbox::new();
        let main = sandbox.main();
        assert!(sandbox.init(&[]));
        let private = main.join(".git");
        assert_eq!(active_operation(&main, &["MERGE_HEAD", "rebase-merge"]), Ok(None));
        assert!(active_operation(&main, &["MERGE_HEAD", "HEAD/below-a-file"]).is_err());
        std::os::unix::fs::symlink("nowhere", private.join("rebase-merge")).unwrap();
        assert_eq!(
            active_operation(&main, &["MERGE_HEAD", "rebase-merge"]),
            Ok(Some("rebase-merge"))
        );

        std::os::unix::fs::symlink("commondir", private.join("commondir")).unwrap();
        assert_eq!(git_dirs(&main), None);
    }

    #[test]
    fn a_stash_is_never_missed() {
        let sandbox = Sandbox::new();
        let (main, linked) = (sandbox.main(), sandbox.0.join("linked"));
        assert!(sandbox.init(&[]));
        sandbox.commit(&main, "one");
        sandbox.git(&main, &["worktree", "add", "-q", linked.to_str().unwrap()]);
        let empty = |dir: &Path| git_dirs(dir).is_some_and(|dirs| dirs.has_no_stash());
        assert!(empty(&main) && empty(&linked));
        sandbox.git(&main, &["pack-refs", "--all"]);
        assert!(empty(&main) && empty(&linked));

        fs::write(main.join("file"), "changed").unwrap();
        sandbox.git(&main, &["stash", "push", "-q"]);
        assert!(!empty(&main) && !empty(&linked));
        sandbox.git(&main, &["pack-refs", "--all"]);
        assert!(!main.join(".git/refs/stash").exists());
        assert!(!empty(&main) && !empty(&linked));
        sandbox.git(&main, &["stash", "drop", "-q"]);
        assert!(empty(&main) && empty(&linked));

        fs::write(main.join(".git/config"), "[extensions]\n\tRefStorage = reftable\n").unwrap();
        assert!(!empty(&main));
    }
}
