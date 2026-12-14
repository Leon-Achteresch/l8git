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
    time::Duration,
};

struct RefreshSink(mpsc::Sender<String>);

impl EventSink for RefreshSink {
    fn emit(&self, name: &str, _payload: Value) {
        if name != watcher::WORKTREE_CATALOG_EVENT {
            self.0.send(name.to_owned()).ok();
        }
    }
}

#[test]
fn linked_worktree_index_writes_do_not_refresh_the_main_checkout() {
    let main = TestRepo::new("watch-noise-main");
    main.commit("fixture.txt", "fixture\n", "initial");
    let linked_path = common::scratch_path("watch-noise-linked");
    main.git(&["worktree", "add", "--detach", linked_path.to_str().unwrap()]);
    let linked = TestRepo::adopt(linked_path);

    let (tx, rx) = mpsc::channel();
    set_sink(Arc::new(RefreshSink(tx)));
    watcher::watch_repo(main.s()).unwrap();
    std::thread::sleep(Duration::from_millis(950));
    while rx.try_recv().is_ok() {}

    linked.write("fixture.txt", "linked edit\n");
    linked.git(&["add", "fixture.txt"]);
    linked.git(&["status"]);
    let noise = rx.recv_timeout(Duration::from_millis(1500));
    assert!(noise.is_err(), "main checkout refreshed for linked index writes: {noise:?}");

    main.write("fixture.txt", "main edit\n");
    assert_eq!(rx.recv_timeout(Duration::from_secs(6)).unwrap(), "repo-changed");
    watcher::unwatch_repo(main.s()).unwrap();
}
