use std::collections::VecDeque;
use std::io::Write;
use std::sync::{Arc, Mutex, MutexGuard};

const MAX_QUEUED_BYTES: usize = 64 * 1024 * 1024;

#[derive(Default)]
struct Queue {
    chunks: VecDeque<Vec<u8>>,
    bytes: usize,
    draining: bool,
    error: Option<String>,
}

pub(crate) struct OrderedWriter<W> {
    queue: Mutex<Queue>,
    writer: Mutex<Option<W>>,
}

impl<W: Write + Send + 'static> OrderedWriter<W> {
    pub(crate) fn new(writer: W) -> Arc<Self> {
        Arc::new(Self {
            queue: Mutex::default(),
            writer: Mutex::new(Some(writer)),
        })
    }

    fn queue(&self) -> MutexGuard<'_, Queue> {
        self.queue.lock().unwrap_or_else(|error| error.into_inner())
    }

    pub(crate) fn push(self: &Arc<Self>, bytes: Vec<u8>) -> Result<(), String> {
        let mut queue = self.queue();
        if let Some(error) = &queue.error {
            return Err(error.clone());
        }
        if queue.bytes > 0 && queue.bytes + bytes.len() > MAX_QUEUED_BYTES {
            return Err("write queue is full".into());
        }
        queue.bytes += bytes.len();
        queue.chunks.push_back(bytes);
        if !queue.draining {
            queue.draining = true;
            let writer = self.clone();
            tauri::async_runtime::spawn_blocking(move || writer.drain());
        }
        Ok(())
    }

    fn drain(&self) {
        let mut writer = self
            .writer
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        loop {
            let chunk = {
                let mut queue = self.queue();
                let Some(chunk) = queue.chunks.pop_front() else {
                    queue.draining = false;
                    if queue.error.is_some() {
                        *writer = None;
                    }
                    return;
                };
                chunk
            };
            let result = match writer.as_mut() {
                Some(writer) => writer.write_all(&chunk).and_then(|_| writer.flush()),
                None => return,
            };
            if let Err(error) = result {
                self.fail(error.to_string());
                *writer = None;
                return;
            }
            let mut queue = self.queue();
            queue.bytes = queue.bytes.saturating_sub(chunk.len());
        }
    }

    fn fail(&self, error: String) -> bool {
        let mut queue = self.queue();
        queue.chunks.clear();
        queue.bytes = 0;
        queue.error.get_or_insert(error);
        queue.draining
    }

    pub(crate) fn close(&self) {
        if !self.fail("closed".into()) {
            *self
                .writer
                .lock()
                .unwrap_or_else(|error| error.into_inner()) = None;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, Receiver, Sender};
    use std::time::{Duration, Instant};

    struct Gated {
        gate: Receiver<()>,
        written: Sender<Vec<u8>>,
    }

    impl Write for Gated {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.gate.recv().map_err(std::io::Error::other)?;
            self.written
                .send(bytes.to_vec())
                .map_err(std::io::Error::other)?;
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn a_stalled_reader_never_blocks_the_caller_and_order_is_kept() {
        let (open, gate) = channel();
        let (written, output) = channel();
        let writer = OrderedWriter::new(Gated { gate, written });
        let started = Instant::now();
        for index in 0..200u32 {
            writer.push(index.to_le_bytes().to_vec()).unwrap();
        }
        assert!(started.elapsed() < Duration::from_secs(1));
        assert!(output.try_recv().is_err());
        for index in 0..200u32 {
            open.send(()).unwrap();
            let bytes = output.recv_timeout(Duration::from_secs(5)).unwrap();
            assert_eq!(bytes, index.to_le_bytes());
        }
    }

    #[test]
    fn a_failed_write_and_a_close_reject_later_writes() {
        let (open, gate) = channel::<()>();
        let (written, _output) = channel();
        let writer = OrderedWriter::new(Gated { gate, written });
        drop(open);
        writer.push(vec![1]).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while writer.push(vec![2]).is_ok() {
            assert!(Instant::now() < deadline, "the write error never surfaced");
            std::thread::sleep(Duration::from_millis(5));
        }

        let closed = OrderedWriter::new(Vec::new());
        closed.close();
        assert!(closed.push(vec![1]).is_err());
    }

    #[test]
    fn closing_during_a_write_drops_the_writer_once_that_write_ends() {
        let (open, gate) = channel();
        let (written, output) = channel();
        let writer = OrderedWriter::new(Gated { gate, written });
        writer.push(vec![1]).unwrap();
        writer.push(vec![2]).unwrap();
        while writer.queue().chunks.len() == 2 {
            std::thread::sleep(Duration::from_millis(1));
        }
        writer.close();
        open.send(()).unwrap();
        assert_eq!(output.recv_timeout(Duration::from_secs(5)).unwrap(), [1]);
        assert_eq!(
            output.recv_timeout(Duration::from_secs(5)),
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected)
        );
    }

    #[test]
    fn the_queue_is_bounded() {
        let (_open, gate) = channel::<()>();
        let (written, _output) = channel();
        let writer = OrderedWriter::new(Gated { gate, written });
        writer.push(vec![0; MAX_QUEUED_BYTES]).unwrap();
        assert!(writer.push(vec![0]).is_err());
    }
}
