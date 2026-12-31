#![cfg(all(feature = "headless", any(target_os = "macos", target_os = "linux")))]

mod common;

use common::{json, TestRepo};
use l8git_lib::{
    git,
    server::{
        dispatch::dispatch,
        state::{ConnectionHandle, DispatchCtx, ServerState},
    },
    sink::{set_sink, EventSink},
};
use serde_json::Value;
use std::{
    path::PathBuf,
    sync::{mpsc, Arc},
    time::Duration,
};

struct CatalogSink(mpsc::Sender<String>);

impl EventSink for CatalogSink {
    fn emit(&self, name: &str, payload: Value) {
        if name == "repo-worktrees-changed" {
            self.0.send(payload.as_str().unwrap().to_owned()).ok();
        }
    }
}

#[tokio::test]
async fn linked_worktree_reports_external_catalog_changes_but_stays_quiet_otherwise() {
    let parent = TestRepo::new("watch-main");
    parent.commit("fixture.txt", "fixture\n", "initial");
    let linked_path = common::scratch_path("watch-linked");
    parent.git(&["worktree", "add", "--detach", linked_path.to_str().unwrap()]);
    let linked = TestRepo::adopt(linked_path);
    assert!(linked.path.join(".git").is_file());

    struct Cleanup(Vec<PathBuf>);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            for path in &self.0 {
                let _ = std::fs::remove_dir_all(path);
            }
        }
    }
    let extras = Cleanup(
        (0..3)
            .map(|_| common::scratch_path("watch-extra"))
            .collect(),
    );
    let (tx, rx) = mpsc::channel();
    set_sink(Arc::new(CatalogSink(tx)));
    let path = linked.s();

    let state = ServerState::new("fixture".into(), [0; 32], vec![linked.path.clone()]);
    let (tx, _rx) = tokio::sync::mpsc::channel(8);
    let context = DispatchCtx::new(
        state.clone(),
        Arc::new(ConnectionHandle::new(1, tx)),
        1,
        "watch_repo",
    );
    dispatch("watch_repo", serde_json::json!({ "path": path }), &context)
        .await
        .unwrap();

    struct Watch(Arc<ServerState>, String);
    impl Drop for Watch {
        fn drop(&mut self) {
            let _ = self.0.unwatch(1, &self.1);
        }
    }
    let watch = Watch(state, path.clone());

    let quiet = |phase: &str, millis: u64| {
        assert!(
            matches!(
                rx.recv_timeout(Duration::from_millis(millis)),
                Err(mpsc::RecvTimeoutError::Timeout)
            ),
            "{phase}"
        );
    };
    let changed = |phase: &str| {
        assert_eq!(rx.recv_timeout(Duration::from_secs(6)).expect(phase), path);
    };
    let burst = |phase: &str| {
        changed(phase);
        while rx.recv_timeout(Duration::from_millis(950)).is_ok() {}
    };
    quiet("initial", 950);
    linked.write("fixture.txt", "normal edit\n");
    linked.git(&["add", "fixture.txt"]);
    quiet("edit", 950);

    for extra in &extras.0 {
        parent.git(&["worktree", "add", "--detach", extra.to_str().unwrap()]);
    }
    burst("add burst");
    let list = json(&git::list_worktrees(path.clone()).await.unwrap());
    assert_eq!(list.as_array().unwrap().len(), 5);
    quiet("add burst", 950);

    let original = &extras.0[0];
    let relocated = Cleanup(vec![common::scratch_path("watch-relocated")]);
    let moved = &relocated.0[0];
    parent.git(&["worktree", "move", original.to_str().unwrap(), moved.to_str().unwrap()]);
    changed("move with the same registration name");
    let list = git::list_worktrees(path.clone()).await.unwrap();
    let resolved = moved.canonicalize().unwrap();
    assert!(list.iter().any(|entry| PathBuf::from(&entry.path) == resolved));
    parent.git(&["worktree", "lock", "--reason", "Testing release", moved.to_str().unwrap()]);
    changed("lock");
    let list = git::list_worktrees(path.clone()).await.unwrap();
    assert!(list.iter().any(|entry| entry.is_locked && entry.lock_reason.as_deref() == Some("Testing release")));
    parent.git(&["worktree", "unlock", moved.to_str().unwrap()]);
    changed("unlock");
    let list = git::list_worktrees(path.clone()).await.unwrap();
    assert!(list.iter().all(|entry| !entry.is_locked));
    parent.git(&["worktree", "move", moved.to_str().unwrap(), original.to_str().unwrap()]);
    changed("move back");

    for extra in &extras.0 {
        parent.git(&["worktree", "remove", extra.to_str().unwrap()]);
    }
    burst("remove burst");
    let list = json(&git::list_worktrees(path.clone()).await.unwrap());
    assert_eq!(list.as_array().unwrap().len(), 2);
    quiet("remove burst and following stat probe", 3350);

    watch.0.unwatch(1, &path).unwrap();
    parent.git(&["worktree", "add", "--detach", extras.0[0].to_str().unwrap()]);
    quiet("an inactive checkout must not emit a pending catalog update", 3350);
    watch.0.watch(1, &path).unwrap();
    assert_eq!(git::list_worktrees(path.clone()).await.unwrap().len(), 3);
    parent.git(&["worktree", "remove", extras.0[0].to_str().unwrap()]);
    changed("fresh registration after returning");
}
