use super::*;
use serde::Deserialize;

#[derive(Deserialize, Serialize, PartialEq)]
pub struct CommitIdent {
    name: String,
    email: String,
}

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitIdentity {
    git_dir: PathBuf,
    author: CommitIdent,
    committer: CommitIdent,
}

fn read_ident(repo: &PathBuf, var: &str) -> Result<CommitIdent, String> {
    let output = run_git(repo, &["var", var])?;
    let (name, email) = output
        .trim_end()
        .rsplit_once("> ")
        .and_then(|(ident, _date)| ident.rsplit_once(" <"))
        .ok_or("Git returned an unreadable commit identity")?;
    Ok(CommitIdent {
        name: name.into(),
        email: email.into(),
    })
}

fn read_commit_identity(repo: &PathBuf) -> Result<CommitIdentity, String> {
    let git_dir = private_git_dir(repo)?
        .canonicalize()
        .map_err(|err| err.to_string())?;
    // These operations can supply an author independently of git var.
    let markers = [
        "MERGE_HEAD",
        "CHERRY_PICK_HEAD",
        "REVERT_HEAD",
        "rebase-merge",
        "rebase-apply",
        "sequencer",
    ];
    if active_operation(repo, &markers)?.is_some() {
        return Err("__COMMIT_IDENTITY_OPERATION__".into());
    }
    let (author, committer) = std::thread::scope(|scope| {
        let author = scope.spawn(|| read_ident(repo, "GIT_AUTHOR_IDENT"));
        let committer = read_ident(repo, "GIT_COMMITTER_IDENT");
        (author.join(), committer)
    });
    Ok(CommitIdentity {
        git_dir,
        author: author.map_err(|_| "author identity thread panicked")??,
        committer: committer?,
    })
}

#[tauri::command]
pub async fn commit_identity_preview(path: String) -> Result<CommitIdentity, String> {
    spawn_git(move || read_commit_identity(&PathBuf::from(path))).await
}

#[tauri::command]
pub async fn commit_changes_with_identity(
    path: String,
    message: String,
    expected_identity: CommitIdentity,
) -> Result<(), String> {
    commit_impl(path, message, None, Some(expected_identity)).await
}

#[tauri::command]
pub async fn commit_changes(
    path: String,
    message: String,
    sign: Option<bool>,
) -> Result<(), String> {
    commit_impl(path, message, sign, None).await
}

async fn commit_impl(
    path: String,
    message: String,
    sign: Option<bool>,
    expected_identity: Option<CommitIdentity>,
) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(required(Label::CommitMessage));
        }
        let mut args: Vec<&str> = vec!["commit"];
        match sign {
            Some(true) => args.push("-S"),
            Some(false) => args.push("--no-gpg-sign"),
            None => {}
        }
        args.push("-m");
        args.push(trimmed);
        if let Some(expected) = expected_identity {
            if read_commit_identity(&repo)? != expected {
                return Err("__COMMIT_IDENTITY_CHANGED__".into());
            }
        }
        run_git(&repo, &args)?;
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn commit_amend(
    path: String,
    message: String,
    expected_head: Option<String>,
) -> Result<(), String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let lock = repo_mutation_mutex(&repo)?;
        let _guard = lock.lock().map_err(|e| e.to_string())?;
        let trimmed = message.trim();
        if trimmed.is_empty() {
            return Err(required(Label::CommitMessage));
        }
        verify_expected_head(&repo, expected_head.as_deref())?;
        run_git(&repo, &["commit", "--amend", "-m", trimmed])?;
        Ok(())
    })
    .await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningScope {
    pub commit_sign: Option<bool>,
    pub tag_sign: Option<bool>,
    pub format: Option<String>,
    pub signing_key: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SigningInfo {
    pub commit_sign: bool,
    pub tag_sign: bool,
    pub format: String,
    pub signing_key: Option<String>,
    pub program: String,
    pub tool_available: bool,
    pub tool_version: Option<String>,
    pub local: SigningScope,
    pub global: SigningScope,
}

#[derive(Default)]
struct ConfigList(HashMap<String, String>);

struct ScopedConfig {
    effective: ConfigList,
    local: Option<SigningScope>,
    global: Option<SigningScope>,
}

fn read_scoped_config(repo: &PathBuf) -> ScopedConfig {
    let args = ["config", "-z", "--list", "--show-scope", "--show-origin"];
    match run_git(repo, &args) {
        Ok(listed) => parse_scoped_config(&listed),
        Err(_) => ScopedConfig { effective: ConfigList::read(repo, &[]), local: None, global: None },
    }
}

fn parse_scoped_config(listed: &str) -> ScopedConfig {
    let (mut effective, mut local, mut global) = <(ConfigList, ConfigList, ConfigList)>::default();
    let mut only_home_file = true;
    let mut includes = false;
    let mut parts = listed.split_terminator('\0');
    while let (Some(scope), Some(origin), Some(entry)) = (parts.next(), parts.next(), parts.next()) {
        effective.insert(entry);
        includes |= entry.starts_with("include.") || entry.starts_with("includeif.");
        match scope {
            "local" => local.insert(entry),
            "global" => {
                only_home_file &= origin.ends_with("/.gitconfig");
                global.insert(entry);
            }
            _ => {}
        }
    }
    ScopedConfig {
        effective,
        local: (!includes).then(|| local.signing_scope()),
        global: (!includes && only_home_file).then(|| global.signing_scope()),
    }
}

impl ConfigList {
    fn read(repo: &PathBuf, scope: &[&str]) -> Self {
        let listed = run_git(repo, &[&["config", "-z", "--list"], scope].concat()).unwrap_or_default();
        let mut list = Self::default();
        listed.split_terminator('\0').for_each(|entry| list.insert(entry));
        list
    }

    fn insert(&mut self, entry: &str) {
        let (key, value) = entry.split_once('\n').unwrap_or((entry, ""));
        self.0.insert(key.to_string(), value.trim().to_string());
    }

    fn value(&self, key: &str) -> Option<String> {
        self.0.get(key).filter(|value| !value.is_empty()).cloned()
    }

    fn flag(&self, key: &str) -> Option<bool> {
        match self.value(key)?.to_ascii_lowercase().as_str() {
            "true" | "yes" | "on" | "1" => Some(true),
            "false" | "no" | "off" | "0" => Some(false),
            _ => None,
        }
    }

    fn signing_scope(&self) -> SigningScope {
        SigningScope {
            commit_sign: self.flag("commit.gpgsign"),
            tag_sign: self.flag("tag.gpgsign"),
            format: self.value("gpg.format"),
            signing_key: self.value("user.signingkey"),
        }
    }
}

fn probe_tool(program: &str, args: &[&str], read_version: bool) -> (bool, Option<String>) {
    let mut cmd = std::process::Command::new(program);
    cmd.args(args);
    cmd.stdin(std::process::Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(out) = cmd.output() else {
        return (false, None);
    };
    if !read_version {
        return (true, None);
    }
    let stdout = String::from_utf8_lossy(&out.stdout).to_string();
    let version = stdout
        .lines()
        .map(|l| l.trim())
        .find(|l| !l.is_empty() && l.chars().any(|c| c.is_ascii_digit()))
        .map(|l| l.to_string());
    (true, version)
}

pub fn signing_program(
    format: &str,
    configured: Option<String>,
) -> (String, Vec<&'static str>, bool) {
    let ssh_probe = vec!["-Y", "check-novalidate"];
    if let Some(p) = configured.filter(|p| !p.trim().is_empty()) {
        let p = p.trim().to_string();
        return if format == "ssh" {
            (p, ssh_probe, false)
        } else {
            (p, vec!["--version"], true)
        };
    }
    match format {
        "ssh" => ("ssh-keygen".to_string(), ssh_probe, false),
        "x509" => ("gpgsm".to_string(), vec!["--version"], true),
        _ => ("gpg".to_string(), vec!["--version"], true),
    }
}

#[tauri::command]
pub async fn commit_signing_info(path: String) -> Result<SigningInfo, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let ScopedConfig { effective, local, global } = read_scoped_config(&repo);
        let read = |scope: &str| ConfigList::read(&repo, &[scope]).signing_scope();
        let (local, global) = std::thread::scope(|threads| {
            let local = threads.spawn(|| local.unwrap_or_else(|| read("--local")));
            let global = global.unwrap_or_else(|| read("--global"));
            (local.join(), global)
        });
        let local = local.map_err(|_| "local config thread panicked")?;

        let commit_sign = effective.flag("commit.gpgsign").unwrap_or(false);
        let tag_sign = effective.flag("tag.gpgsign").unwrap_or(false);
        let format = effective
            .value("gpg.format")
            .map(|f| f.to_ascii_lowercase())
            .unwrap_or_else(|| "openpgp".to_string());
        let signing_key = effective.value("user.signingkey");

        let configured_program = effective
            .value(&format!("gpg.{format}.program"))
            .or_else(|| effective.value("gpg.program"));
        let (program, probe_args, read_version) = signing_program(&format, configured_program);
        let (tool_available, tool_version) = probe_tool(&program, &probe_args, read_version);

        Ok(SigningInfo {
            commit_sign,
            tag_sign,
            format,
            signing_key,
            program,
            tool_available,
            tool_version,
            local,
            global,
        })
    })
    .await
}

#[tauri::command]
pub async fn set_commit_signing(
    path: String,
    commit_sign: Option<bool>,
    tag_sign: Option<bool>,
    format: Option<String>,
    signing_key: Option<String>,
) -> Result<SigningInfo, String> {
    let apply_path = path.clone();
    spawn_git(move || {
        let repo = PathBuf::from(&apply_path);
        let set = |key: &str, value: Option<String>| -> Result<(), String> {
            match value {
                Some(v) if !v.trim().is_empty() => {
                    run_git(&repo, &["config", "--local", key, v.trim()]).map(|_| ())
                }
                Some(_) => {
                    let _ = run_git(&repo, &["config", "--local", "--unset-all", key]);
                    Ok(())
                }
                None => Ok(()),
            }
        };
        set("commit.gpgsign", commit_sign.map(|v| v.to_string()))?;
        set("tag.gpgsign", tag_sign.map(|v| v.to_string()))?;
        set("gpg.format", format)?;
        set("user.signingkey", signing_key)?;
        Ok::<(), String>(())
    })
    .await?;
    commit_signing_info(path).await
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CommitSignature {
    pub state: String,
    pub code: String,
    pub signer: Option<String>,
    pub key: Option<String>,
}

pub fn parse_signature_status(raw: &str) -> CommitSignature {
    let line = raw.lines().next().unwrap_or("");
    let mut fields = line.splitn(3, '\u{001f}');
    let code = fields.next().unwrap_or("").trim().to_string();
    let signer = fields.next().unwrap_or("").trim().to_string();
    let key = fields.next().unwrap_or("").trim().to_string();
    let state = match code.as_str() {
        "G" => "good",
        "B" => "invalid",
        "U" | "X" | "Y" | "R" => "untrusted",
        "E" => "unknown_key",
        _ => "unsigned",
    };
    CommitSignature {
        state: state.to_string(),
        code: if code.is_empty() {
            "N".to_string()
        } else {
            code
        },
        signer: (!signer.is_empty()).then_some(signer),
        key: (!key.is_empty()).then_some(key),
    }
}

#[tauri::command]
pub async fn commit_signature_status(
    path: String,
    hash: String,
) -> Result<CommitSignature, String> {
    spawn_git(move || {
        let repo = PathBuf::from(&path);
        let c = hash.trim();
        if c.is_empty() {
            return Err(required(Label::CommitRef));
        }
        let out = run_git(
            &repo,
            &[
                "log",
                "-1",
                "--no-color",
                "--format=%G?\u{001f}%GS\u{001f}%GK",
                c,
            ],
        )?;
        Ok(parse_signature_status(&out))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scoped_config_only_trusts_files_the_scoped_reads_would_open() {
        let list = |entries: &[[&str; 3]]| {
            let listed: String = entries.iter().flatten().map(|part| format!("{part}\0")).collect();
            parse_scoped_config(&listed)
        };
        let system = ["system", "file:/etc/gitconfig", "tag.gpgsign\ntrue"];
        let home = ["global", "file:/home/a/.gitconfig", "user.signingkey\nHOME"];
        let xdg = ["global", "file:/home/a/.config/git/config", "gpg.format\nssh"];
        let local = ["local", "file:.git/config", "user.signingkey\nLOCAL"];
        let bare = ["local", "file:.git/config", "commit.gpgsign"];
        let command = ["command", "command line:", "user.signingkey\nCOMMAND"];
        let include = ["local", "file:.git/config", "include.path\n../signing"];

        let config = list(&[system, home, local, bare, command]);
        assert_eq!(config.effective.value("user.signingkey").as_deref(), Some("COMMAND"));
        assert_eq!(config.effective.flag("tag.gpgsign"), Some(true));
        let (local_scope, global_scope) = (config.local.unwrap(), config.global.unwrap());
        assert_eq!(local_scope.signing_key.as_deref(), Some("LOCAL"));
        assert_eq!((local_scope.commit_sign, local_scope.tag_sign), (None, None));
        assert_eq!(global_scope.signing_key.as_deref(), Some("HOME"));

        let both = list(&[xdg, home, local]);
        assert!(both.global.is_none() && both.local.is_some());
        let included = list(&[home, include, local]);
        assert!(included.global.is_none() && included.local.is_none());
        assert_eq!(included.effective.value("user.signingkey").as_deref(), Some("LOCAL"));
        assert!(list(&[local]).global.unwrap().signing_key.is_none());
    }
}
