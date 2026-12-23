use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axum::body::Bytes;
use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::State;
use axum::response::Response;
use axum::routing::get;
use axum::serve::{Listener, ListenerExt};
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio::task::AbortHandle;

use crate::server::crypto::{self, Hello, Opener, Sealer};
use crate::server::state::{ConnectionHandle, DispatchCtx, ServerState, OUTBOX_CAPACITY};
use crate::server::{dispatch, exec, resources};

pub const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(10);
pub const IDLE_TIMEOUT: Duration = Duration::from_secs(60);
pub const WIRE_CAPACITY: usize = 256;
pub const INBOX_CAPACITY: usize = 2;
const MAX_RUNNING_REQUESTS: usize = 256;

static REQUEST_SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(MAX_RUNNING_REQUESTS);

#[derive(Clone, Debug)]
pub enum Frame {
    Text(String),
    Binary(Vec<u8>),
}

impl Frame {
    pub fn into_bytes(self) -> Vec<u8> {
        match self {
            Frame::Text(text) => text.into_bytes(),
            Frame::Binary(bytes) => bytes,
        }
    }
}

pub type Inbox = mpsc::Receiver<Frame>;
pub type Wire = mpsc::Sender<Frame>;

pub fn router(state: Arc<ServerState>) -> Router {
    Router::new()
        .route("/", get(upgrade))
        .route("/ws", get(upgrade))
        .route("/health", get(health))
        .with_state(state)
}

pub async fn serve(state: Arc<ServerState>, port: u16) -> Result<(), String> {
    let listener = tokio::net::TcpListener::bind(("0.0.0.0", port))
        .await
        .map_err(|e| crate::coded!(ServerPortUnavailable, port = port, error = e))?;
    log::info!("l8gitd listening on 0.0.0.0:{port} hostId={}", state.host_id);
    serve_on(state, listener).await
}

fn send_without_delay(listener: tokio::net::TcpListener) -> impl Listener<Io = tokio::net::TcpStream, Addr = std::net::SocketAddr> {
    listener.tap_io(|stream| {
        if let Err(error) = stream.set_nodelay(true) {
            log::debug!("l8gitd could not set TCP_NODELAY: {error}");
        }
    })
}

pub async fn serve_on(state: Arc<ServerState>, listener: tokio::net::TcpListener) -> Result<(), String> {
    axum::serve(send_without_delay(listener), router(state))
        .await
        .map_err(|e| format!("Server beendet: {e}"))
}

async fn health() -> &'static str {
    "ok"
}

async fn upgrade(State(state): State<Arc<ServerState>>, ws: WebSocketUpgrade) -> Response {
    ws.write_buffer_size(4096).on_upgrade(move |socket| async move {
        if let Err(error) = socket_session(state, socket).await {
            log::debug!("l8gitd session ended: {error}");
        }
    })
}

async fn socket_session(state: Arc<ServerState>, socket: WebSocket) -> Result<(), String> {
    let (mut sink, mut stream) = socket.split();
    let (in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
    let (wire, mut wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);

    let writer = tokio::spawn(async move {
        while let Some(frame) = wire_rx.recv().await {
            let message = match frame {
                Frame::Text(text) => Message::Text(text.into()),
                Frame::Binary(bytes) => Message::Binary(bytes.into()),
            };
            if sink.feed(message).await.is_err() {
                break;
            }
            if wire_rx.is_empty() && sink.flush().await.is_err() {
                break;
            }
        }
        let _ = sink.close().await;
    });

    let reader = tokio::spawn(async move {
        while let Some(Ok(message)) = stream.next().await {
            let frame = match message {
                Message::Text(text) => Frame::Text(text.to_string()),
                Message::Binary(bytes) => Frame::Binary(bytes.to_vec()),
                Message::Ping(_) | Message::Pong(_) => continue,
                Message::Close(_) => break,
            };
            if in_tx.send(frame).await.is_err() {
                break;
            }
        }
    });

    let result = session(state, in_rx, wire).await;
    reader.abort();
    let _ = writer.await;
    result
}

async fn recv_within(inbox: &mut Inbox, limit: Duration, what: &str) -> Result<Frame, String> {
    match tokio::time::timeout(limit, inbox.recv()).await {
        Ok(Some(frame)) => Ok(frame),
        Ok(None) => Err(format!("kein {what} empfangen")),
        Err(_) => Err(format!("Zeitüberschreitung beim Warten auf {what}")),
    }
}

pub async fn session(state: Arc<ServerState>, mut inbox: Inbox, wire: Wire) -> Result<(), String> {
    let _slot = state
        .acquire_session()
        .ok_or_else(|| "zu viele gleichzeitige Verbindungen".to_string())?;

    let hello_raw = recv_within(&mut inbox, HANDSHAKE_TIMEOUT, "hello")
        .await?
        .into_bytes();
    let hello: Hello =
        serde_json::from_slice(&hello_raw).map_err(|e| format!("ungültiges hello: {e}"))?;
    if hello.host_id != state.host_id {
        return Err("unbekannte hostId".into());
    }

    let (welcome, mut handshake) = crypto::server_accept(&state.psk, &hello)?;
    let welcome_raw = serde_json::to_string(&welcome).map_err(|e| e.to_string())?;
    wire.send(Frame::Text(welcome_raw))
        .await
        .map_err(|_| "Verbindung geschlossen".to_string())?;

    let auth_frame = match recv_within(&mut inbox, HANDSHAKE_TIMEOUT, "auth-Frame").await? {
        Frame::Binary(bytes) => bytes,
        Frame::Text(_) => return Err("auth-Frame muss binär sein".into()),
    };
    let auth = handshake.opener.open_json(auth_frame)?;
    if auth.get("type").and_then(Value::as_str) != Some("auth") {
        return Err("erster Frame muss auth sein".into());
    }
    let tag = auth.get("tag").and_then(Value::as_str).unwrap_or_default();
    if !handshake.verify_auth_tag(tag) {
        return Err("auth-Tag ungültig".into());
    }

    let (outbox, out_rx) = mpsc::channel(OUTBOX_CAPACITY);
    let conn = Arc::new(ConnectionHandle::new(state.next_connection_id(), outbox));
    #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
    let workspace_session = state.workspace_fetch_authority.register(conn.id)?;

    let ready = state.ready_frame();
    let (mut sealer, opener, _) = handshake.split();
    let ready_frame = sealer.seal_json(&ready)?;
    wire.send(Frame::Binary(ready_frame))
        .await
        .map_err(|_| "Verbindung geschlossen".to_string())?;

    log::info!("l8gitd connection {} authenticated", conn.id);

    let writer = tokio::spawn(writer_loop(wire, sealer, out_rx));
    let events = tokio::spawn(event_loop(state.clone(), conn.clone()));

    let result = read_loop(state.clone(), conn.clone(), opener, inbox).await;

    #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
    drop(workspace_session);
    let (releasing, owner) = (conn.clone(), state.clone());
    if let Err(error) =
        tokio::task::spawn_blocking(move || releasing.release_resources(&owner)).await
    {
        log::warn!("l8gitd connection {} cleanup aborted: {error}", conn.id);
    }
    log::info!("l8gitd connection {} closed", conn.id);
    drop(conn);
    events.abort();
    let _ = writer.await;
    result
}

async fn writer_loop(wire: Wire, mut sealer: Sealer, mut out_rx: mpsc::Receiver<Bytes>) {
    while let Some(frame) = out_rx.recv().await {
        let Ok(sealed) = sealer.seal(&frame) else {
            break;
        };
        if wire.send(Frame::Binary(sealed)).await.is_err() {
            break;
        }
    }
}

async fn event_loop(state: Arc<ServerState>, conn: Arc<ConnectionHandle>) {
    let mut rx = state.events.subscribe();
    loop {
        match rx.recv().await {
            Ok(frame) => {
                if !conn.send(frame) {
                    return;
                }
            }
            Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                log::warn!("l8gitd connection {} dropped {skipped} events", conn.id);
            }
            Err(tokio::sync::broadcast::error::RecvError::Closed) => return,
        }
    }
}

struct PendingRequest {
    abort: AbortHandle,
    op_id: Option<String>,
    #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
    workspace_cancel: Option<Arc<crate::git::ScopedRemoteCancellation>>,
}

type Pending = Arc<Mutex<HashMap<i64, PendingRequest>>>;

async fn read_loop(
    state: Arc<ServerState>,
    conn: Arc<ConnectionHandle>,
    mut opener: Opener,
    mut inbox: Inbox,
) -> Result<(), String> {
    let pending: Pending = Arc::new(Mutex::new(HashMap::new()));
    let mut outcome = Ok(());
    loop {
        let message = tokio::select! {
            received = tokio::time::timeout(IDLE_TIMEOUT, inbox.recv()) => match received {
                Ok(Some(message)) => message,
                Ok(None) => break,
                Err(_) => {
                    outcome = Err("Zeitüberschreitung: der Client sendet nichts mehr".to_string());
                    break;
                }
            },
            _ = conn.overflowed() => {
                outcome = Err("Ausgangspuffer übergelaufen".to_string());
                break;
            }
        };
        let Frame::Binary(bytes) = message else {
            outcome = Err("unerwarteter Text-Frame nach dem Handshake".to_string());
            break;
        };
        match opener.open_json(bytes) {
            Ok(frame) => handle_frame(&state, &conn, &pending, frame),
            Err(error) => {
                outcome = Err(error);
                break;
            }
        }
    }
    for (_, request) in pending.lock().unwrap_or_else(|e| e.into_inner()).drain() {
        request.cancel();
    }
    outcome
}

impl PendingRequest {
    fn cancel(&self) {
        #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
        if let Some(cancel) = self.workspace_cancel.clone() {
            // Mark synchronously so a queued validation cannot outrun cancel.
            cancel.cancel();
            self.abort.abort();
            return;
        }
        if let Some(op_id) = self.op_id.clone() {
            tokio::task::spawn_blocking(move || crate::git::cancel_remote_op(&op_id));
        }
        self.abort.abort();
    }
}

fn frame_id(frame: &Value) -> Option<i64> {
    frame.get("id").and_then(Value::as_i64)
}

fn handle_frame(state: &Arc<ServerState>, conn: &Arc<ConnectionHandle>, pending: &Pending, frame: Value) {
    match frame.get("type").and_then(Value::as_str).unwrap_or_default() {
        "ping" => {
            conn.send_pong(frame.get("t").unwrap_or(&Value::Null));
        }
        "cancel" => {
            let Some(id) = frame_id(&frame) else {
                return;
            };
            let request = pending
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&id);
            if let Some(request) = request {
                request.cancel();
                conn.send_response(id, Err("__REMOTE_CANCELED__".to_string()));
            }
        }
        "req" => spawn_request(state, conn, pending, frame),
        other => {
            log::debug!("l8gitd ignoring frame type {other}");
        }
    }
}

fn spawn_request(state: &Arc<ServerState>, conn: &Arc<ConnectionHandle>, pending: &Pending, mut frame: Value) {
    let Some(id) = frame_id(&frame) else {
        conn.send_response(0, Err(crate::coded!(ServerMissingRequestId)));
        return;
    };
    let Some(cmd) = frame.get("cmd").and_then(Value::as_str).map(str::to_string) else {
        conn.send_response(id, Err(crate::coded!(ServerMissingCommand)));
        return;
    };
    let args = match frame["args"].take() {
        Value::Null => json!({}),
        args @ Value::Object(_) => args,
        _ => {
            conn.send_response(id, Err(crate::coded!(ServerArgsNotObject)));
            return;
        }
    };
    if let Err(error) = state.ensure_command_allowed(&cmd, &args) {
        conn.send_response(id, Err(error));
        return;
    }

    let op_id = args
        .get("opId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let ctx = DispatchCtx::new(state.clone(), conn.clone(), id, &cmd);
    #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
    let workspace_cancel = ctx.workspace_cancel.clone();
    let conn_for_task = conn.clone();
    let pending_for_task = pending.clone();
    let (cancel, canceled) = tokio::sync::oneshot::channel::<()>();
    let task = tokio::spawn(async move {
        let _cancel_on_abort = cancel;
        let _slot = REQUEST_SLOTS.acquire().await;
        let tracked = resources::tracked(&cmd).then(|| (cmd.clone(), args.clone()));
        let result = tokio::task::spawn_blocking(move || {
            let result = exec::run(dispatch::dispatch(&cmd, args, &ctx), canceled);
            if let (Some((cmd, args)), Ok(data)) = (&tracked, &result) {
                let data = serde_json::from_slice(data).unwrap_or_default();
                ctx.conn.record_resource(&ctx.state, cmd, args, &data);
            }
            result
        })
        .await
        .unwrap_or_else(|error| Err(crate::coded!(ServerCommandAborted, error = error)));
        pending_for_task
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&id);
        conn_for_task.send_response(id, result);
    });
    pending.lock().unwrap_or_else(|e| e.into_inner()).insert(
        id,
        PendingRequest {
            abort: task.abort_handle(),
            op_id,
            #[cfg(all(test, any(target_os = "macos", target_os = "linux")))]
            workspace_cancel,
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::server::state::Outgoing;

    fn harness() -> (Arc<ServerState>, Arc<ConnectionHandle>, Pending, mpsc::Receiver<Bytes>) {
        let state = ServerState::new("host".into(), [3u8; 32], vec![]);
        let (tx, rx) = mpsc::channel(OUTBOX_CAPACITY);
        let conn = Arc::new(ConnectionHandle::new(1, tx));
        (state, conn, Arc::new(Mutex::new(HashMap::new())), rx)
    }

    #[tokio::test]
    async fn accepted_sockets_send_small_frames_without_delay() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let mut listener = send_without_delay(listener);
        let (accepted, _client) = tokio::join!(listener.accept(), tokio::net::TcpStream::connect(address));
        assert!(accepted.0.nodelay().unwrap());
    }

    async fn drain(rx: &mut mpsc::Receiver<Bytes>) -> Value {
        let frame = tokio::time::timeout(std::time::Duration::from_secs(2), rx.recv())
            .await
            .expect("frame arrives")
            .expect("channel open");
        serde_json::from_slice(&frame).expect("frame is JSON")
    }

    #[tokio::test]
    async fn ping_is_answered_with_a_pong_carrying_the_same_timestamp() {
        let (state, conn, pending, mut rx) = harness();
        handle_frame(&state, &conn, &pending, json!({ "type": "ping", "t": 17 }));
        assert_eq!(drain(&mut rx).await, json!({ "type": "pong", "t": 17 }));
    }

    #[tokio::test]
    async fn unknown_commands_answer_with_an_error_response() {
        let (state, conn, pending, mut rx) = harness();
        handle_frame(
            &state,
            &conn,
            &pending,
            json!({ "type": "req", "id": 9, "cmd": "does_not_exist", "args": {} }),
        );
        let frame = drain(&mut rx).await;
        assert_eq!(frame["type"], "res");
        assert_eq!(frame["id"], 9);
        assert_eq!(frame["ok"], false);
        assert!(frame["error"].as_str().unwrap().contains("Unknown command"));
    }

    #[tokio::test]
    async fn requests_touching_paths_outside_the_allowlist_are_refused() {
        let (state, conn, pending, mut rx) = harness();
        handle_frame(
            &state,
            &conn,
            &pending,
            json!({ "type": "req", "id": 4, "cmd": "repo_status", "args": { "repoPath": "/etc" } }),
        );
        let frame = drain(&mut rx).await;
        assert_eq!(frame["id"], 4);
        assert_eq!(frame["ok"], false);
        assert!(frame["error"].as_str().unwrap().contains("shared"));
    }

    #[tokio::test]
    async fn relative_and_empty_repository_roots_are_refused_before_dispatch() {
        let (state, conn, pending, mut rx) = harness();
        for (id, path) in ["", ".", "relative-repository"].into_iter().enumerate() {
            handle_frame(
                &state,
                &conn,
                &pending,
                json!({ "type": "req", "id": id, "cmd": "repo_status", "args": { "path": path } }),
            );
            let frame = drain(&mut rx).await;
            assert_eq!(frame["id"], id);
            assert_eq!(frame["ok"], false);
            assert!(frame["error"].as_str().unwrap().contains("No repository root is shared"));
            assert!(pending.lock().unwrap().is_empty());
        }
    }

    #[tokio::test]
    async fn malformed_requests_are_rejected_without_dispatching() {
        let (state, conn, pending, mut rx) = harness();
        handle_frame(&state, &conn, &pending, json!({ "type": "req", "cmd": "x" }));
        assert_eq!(drain(&mut rx).await["id"], 0);
        handle_frame(&state, &conn, &pending, json!({ "type": "req", "id": 2 }));
        assert!(drain(&mut rx).await["error"]
            .as_str()
            .unwrap()
            .contains("no command"));
        handle_frame(
            &state,
            &conn,
            &pending,
            json!({ "type": "req", "id": 3, "cmd": "x", "args": 5 }),
        );
        assert!(drain(&mut rx).await["error"]
            .as_str()
            .unwrap()
            .contains("must be an object"));
    }

    #[tokio::test]
    async fn cancel_reports_the_remote_cancel_sentinel_for_running_requests() {
        let (state, conn, pending, mut rx) = harness();
        let (never_tx, never_rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let _ = never_rx.await;
        });
        pending.lock().unwrap().insert(
            11,
            PendingRequest {
                abort: task.abort_handle(),
                op_id: None,
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                workspace_cancel: None,
            },
        );
        handle_frame(&state, &conn, &pending, json!({ "type": "cancel", "id": 11 }));
        let frame = drain(&mut rx).await;
        assert_eq!(frame["ok"], false);
        assert_eq!(frame["error"], "__REMOTE_CANCELED__");
        assert!(pending.lock().unwrap().is_empty());
        handle_frame(&state, &conn, &pending, json!({ "type": "cancel", "id": 11 }));
        assert!(rx.try_recv().is_err());
        drop(never_tx);
    }

    #[tokio::test]
    async fn a_running_request_remembers_the_remote_op_id_of_its_arguments() {
        let (state, conn, pending, _rx) = harness();
        handle_frame(
            &state,
            &conn,
            &pending,
            json!({
                "type": "req",
                "id": 3,
                "cmd": dispatch::TEST_SLEEP_COMMAND,
                "args": { "millis": 400, "opId": "op-3" }
            }),
        );
        let op_id = pending
            .lock()
            .unwrap()
            .get(&3)
            .and_then(|request| request.op_id.clone());
        assert_eq!(op_id.as_deref(), Some("op-3"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn cancel_kills_the_git_child_that_belongs_to_the_request() {
        let (state, conn, pending, mut rx) = harness();
        let child = std::process::Command::new("sleep")
            .arg("30")
            .spawn()
            .expect("sleep is available");
        crate::git::track_remote_op_for_test("ws-cancel", child);

        let (never_tx, never_rx) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(async move {
            let _ = never_rx.await;
        });
        pending.lock().unwrap().insert(
            7,
            PendingRequest {
                abort: task.abort_handle(),
                op_id: Some("ws-cancel".to_string()),
                #[cfg(any(target_os = "macos", target_os = "linux"))]
                workspace_cancel: None,
            },
        );

        handle_frame(&state, &conn, &pending, json!({ "type": "cancel", "id": 7 }));
        assert_eq!(drain(&mut rx).await["error"], "__REMOTE_CANCELED__");
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while crate::git::remote_op_canceled_for_test("ws-cancel") != Some(true) {
            assert!(
                std::time::Instant::now() < deadline,
                "cancel must reach the running git child, not just the tokio task"
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
        crate::git::forget_remote_op_for_test("ws-cancel");
        drop(never_tx);
    }

    #[tokio::test(start_paused = true)]
    async fn a_peer_that_never_says_hello_is_dropped_and_frees_its_session_slot() {
        let psk = crypto::decode_psk(&crypto::random_psk_b64()).unwrap();
        let state = ServerState::new("host-quiet".into(), psk, vec![]);
        let (_in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
        let (wire_tx, _wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);
        let error = session(state.clone(), in_rx, wire_tx)
            .await
            .expect_err("the handshake must not wait forever");
        assert!(error.contains("Zeitüberschreitung"), "{error}");
        assert_eq!(state.open_sessions(), 0);
    }

    #[tokio::test]
    async fn sessions_beyond_the_cap_are_refused() {
        let psk = crypto::decode_psk(&crypto::random_psk_b64()).unwrap();
        let state = ServerState::new("host-cap".into(), psk, vec![]);
        let slots: Vec<_> = (0..crate::server::state::MAX_SESSIONS)
            .map(|_| state.acquire_session().unwrap())
            .collect();
        let (_in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
        let (wire_tx, _wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);
        let error = session(state.clone(), in_rx, wire_tx)
            .await
            .expect_err("the cap refuses further sessions");
        assert!(error.contains("zu viele"), "{error}");
        drop(slots);
    }

    #[tokio::test]
    async fn a_session_over_plain_channels_completes_the_handshake_and_serves_frames() {
        let psk = crypto::decode_psk(&crypto::random_psk_b64()).unwrap();
        let state = ServerState::new("host-x".into(), psk, vec![]);
        let (in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
        let (wire_tx, mut wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);
        let task = tokio::spawn(session(state, in_rx, wire_tx));

        let (handshake, hello) = crypto::client_hello(&psk, "host-x");
        in_tx
            .send(Frame::Binary(serde_json::to_vec(&hello).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Text(welcome_raw)) = wire_rx.recv().await else {
            panic!("welcome must be a text frame");
        };
        let welcome: crypto::Welcome = serde_json::from_str(&welcome_raw).unwrap();
        let mut client = handshake.finish(&welcome).unwrap();

        let auth = client.auth_frame();
        in_tx
            .send(Frame::Binary(client.sealer.seal_json(&auth).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Binary(ready)) = wire_rx.recv().await else {
            panic!("ready must be a binary frame");
        };
        assert_eq!(client.opener.open_json(ready).unwrap()["type"], "ready");

        let ping = json!({ "type": "ping", "t": 42 });
        in_tx
            .send(Frame::Binary(client.sealer.seal_json(&ping).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Binary(pong)) = wire_rx.recv().await else {
            panic!("pong must be a binary frame");
        };
        assert_eq!(
            client.opener.open_json(pong).unwrap(),
            json!({ "type": "pong", "t": 42 })
        );

        drop(in_tx);
        assert!(task.await.unwrap().is_ok());
        assert!(wire_rx.recv().await.is_none());
    }

    #[tokio::test(start_paused = true)]
    async fn an_authenticated_connection_that_goes_quiet_is_torn_down() {
        let psk = crypto::decode_psk(&crypto::random_psk_b64()).unwrap();
        let state = ServerState::new("host-halfopen".into(), psk, vec![]);
        let (in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
        let (wire_tx, mut wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);
        let task = tokio::spawn(session(state.clone(), in_rx, wire_tx));

        let (handshake, hello) = crypto::client_hello(&psk, "host-halfopen");
        in_tx
            .send(Frame::Binary(serde_json::to_vec(&hello).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Text(welcome_raw)) = wire_rx.recv().await else {
            panic!("welcome must be a text frame");
        };
        let welcome: crypto::Welcome = serde_json::from_str(&welcome_raw).unwrap();
        let mut client = handshake.finish(&welcome).unwrap();
        let auth = client.auth_frame();
        in_tx
            .send(Frame::Binary(client.sealer.seal_json(&auth).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Binary(ready)) = wire_rx.recv().await else {
            panic!("ready must be a binary frame");
        };
        assert_eq!(client.opener.open_json(ready).unwrap()["type"], "ready");

        let error = task
            .await
            .unwrap()
            .expect_err("a client that stops pinging must not park the reader forever");
        assert!(error.contains("Zeitüberschreitung"), "{error}");
        assert_eq!(state.open_sessions(), 0);
    }

    #[tokio::test]
    async fn a_slow_synchronous_command_never_stalls_the_ping_loop() {
        let psk = crypto::decode_psk(&crypto::random_psk_b64()).unwrap();
        let state = ServerState::new("host-slow".into(), psk, vec![]);
        let (in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
        let (wire_tx, mut wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);
        let task = tokio::spawn(session(state, in_rx, wire_tx));

        let (handshake, hello) = crypto::client_hello(&psk, "host-slow");
        in_tx
            .send(Frame::Binary(serde_json::to_vec(&hello).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Text(welcome_raw)) = wire_rx.recv().await else {
            panic!("welcome must be a text frame");
        };
        let welcome: crypto::Welcome = serde_json::from_str(&welcome_raw).unwrap();
        let mut client = handshake.finish(&welcome).unwrap();
        let auth = client.auth_frame();
        in_tx
            .send(Frame::Binary(client.sealer.seal_json(&auth).unwrap()))
            .await
            .unwrap();
        let Some(Frame::Binary(ready)) = wire_rx.recv().await else {
            panic!("ready must be a binary frame");
        };
        assert_eq!(client.opener.open_json(ready).unwrap()["type"], "ready");

        let slow = json!({
            "type": "req",
            "id": 1,
            "cmd": dispatch::TEST_SLEEP_COMMAND,
            "args": { "millis": 1500 }
        });
        in_tx
            .send(Frame::Binary(client.sealer.seal_json(&slow).unwrap()))
            .await
            .unwrap();
        let ping = json!({ "type": "ping", "t": 5 });
        in_tx
            .send(Frame::Binary(client.sealer.seal_json(&ping).unwrap()))
            .await
            .unwrap();

        let started = std::time::Instant::now();
        let pong = tokio::time::timeout(std::time::Duration::from_millis(600), wire_rx.recv())
            .await
            .expect("the pong arrives while the slow command is still running");
        let Some(Frame::Binary(pong)) = pong else {
            panic!("pong must be a binary frame");
        };
        assert_eq!(
            client.opener.open_json(pong).unwrap(),
            json!({ "type": "pong", "t": 5 })
        );
        assert!(started.elapsed() < std::time::Duration::from_millis(600));

        let Some(Frame::Binary(res)) = wire_rx.recv().await else {
            panic!("the slow command still answers");
        };
        let res = client.opener.open_json(res).unwrap();
        assert_eq!(res["id"], 1);
        assert_eq!(res["data"], "slept");
        assert!(started.elapsed() >= std::time::Duration::from_millis(1400));

        drop(in_tx);
        assert!(task.await.unwrap().is_ok());
    }

    #[tokio::test]
    async fn a_session_rejects_a_hello_for_another_host_id() {
        let psk = crypto::decode_psk(&crypto::random_psk_b64()).unwrap();
        let state = ServerState::new("host-x".into(), psk, vec![]);
        let (in_tx, in_rx) = mpsc::channel::<Frame>(INBOX_CAPACITY);
        let (wire_tx, mut wire_rx) = mpsc::channel::<Frame>(WIRE_CAPACITY);
        let task = tokio::spawn(session(state, in_rx, wire_tx));
        let (_, hello) = crypto::client_hello(&psk, "someone-else");
        in_tx
            .send(Frame::Binary(serde_json::to_vec(&hello).unwrap()))
            .await
            .unwrap();
        assert!(task.await.unwrap().is_err());
        assert!(wire_rx.recv().await.is_none());
    }

    #[tokio::test]
    async fn sink_events_are_broadcast_to_authenticated_connections() {
        let (state, conn, _pending, mut rx) = harness();
        let events = tokio::spawn(event_loop(state.clone(), conn.clone()));
        while state.events.receiver_count() == 0 {
            tokio::task::yield_now().await;
        }
        state
            .events
            .send(Outgoing::Event { name: "repo-changed", payload: &json!("/tmp/repo") }.encode())
            .unwrap();
        assert_eq!(
            drain(&mut rx).await,
            json!({ "type": "event", "name": "repo-changed", "payload": "/tmp/repo" })
        );
        events.abort();
    }
}
