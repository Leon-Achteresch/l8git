use std::io::{Read, Write};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use portable_pty::{native_pty_system, ChildKiller, MasterPty, PtySize};
use tauri::ipc::{Channel, Response};

use super::da_filter::DaFilter;
use super::shell_init;
use crate::ordered_writer::OrderedWriter;

const IDLE_COALESCE: Duration = Duration::from_millis(1);
const STREAM_INTERVAL: Duration = Duration::from_millis(14);
const FLUSH_BYTES: usize = 1024 * 1024;
const READ_BUF: usize = 16 * 1024;
const MAX_PENDING: usize = 4 * 1024 * 1024;
const OVERFLOW_NOTICE: &[u8] =
    b"\x1bc\x1b[2m[l8git: dropped output due to backpressure]\x1b[0m\r\n";

type PtyWriter = Arc<OrderedWriter<Box<dyn Write + Send>>>;

#[derive(Default)]
struct Outbox {
    bytes: Mutex<(Vec<u8>, bool)>,
    changed: Condvar,
}

impl Outbox {
    fn push(&self, chunk: &[u8]) -> u64 {
        let mut state = self.bytes.lock().unwrap();
        let pending = &mut state.0;
        let before = pending.len();
        let mut dropped = 0;
        if before + chunk.len() > MAX_PENDING {
            dropped = before as u64;
            pending.clear();
            pending.extend_from_slice(OVERFLOW_NOTICE);
        }
        pending.extend_from_slice(chunk);
        let wake = before == 0 || (before < FLUSH_BYTES && pending.len() >= FLUSH_BYTES);
        drop(state);
        if wake {
            self.changed.notify_one();
        }
        dropped
    }

    fn finish(&self) {
        self.bytes.lock().unwrap().1 = true;
        self.changed.notify_all();
    }

    fn flush<E>(&self, mut send: impl FnMut(Vec<u8>) -> Result<(), E>) -> Result<(), E> {
        let mut sent_at: Option<Instant> = None;
        loop {
            let state = self.bytes.lock().unwrap();
            let state = self
                .changed
                .wait_while(state, |(pending, done)| pending.is_empty() && !*done)
                .unwrap();
            let pause = sent_at.map_or(IDLE_COALESCE, |at| {
                STREAM_INTERVAL.saturating_sub(at.elapsed()).max(IDLE_COALESCE)
            });
            let (mut state, _) = self
                .changed
                .wait_timeout_while(state, pause, |(pending, done)| {
                    pending.len() < FLUSH_BYTES && !*done
                })
                .unwrap();
            let chunk = std::mem::take(&mut state.0);
            drop(state);
            if chunk.is_empty() {
                return Ok(());
            }
            send(chunk)?;
            sent_at = Some(Instant::now());
        }
    }
}

pub struct Session {
    #[cfg(windows)]
    _job: Option<super::job::PtyJob>,
    pub shell_pid: u32,
    pub killer: Mutex<Box<dyn ChildKiller + Send + Sync>>,
    pub writer: PtyWriter,
    pub master: Mutex<Box<dyn MasterPty + Send>>,
}

impl Drop for Session {
    fn drop(&mut self) {
        if let Ok(mut k) = self.killer.lock() {
            let _ = k.kill();
        }
    }
}

#[cfg(windows)]
static CONPTY_LIFECYCLE_LOCK: Mutex<()> = Mutex::new(());

pub(super) fn drop_session(session: Arc<Session>) {
    #[cfg(windows)]
    let _guard = CONPTY_LIFECYCLE_LOCK.lock().unwrap();
    drop(session);
}

struct ChildKillGuard {
    killer: Option<Box<dyn ChildKiller + Send + Sync>>,
}

impl ChildKillGuard {
    fn new(killer: Box<dyn ChildKiller + Send + Sync>) -> Self {
        Self { killer: Some(killer) }
    }

    fn disarm(&mut self) {
        self.killer = None;
    }
}

impl Drop for ChildKillGuard {
    fn drop(&mut self) {
        if let Some(mut k) = self.killer.take() {
            let _ = k.kill();
        }
    }
}

pub fn spawn(
    _id: u32,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    shell_override: Option<String>,
    dark: bool,
    on_data: Channel<Response>,
    on_exit: Channel<i32>,
) -> Result<(Arc<Session>, PtySize), String> {
    #[cfg(windows)]
    let _spawn_guard = CONPTY_LIFECYCLE_LOCK.lock().unwrap();

    let pty_system = native_pty_system();
    let size = PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    };
    let pair = pty_system.openpty(size).map_err(|e| e.to_string())?;

    let cmd = shell_init::build_command(cwd, shell_override, dark)?;
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| e.to_string())?;
    drop(pair.slave);

    let mut guard = ChildKillGuard::new(child.clone_killer());
    let killer = child.clone_killer();
    let mut reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
    let writer: PtyWriter = OrderedWriter::new(pair.master.take_writer().map_err(|e| e.to_string())?);
    guard.disarm();

    let shell_pid = child.process_id().unwrap_or(0);

    #[cfg(windows)]
    let job = match child.process_id() {
        Some(pid) => match super::job::PtyJob::create_for(pid) {
            Ok(j) => Some(j),
            Err(e) => {
                log::warn!("pty job-object setup failed for pid={pid}: {e}");
                None
            }
        },
        None => None,
    };

    let session = Arc::new(Session {
        #[cfg(windows)]
        _job: job,
        shell_pid,
        killer: Mutex::new(killer),
        writer: writer.clone(),
        master: Mutex::new(pair.master),
    });

    let outbox = Arc::new(Outbox::default());
    let spawn_at = Instant::now();

    let outbox_r = outbox.clone();
    let writer_for_da = writer.clone();
    let reader_thread = thread::Builder::new()
        .name("l8git-pty-reader".into())
        .spawn(move || {
            let mut buf = [0u8; READ_BUF];
            let mut filtered: Vec<u8> = Vec::with_capacity(READ_BUF);
            let mut da_filter = DaFilter::new();
            let mut dropped_bytes: u64 = 0;
            let mut logged_first = false;
            loop {
                match reader.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        if !logged_first {
                            logged_first = true;
                            log::debug!("pty first byte after {}ms", spawn_at.elapsed().as_millis());
                        }
                        filtered.clear();
                        da_filter.process(&buf[..n], &mut filtered, |reply| {
                            let _ = writer_for_da.push(reply.to_vec());
                        });
                        if filtered.is_empty() {
                            continue;
                        }
                        dropped_bytes += outbox_r.push(&filtered);
                    }
                    Err(e) => {
                        log::debug!("pty reader ended: {e}");
                        break;
                    }
                }
            }
            if dropped_bytes > 0 {
                log::warn!("pty backpressure: dropped {dropped_bytes} bytes (cap {MAX_PENDING})");
            }
        })
        .expect("spawn pty reader thread");

    let outbox_f = outbox.clone();
    let flusher_thread = thread::Builder::new()
        .name("l8git-pty-flusher".into())
        .spawn(move || {
            if let Err(e) = outbox_f.flush(|chunk| on_data.send(Response::new(chunk))) {
                log::debug!("pty flusher exiting, channel closed: {e}");
            }
        })
        .expect("spawn pty flusher thread");

    thread::Builder::new()
        .name("l8git-pty-waiter".into())
        .spawn(move || {
            let code = match child.wait() {
                Ok(status) => status.exit_code() as i32,
                Err(e) => {
                    log::warn!("pty child wait failed: {e}");
                    -1
                }
            };
            #[cfg(windows)]
            {
                let deadline = Instant::now() + Duration::from_millis(50);
                while Instant::now() < deadline && !reader_thread.is_finished() {
                    thread::sleep(Duration::from_millis(5));
                }
            }
            #[cfg(not(windows))]
            if let Err(e) = reader_thread.join() {
                log::error!("pty reader thread panicked: {e:?}");
            }
            outbox.finish();
            if let Err(e) = flusher_thread.join() {
                log::error!("pty flusher thread panicked: {e:?}");
            }
            if let Err(e) = on_exit.send(code) {
                log::debug!("pty exit send failed (channel closed): {e}");
            }
        })
        .expect("spawn pty waiter thread");

    Ok((session, size))
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use portable_pty::CommandBuilder;

    #[test]
    fn streamed_output_is_batched_in_order_and_flushed_before_the_end() {
        let outbox = Arc::new(Outbox::default());
        let (tx, rx) = std::sync::mpsc::channel();
        let flusher = {
            let outbox = outbox.clone();
            thread::spawn(move || outbox.flush(|chunk| tx.send((Instant::now(), chunk))))
        };
        let pushed = Instant::now();
        assert_eq!(outbox.push(b"prompt"), 0);
        let (arrived, first) = rx.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(first, b"prompt");
        assert!(arrived >= pushed);

        let mut expected = Vec::new();
        for n in 0..400u32 {
            let line = format!("line {n}\r\n");
            outbox.push(line.as_bytes());
            expected.extend_from_slice(line.as_bytes());
            thread::sleep(Duration::from_micros(200));
        }
        outbox.push(b"last");
        expected.extend_from_slice(b"last");
        outbox.finish();
        flusher.join().unwrap().unwrap();
        let chunks: Vec<_> = rx.iter().collect();
        assert_eq!(chunks.iter().flat_map(|(_, chunk)| chunk.clone()).collect::<Vec<_>>(), expected);
        assert!(chunks.len() < 200, "{} messages", chunks.len());
        for pair in chunks[..chunks.len() - 1].windows(2) {
            assert!(pair[1].0 - pair[0].0 >= Duration::from_millis(10));
        }
    }

    #[test]
    fn a_flood_reports_what_was_dropped() {
        let outbox = Outbox::default();
        let chunk = vec![b'x'; MAX_PENDING];
        assert_eq!(outbox.push(&chunk), 0);
        assert_eq!(outbox.push(b"tail"), MAX_PENDING as u64);
        outbox.finish();
        let mut sent = Vec::new();
        outbox
            .flush(|chunk| {
                sent.push(chunk);
                Ok::<_, ()>(())
            })
            .unwrap();
        assert_eq!(sent, [[OVERFLOW_NOTICE, b"tail"].concat()]);
    }

    #[test]
    fn drop_kills_child_process() {
        let pty_system = native_pty_system();
        let size = PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = pty_system.openpty(size).expect("openpty");

        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.arg("-c");
        cmd.arg("sleep 30");
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);

        let killer = child.clone_killer();
        let writer: PtyWriter = OrderedWriter::new(pair.master.take_writer().expect("writer"));

        let session = Arc::new(Session {
            shell_pid: child.process_id().unwrap_or(0),
            killer: Mutex::new(killer),
            writer,
            master: Mutex::new(pair.master),
        });

        assert!(
            child.try_wait().unwrap().is_none(),
            "child must be alive before drop",
        );

        drop(session);

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut exited = false;
        while Instant::now() < deadline {
            if child.try_wait().unwrap().is_some() {
                exited = true;
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
        assert!(exited, "child still running 2s after Session drop");
    }

    #[test]
    fn drop_session_succeeds_after_child_already_exited() {
        let pty_system = native_pty_system();
        let size = PtySize {
            rows: 24,
            cols: 80,
            pixel_width: 0,
            pixel_height: 0,
        };
        let pair = pty_system.openpty(size).expect("openpty");

        let mut cmd = CommandBuilder::new("/bin/sh");
        cmd.arg("-c");
        cmd.arg("exit 0");
        let mut child = pair.slave.spawn_command(cmd).expect("spawn");
        drop(pair.slave);
        let _ = child.wait();

        let killer = child.clone_killer();
        let writer: PtyWriter = OrderedWriter::new(pair.master.take_writer().expect("writer"));

        let session = Arc::new(Session {
            shell_pid: 0,
            killer: Mutex::new(killer),
            writer,
            master: Mutex::new(pair.master),
        });

        drop_session(session);
    }
}
