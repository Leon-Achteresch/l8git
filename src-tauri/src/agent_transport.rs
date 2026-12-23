use crate::coded;
use crate::error::{coded, ErrorCode, Label, Param};
use std::collections::HashMap;
use std::io::BufReader;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::thread;
use std::time::Duration;

use tauri::ipc::Channel;

use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;

use crate::cmd::cli_command;
use crate::ordered_writer::OrderedWriter;
use crate::shell::resolve_cli_path;

/// A byte-transparent JSONL process transport. Provider-specific JSON-RPC
/// semantics deliberately live in the frontend adapters so additional CLIs can
/// reuse the lifecycle, buffering and shutdown behavior without touching UI.
pub struct AgentTransportState {
    sessions: RwLock<HashMap<u32, Arc<AgentTransport>>>,
    next_id: AtomicU32,
}

impl Default for AgentTransportState {
    fn default() -> Self {
        Self {
            sessions: RwLock::new(HashMap::new()),
            next_id: AtomicU32::new(1),
        }
    }
}

impl AgentTransportState {
    /// A process can exit without the frontend getting a chance to issue the
    /// matching close command (for example while the webview is navigating).
    /// Do not keep those already-dead transports in the registry forever.
    fn prune_closed(&self) {
        let mut sessions = self.sessions.write().unwrap();
        let before = sessions.len();
        sessions.retain(|_, transport| !transport.closed.load(Ordering::Acquire));
        let removed = before.saturating_sub(sessions.len());
        if removed > 0 {
            log::debug!("pruned {removed} closed agent transport(s)");
        }
    }
}

struct AgentTransport {
    session_id: String,
    child: Mutex<Child>,
    #[cfg(windows)]
    job: Mutex<Option<crate::pty::job::PtyJob>>,
    stdin: Arc<OrderedWriter<ChildStdin>>,
    closed: AtomicBool,
    sequence: AtomicU64,
    last_activity: AtomicU64,
}

const STOP_GRACE_PERIOD: Duration = Duration::from_secs(2);
const STOP_POLL_INTERVAL: Duration = Duration::from_millis(50);

pub(crate) const MAX_CONCURRENT_TRANSPORTS: usize = 32;
pub(crate) const IDLE_TIMEOUT: Duration = Duration::from_secs(30 * 60);
const EXIT_POLL_INTERVAL: Duration = Duration::from_millis(500);
const IDLE_CHECK_INTERVAL: Duration = Duration::from_secs(60);
const DRAIN_STALL_TIMEOUT: Duration = Duration::from_millis(500);
const STDOUT_BUFFER_BYTES: usize = 64 * 1024;
const BURST_WINDOW: Duration = Duration::from_secs(1);
const MAX_BURST_LINES: u32 = 2000;
const BACKPRESSURE_COOLDOWN: Duration = Duration::from_millis(200);

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

pub(crate) fn is_idle(last_activity_secs: u64, now_secs: u64, idle_timeout: Duration) -> bool {
    now_secs.saturating_sub(last_activity_secs) >= idle_timeout.as_secs()
}

pub(crate) fn is_over_capacity(current: usize, max: usize) -> bool {
    current >= max
}

pub(crate) fn over_burst_limit(count: u32, max: u32) -> bool {
    count >= max
}

impl AgentTransport {
    fn stop(&self) {
        if self.closed.swap(true, Ordering::AcqRel) {
            return;
        }
        self.stdin.close();
        let mut child = self.child.lock().unwrap();
        if child.try_wait().ok().flatten().is_some() {
            #[cfg(windows)]
            drop(self.job.lock().unwrap().take());
            return;
        }

        #[cfg(unix)]
        {
            let pid = child.id() as i32;
            unsafe { libc::kill(-pid, libc::SIGTERM) };
        }
        #[cfg(not(unix))]
        {
            let _ = child.kill();
        }

        let deadline = std::time::Instant::now() + STOP_GRACE_PERIOD;
        loop {
            if child.try_wait().ok().flatten().is_some() {
                break;
            }
            if std::time::Instant::now() >= deadline {
                break;
            }
            thread::sleep(STOP_POLL_INTERVAL);
        }

        if child.try_wait().ok().flatten().is_none() {
            #[cfg(unix)]
            {
                let pid = child.id() as i32;
                unsafe { libc::kill(-pid, libc::SIGKILL) };
            }
            if let Err(error) = child.kill() {
                log::debug!("agent transport kill returned {error}");
            }
            let _ = child.wait();
        }

        #[cfg(windows)]
        drop(self.job.lock().unwrap().take());
    }
}

#[cfg(windows)]
fn process_job(child: &Child) -> Option<crate::pty::job::PtyJob> {
    crate::pty::job::PtyJob::create_for(child.id())
        .map_err(|error| {
            log::warn!(
                "agent job-object setup failed for pid={}: {error}",
                child.id()
            )
        })
        .ok()
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTransportHandle {
    id: u32,
    session_id: String,
}

#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentTransportOptions {
    cwd: Option<String>,
    resume: Option<bool>,
    resume_session_id: Option<String>,
    fork_session: Option<bool>,
    persist_session: Option<bool>,
    model: Option<String>,
    effort: Option<String>,
    permission_mode: Option<String>,
    prompt: Option<String>,
    sandbox: Option<String>,
    add_dirs: Option<Vec<String>>,
    worktree: Option<String>,
    agents_trusted: Option<bool>,
    config_dir: Option<String>,
    env: Option<HashMap<String, String>>,
}

impl AgentTransportOptions {
    fn is_trusted(&self) -> bool {
        self.agents_trusted.unwrap_or(false)
    }

    pub fn path_arguments(&self) -> Vec<&str> {
        self.cwd
            .iter()
            .chain(self.worktree.iter())
            .chain(self.add_dirs.iter().flatten())
            .map(String::as_str)
            .collect()
    }
}

/// Ordered envelope used on the Tauri channel. `payload` is kept as JSON all
/// the way from the CLI stdout stream to the provider adapter; no terminal
/// parsing or global event bus is involved.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentStreamEvent {
    session_id: String,
    sequence: u64,
    stream: &'static str,
    payload: Box<RawValue>,
}

fn validate_session_id(session_id: &str) -> Result<(), String> {
    if session_id.is_empty()
        || session_id.len() > 256
        || !session_id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b':'))
    {
        return Err(coded!(AgentSessionIdInvalid, agent = "Agent"));
    }
    Ok(())
}

fn encode_json_line(message: &serde_json::Value) -> Result<Vec<u8>, String> {
    let mut encoded = serde_json::to_vec(message)
        .map_err(|error| coded!(AgentMessageNotJson, error = error))?;
    encoded.push(b'\n');
    Ok(encoded)
}

fn json_line(line: String) -> serde_json::Result<Box<RawValue>> {
    let payload = RawValue::from_string(line)?;
    let bytes = payload.get().as_bytes();
    if [b"\\ud", b"\\uD"].iter().any(|escape| memchr::memmem::find(bytes, *escape).is_some()) {
        serde_json::from_str::<serde_json::Value>(payload.get())?;
    }
    Ok(payload)
}

fn raw_event(
    transport: &AgentTransport,
    stream: &'static str,
    payload: Box<RawValue>,
) -> AgentStreamEvent {
    transport.last_activity.store(now_secs(), Ordering::Relaxed);
    AgentStreamEvent {
        session_id: transport.session_id.clone(),
        sequence: transport.sequence.fetch_add(1, Ordering::Relaxed),
        stream,
        payload,
    }
}

fn stream_event(
    transport: &AgentTransport,
    stream: &'static str,
    payload: impl Serialize,
) -> AgentStreamEvent {
    let payload = serde_json::value::to_raw_value(&payload).expect("stream payload serializes");
    raw_event(transport, stream, payload)
}

#[cfg(unix)]
fn wait_until_exited(pid: u32) {
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let result = unsafe {
            libc::waitid(libc::P_PID, pid as libc::id_t, &mut info, libc::WEXITED | libc::WNOWAIT)
        };
        if result == 0 || std::io::Error::last_os_error().kind() != std::io::ErrorKind::Interrupted {
            return;
        }
    }
}

impl Drop for AgentTransport {
    fn drop(&mut self) {
        self.stop();
    }
}

fn safe_argument(value: &str, label: Label) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.len() > 256 || value.chars().any(char::is_control) {
        return Err(coded(ErrorCode::AgentValueInvalid, &[("field", Param::Label(label))]));
    }
    Ok(value.to_string())
}

fn safe_path_argument(value: &str, label: Label) -> Result<String, String> {
    if value.is_empty() || value.len() > 32_768 || value.contains('\0') {
        return Err(coded(ErrorCode::AgentPathInvalid, &[("field", Param::Label(label))]));
    }
    Ok(value.to_string())
}

fn add_cursor_directories(
    command: &mut Command,
    options: &AgentTransportOptions,
) -> Result<(), String> {
    for directory in options.add_dirs.iter().flatten() {
        let directory = safe_path_argument(directory, Label::CursorExtraDir)?;
        let resolved = match options.cwd.as_deref() {
            Some(cwd) => PathBuf::from(cwd).join(&directory),
            None => PathBuf::from(&directory),
        };
        if !resolved.is_dir() {
            return Err(coded!(AgentCursorExtraDirMissing));
        }
        command.args(["--add-dir", &directory]);
    }
    Ok(())
}

/// Prompts are passed as a single argv entry, so newlines stay valid; only
/// NUL bytes and absurd sizes are rejected.
fn safe_prompt(value: &str) -> Result<String, String> {
    let value = value.trim();
    if value.is_empty() || value.len() > 200_000 || value.contains('\0') {
        return Err(coded!(AgentPromptInvalid, agent = "Cursor"));
    }
    Ok(value.to_string())
}

fn resolve_env_value(key: &str, value: &str) -> Result<String, String> {
    match value.strip_prefix("secret:") {
        Some(secret_key) => crate::secrets::get_secret(secret_key)?
            .ok_or_else(|| coded!(AgentSecretMissing, key = key)),
        None => Ok(value.to_string()),
    }
}

fn apply_instance_env(
    command: &mut Command,
    env: &Option<HashMap<String, String>>,
) -> Result<(), String> {
    for (key, value) in env.iter().flatten() {
        let key = safe_argument(key, Label::EnvVarName)?;
        let resolved = resolve_env_value(&key, value)?;
        command.env(key, resolved);
    }
    Ok(())
}

fn looks_like_email(word: &str) -> bool {
    let trimmed = word.trim_matches(|c: char| {
        !c.is_ascii_alphanumeric() && c != '@' && c != '.' && c != '_' && c != '-' && c != '+'
    });
    let Some(at) = trimmed.find('@') else {
        return false;
    };
    let (local, domain) = trimmed.split_at(at);
    let domain = &domain[1..];
    !local.is_empty() && domain.len() > 2 && domain.contains('.')
}

fn looks_like_secret_token(word: &str) -> bool {
    let trimmed =
        word.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_' && c != '.');
    if trimmed.len() < 16 {
        return false;
    }
    let has_digit = trimmed.bytes().any(|byte| byte.is_ascii_digit());
    let has_alpha = trimmed.bytes().any(|byte| byte.is_ascii_alphabetic());
    has_digit
        && has_alpha
        && trimmed
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

pub(crate) fn redact(text: &str) -> String {
    let mut out: Vec<String> = Vec::new();
    let mut skip_next = false;
    for word in text.split_whitespace() {
        if skip_next {
            out.push("***".to_string());
            skip_next = false;
            continue;
        }
        let lower = word.to_ascii_lowercase();
        if lower.contains("secret:") {
            out.push("secret:***".to_string());
        } else if lower == "bearer" || lower == "authorization:" {
            out.push(word.to_string());
            skip_next = true;
        } else if looks_like_email(word) {
            out.push("***@***".to_string());
        } else if looks_like_secret_token(word) {
            out.push("***".to_string());
        } else {
            out.push(word.to_string());
        }
    }
    out.join(" ")
}

const MAX_LINE_BYTES: usize = 64 * 1024 * 1024;

const ELIDED_KEY: &[u8] = b"\"result\":\"";
const MIN_ELIDED_BASE64: usize = 64 * 1024;

#[derive(Default)]
struct Base64Elider {
    matched: usize,
    value_start: Option<usize>,
    eliding: bool,
    escaped: bool,
}

impl Base64Elider {
    fn push(&mut self, buffer: &mut Vec<u8>, bytes: &[u8]) {
        let mut index = 0;
        while index < bytes.len() {
            if self.eliding {
                if self.escaped {
                    self.escaped = false;
                    index += 1;
                    continue;
                }
                let Some(offset) = memchr::memchr2(b'"', b'\\', &bytes[index..]) else {
                    break;
                };
                index += offset + 1;
                if bytes[index - 1] == b'\\' {
                    self.escaped = true;
                } else {
                    self.eliding = false;
                    buffer.push(b'"');
                }
                continue;
            }
            if self.matched == 0 && self.value_start.is_none() {
                let run = memchr::memchr(b'"', &bytes[index..]).unwrap_or(bytes.len() - index);
                buffer.extend_from_slice(&bytes[index..index + run]);
                index += run;
                if index == bytes.len() {
                    break;
                }
            }
            let byte = bytes[index];
            index += 1;
            buffer.push(byte);
            if let Some(start) = self.value_start {
                if !(byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'/' | b'=')) {
                    self.value_start = None;
                } else if buffer.len() - start >= MIN_ELIDED_BASE64 {
                    buffer.truncate(start);
                    self.value_start = None;
                    self.eliding = true;
                }
                continue;
            }
            self.matched = if byte == ELIDED_KEY[self.matched] {
                self.matched + 1
            } else {
                usize::from(byte == b'"')
            };
            if self.matched == ELIDED_KEY.len() {
                self.matched = 0;
                self.value_start = Some(buffer.len());
            }
        }
    }
}

enum FramedLine {
    Line(String),
    Oversized(usize),
    Eof,
}

fn read_framed_line<R: std::io::BufRead>(
    reader: &mut R,
    elide_base64_results: bool,
) -> std::io::Result<FramedLine> {
    let mut buffer: Vec<u8> = Vec::new();
    let mut elider = Base64Elider::default();
    let mut overflowed = false;
    loop {
        let available = match reader.fill_buf() {
            Ok(available) => available,
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if available.is_empty() {
            break;
        }
        let newline = memchr::memchr(b'\n', available);
        let take = newline.map(|pos| pos + 1).unwrap_or(available.len());
        if !overflowed {
            if elide_base64_results {
                elider.push(&mut buffer, &available[..take]);
            } else {
                buffer.extend_from_slice(&available[..take]);
            }
            if buffer.len() > MAX_LINE_BYTES {
                overflowed = true;
                buffer = Vec::new();
            }
        }
        reader.consume(take);
        if newline.is_some() {
            if overflowed {
                return Ok(FramedLine::Oversized(buffer.len().max(MAX_LINE_BYTES)));
            }
            while buffer.last() == Some(&b'\n') || buffer.last() == Some(&b'\r') {
                buffer.pop();
            }
            return Ok(FramedLine::Line(crate::git::decode_git_text(buffer)));
        }
    }
    if buffer.is_empty() && !overflowed {
        return Ok(FramedLine::Eof);
    }
    if overflowed {
        return Ok(FramedLine::Oversized(buffer.len().max(MAX_LINE_BYTES)));
    }
    while buffer.last() == Some(&b'\n') || buffer.last() == Some(&b'\r') {
        buffer.pop();
    }
    Ok(FramedLine::Line(crate::git::decode_git_text(buffer)))
}

fn spawn_pumps(
    id: u32,
    transport: &Arc<AgentTransport>,
    stdout: ChildStdout,
    stderr: ChildStderr,
    on_event: Channel<AgentStreamEvent>,
    elide_base64_results: bool,
) -> Result<(), String> {
    let (draining, drained) = std::sync::mpsc::channel::<()>();
    let stdout_process = Arc::downgrade(transport);
    let stdout_events = on_event.clone();
    let stdout_draining = draining.clone();
    thread::Builder::new()
        .name(format!("l8git-agent-{id}-stdout"))
        .spawn(move || {
            let _draining = stdout_draining;
            let mut burst_started = std::time::Instant::now();
            let mut reader = BufReader::with_capacity(STDOUT_BUFFER_BYTES, stdout);
            let mut burst_count: u32 = 0;
            loop {
                let framed = read_framed_line(&mut reader, elide_base64_results);
                let Some(process) = stdout_process.upgrade() else {
                    break;
                };
                match framed {
                    Ok(FramedLine::Eof) => break,
                    Ok(FramedLine::Oversized(size)) => {
                        burst_count += 1;
                        let event = stream_event(
                            &process,
                            "diagnostic",
                            serde_json::Value::String(format!(
                                "Zeile überschreitet das Limit von {MAX_LINE_BYTES} Bytes (gelesen: {size}) und wurde verworfen."
                            )),
                        );
                        if stdout_events.send(event).is_err() {
                            process.stop();
                            break;
                        }
                    }
                    Ok(FramedLine::Line(line)) => {
                        burst_count += 1;
                        let event = match json_line(line) {
                            Ok(payload) => raw_event(&process, "json", payload),
                            Err(error) => stream_event(
                                &process,
                                "diagnostic",
                                serde_json::Value::String(format!(
                                    "Ungültige JSON-Stream-Antwort: {error}"
                                )),
                            ),
                        };
                        if stdout_events.send(event).is_err() {
                            process.stop();
                            break;
                        }
                    }
                    Err(error) => {
                        log::warn!("agent transport id={id} stdout failed: {error}");
                        process.stop();
                        break;
                    }
                }
                if over_burst_limit(burst_count, MAX_BURST_LINES) {
                    let sustained = burst_started.elapsed() >= BURST_WINDOW;
                    burst_started = std::time::Instant::now();
                    if sustained {
                        burst_count = 0;
                        continue;
                    }
                    let event = stream_event(
                        &process,
                        "backpressure",
                        serde_json::Value::String(format!(
                            "Ausgabepuffer voll ({burst_count} Zeilen ohne Verarbeitungspause); Nachschub wird gedrosselt."
                        )),
                    );
                    let _ = stdout_events.send(event);
                    burst_count = 0;
                    drop(process);
                    thread::sleep(BACKPRESSURE_COOLDOWN);
                }
            }
        })
        .map_err(|error| {
            transport.stop();
            error.to_string()
        })?;

    let stderr_process = Arc::downgrade(transport);
    let stderr_events = on_event.clone();
    thread::Builder::new()
        .name(format!("l8git-agent-{id}-stderr"))
        .spawn(move || {
            let _draining = draining;
            let mut reader = BufReader::new(stderr);
            loop {
                let framed = read_framed_line(&mut reader, false);
                let Some(process) = stderr_process.upgrade() else {
                    break;
                };
                match framed {
                    Ok(FramedLine::Eof) => break,
                    Ok(FramedLine::Oversized(size)) => {
                        let event = stream_event(
                            &process,
                            "diagnostic",
                            serde_json::Value::String(format!(
                                "Zeile überschreitet das Limit von {MAX_LINE_BYTES} Bytes (gelesen: {size}) und wurde verworfen."
                            )),
                        );
                        if stderr_events.send(event).is_err() {
                            process.stop();
                            break;
                        }
                    }
                    Ok(FramedLine::Line(line)) => {
                        let event = stream_event(
                            &process,
                            "diagnostic",
                            serde_json::Value::String(redact(&line)),
                        );
                        if stderr_events.send(event).is_err() {
                            process.stop();
                            break;
                        }
                    }
                    Err(error) => {
                        log::debug!("agent transport id={id} stderr failed: {error}");
                        process.stop();
                        break;
                    }
                }
            }
        })
        .map_err(|error| {
            transport.stop();
            error.to_string()
        })?;

    let (exited, exit_signal) = std::sync::mpsc::channel::<()>();
    #[cfg(unix)]
    {
        let pid = transport.child.lock().unwrap().id();
        thread::Builder::new()
            .name(format!("l8git-agent-{id}-exit"))
            .spawn(move || {
                wait_until_exited(pid);
                drop(exited);
            })
            .map_err(|error| {
                transport.stop();
                error.to_string()
            })?;
    }
    #[cfg(not(unix))]
    drop(exited);
    let exit_process = Arc::downgrade(transport);
    let exit_events = on_event;
    let mut exit_signaled = false;
    thread::Builder::new()
        .name(format!("l8git-agent-{id}-wait"))
        .spawn(move || loop {
            let Some(process) = exit_process.upgrade() else {
                break;
            };
            let status = process.child.lock().unwrap().try_wait();
            match status {
                Ok(Some(status)) => {
                    process.closed.store(true, Ordering::Release);
                    let mut delivered = process.sequence.load(Ordering::Relaxed);
                    let deadline = std::time::Instant::now() + Duration::from_secs(5);
                    loop {
                        let remaining = deadline.saturating_duration_since(std::time::Instant::now());
                        if remaining.is_zero() {
                            break;
                        }
                        match drained.recv_timeout(remaining.min(DRAIN_STALL_TIMEOUT)) {
                            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                                let current = process.sequence.load(Ordering::Relaxed);
                                if current == delivered {
                                    break;
                                }
                                delivered = current;
                            }
                            Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                        }
                    }
                    let _ = exit_events.send(stream_event(
                        &process,
                        "exit",
                        serde_json::Value::from(status.code().unwrap_or(-1)),
                    ));
                    break;
                }
                Ok(None) => {
                    if !process.closed.load(Ordering::Acquire)
                        && is_idle(
                            process.last_activity.load(Ordering::Relaxed),
                            now_secs(),
                            IDLE_TIMEOUT,
                        )
                    {
                        let session_id = process.session_id.clone();
                        process.stop();
                        #[cfg(feature = "headless")]
                        crate::server::dispatch::agents::force_release_session_owner(&session_id);
                        let _ = exit_events.send(stream_event(
                            &process,
                            "diagnostic",
                            serde_json::Value::String(
                                "Agent-Transport wegen Inaktivität beendet.".into(),
                            ),
                        ));
                    }
                    drop(process);
                    if exit_signaled {
                        thread::sleep(EXIT_POLL_INTERVAL);
                    } else {
                        exit_signaled = exit_signal.recv_timeout(IDLE_CHECK_INTERVAL)
                            == Err(std::sync::mpsc::RecvTimeoutError::Disconnected);
                    }
                }
                Err(error) => {
                    log::warn!("agent transport id={id} wait failed: {error}");
                    let _ = exit_events.send(stream_event(
                        &process,
                        "exit",
                        serde_json::Value::from(-1),
                    ));
                    break;
                }
            }
        })
        .map_err(|error| {
            transport.stop();
            error.to_string()
        })?;

    Ok(())
}

fn cursor_process(options: &AgentTransportOptions) -> Result<Command, String> {
    let executable = crate::cursor::cursor_executable()?;
    let trusted = options.is_trusted();
    let mut command = cli_command(executable);
    command.args([
        "--print",
        "--output-format",
        "stream-json",
        "--stream-partial-output",
    ]);
    if trusted {
        command.args(["--trust", "--approve-mcps"]);
    }
    match options.permission_mode.as_deref() {
        Some("plan") => command.arg("--plan"),
        Some("ask") => command.args(["--mode", "ask"]),
        Some("auto-review") => command.arg("--auto-review"),
        _ if trusted => command.arg("--force"),
        _ => command.args(["--mode", "ask"]),
    };
    if let Some(sandbox) = options.sandbox.as_deref() {
        let sandbox = safe_argument(sandbox, Label::CursorSandbox)?;
        if sandbox != "enabled" && sandbox != "disabled" {
            return Err(coded(ErrorCode::AgentValueInvalid, &[("field", Param::Label(Label::CursorSandbox))]));
        }
        command.args(["--sandbox", &sandbox]);
    }
    if let Some(model) = options.model.as_deref() {
        command.args(["--model", &safe_argument(model, Label::CursorModel)?]);
    }
    if options.resume.unwrap_or(false) {
        let resume_session_id = options
            .resume_session_id
            .as_deref()
            .ok_or_else(|| coded(ErrorCode::AgentValueInvalid, &[("field", Param::Label(Label::CursorSession))]))?;
        command.args([
            "--resume",
            &safe_argument(resume_session_id, Label::CursorSession)?,
        ]);
    }
    add_cursor_directories(&mut command, options)?;
    if let Some(worktree) = options.worktree.as_deref() {
        command.args(["--worktree", &safe_argument(worktree, Label::CursorWorktree)?]);
    }
    if let Some(cwd) = options.cwd.as_deref() {
        let cwd = PathBuf::from(cwd);
        if !cwd.is_dir() {
            return Err(coded!(AgentWorkdirMissing, agent = "Cursor"));
        }
        command.current_dir(cwd);
    }
    let prompt = options
        .prompt
        .as_deref()
        .ok_or_else(|| coded!(AgentPromptRequired, agent = "Cursor"))?;
    command.arg(safe_prompt(prompt)?);
    Ok(command)
}

fn provider_process(
    provider: &str,
    session_id: &str,
    options: &AgentTransportOptions,
) -> Result<(Command, &'static str), String> {
    match provider {
        "codex" => {
            let executable = resolve_cli_path("codex")
                .ok_or_else(|| coded!(AgentCliMissing, agent = "Codex"))?;
            let mut command = cli_command(executable);
            command.args(["app-server", "--listen", "stdio://"]);
            apply_instance_env(&mut command, &options.env)?;
            Ok((command, "Codex"))
        }
        "claude" => {
            let executable = resolve_cli_path("claude")
                .ok_or_else(|| coded!(AgentCliMissing, agent = "Claude Code"))?;
            let trusted = options.is_trusted();
            let mut command = cli_command(executable);
            command.args([
                "--output-format",
                "stream-json",
                "--verbose",
                "--input-format",
                "stream-json",
                "--permission-prompt-tool",
                "stdio",
                "--include-partial-messages",
                "--include-hook-events",
                "--replay-user-messages",
                "--forward-subagent-text",
                "--prompt-suggestions",
                "true",
            ]);
            if trusted {
                command.args(["--setting-sources", "user,project,local"]);
            } else {
                command.args(["--setting-sources", "user"]);
            }
            command.args([
                // In-Prozess-MCP-Server: die Tools laufen im Frontend, nicht als Kindprozess.
                "--mcp-config",
                r#"{"mcpServers":{"l8git":{"type":"sdk","name":"l8git"}}}"#,
            ]);
            if options.resume.unwrap_or(false) {
                let resume_session_id = match options.resume_session_id.as_deref() {
                    Some(value) => safe_argument(value, Label::ClaudeResumeSession)?,
                    None => session_id.to_string(),
                };
                command.args(["--resume", &resume_session_id]);
                if options.fork_session.unwrap_or(false) {
                    command.arg("--fork-session");
                    command.args(["--session-id", session_id]);
                }
            } else {
                command.args(["--session-id", session_id]);
            }
            if options.persist_session == Some(false) {
                command.arg("--no-session-persistence");
            }
            if let Some(model) = options.model.as_deref() {
                command.args(["--model", &safe_argument(model, Label::ClaudeModel)?]);
            }
            if let Some(effort) = options.effort.as_deref() {
                command.args(["--effort", &safe_argument(effort, Label::ClaudeEffort)?]);
            }
            if let Some(mode) = options.permission_mode.as_deref() {
                let mode = safe_argument(mode, Label::ClaudePermissionMode)?;
                let mode = if !trusted && mode == "bypassPermissions" {
                    "default".to_string()
                } else {
                    mode
                };
                if trusted && mode == "bypassPermissions" {
                    command.arg("--allow-dangerously-skip-permissions");
                }
                command.args(["--permission-mode", &mode]);
            }
            if let Some(cwd) = options.cwd.as_deref() {
                let cwd = PathBuf::from(cwd);
                if !cwd.is_dir() {
                    return Err(coded!(AgentWorkdirMissing, agent = "Claude Code"));
                }
                command.current_dir(cwd);
            }
            if let Some(config_dir) = options.config_dir.as_deref() {
                let config_dir =
                    safe_path_argument(config_dir, Label::ClaudeConfigDir)?;
                command.env("CLAUDE_CONFIG_DIR", config_dir);
            }
            command.env("CLAUDE_CODE_ENTRYPOINT", "l8git");
            command.env("CLAUDE_AGENT_SDK_CLIENT_APP", "l8git/0.4.0");
            apply_instance_env(&mut command, &options.env)?;
            Ok((command, "Claude Code"))
        }
        "cursor" => {
            let mut command = cursor_process(options)?;
            apply_instance_env(&mut command, &options.env)?;
            Ok((command, "Cursor CLI"))
        }
        "opencode" => {
            let executable = resolve_cli_path("opencode")
                .ok_or_else(|| coded!(AgentCliMissing, agent = "OpenCode"))?;
            let mut command = cli_command(executable);
            // ACP multiplexes every session of a repository over one process,
            // so model, mode and session lifecycle are negotiated in-band.
            command.arg("acp");
            if let Some(cwd) = options.cwd.as_deref() {
                let cwd = PathBuf::from(cwd);
                if !cwd.is_dir() {
                    return Err(coded!(AgentWorkdirMissing, agent = "OpenCode"));
                }
                command.current_dir(cwd);
            }
            apply_instance_env(&mut command, &options.env)?;
            Ok((command, "OpenCode"))
        }
        _ => Err(coded!(AgentUnknownProvider, provider = provider)),
    }
}

#[tauri::command]
pub async fn agent_transport_open(
    state: tauri::State<'_, AgentTransportState>,
    provider: String,
    session_id: String,
    options: Option<AgentTransportOptions>,
    on_event: Channel<AgentStreamEvent>,
) -> Result<AgentTransportHandle, String> {
    agent_transport_open_inner(&state, provider, session_id, options, on_event).await
}

pub(crate) async fn agent_transport_open_inner(
    state: &AgentTransportState,
    provider: String,
    session_id: String,
    options: Option<AgentTransportOptions>,
    on_event: Channel<AgentStreamEvent>,
) -> Result<AgentTransportHandle, String> {
    let provider = provider.trim().to_ascii_lowercase();
    let session_id = session_id.trim().to_string();
    validate_session_id(&session_id)?;
    let options = options.unwrap_or_default();
    state.prune_closed();
    if is_over_capacity(
        state.sessions.read().unwrap().len(),
        MAX_CONCURRENT_TRANSPORTS,
    ) {
        return Err(format!(
            "Zu viele gleichzeitige Agent-Transports (Limit: {MAX_CONCURRENT_TRANSPORTS})."
        ));
    }
    let id = state.next_id.fetch_add(1, Ordering::Relaxed);

    let (transport, label) = tauri::async_runtime::spawn_blocking(move || {
        let (mut command, label) = provider_process(&provider, &session_id, &options)?;
        #[cfg(unix)]
        {
            use std::os::unix::process::CommandExt;
            command.process_group(0);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|error| coded!(AgentStartFailed, agent = label, error = error))?;

        let Some(stdin) = child.stdin.take() else {
            let _ = child.kill();
            return Err(coded!(AgentPipeUnavailable, agent = label, pipe = "stdin"));
        };
        let Some(stdout) = child.stdout.take() else {
            let _ = child.kill();
            return Err(coded!(AgentPipeUnavailable, agent = label, pipe = "stdout"));
        };
        let Some(stderr) = child.stderr.take() else {
            let _ = child.kill();
            return Err(coded!(AgentPipeUnavailable, agent = label, pipe = "stderr"));
        };

        #[cfg(windows)]
        let job = process_job(&child);
        let transport = Arc::new(AgentTransport {
            session_id,
            child: Mutex::new(child),
            #[cfg(windows)]
            job: Mutex::new(job),
            stdin: OrderedWriter::new(stdin),
            closed: AtomicBool::new(false),
            sequence: AtomicU64::new(1),
            last_activity: AtomicU64::new(now_secs()),
        });

        spawn_pumps(id, &transport, stdout, stderr, on_event, provider == "codex")?;

        Ok::<_, String>((transport, label))
    })
    .await
    .map_err(|error| error.to_string())??;

    state.sessions.write().unwrap().insert(id, transport);
    let session_id = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .map(|session| session.session_id.clone())
        .ok_or_else(|| coded!(AgentTransportRegisterFailed))?;
    log::info!("agent transport opened id={id} session={session_id} provider={label}");
    Ok(AgentTransportHandle { id, session_id })
}

#[tauri::command]
pub fn agent_transport_send(
    state: tauri::State<AgentTransportState>,
    id: u32,
    session_id: String,
    message: serde_json::Value,
) -> Result<(), String> {
    agent_transport_send_inner(&state, id, session_id, message)
}

pub(crate) fn agent_transport_send_inner(
    state: &AgentTransportState,
    id: u32,
    session_id: String,
    message: serde_json::Value,
) -> Result<(), String> {
    let transport = state
        .sessions
        .read()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or_else(|| coded!(AgentTransportGone))?;
    if transport.session_id != session_id {
        return Err(coded!(AgentSessionMismatch));
    }
    if transport.closed.load(Ordering::Acquire) {
        return Err(coded!(AgentTransportEnded));
    }
    transport.last_activity.store(now_secs(), Ordering::Relaxed);
    let message = encode_json_line(&message)?;
    transport
        .stdin
        .push(message)
        .map_err(|error| coded!(AgentSendFailed, error = error))
}

#[tauri::command]
pub fn agent_session_claim(session_id: String) -> serde_json::Value {
    let _ = session_id;
    serde_json::json!({ "owner": 0, "readOnly": false })
}

#[tauri::command]
pub async fn agent_transport_close(
    state: tauri::State<'_, AgentTransportState>,
    id: u32,
    session_id: String,
) -> Result<(), String> {
    let Some(transport) = take_transport(&state, id, session_id)? else {
        return Ok(());
    };
    tokio::task::spawn_blocking(move || stop_transport(id, &transport))
        .await
        .map_err(|error| error.to_string())
}

pub(crate) fn agent_transport_close_inner(
    state: &AgentTransportState,
    id: u32,
    session_id: String,
) -> Result<(), String> {
    if let Some(transport) = take_transport(state, id, session_id)? {
        stop_transport(id, &transport);
    }
    Ok(())
}

fn take_transport(
    state: &AgentTransportState,
    id: u32,
    session_id: String,
) -> Result<Option<Arc<AgentTransport>>, String> {
    let mut sessions = state.sessions.write().unwrap();
    if let Some(transport) = sessions.get(&id) {
        if transport.session_id != session_id {
            return Err(coded!(AgentSessionMismatch));
        }
    }
    Ok(sessions.remove(&id))
}

fn stop_transport(id: u32, transport: &AgentTransport) {
    transport.stop();
    log::info!(
        "agent transport closed id={id} session={}",
        transport.session_id
    );
}

#[tauri::command]
pub async fn agent_transport_close_all(
    state: tauri::State<'_, AgentTransportState>,
) -> Result<usize, String> {
    let sessions = drain_transports(&state);
    let count = sessions.len();
    tokio::task::spawn_blocking(move || sessions.iter().for_each(|session| session.stop()))
        .await
        .map_err(|error| error.to_string())?;
    Ok(count)
}

pub(crate) fn agent_transport_close_all_inner(
    state: &AgentTransportState,
) -> Result<usize, String> {
    let sessions = drain_transports(state);
    sessions.iter().for_each(|session| session.stop());
    Ok(sessions.len())
}

fn drain_transports(state: &AgentTransportState) -> Vec<Arc<AgentTransport>> {
    let mut guard = state.sessions.write().unwrap();
    guard.drain().map(|(_, session)| session).collect()
}

const OPENCODE_ALLOWED_COMMANDS: [&str; 4] = ["mcp", "agent", "models", "stats"];

/// Read-only OpenCode subcommands that ACP does not expose. The allowlist keeps
/// this away from `run`/`serve`/`upgrade`.
#[tauri::command]
pub async fn opencode_cli(args: Vec<String>, cwd: Option<String>) -> Result<String, String> {
    let Some(first) = args.first().cloned() else {
        return Err(coded!(AgentCommandMissing, agent = "OpenCode"));
    };
    if !OPENCODE_ALLOWED_COMMANDS.contains(&first.as_str()) {
        return Err(coded!(AgentCommandNotAllowed, agent = "OpenCode", command = first));
    }
    if args
        .iter()
        .any(|argument| argument.len() > 256 || argument.chars().any(char::is_control))
    {
        return Err(coded!(AgentArgumentInvalid, agent = "OpenCode"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let executable = resolve_cli_path("opencode")
            .ok_or_else(|| coded!(AgentCliMissing, agent = "OpenCode"))?;
        let mut command = cli_command(executable);
        command.args(&args).stdin(Stdio::null());
        if let Some(cwd) = cwd.as_deref() {
            if !Path::new(cwd).is_dir() {
                return Err(coded!(AgentWorkdirMissing, agent = "OpenCode"));
            }
            command.current_dir(cwd);
        }
        let output = command
            .output()
            .map_err(|error| coded!(AgentCliFailed, agent = "OpenCode", error = error))?;
        if !output.status.success() {
            let message = String::from_utf8_lossy(&output.stderr).trim().to_string();
            return Err(if message.is_empty() {
                coded!(AgentCliFailed, agent = "OpenCode", error = first)
            } else {
                message
            });
        }
        Ok(String::from_utf8_lossy(&output.stdout).trim().to_string())
    })
    .await
    .map_err(|error| error.to_string())?
}

/// ACP has no delete verb, so removing a chat for good goes through the CLI.
#[tauri::command]
pub async fn opencode_delete_session(path: String, session_id: String) -> Result<(), String> {
    validate_session_id(&session_id)?;
    let cwd = PathBuf::from(&path);
    if !cwd.is_dir() {
        return Err(coded!(AgentWorkdirMissing, agent = "OpenCode"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let executable = resolve_cli_path("opencode")
            .ok_or_else(|| coded!(AgentCliMissing, agent = "OpenCode"))?;
        let output = cli_command(executable)
            .args(["session", "delete", &session_id])
            .current_dir(cwd)
            .output()
            .map_err(|error| coded!(AgentSessionDeleteFailed, agent = "OpenCode", error = error))?;
        if output.status.success() {
            return Ok(());
        }
        Err(coded!(
            AgentSessionDeleteFailed,
            agent = "OpenCode",
            error = String::from_utf8_lossy(&output.stderr).trim()
        ))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::{
        add_cursor_directories, cli_command, cursor_process, encode_json_line, is_idle, json_line,
        is_over_capacity, now_secs, over_burst_limit, provider_process, read_framed_line, redact,
        safe_path_argument, safe_prompt, validate_session_id, AgentStreamEvent, AgentTransport,
        AgentTransportOptions, AgentTransportState, FramedLine, OrderedWriter, IDLE_TIMEOUT, MAX_BURST_LINES,
        MAX_CONCURRENT_TRANSPORTS, MAX_LINE_BYTES, MIN_ELIDED_BASE64,
    };
    use std::collections::HashMap;
    use std::time::Duration;

    #[test]
    fn json_lines_with_lone_surrogates_stay_diagnostics() {
        assert!(json_line(r#"{"text":"\ud83d"}"#.into()).is_err());
        let paired = r#"{"text":"\ud83d\ude00"}"#;
        assert_eq!(json_line(paired.into()).unwrap().get(), paired);
        let escaped = r#"{"path":"C:\\udata"}"#;
        assert_eq!(json_line(escaped.into()).unwrap().get(), escaped);
        assert!(json_line("{\"a\":".into()).is_err());
    }

    #[test]
    fn directory_arguments_preserve_exact_path_bytes_and_reject_nul() {
        for path in ["repo ", "repo\n", " repo", " ", "C:\\repos\\repo "] {
            assert_eq!(safe_path_argument(path, crate::error::Label::Path).unwrap(), path);
        }
        assert!(safe_path_argument("", crate::error::Label::Path).is_err());
        assert!(safe_path_argument("repo\0neighbor", crate::error::Label::Path).is_err());
    }

    #[test]
    fn cursor_extra_directories_follow_the_selected_launch_directory() {
        let root = std::env::temp_dir().join(format!(
            "l8git-cursor-directories-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        std::fs::create_dir_all(root.join("launch/child ")).unwrap();
        std::fs::create_dir_all(root.join("launch/child")).unwrap();
        let mut command = cli_command("unused-test-executable");
        let options = AgentTransportOptions {
            cwd: Some(root.join("launch").to_str().unwrap().to_owned()),
            add_dirs: Some(vec!["child ".into()]),
            ..Default::default()
        };
        add_cursor_directories(&mut command, &options).unwrap();
        assert_eq!(
            command.get_args().collect::<Vec<_>>(),
            vec![
                std::ffi::OsStr::new("--add-dir"),
                std::ffi::OsStr::new("child "),
            ]
        );
        std::fs::remove_dir(root.join("launch/child ")).unwrap();
        let mut rejected = cli_command("unused-test-executable");
        assert!(add_cursor_directories(&mut rejected, &options).is_err());
        assert_eq!(rejected.get_args().count(), 0);
        std::fs::remove_dir_all(root).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn cursor_extra_directories_keep_newlines_in_directory_names() {
        let root = std::env::temp_dir().join(format!(
            "l8git-cursor-exact-newline-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        ));
        std::fs::create_dir_all(root.join("child\n")).unwrap();
        let raw = root.join("child\n").to_str().unwrap().to_owned();
        let options = AgentTransportOptions {
            add_dirs: Some(vec![raw.clone()]),
            ..Default::default()
        };
        let mut command = cli_command("unused-test-executable");
        add_cursor_directories(&mut command, &options).unwrap();
        assert_eq!(
            command.get_args().last().unwrap(),
            std::ffi::OsStr::new(&raw)
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn claude_config_dir_is_forwarded_as_environment_variable() {
        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            config_dir: Some("/tmp/l8git-claude-account-a".to_string()),
            ..Default::default()
        };
        if let Ok((command, _)) = provider_process("claude", "s1", &options) {
            let value = command
                .get_envs()
                .find(|(key, _)| *key == "CLAUDE_CONFIG_DIR")
                .and_then(|(_, value)| value);
            assert_eq!(value, Some(std::ffi::OsStr::new("/tmp/l8git-claude-account-a")));
        }
    }

    #[test]
    fn trusted_repo_alone_does_not_enable_permission_bypass() {
        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            agents_trusted: Some(true),
            ..Default::default()
        };
        if let Ok((command, _)) = provider_process("claude", "s1", &options) {
            assert!(!command
                .get_args()
                .any(|argument| argument == "--allow-dangerously-skip-permissions"));
        }
    }

    #[test]
    fn bypass_permissions_requires_trust_and_explicit_mode() {
        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            agents_trusted: Some(true),
            permission_mode: Some("bypassPermissions".to_string()),
            ..Default::default()
        };
        if let Ok((command, _)) = provider_process("claude", "s1", &options) {
            assert!(command
                .get_args()
                .any(|argument| argument == "--allow-dangerously-skip-permissions"));
        }

        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            agents_trusted: Some(false),
            permission_mode: Some("bypassPermissions".to_string()),
            ..Default::default()
        };
        if let Ok((command, _)) = provider_process("claude", "s1", &options) {
            assert!(!command
                .get_args()
                .any(|argument| argument == "--allow-dangerously-skip-permissions"));
        }
    }

    #[test]
    fn instance_env_plain_values_are_forwarded_verbatim() {
        let mut env = HashMap::new();
        env.insert(
            "ANTHROPIC_BASE_URL".to_string(),
            "https://router.example".to_string(),
        );
        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            env: Some(env),
            ..Default::default()
        };
        if let Ok((command, _)) = provider_process("claude", "s1", &options) {
            let value = command
                .get_envs()
                .find(|(key, _)| *key == "ANTHROPIC_BASE_URL")
                .and_then(|(_, value)| value);
            assert_eq!(value, Some(std::ffi::OsStr::new("https://router.example")));
        }
    }

    #[test]
    fn instance_env_rejects_unresolved_secret_reference() {
        let mut env = HashMap::new();
        env.insert(
            "ANTHROPIC_API_KEY".to_string(),
            "secret:l8git-test-missing-secret-reference".to_string(),
        );
        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            env: Some(env),
            ..Default::default()
        };
        assert!(provider_process("claude", "s1", &options).is_err());
    }

    #[test]
    fn redact_masks_secret_markers_bearer_tokens_and_emails() {
        let text = "token=secret:api-key bearer sk-ABCDEFGHIJKLMNOP123456 contact pokegoleon11@gmail.com";
        let redacted = redact(text);
        assert!(!redacted.contains("secret:api-key"));
        assert!(!redacted.contains("sk-ABCDEFGHIJKLMNOP123456"));
        assert!(!redacted.contains("pokegoleon11@gmail.com"));
        assert!(redacted.contains("secret:***"));
    }

    #[test]
    fn redact_leaves_ordinary_diagnostic_text_untouched() {
        let text = "Warnung: Datei nicht gefunden";
        assert_eq!(redact(text), text);
    }

    #[test]
    fn provider_process_rejects_unknown_drivers() {
        let options = AgentTransportOptions::default();
        assert!(provider_process("not-a-real-driver", "s1", &options).is_err());
    }

    #[test]
    fn provider_process_dispatches_known_drivers_to_distinct_strategies() {
        let options = AgentTransportOptions::default();
        if let Ok((codex_command, codex_label)) = provider_process("codex", "s1", &options) {
            assert_eq!(codex_label, "Codex");
            assert!(codex_command
                .get_args()
                .any(|argument| argument == "app-server"));
        }

        let options = AgentTransportOptions {
            cwd: Some(std::env::temp_dir().to_string_lossy().into_owned()),
            ..Default::default()
        };
        if let Ok((claude_command, claude_label)) = provider_process("claude", "s1", &options) {
            assert_eq!(claude_label, "Claude Code");
            assert!(claude_command
                .get_args()
                .any(|argument| argument == "stream-json"));
        }
    }

    #[test]
    fn framed_lines_split_on_newline_across_reads() {
        let mut reader = std::io::Cursor::new(b"{\"a\":1}\n{\"b\":2}".to_vec());
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Line(line) => assert_eq!(line, r#"{"a":1}"#),
            _ => panic!("expected a full line"),
        }
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Line(line) => assert_eq!(line, r#"{"b":2}"#),
            _ => panic!("expected the trailing frame without a newline"),
        }
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Eof => {}
            _ => panic!("expected EOF"),
        }
    }

    #[test]
    fn framed_lines_trim_crlf() {
        let mut reader = std::io::Cursor::new(b"line-one\r\nline-two\r\n".to_vec());
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Line(line) => assert_eq!(line, "line-one"),
            _ => panic!("expected a line"),
        }
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Line(line) => assert_eq!(line, "line-two"),
            _ => panic!("expected a line"),
        }
    }

    #[test]
    fn framed_lines_drop_large_base64_results() {
        let image = "QUJD".repeat(MIN_ELIDED_BASE64);
        let text = "word ".repeat(MIN_ELIDED_BASE64 / 2);
        let line = format!(
            "{{\"id\":1,\"result\":{{\"items\":[{{\"type\":\"imageGeneration\",\"result\":\"{image}\",\"savedPath\":\"/a.png\"}},{{\"result\":\"QUJD\"}},{{\"result\":\"{text}\"}},{{\"result\":\"\"}}]}}}}\n"
        );
        let expected = format!(
            "{{\"id\":1,\"result\":{{\"items\":[{{\"type\":\"imageGeneration\",\"result\":\"\",\"savedPath\":\"/a.png\"}},{{\"result\":\"QUJD\"}},{{\"result\":\"{text}\"}},{{\"result\":\"\"}}]}}}}"
        );
        for capacity in [3, 7, 8192] {
            let mut reader = std::io::BufReader::with_capacity(capacity, line.as_bytes());
            match read_framed_line(&mut reader, true).unwrap() {
                FramedLine::Line(framed) => {
                    assert_eq!(framed, expected);
                    serde_json::from_str::<serde_json::Value>(&framed).unwrap();
                }
                _ => panic!("expected a line"),
            }
        }
        let escaped = format!("{{\"result\":\"{}\\\"x\\\"\",\"k\":1}}\n", "A".repeat(MIN_ELIDED_BASE64));
        for capacity in [2, 8192] {
            let mut reader = std::io::BufReader::with_capacity(capacity, escaped.as_bytes());
            match read_framed_line(&mut reader, true).unwrap() {
                FramedLine::Line(framed) => assert_eq!(framed, "{\"result\":\"\",\"k\":1}"),
                _ => panic!("expected a line"),
            }
        }
        let huge = format!(
            "{{\"result\":\"{}\"}}\nnext\n",
            "A".repeat(MAX_LINE_BYTES + 10)
        );
        let mut reader = std::io::Cursor::new(huge.into_bytes());
        match read_framed_line(&mut reader, true).unwrap() {
            FramedLine::Line(framed) => assert_eq!(framed, "{\"result\":\"\"}"),
            _ => panic!("an elided image must not count against the line limit"),
        }
        match read_framed_line(&mut reader, true).unwrap() {
            FramedLine::Line(framed) => assert_eq!(framed, "next"),
            _ => panic!("expected the next line"),
        }
    }

    #[test]
    fn framed_lines_flag_oversized_frames_without_aborting() {
        let mut oversized = vec![b'x'; MAX_LINE_BYTES + 10];
        oversized.push(b'\n');
        oversized.extend_from_slice(b"next\n");
        let mut reader = std::io::Cursor::new(oversized);
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Oversized(size) => assert!(size >= MAX_LINE_BYTES),
            _ => panic!("expected an oversized diagnostic"),
        }
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Line(line) => assert_eq!(line, "next"),
            _ => panic!("the stream must keep working after an oversized frame"),
        }
    }

    #[test]
    fn framed_lines_replace_invalid_utf8_instead_of_failing() {
        let mut bytes = vec![0xff, 0xfe, b'!'];
        bytes.push(b'\n');
        let mut reader = std::io::Cursor::new(bytes);
        match read_framed_line(&mut reader, false).unwrap() {
            FramedLine::Line(line) => assert!(line.ends_with('!')),
            _ => panic!("expected a lossily-decoded line"),
        }
    }

    #[test]
    fn validates_isolated_session_ids() {
        assert!(validate_session_id("codex-thread:7e96d8f8").is_ok());
        assert!(validate_session_id("").is_err());
        assert!(validate_session_id("thread\nother").is_err());
        assert!(validate_session_id("thread other").is_err());
        assert!(validate_session_id(&"x".repeat(257)).is_err());
    }

    #[test]
    fn encodes_exactly_one_jsonl_record() {
        let value = serde_json::json!({ "method": "turn/start", "params": { "text": "a\nb" } });
        let encoded = encode_json_line(&value).unwrap();
        assert_eq!(encoded.last(), Some(&b'\n'));
        assert_eq!(encoded[..encoded.len() - 1].iter().filter(|byte| **byte == b'\n').count(), 0);
        let decoded: serde_json::Value = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(decoded, value);
    }

    #[test]
    fn accepts_multiline_prompts_but_not_empty_ones() {
        assert_eq!(safe_prompt(" fix\nthe bug ").unwrap(), "fix\nthe bug");
        assert!(safe_prompt("   ").is_err());
        assert!(safe_prompt("a\0b").is_err());
    }

    #[test]
    fn cursor_command_forces_access_and_ends_with_the_prompt() {
        let options = AgentTransportOptions {
            prompt: Some("hallo".into()),
            model: Some("composer-2.5".into()),
            resume: Some(true),
            resume_session_id: Some("abc-123".into()),
            agents_trusted: Some(true),
            ..Default::default()
        };
        // Skipped on machines without the Cursor CLI installed.
        let Ok(command) = cursor_process(&options) else {
            return;
        };
        let args: Vec<String> = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"--force".to_string()));
        assert!(args.windows(2).any(|pair| pair == ["--model", "composer-2.5"]));
        assert!(args.windows(2).any(|pair| pair == ["--resume", "abc-123"]));
        assert_eq!(args.last().map(String::as_str), Some("hallo"));
    }

    #[test]
    fn cursor_untrusted_omits_trust_flags_and_forces_ask() {
        let options = AgentTransportOptions {
            prompt: Some("hallo".into()),
            ..Default::default()
        };
        let Ok(command) = cursor_process(&options) else {
            return;
        };
        let args: Vec<String> = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert!(!args.contains(&"--trust".to_string()));
        assert!(!args.contains(&"--approve-mcps".to_string()));
        assert!(!args.contains(&"--force".to_string()));
        assert!(args.windows(2).any(|pair| pair == ["--mode", "ask"]));
    }

    #[test]
    fn cursor_trusted_keeps_trust_flags_and_force() {
        let options = AgentTransportOptions {
            prompt: Some("hallo".into()),
            agents_trusted: Some(true),
            ..Default::default()
        };
        let Ok(command) = cursor_process(&options) else {
            return;
        };
        let args: Vec<String> = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"--trust".to_string()));
        assert!(args.contains(&"--approve-mcps".to_string()));
        assert!(args.contains(&"--force".to_string()));
    }

    #[test]
    fn cursor_plan_mode_replaces_force() {
        let options = AgentTransportOptions {
            prompt: Some("plane das".into()),
            permission_mode: Some("plan".into()),
            ..Default::default()
        };
        let Ok(command) = cursor_process(&options) else {
            return;
        };
        let args: Vec<String> = command
            .get_args()
            .map(|argument| argument.to_string_lossy().into_owned())
            .collect();
        assert!(args.contains(&"--plan".to_string()));
        assert!(!args.contains(&"--force".to_string()));
    }

    #[test]
    fn prunes_transports_that_have_already_exited() {
        use std::process::Stdio;
        use std::sync::atomic::{AtomicBool, AtomicU64};
        use std::sync::{Arc, Mutex};

        let mut command = if cfg!(windows) {
            let mut command = cli_command("cmd");
            command.args(["/C", "exit", "0"]);
            command
        } else {
            let mut command = cli_command("sh");
            command.args(["-c", "exit 0"]);
            command
        };
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("a shell is available for the transport lifecycle test");
        let stdin = child.stdin.take().expect("the test child has stdin");
        child.wait().expect("the test child exits cleanly");

        let state = AgentTransportState::default();
        let transport = Arc::new(AgentTransport {
            session_id: "closed".into(),
            child: Mutex::new(child),
            #[cfg(windows)]
            job: Mutex::new(None),
            stdin: OrderedWriter::new(stdin),
            closed: AtomicBool::new(true),
            sequence: AtomicU64::new(1),
            last_activity: AtomicU64::new(now_secs()),
        });
        state.sessions.write().unwrap().insert(7, transport);

        state.prune_closed();

        assert!(state.sessions.read().unwrap().is_empty());
    }

    #[cfg(unix)]
    #[test]
    fn stop_escalates_to_kill_when_the_child_ignores_sigterm() {
        use std::os::unix::process::CommandExt;
        use std::process::Stdio;
        use std::sync::atomic::{AtomicBool, AtomicU64};
        use std::sync::{Arc, Mutex};

        let mut command = cli_command("sh");
        command
            .args(["-c", "trap '' TERM; sleep 30"])
            .process_group(0);
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .expect("a shell is available for the graceful-stop test");
        let stdin = child.stdin.take().expect("the test child has stdin");

        let transport = Arc::new(AgentTransport {
            session_id: "uncooperative".into(),
            child: Mutex::new(child),
            stdin: OrderedWriter::new(stdin),
            closed: AtomicBool::new(false),
            sequence: AtomicU64::new(1),
            last_activity: AtomicU64::new(now_secs()),
        });

        let started = std::time::Instant::now();
        transport.stop();
        assert!(started.elapsed() < Duration::from_secs(5));

        let mut child = transport.child.lock().unwrap();
        let status = child
            .try_wait()
            .expect("waitpid succeeds after stop() reaps the child");
        assert!(status.is_some(), "stop() must not leave the child running");
    }

    #[cfg(unix)]
    #[test]
    fn the_pumps_release_a_transport_whose_open_call_was_canceled() {
        use super::{now_secs, spawn_pumps, AgentTransport, OrderedWriter};
        use crate::cmd::cli_command;
        use std::process::Stdio;
        use std::sync::atomic::{AtomicBool, AtomicU64};
        use std::sync::{Arc, Mutex};
        use std::time::{Duration, Instant};

        let mut child = cli_command("cat")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("cat is available");
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let transport = Arc::new(AgentTransport {
            session_id: "canceled".into(),
            child: Mutex::new(child),
            stdin: OrderedWriter::new(stdin),
            closed: AtomicBool::new(false),
            sequence: AtomicU64::new(1),
            last_activity: AtomicU64::new(now_secs()),
        });
        let weak = Arc::downgrade(&transport);
        spawn_pumps(
            1,
            &transport,
            stdout,
            stderr,
            tauri::ipc::Channel::new(|_| Ok(())),
            false,
        )
        .unwrap();

        drop(transport);
        let deadline = Instant::now() + Duration::from_secs(5);
        while weak.upgrade().is_some() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(
            weak.upgrade().is_none(),
            "the pump threads must not keep the agent child alive"
        );
    }

    #[test]
    fn stream_envelope_keeps_session_and_sequence() {
        let event = AgentStreamEvent {
            session_id: "codex-thread:a".into(),
            sequence: 42,
            stream: "json",
            payload: serde_json::value::to_raw_value(&serde_json::json!({ "id": 7, "result": {} })).unwrap(),
        };
        let json = serde_json::to_value(event).unwrap();
        assert_eq!(json["sessionId"], "codex-thread:a");
        assert_eq!(json["sequence"], 42);
        assert_eq!(json["stream"], "json");
        assert_eq!(json["payload"]["id"], 7);
    }

    #[test]
    fn run_10_idle_capacity_and_burst_limits_are_enforced() {
        assert!(!is_over_capacity(MAX_CONCURRENT_TRANSPORTS - 1, MAX_CONCURRENT_TRANSPORTS));
        assert!(is_over_capacity(MAX_CONCURRENT_TRANSPORTS, MAX_CONCURRENT_TRANSPORTS));

        let idle_since = 1_000u64;
        assert!(!is_idle(idle_since, idle_since + 1, IDLE_TIMEOUT));
        assert!(is_idle(idle_since, idle_since + IDLE_TIMEOUT.as_secs(), IDLE_TIMEOUT));

        assert!(!over_burst_limit(MAX_BURST_LINES - 1, MAX_BURST_LINES));
        assert!(over_burst_limit(MAX_BURST_LINES, MAX_BURST_LINES));
    }

    #[cfg(unix)]
    #[test]
    fn an_exit_follows_all_output_and_does_not_wait_for_a_grandchild_holding_the_pipes() {
        let events = events_of("sleep 20 & exit 3");
        assert_eq!(events.last().unwrap()["stream"], "exit");
        assert_eq!(events.last().unwrap()["payload"], 3);

        for _ in 0..5 {
            let events = events_of("i=0; while [ $i -lt 1500 ]; do echo $i; i=$((i+1)); done");
            assert_eq!(events.len(), 1501);
            assert_eq!(events[1499]["payload"], 1499);
            assert_eq!(events[1500]["stream"], "exit");
        }
    }

    #[cfg(unix)]
    fn events_of(script: &str) -> Vec<serde_json::Value> {
        use super::spawn_pumps;
        use std::process::Stdio;
        use std::sync::atomic::{AtomicBool, AtomicU64};
        use std::sync::{mpsc, Arc, Mutex};

        let mut child = cli_command("sh")
            .args(["-c", script])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = child.stdout.take().unwrap();
        let stderr = child.stderr.take().unwrap();
        let transport = Arc::new(AgentTransport {
            session_id: "exit".into(),
            child: Mutex::new(child),
            stdin: OrderedWriter::new(stdin),
            closed: AtomicBool::new(false),
            sequence: AtomicU64::new(1),
            last_activity: AtomicU64::new(now_secs()),
        });
        let (events, received) = mpsc::channel();
        let events = Mutex::new(events);
        let channel = tauri::ipc::Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(body) = body {
                let _ = events.lock().unwrap().send(body);
            }
            Ok(())
        });
        spawn_pumps(1, &transport, stdout, stderr, channel, false).unwrap();
        let mut collected = Vec::new();
        loop {
            let event = received.recv_timeout(Duration::from_secs(10)).unwrap();
            let event: serde_json::Value = serde_json::from_str(&event).unwrap();
            let exited = event["stream"] == "exit";
            collected.push(event);
            if exited {
                return collected;
            }
        }
    }
}
