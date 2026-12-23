use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

const SWEEP_EVERY: Duration = Duration::from_secs(60);
pub(crate) const UNUSED_FOR: Duration = Duration::from_secs(10 * 60);

static SCHEDULED: AtomicBool = AtomicBool::new(false);

const CACHES: &[fn() -> bool] = &[
    crate::git::sweep_search_cache,
    crate::git::sweep_stats_cache,
    crate::git::sweep_history_cache,
    crate::capability_market::sweep_caches,
    crate::hub::sweep_replies,
    crate::pr::sweep_patch_caches,
];

pub(crate) fn schedule() {
    if SCHEDULED.swap(true, Ordering::SeqCst) {
        return;
    }
    let spawned = std::thread::Builder::new()
        .name("l8git-cache-sweep".into())
        .spawn(|| loop {
            std::thread::sleep(SWEEP_EVERY);
            SCHEDULED.store(false, Ordering::SeqCst);
            let in_use = CACHES.iter().fold(false, |in_use, sweep| sweep() | in_use);
            if !in_use || SCHEDULED.swap(true, Ordering::SeqCst) {
                return;
            }
        });
    if spawned.is_err() {
        SCHEDULED.store(false, Ordering::SeqCst);
    }
}
