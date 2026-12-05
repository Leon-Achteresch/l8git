#![cfg(any(target_os = "macos", target_os = "linux"))]

mod common;

use common::TestRepo;
use l8git_lib::{
    sink::{set_sink, EventSink},
    watcher,
};
use serde_json::Value;
use std::{
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};

struct Sink(mpsc::Sender<(String, String)>);

impl EventSink for Sink {
    fn emit(&self, name: &str, payload: Value) {
        if name != watcher::WORKTREE_CATALOG_EVENT {
            self.0.send((payload.as_str().unwrap_or_default().to_owned(), name.to_owned())).ok();
        }
    }
}

fn events(rx: &mpsc::Receiver<(String, String)>, key: &str, wait: Duration) -> Vec<String> {
    let deadline = Instant::now() + wait;
    let mut seen = Vec::new();
    while let Ok((path, name)) = rx.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
        if path == key {
            seen.push(name);
        }
    }
    seen
}

#[test]
fn watcher_batches_bursts_skips_ignored_paths_and_follows_linked_git_dirs() {
    let (tx, rx) = mpsc::channel();
    set_sink(Arc::new(Sink(tx)));

    let main = TestRepo::new("watch-batch-main");
    main.write(".gitignore", "*.log\n");
    main.commit("fixture.txt", "fixture\n", "initial");
    let key = main.s();
    watcher::watch_repo(key.clone()).unwrap();
    std::thread::sleep(Duration::from_millis(950));
    events(&rx, &key, Duration::ZERO);

    let started = Instant::now();
    main.write("a.txt", "a");
    main.write("b.txt", "b");
    let (_, first) = rx.recv_timeout(Duration::from_secs(6)).unwrap();
    assert_eq!(first, "repo-changed");
    assert!(started.elapsed() >= Duration::from_millis(500));
    assert!(events(&rx, &key, Duration::from_millis(1200)).is_empty());

    main.write("build.log", "noise");
    assert!(events(&rx, &key, Duration::from_millis(1500)).is_empty());

    watcher::unwatch_repo(key.clone()).unwrap();
    main.write("c.txt", "c");
    assert!(events(&rx, &key, Duration::from_millis(1500)).is_empty());

    let linked_path = common::scratch_path("watch-batch-linked");
    main.git(&["worktree", "add", "--detach", linked_path.to_str().unwrap()]);
    let linked = TestRepo::adopt(linked_path);
    let key = linked.s();
    watcher::watch_repo(key.clone()).unwrap();
    std::thread::sleep(Duration::from_millis(950));
    events(&rx, &key, Duration::ZERO);

    linked.write("fixture.txt", "stashed edit\n");
    linked.git(&["stash"]);
    let seen = events(&rx, &key, Duration::from_secs(3));
    assert!(seen.iter().any(|name| name == "repo-git-changed"), "linked stash did not refresh git state: {seen:?}");
    watcher::unwatch_repo(key).unwrap();
}
