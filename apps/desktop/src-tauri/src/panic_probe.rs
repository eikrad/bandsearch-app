//! A test build that panics on purpose, to see on a real phone what
//! `panic_report` leaves in the system log. Never for users: the feature is off by
//! default, build.rs refuses it without BANDSEARCH_PANIC_PROBE=1, and
//! scripts/verify-android-apk.ts recognizes such an APK by the symbol below.

use std::time::Duration;

/// Exported only so that the finished library shows which build it is.
#[no_mangle]
pub static bandsearch_panic_probe_enabled: u8 = 1;

/// Panics on a background thread once the app has had time to appear.
pub fn start() {
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(5));
        std::panic::panic_any(crate::panic_report::PROBE_MARKER);
    });
}
