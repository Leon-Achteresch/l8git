use crate::coded;
use crate::error::{required, Label};
use std::io::{Read, Write};
use std::collections::HashMap;
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;

use crate::cmd::git_command;

const CREDENTIAL_TTL: Duration = Duration::from_secs(60);
const FAST_POLL_WINDOW: Duration = Duration::from_secs(2);

type CachedCredential = (Instant, Option<String>, String);

#[derive(Default)]
struct CredentialCache {
    generation: u64,
    entries: HashMap<String, CachedCredential>,
}

fn credential_cache() -> std::sync::MutexGuard<'static, CredentialCache> {
    static CACHE: OnceLock<Mutex<CredentialCache>> = OnceLock::new();
    CACHE.get_or_init(Default::default).lock().unwrap_or_else(|err| err.into_inner())
}

fn forget_credentials() {
    let mut cache = credential_cache();
    cache.entries.clear();
    cache.generation += 1;
}

fn git_credential(
    action: &str,
    input: &str,
    forbid_interactive: bool,
    max_wait: Duration,
) -> Result<String, String> {
    if action != "fill" {
        forget_credentials();
    }
    let mut cmd = git_command();
    if forbid_interactive {
        cmd.arg("-c")
            .arg("credential.interactive=never")
            .env("GCM_INTERACTIVE", "Never")
            .env("GIT_ASKPASS", "echo")
            .env("SSH_ASKPASS", "echo");
    }
    let mut child = cmd
        .args(["credential", action])
        .env("GIT_TERMINAL_PROMPT", "0")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("failed to run git: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(input.as_bytes())
            .map_err(|e| format!("failed to write credential input: {e}"))?;
    }

    let started = Instant::now();
    let deadline = started + max_wait;
    loop {
        if Instant::now() > deadline {
            let _ = child.kill();
            let _ = child.wait();
            return Err(
                "Git Credential: timed out or window closed before sign-in completed."
                    .into(),
            );
        }
        match child
            .try_wait()
            .map_err(|e| format!("Git Credential: {e}"))?
        {
            Some(status) => {
                let mut stdout_buf = Vec::new();
                let mut stderr_buf = Vec::new();
                if let Some(mut out) = child.stdout.take() {
                    let _ = out.read_to_end(&mut stdout_buf);
                }
                if let Some(mut err) = child.stderr.take() {
                    let _ = err.read_to_end(&mut stderr_buf);
                }
                if !status.success() {
                    let msg = String::from_utf8_lossy(&stderr_buf).trim().to_string();
                    if msg.is_empty() {
                        return Err(coded!(CredentialsCanceled));
                    }
                    return Err(msg);
                }
                return Ok(String::from_utf8_lossy(&stdout_buf).to_string());
            }
            None => thread::sleep(if started.elapsed() < FAST_POLL_WINDOW {
                Duration::from_millis(5)
            } else {
                Duration::from_millis(60)
            }),
        }
    }
}

pub struct HttpsCredential {
    pub username: Option<String>,
    pub password: String,
}

pub fn read_https_credential(host: &str) -> Result<HttpsCredential, String> {
    let h = host.trim();
    if h.is_empty() {
        return Err(required(Label::Host));
    }
    cached_credential(h, || {
        git_credential("fill", &format!("protocol=https\nhost={h}\n\n"), true, Duration::from_secs(25))
    })
}

fn cached_credential(h: &str, fill: impl FnOnce() -> Result<String, String>) -> Result<HttpsCredential, String> {
    let generation = {
        let mut cache = credential_cache();
        cache.entries.retain(|_, (at, _, _)| at.elapsed() < CREDENTIAL_TTL);
        if let Some((_, username, password)) = cache.entries.get(h) {
            return Ok(HttpsCredential { username: username.clone(), password: password.clone() });
        }
        cache.generation
    };
    let out = fill()?;
    let mut username = None;
    let mut password = None;
    for line in out.lines() {
        if let Some(u) = line.strip_prefix("username=") {
            if !u.is_empty() {
                username = Some(u.to_string());
            }
        } else if let Some(p) = line.strip_prefix("password=") {
            if !p.is_empty() {
                password = Some(p.to_string());
            }
        }
    }
    let password = password.ok_or_else(|| coded!(CredentialsMissing, host = h))?;
    let mut cache = credential_cache();
    if cache.generation == generation {
        cache.entries.insert(h.to_string(), (Instant::now(), username.clone(), password.clone()));
    }
    drop(cache);
    Ok(HttpsCredential { username, password })
}

#[tauri::command]
pub async fn git_sign_in(host: String, username: String, token: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let host = host.trim().to_string();
        if host.is_empty() {
            return Err(required(Label::Host));
        }
        if username.trim().is_empty() {
            return Err(required(Label::Username));
        }
        if token.is_empty() {
            return Err(required(Label::Token));
        }
        let input = format!("protocol=https\nhost={host}\nusername={username}\npassword={token}\n\n");
        git_credential("approve", &input, true, Duration::from_secs(45))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[derive(Serialize)]
pub struct CredentialManagerSignIn {
    username: Option<String>,
}

#[tauri::command]
pub async fn git_sign_in_via_credential_manager(
    host: String,
) -> Result<CredentialManagerSignIn, String> {
    tokio::task::spawn_blocking(move || {
        let host = host.trim().to_string();
        if host.is_empty() {
            return Err(required(Label::Host));
        }
        let input = format!("protocol=https\nhost={host}\n\n");
        let filled = git_credential("fill", &input, false, Duration::from_secs(180))?;
        let mut has_password = false;
        let mut username = None;
        for line in filled.lines() {
            if let Some(u) = line.strip_prefix("username=") {
                if !u.is_empty() {
                    username = Some(u.to_string());
                }
            } else if line.starts_with("password=") && line.len() > "password=".len() {
                has_password = true;
            }
        }
        if !has_password {
            return Err(coded!(CredentialsNotReceived));
        }
        git_credential("approve", &filled, true, Duration::from_secs(45))?;
        Ok(CredentialManagerSignIn { username })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Blocking: removes the stored HTTPS credential for exactly `username`@`host`.
pub fn reject_https_credential(host: &str, username: &str) -> Result<(), String> {
    let input = format!("protocol=https\nhost={host}\nusername={username}\n\n");
    git_credential("reject", &input, true, Duration::from_secs(45)).map(|_| ())
}

#[tauri::command]
pub async fn git_sign_out(host: String, username: Option<String>) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let mut input = format!("protocol=https\nhost={host}\n");
        if let Some(u) = username.filter(|u| !u.is_empty()) {
            input.push_str(&format!("username={u}\n"));
        }
        input.push('\n');
        git_credential("reject", &input, true, Duration::from_secs(45))?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn git_credential_helper() -> Option<String> {
    tokio::task::spawn_blocking(|| {
        let out = git_command()
            .args(["config", "--get", "credential.helper"])
            .output()
            .ok()?;
        if !out.status.success() {
            return None;
        }
        let s = String::from_utf8_lossy(&out.stdout).trim().to_string();
        if s.is_empty() { None } else { Some(s) }
    })
    .await
    .unwrap_or(None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn credentials_are_reused_until_a_sign_in_or_out_clears_them() {
        let calls = std::cell::Cell::new(0);
        let fill = || {
            calls.set(calls.get() + 1);
            Ok("username=u\npassword=p\n".to_string())
        };
        let host = "credential-cache.invalid";
        assert_eq!(cached_credential(host, fill).unwrap().password, "p");
        assert_eq!(cached_credential(host, fill).unwrap().username.as_deref(), Some("u"));
        assert_eq!(calls.get(), 1);
        forget_credentials();
        cached_credential(host, fill).unwrap();
        assert_eq!(calls.get(), 2);
        forget_credentials();
        let raced = cached_credential(host, || {
            forget_credentials();
            fill()
        });
        assert_eq!(raced.unwrap().password, "p");
        cached_credential(host, fill).unwrap();
        assert_eq!(calls.get(), 4);
        assert!(cached_credential("missing.invalid", || Ok("username=u\n".into())).is_err());
    }
}

