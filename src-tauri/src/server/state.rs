use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, RwLock};

use serde::Serialize;
use axum::body::Bytes;
use serde_json::value::RawValue;
use serde_json::{json, Value};
use tokio::sync::{broadcast, mpsc, Notify};

use crate::agent_transport::AgentTransportState;
use crate::pty::PtyState;
use crate::server::crypto::PSK_LEN;
use crate::server::resources::ConnResources;

pub const EVENT_CAPACITY: usize = 1024;
pub const OUTBOX_CAPACITY: usize = 2048;
pub const MAX_SESSIONS: usize = 64;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HostInfo {
    pub name: String,
    pub version: String,
    pub platform: String,
}

impl HostInfo {
    pub fn detect() -> Self {
        Self {
            name: hostname(),
            version: env!("CARGO_PKG_VERSION").to_string(),
            platform: std::env::consts::OS.to_string(),
        }
    }
}

pub fn hostname() -> String {
    #[cfg(unix)]
    {
        let mut buf = [0u8; 256];
        let rc = unsafe { libc::gethostname(buf.as_mut_ptr() as *mut libc::c_char, buf.len()) };
        if rc == 0 {
            let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
            if let Ok(name) = std::str::from_utf8(&buf[..end]) {
                if !name.is_empty() {
                    return name.to_string();
                }
            }
        }
    }
    #[cfg(windows)]
    {
        if let Ok(name) = std::env::var("COMPUTERNAME") {
            if !name.is_empty() {
                return name;
            }
        }
    }
    "l8git-host".to_string()
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Outgoing<'a> {
    Res {
        id: i64,
        ok: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        data: Option<&'a RawValue>,
        #[serde(skip_serializing_if = "Option::is_none")]
        error: Option<&'a str>,
    },
    Event {
        name: &'a str,
        payload: &'a Value,
    },
    Pong {
        t: &'a Value,
    },
}

impl Outgoing<'_> {
    pub fn encode(&self) -> Bytes {
        let data = match self {
            Self::Res { data: Some(data), .. } => data.get().len(),
            _ => 0,
        };
        let mut frame = Vec::with_capacity(data + 128);
        serde_json::to_writer(&mut frame, self).expect("frames only hold JSON values");
        frame.into()
    }
}

pub struct ServerState {
    pub agents: AgentTransportState,
    pub pty: PtyState,
    pub host: HostInfo,
    pub host_id: String,
    pub psk: [u8; PSK_LEN],
    pub roots: RwLock<Vec<PathBuf>>,
    #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
    pub(crate) workspace_fetch_authority: Arc<crate::git::WorkspaceFetchAuthority>,
    pub events: broadcast::Sender<Bytes>,
    watched: Mutex<HashMap<String, HashSet<u64>>>,
    next_connection: AtomicU64,
    sessions: AtomicUsize,
}

pub struct SessionSlot(Arc<ServerState>);

impl Drop for SessionSlot {
    fn drop(&mut self) {
        self.0.sessions.fetch_sub(1, Ordering::AcqRel);
    }
}

impl ServerState {
    pub fn new(
        host_id: String,
        psk: [u8; PSK_LEN],
        roots: Vec<PathBuf>,
    ) -> Arc<Self> {
        let (events, _) = broadcast::channel(EVENT_CAPACITY);
        Arc::new(Self {
            agents: AgentTransportState::default(),
            pty: PtyState::default(),
            host: HostInfo::detect(),
            host_id,
            psk,
            roots: RwLock::new(roots),
            #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
            workspace_fetch_authority: Arc::default(),
            events,
            watched: Mutex::new(HashMap::new()),
            next_connection: AtomicU64::new(1),
            sessions: AtomicUsize::new(0),
        })
    }

    pub fn next_connection_id(&self) -> u64 {
        self.next_connection.fetch_add(1, Ordering::Relaxed)
    }

    pub fn acquire_session(self: &Arc<Self>) -> Option<SessionSlot> {
        let mut current = self.sessions.load(Ordering::Acquire);
        loop {
            if current >= MAX_SESSIONS {
                return None;
            }
            match self.sessions.compare_exchange_weak(
                current,
                current + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(SessionSlot(self.clone())),
                Err(actual) => current = actual,
            }
        }
    }

    pub fn open_sessions(&self) -> usize {
        self.sessions.load(Ordering::Acquire)
    }

    pub fn allowed_roots(&self) -> Vec<PathBuf> {
        self.roots
            .read()
            .map(|r| r.clone())
            .unwrap_or_else(|e| e.into_inner().clone())
    }

    pub fn ensure_allowed(&self, args: &Value) -> Result<(), String> {
        super::config::ensure_allowed(&self.allowed_roots(), args)
    }

    pub fn ensure_command_allowed(&self, command: &str, args: &Value) -> Result<(), String> {
        super::config::ensure_command_allowed(&self.allowed_roots(), command, args)
    }

    pub fn watch(&self, connection: u64, path: &str) -> Result<(), String> {
        let added = self
            .watched
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .entry(path.to_string())
            .or_default()
            .insert(connection);
        let result = crate::watcher::watch_repo_inner(path.to_string());
        let mut watched = self.watched.lock().unwrap_or_else(|e| e.into_inner());
        match &result {
            Err(_) if added => {
                if let Some(owners) = watched.get_mut(path) {
                    owners.remove(&connection);
                    if owners.is_empty() {
                        watched.remove(path);
                    }
                }
            }
            Ok(()) if !watched.contains_key(path) => {
                let _ = crate::watcher::unwatch_repo_inner(path.to_string());
            }
            _ => {}
        }
        result
    }
    pub fn unwatch(&self, connection: u64, path: &str) -> Result<(), String> {
        let mut watched = self.watched.lock().unwrap_or_else(|e| e.into_inner());
        let orphaned = match watched.get_mut(path) {
            Some(owners) => {
                owners.remove(&connection);
                let orphaned = owners.is_empty();
                if orphaned {
                    watched.remove(path);
                }
                orphaned
            }
            None => true,
        };
        if orphaned {
            crate::watcher::unwatch_repo_inner(path.to_string())?;
        }
        Ok(())
    }
    pub fn unwatch_connection(&self, connection: u64) {
        let mut watched = self.watched.lock().unwrap_or_else(|e| e.into_inner());
        watched.retain(|path, owners| {
            owners.remove(&connection);
            if owners.is_empty() {
                let _ = crate::watcher::unwatch_repo_inner(path.clone());
                return false;
            }
            true
        });
    }

    pub fn watched(&self) -> Vec<String> {
        self.watched
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .cloned()
            .collect()
    }

    pub fn unwatch_all(&self) {
        let watched: Vec<String> = {
            let mut watched = self.watched.lock().unwrap_or_else(|e| e.into_inner());
            watched.drain().map(|(path, _)| path).collect()
        };
        for path in watched {
            let _ = crate::watcher::unwatch_repo_inner(path);
        }
    }

    pub fn ready_frame(&self) -> Value {
        json!({ "type": "ready", "host": self.host })
    }
}

pub struct ConnectionHandle {
    pub id: u64,
    outbox: mpsc::Sender<Bytes>,
    resources: Mutex<ConnResources>,
    dropped: Notify,
}

impl ConnectionHandle {
    pub fn new(id: u64, outbox: mpsc::Sender<Bytes>) -> Self {
        Self {
            id,
            outbox,
            resources: Mutex::new(ConnResources::default()),
            dropped: Notify::new(),
        }
    }

    pub async fn overflowed(&self) {
        self.dropped.notified().await;
    }

    pub fn record_resource(&self, state: &ServerState, cmd: &str, args: &Value, data: &Value) {
        let mut resources = self.resources.lock().unwrap_or_else(|e| e.into_inner());
        resources.record(cmd, args, data);
        if resources.released {
            let late = std::mem::replace(&mut *resources, ConnResources::released());
            drop(resources);
            late.close(state);
        }
    }

    pub fn is_released(&self) -> bool {
        self.resources
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .released
    }

    pub fn release_resources(&self, state: &ServerState) {
        let resources = std::mem::replace(
            &mut *self
                .resources
                .lock()
                .unwrap_or_else(|e| e.into_inner()),
            ConnResources::released(),
        );
        resources.close(state);
        state.unwatch_connection(self.id);
    }

    pub fn send(&self, frame: Bytes) -> bool {
        match self.outbox.try_send(frame) {
            Ok(()) => true,
            Err(mpsc::error::TrySendError::Full(_)) => {
                log::warn!(
                    "l8gitd connection {} is too far behind, dropping it",
                    self.id
                );
                self.dropped.notify_one();
                false
            }
            Err(mpsc::error::TrySendError::Closed(_)) => false,
        }
    }

    pub fn send_response(&self, id: i64, result: Result<Box<RawValue>, String>) -> bool {
        let (data, error) = match &result {
            Ok(data) => (Some(&**data), None),
            Err(error) => (None, Some(error.as_str())),
        };
        self.send(Outgoing::Res { id, ok: result.is_ok(), data, error }.encode())
    }

    pub fn send_pong(&self, t: &Value) -> bool {
        self.send(Outgoing::Pong { t }.encode())
    }
}

pub struct DispatchCtx {
    pub state: Arc<ServerState>,
    pub conn: Arc<ConnectionHandle>,
    pub req_id: i64,
    pub cmd: String,
    #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
    pub(crate) workspace_cancel: Option<Arc<crate::git::ScopedRemoteCancellation>>,
}

impl DispatchCtx {
    pub fn new(state: Arc<ServerState>, conn: Arc<ConnectionHandle>, req_id: i64, cmd: &str) -> Self {
        Self {
            state,
            conn,
            req_id,
            cmd: cmd.to_string(),
            #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
            workspace_cancel: (cmd == "__test_workspace_fetch").then(Arc::default),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn state() -> Arc<ServerState> {
        ServerState::new("host".into(), [9u8; PSK_LEN], vec![])
    }

    #[test]
    fn concurrent_sessions_are_capped_and_slots_come_back_on_drop() {
        let state = state();
        let slots: Vec<SessionSlot> = (0..MAX_SESSIONS)
            .map(|_| state.acquire_session().expect("slot below the cap"))
            .collect();
        assert_eq!(state.open_sessions(), MAX_SESSIONS);
        assert!(state.acquire_session().is_none());
        drop(slots);
        assert_eq!(state.open_sessions(), 0);
        assert!(state.acquire_session().is_some());
    }

    #[test]
    fn resources_opened_after_release_are_closed_instead_of_kept() {
        let state = state();
        let (tx, _rx) = mpsc::channel(2);
        let conn = ConnectionHandle::new(1, tx);
        conn.record_resource(&state, "pty_open", &json!({}), &json!(3));
        assert_eq!(conn.resources.lock().unwrap().ptys(), vec![3]);

        conn.release_resources(&state);
        conn.record_resource(&state, "pty_open", &json!({}), &json!(7));
        conn.record_resource(
            &state,
            "agent_transport_open",
            &json!({}),
            &json!({ "id": 8, "sessionId": "late" }),
        );

        let resources = conn.resources.lock().unwrap();
        assert!(resources.released);
        assert!(resources.ptys().is_empty());
        assert!(resources.agents().is_empty());
    }

    #[tokio::test]
    async fn a_full_outbox_reports_failure_and_wakes_the_read_loop() {
        let (tx, _rx) = mpsc::channel(2);
        let conn = ConnectionHandle::new(1, tx);
        assert!(conn.send("1".into()));
        assert!(conn.send("2".into()));
        assert!(!conn.send("3".into()));
        tokio::time::timeout(std::time::Duration::from_secs(2), conn.overflowed())
            .await
            .expect("the overflow wakes the connection up");
    }

    #[tokio::test]
    async fn a_closed_outbox_reports_failure_without_signalling_an_overflow() {
        let (tx, rx) = mpsc::channel(2);
        drop(rx);
        let conn = ConnectionHandle::new(1, tx);
        assert!(!conn.send("1".into()));
        assert!(tokio::time::timeout(
            std::time::Duration::from_millis(50),
            conn.overflowed()
        )
        .await
        .is_err());
    }
}
