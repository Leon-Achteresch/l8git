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

struct CatalogSink(mpsc::Sender<()>);

impl EventSink for CatalogSink {
    fn emit(&self, name: &str, _payload: Value) {
        if name == watcher::WORKTREE_CATALOG_EVENT {
            self.0.send(()).ok();
        }
    }
}

#[test]
fn the_main_checkout_reports_catalog_changes_without_waiting_for_its_slow_probe() {
    let main = TestRepo::new("watch-catalog-main");
    main.commit("fixture.txt", "fixture\n", "initial");
    let linked_path = common::scratch_path("watch-catalog-linked");
    let linked = linked_path.to_str().unwrap();

    let (tx, rx) = mpsc::channel();
    set_sink(Arc::new(CatalogSink(tx)));
    watcher::watch_repo(main.s()).unwrap();
    std::thread::sleep(Duration::from_millis(500));

    for args in [
        &["worktree", "add", "--detach", linked][..],
        &["worktree", "lock", linked],
        &["worktree", "unlock", linked],
        &["worktree", "remove", linked],
        &["worktree", "add", "--detach", linked],
    ] {
        main.git(args);
        assert_eq!(rx.recv_timeout(Duration::from_secs(6)), Ok(()), "{args:?}");
        std::thread::sleep(Duration::from_millis(950));
        while rx.try_recv().is_ok() {}
    }
    watcher::unwatch_repo(main.s()).unwrap();
    let _ = std::fs::remove_dir_all(linked_path);
}
