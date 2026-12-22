use std::sync::Arc;

use axum::body::Bytes;
use serde_json::Value;
use tokio::sync::broadcast;

use crate::server::state::{Outgoing, ServerState};

pub struct BroadcastSink {
    events: broadcast::Sender<Bytes>,
}

impl crate::sink::EventSink for BroadcastSink {
    fn emit(&self, name: &str, payload: Value) {
        // Catalog notifications drive the local worktree panel.
        if name == crate::watcher::WORKTREE_CATALOG_EVENT {
            return;
        }
        let _ = self.events.send(Outgoing::Event { name, payload: &payload }.encode());
    }
}

pub fn install(state: &Arc<ServerState>) {
    crate::sink::set_sink(Arc::new(BroadcastSink {
        events: state.events.clone(),
    }));
}
