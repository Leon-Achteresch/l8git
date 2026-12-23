use crate::coded;
use std::io::Read;
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use once_cell::sync::Lazy;
use serde::{Deserialize, Serialize};

const DEFAULT_PORT: u16 = 8484;
const START_TIMEOUT: Duration = Duration::from_secs(10);

static CHILD: Lazy<Mutex<Option<Child>>> = Lazy::new(|| Mutex::new(None));
static START: Mutex<()> = Mutex::new(());
static CONFIG_WRITE: Mutex<()> = Mutex::new(());

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Config {
    #[serde(default)]
    roots: Vec<String>,
    #[serde(default)]
    port: Option<u16>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteStatus {
    running: bool,
    managed: bool,
    port: u16,
    roots: Vec<String>,
    binary: Option<String>,
    config_path: Option<String>,
}

fn config_path() -> Result<PathBuf, String> {
    let base = dirs::config_dir().ok_or_else(|| coded!(ConfigDirMissing))?;
    Ok(base.join("l8gitd").join("config.json"))
}

fn load() -> Config {
    config_path()
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

fn save(config: &Config) -> Result<(), String> {
    let path = config_path()?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let raw = serde_json::to_string_pretty(config).map_err(|e| e.to_string())?;
    std::fs::write(&path, raw).map_err(|e| e.to_string())
}

fn listening(port: u16) -> bool {
    let addr = SocketAddr::from(([127, 0, 0, 1], port));
    TcpStream::connect_timeout(&addr, Duration::from_millis(200)).is_ok()
}

fn binary_name() -> &'static str {
    if cfg!(windows) {
        "l8gitd.exe"
    } else {
        "l8gitd"
    }
}

fn binary() -> Option<PathBuf> {
    let name = binary_name();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(sibling) = exe.parent().map(|d| d.join(name)) {
            if sibling.is_file() {
                return Some(sibling);
            }
        }
    }
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn managed() -> bool {
    let mut guard = CHILD.lock().unwrap();
    match guard.as_mut() {
        Some(child) => match child.try_wait() {
            Ok(None) => true,
            _ => {
                *guard = None;
                false
            }
        },
        None => false,
    }
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn remote_status() -> Result<RemoteStatus, String> {
    blocking(|| {
        let _writing = CONFIG_WRITE.lock().unwrap_or_else(|e| e.into_inner());
        Ok(status())
    })
    .await
}

fn status() -> RemoteStatus {
    let config = load();
    let port = config.port.unwrap_or(DEFAULT_PORT);
    RemoteStatus {
        running: listening(port),
        managed: managed(),
        port,
        roots: config.roots,
        binary: binary().map(|p| p.display().to_string()),
        config_path: config_path().ok().map(|p| p.display().to_string()),
    }
}

#[tauri::command]
pub async fn remote_set_config(port: u16) -> Result<RemoteStatus, String> {
    if port == 0 {
        return Err(coded!(RemoteInvalidPort));
    }
    blocking(move || {
        let _writing = CONFIG_WRITE.lock().unwrap_or_else(|e| e.into_inner());
        let mut config = load();
        config.port = Some(port);
        save(&config)?;
        Ok(status())
    })
    .await
}

#[tauri::command]
pub async fn remote_start() -> Result<RemoteStatus, String> {
    blocking(start_server).await
}

fn start_server() -> Result<RemoteStatus, String> {
    let _starting = START.lock().unwrap_or_else(|e| e.into_inner());
    let config = load();
    let port = config.port.unwrap_or(DEFAULT_PORT);
    if listening(port) {
        return Ok(status());
    }
    let exe = binary().ok_or_else(|| coded!(RemoteDaemonMissing))?;
    let mut command = Command::new(&exe);
    command
        .env(crate::error::CODED_STDERR_ENV, "1")
        .arg("serve")
        .arg("--port")
        .arg(port.to_string())
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|e| format!("{}: {e}", exe.display()))?;

    let started = Instant::now();
    let mut delay = Duration::from_millis(5);
    while started.elapsed() < START_TIMEOUT {
        if listening(port) {
            *CHILD.lock().unwrap() = Some(child);
            return Ok(status());
        }
        if let Ok(Some(_)) = child.try_wait() {
            break;
        }
        std::thread::sleep(delay);
        delay = (delay * 2).min(Duration::from_millis(200));
    }
    let _ = child.kill();
    let mut message = String::new();
    if let Some(mut stderr) = child.stderr.take() {
        let _ = stderr.read_to_string(&mut message);
    }
    let _ = child.wait();
    let message = message.trim().to_string();
    Err(if message.is_empty() {
        coded!(RemoteStartFailed, port = port)
    } else {
        message
    })
}

fn run_cli(args: &[&str]) -> Result<String, String> {
    let exe = binary().ok_or_else(|| coded!(RemoteDaemonMissing))?;
    let output = Command::new(&exe)
        .env(crate::error::CODED_STDERR_ENV, "1")
        .args(args)
        .output()
        .map_err(|e| format!("{}: {e}", exe.display()))?;
    if !output.status.success() {
        let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
        return Err(if message.is_empty() {
            coded!(RemoteCommandFailed, command = args.join(" "))
        } else {
            message
        });
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    qr: String,
    json: String,
}

#[tauri::command]
pub async fn remote_pair() -> Result<Pairing, String> {
    blocking(pair).await
}

fn pair() -> Result<Pairing, String> {
    let stdout = run_cli(&["pair"])?;
    let json = stdout
        .lines()
        .rev()
        .find(|line| line.trim_start().starts_with('{'))
        .ok_or_else(|| coded!(RemoteNoPairing))?
        .trim()
        .to_string();
    let qr = stdout.replace(&json, "").trim_matches('\n').to_string();
    Ok(Pairing { qr, json })
}

#[tauri::command]
pub async fn remote_add_root(path: String) -> Result<RemoteStatus, String> {
    blocking(move || {
        let _writing = CONFIG_WRITE.lock().unwrap_or_else(|e| e.into_inner());
        run_cli(&["allow", &path])?;
        Ok(status())
    })
    .await
}

#[tauri::command]
pub async fn remote_remove_root(path: String) -> Result<RemoteStatus, String> {
    blocking(move || {
        let _writing = CONFIG_WRITE.lock().unwrap_or_else(|e| e.into_inner());
        let mut config = load();
        config.roots.retain(|root| root != &path);
        save(&config)?;
        Ok(status())
    })
    .await
}

#[tauri::command]
pub async fn remote_stop() -> Result<RemoteStatus, String> {
    blocking(|| {
        let child = CHILD.lock().unwrap().take();
        match child {
            Some(mut child) => {
                let _ = child.kill();
                let _ = child.wait();
                Ok(status())
            }
            None => Err(coded!(RemoteExternalServer)),
        }
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::listening;
    use std::net::TcpListener;

    #[test]
    fn listening_detects_open_and_closed_ports() {
        // Der Port ist nach `drop` wieder frei und kann im parallelen Testlauf
        // sofort von jemand anderem belegt werden. Deshalb mehrere Anlaeufe mit
        // frischen Ports, statt an diesem Rennen zu scheitern.
        for _ in 0..16 {
            let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
            let port = listener.local_addr().unwrap().port();
            assert!(listening(port));
            drop(listener);
            if !listening(port) {
                return;
            }
        }
        panic!("Kein Port blieb nach dem Schliessen geschlossen.");
    }
}
