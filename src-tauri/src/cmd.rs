use std::process::Command;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[cfg(target_os = "macos")]
fn shimmed_git() -> Option<&'static std::path::Path> {
    use std::path::{Path, PathBuf};
    static GIT: std::sync::OnceLock<Option<PathBuf>> = std::sync::OnceLock::new();
    GIT.get_or_init(|| {
        let path = std::env::var_os("PATH")?;
        let first = std::env::split_paths(&path)
            .map(|dir| dir.join("git"))
            .find(|git| git.is_file())?;
        if first != Path::new("/usr/bin/git") {
            return None;
        }
        let output = cli_command("/usr/bin/xcrun").args(["-f", "git"]).output().ok()?;
        let git = PathBuf::from(String::from_utf8(output.stdout).ok()?.trim_end());
        (output.status.success() && git.is_absolute()).then_some(git)
    })
    .as_deref()
    .filter(|git| git.is_file())
}

pub(crate) fn git_command() -> Command {
    #[cfg(target_os = "macos")]
    let program = shimmed_git().unwrap_or_else(|| std::path::Path::new("git"));
    #[cfg(not(target_os = "macos"))]
    let program = "git";
    let mut cmd = cli_command(program);
    cmd.env("LC_ALL", "C").env("LANG", "C");
    cmd
}

pub(crate) fn local_git_command() -> Command {
    let mut cmd = git_command();
    cmd.env("GIT_NO_LAZY_FETCH", "1")
        // Older Git versions may try a promisor fetch despite the flag.
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_NO_REPLACE_OBJECTS", "1")
        .args(["-c", "core.fsmonitor=false"]);
    cmd
}

/// Every CLI we drive headlessly must start through here: on Windows a bare
/// `Command` opens a console window per child, and the agent CLIs resolve to
/// `.cmd` shims that CreateProcess runs via cmd.exe.
pub(crate) fn cli_command(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut cmd = Command::new(program);
    apply_no_window(&mut cmd);
    cmd
}

pub(crate) fn apply_no_window(cmd: &mut Command) {
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = cmd;
    }
}

#[cfg(test)]
mod tests {
    #[cfg(target_os = "macos")]
    #[test]
    fn git_runs_without_the_xcode_launcher_and_reports_the_same_version() {
        let version = |mut command: std::process::Command| command.arg("--version").output().unwrap().stdout;
        let direct = super::git_command();
        assert_ne!(direct.get_program(), "/usr/bin/git");
        assert_eq!(version(direct), version(super::cli_command("git")));
    }

    /// Ein blankes `Command::new` in den CLI-Modulen öffnet auf Windows wieder
    /// ein Konsolenfenster pro Kindprozess (die Agent-CLIs sind .cmd-Shims).
    #[test]
    fn cli_modules_spawn_without_console_window() {
        for file in ["agent_transport.rs", "claude.rs", "cursor.rs"] {
            let path = format!("{}/src/{file}", env!("CARGO_MANIFEST_DIR"));
            let src = std::fs::read_to_string(&path).expect(&path);
            assert!(
                !src.contains("Command::new("),
                "{file}: benutze cli_command() statt Command::new()"
            );
        }
    }
}
