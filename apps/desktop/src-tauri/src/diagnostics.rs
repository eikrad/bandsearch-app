//! Release-build panic diagnostics. The release profile aborts on panic and strips
//! symbols, so without this a crash on a tester's phone leaves only a native
//! tombstone. The hook writes one line, `panicked at <file:line:col>: <message>`,
//! to Android's log (tag `bandsearch`, priority FATAL) before the abort, then hands
//! over to the previous hook (stderr, which Tauri forwards to logcat in debug).
//!
//! The line holds only what the panic says. No panic in this crate formats a key,
//! token or config value into its message; keep it that way.

// Only Android installs the hook; desktop keeps Rust's default one (stderr), and
// the unit tests below exercise the rest on the host.
#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use std::any::Any;
use std::panic::Location;

/// The tag the line is logged under: `adb logcat -s bandsearch`.
pub(crate) const LOG_TAG: &str = "bandsearch";

/// logcat cuts entries at about 4 KB; a longer message is shortened, not lost.
const MAX_REPORT_BYTES: usize = 4000;

/// The marker the test-only trigger panics with; what to look for in logcat.
pub(crate) const TEST_PANIC_MARKER: &str = "bandsearch-panic-test-marker";

/// The text of a panic payload: `panic!("...")` gives a `&str` or a `String`.
fn payload_text(payload: &dyn Any) -> &str {
    if let Some(text) = payload.downcast_ref::<&str>() {
        text
    } else if let Some(text) = payload.downcast_ref::<String>() {
        text
    } else {
        "non-string panic payload"
    }
}

/// The line written for a panic: location, message, no NUL bytes (the C log API
/// would cut there), at most MAX_REPORT_BYTES.
pub(crate) fn panic_report(location: Option<&Location<'_>>, payload: &dyn Any) -> String {
    let place = location
        .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
        .unwrap_or_else(|| "an unknown location".to_string());
    let mut report = format!("panicked at {place}: {}", payload_text(payload)).replace('\0', " ");
    if report.len() > MAX_REPORT_BYTES {
        let mut end = MAX_REPORT_BYTES;
        while !report.is_char_boundary(end) {
            end -= 1;
        }
        report.truncate(end);
    }
    report
}

/// Installs a panic hook that sends the report to `sink`, then runs the hook that
/// was installed before (so stderr output and backtraces stay as they were).
pub(crate) fn install_panic_hook(sink: fn(&str)) {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        sink(&panic_report(info.location(), info.payload()));
        previous(info);
    }));
}

/// Android's own logger (liblog, part of every NDK sysroot), not stdout: Tauri's
/// stdout/stderr forwarding is not something a release build should depend on.
#[cfg(target_os = "android")]
pub(crate) fn android_log_sink(report: &str) {
    use std::ffi::{c_char, c_int, CString};

    #[link(name = "log")]
    extern "C" {
        fn __android_log_write(prio: c_int, tag: *const c_char, text: *const c_char) -> c_int;
    }
    /// ANDROID_LOG_FATAL in <android/log.h>.
    const ANDROID_LOG_FATAL: c_int = 7;

    // panic_report removed every NUL, so neither conversion can fail.
    let (Ok(tag), Ok(text)) = (CString::new(LOG_TAG), CString::new(report)) else {
        return;
    };
    // SAFETY: both pointers are valid NUL-terminated strings for the whole call.
    unsafe {
        __android_log_write(ANDROID_LOG_FATAL, tag.as_ptr(), text.as_ptr());
    }
}

/// Test-only trigger for checking the hook on a device: a build with the
/// `panic-test-trigger` feature panics with TEST_PANIC_MARKER a few seconds after
/// start, off the main thread, once the window is up. Never in a shipped build:
/// the feature is off by default and no build script or workflow enables it
/// (test/panic-diagnostics.test.ts checks both).
#[cfg(feature = "panic-test-trigger")]
pub(crate) fn schedule_test_panic() {
    std::thread::spawn(|| {
        std::thread::sleep(std::time::Duration::from_secs(5));
        panic!("{TEST_PANIC_MARKER} v{}", env!("CARGO_PKG_VERSION"));
    });
}

/// Whether this build carries the test trigger.
pub(crate) const HAS_TEST_TRIGGER: bool = cfg!(feature = "panic-test-trigger");

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    static CAPTURED: Mutex<Vec<String>> = Mutex::new(Vec::new());
    /// Only one test may swap the process-wide panic hook at a time.
    static HOOK: Mutex<()> = Mutex::new(());

    fn capture(report: &str) {
        CAPTURED.lock().unwrap().push(report.to_string());
    }

    #[test]
    fn the_hook_sends_the_location_and_message_to_the_sink() {
        let _guard = HOOK.lock().unwrap();
        CAPTURED.lock().unwrap().clear();
        let original = std::panic::take_hook();
        std::panic::set_hook(Box::new(|_| {})); // keep the test output quiet
        install_panic_hook(capture);

        let line = line!() + 1;
        let result = std::panic::catch_unwind(|| panic!("{TEST_PANIC_MARKER} from a unit test"));

        std::panic::set_hook(original);
        assert!(result.is_err());
        let captured = CAPTURED.lock().unwrap().clone();
        assert_eq!(captured.len(), 1, "{captured:?}");
        assert!(captured[0].contains(TEST_PANIC_MARKER), "{}", captured[0]);
        assert!(captured[0].contains(&format!("src/diagnostics.rs:{line}:")), "{}", captured[0]);
    }

    #[test]
    fn a_report_has_no_nul_bytes() {
        let report = panic_report(None, &"before\0after");
        assert_eq!(report, "panicked at an unknown location: before after");
    }

    #[test]
    fn a_long_report_is_shortened_on_a_char_boundary() {
        let message = "é".repeat(3000); // 6000 bytes
        let report = panic_report(None, &message);
        assert!(report.len() <= MAX_REPORT_BYTES);
        assert!(report.len() > MAX_REPORT_BYTES - 4);
        assert!(report.ends_with('é'));
    }

    #[test]
    fn a_string_payload_is_reported() {
        let report = panic_report(None, &String::from("formatted 42"));
        assert!(report.ends_with("formatted 42"));
    }

    #[test]
    #[allow(clippy::assertions_on_constants)]
    fn a_default_build_carries_no_test_trigger() {
        // `cargo test` builds with default features, as `tauri build` does.
        assert!(!HAS_TEST_TRIGGER);
    }
}
