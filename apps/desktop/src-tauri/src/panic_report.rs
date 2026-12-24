//! Reports a Rust panic to the Android system log, where nothing else keeps it.
//!
//! The default hook writes to stderr, which another thread forwards to the log: a
//! release build aborts first. And both the default hook and the abort itself
//! record the panic text, which may contain a login token or a question. So this
//! hook writes one line without that text and then ends the process itself.

use std::ffi::CStr;
use std::fmt::{self, Write};

/// The one panic text that may be logged: the test build's own.
#[cfg(feature = "panic-probe")]
pub const PROBE_MARKER: &str = "bandsearch-panic-probe";

/// Replaces the panic hook. `write` runs on the panicking thread.
///
/// Where a panic unwinds (tests, debug builds) the hook returns, because the
/// panic may still be caught.
pub fn install(write: fn(&CStr)) {
    std::panic::set_hook(Box::new(move |info| {
        let mut line = Line::new();
        let _ = write!(line, "rust-panic app={} at ", env!("CARGO_PKG_VERSION"));
        match info.location() {
            Some(at) => {
                line.push(last_bytes(without_build_path(at.file()), Line::MAX_FILE));
                let _ = write!(line, ":{}:{}", at.line(), at.column());
            }
            None => line.push(b"unknown"),
        }
        #[cfg(feature = "panic-probe")]
        if info.payload().downcast_ref::<&str>() == Some(&PROBE_MARKER) {
            let _ = write!(line, " {PROBE_MARKER}");
        }
        write(line.as_c_str());
        // Not left to the runtime, which would store the panic text as the abort message.
        #[cfg(panic = "abort")]
        std::process::abort();
    }));
}

#[cfg(target_os = "android")]
pub fn write_to_system_log(line: &CStr) {
    use std::ffi::{c_char, c_int};
    #[link(name = "log")]
    extern "C" {
        fn __android_log_write(priority: c_int, tag: *const c_char, text: *const c_char) -> c_int;
    }
    const ANDROID_LOG_ERROR: c_int = 6;
    // SAFETY: both pointers come from a CStr and are only read during the call.
    unsafe { __android_log_write(ANDROID_LOG_ERROR, c"Bandsearch".as_ptr(), line.as_ptr()) };
}

/// Cuts the build machine's directories, which name its user, off a source path.
fn without_build_path(file: &str) -> &str {
    let absolute = file.starts_with(['/', '\\']) || file.contains(':');
    if !absolute {
        return file;
    }
    // ~/.cargo/registry/src/<index>/<crate>-<version>/src/…
    if let Some((_, (_index, source))) = file
        .rsplit_once("/registry/src/")
        .and_then(|(home, rest)| Some((home, rest.split_once('/')?)))
    {
        return source;
    }
    // /rustc/<commit>/library/…
    if let Some((_commit, source)) = file
        .strip_prefix("/rustc/")
        .and_then(|rest| rest.split_once('/'))
    {
        return source;
    }
    file.rsplit(['/', '\\']).next().unwrap_or("unknown")
}

fn last_bytes(text: &str, max: usize) -> &[u8] {
    let bytes = text.as_bytes();
    &bytes[bytes.len().saturating_sub(max)..]
}

/// A log line on the stack: a panic may come from a failed allocation. What does
/// not fit is dropped, and it holds printable ASCII only, so the zeroed rest of
/// the buffer always ends the C string.
struct Line {
    bytes: [u8; 256],
    len: usize,
}

impl Line {
    /// Leaves room for the version before the file and the position after it.
    const MAX_FILE: usize = 160;

    fn new() -> Self {
        Self { bytes: [0; 256], len: 0 }
    }

    fn push(&mut self, text: &[u8]) {
        let end = self.bytes.len() - 1;
        for (slot, byte) in self.bytes[self.len..end].iter_mut().zip(text) {
            *slot = if matches!(byte, b' '..=b'~') { *byte } else { b'?' };
            self.len += 1;
        }
    }

    fn as_c_str(&self) -> &CStr {
        CStr::from_bytes_until_nul(&self.bytes).unwrap_or(c"rust-panic")
    }
}

impl fmt::Write for Line {
    fn write_str(&mut self, text: &str) -> fmt::Result {
        self.push(text.as_bytes());
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;
    use std::thread::{self, ThreadId};

    static LINES: Mutex<Vec<(ThreadId, String)>> = Mutex::new(Vec::new());
    static HOOK: Mutex<()> = Mutex::new(());

    fn record(line: &CStr) {
        let line = line.to_str().expect("ASCII").to_owned();
        LINES.lock().unwrap().push((thread::current().id(), line));
    }

    /// Runs `panics` on a thread of its own, as most panics in the app would, with
    /// the hook installed. Returns what the hook wrote there.
    fn lines_of(panics: fn()) -> Vec<String> {
        let _one_at_a_time = HOOK.lock().unwrap_or_else(|e| e.into_inner());
        let default_hook = std::panic::take_hook();
        install(record);
        let thread = thread::spawn(panics);
        let id = thread.thread().id();
        let result = thread.join();
        std::panic::set_hook(default_hook);
        assert!(result.is_err(), "the panic must reach the caller where it unwinds");
        let lines = LINES.lock().unwrap();
        lines.iter().filter(|(from, _)| *from == id).map(|(_, line)| line.clone()).collect()
    }

    fn assert_only_version_and_place(lines: &[String]) {
        let [line] = lines else { panic!("expected one line, got {lines:?}") };
        let start = concat!("rust-panic app=", env!("CARGO_PKG_VERSION"), " at ", file!(), ":");
        let position = line.strip_prefix(start).unwrap_or_else(|| panic!("unexpected line: {line}"));
        let numbers: Vec<_> = position.split(':').map(str::parse::<u32>).collect();
        assert!(matches!(numbers[..], [Ok(_), Ok(_)]), "unexpected line: {line}");
    }

    #[test]
    fn a_panic_is_reported_without_its_text() {
        assert_only_version_and_place(&lines_of(|| panic!("canary-literal")));
        assert_only_version_and_place(&lines_of(|| {
            panic!("canary {}", std::hint::black_box("formatted"))
        }));
        assert_only_version_and_place(&lines_of(|| {
            Err::<(), _>(std::hint::black_box("canary-error")).expect("canary-expect")
        }));
        assert_only_version_and_place(&lines_of(|| panic!("canary\0nul")));
        assert_only_version_and_place(&lines_of(|| panic!("{}", "canary".repeat(10_000))));
        assert_only_version_and_place(&lines_of(|| std::panic::panic_any(7_u8)));
    }

    #[test]
    fn a_caught_panic_does_not_end_the_program() {
        let lines = lines_of(|| {
            assert!(std::panic::catch_unwind(|| panic!("first")).is_err());
            panic!("second");
        });
        assert_eq!(lines.len(), 2, "{lines:?}");
    }

    #[cfg(feature = "panic-probe")]
    #[test]
    fn the_probe_build_names_exactly_its_own_panic() {
        let lines = lines_of(|| std::panic::panic_any(PROBE_MARKER));
        assert!(lines[0].ends_with(" bandsearch-panic-probe"), "{lines:?}");
        assert_only_version_and_place(&lines_of(|| panic!("bandsearch-panic-probe canary")));
    }

    #[test]
    fn the_place_does_not_name_directories_of_the_build_machine() {
        for (file, reported) in [
            ("src/config.rs", "src/config.rs"),
            (
                "/home/someone/.cargo/registry/src/index.crates.io-1949cf8c/tauri-2.12.7/src/app.rs",
                "tauri-2.12.7/src/app.rs",
            ),
            ("/rustc/0123abcd/library/core/src/option.rs", "library/core/src/option.rs"),
            ("/home/someone/project/target/release/build/x/out/generated.rs", "generated.rs"),
            (r"C:\Users\someone\.cargo\registry\src\index\tao-0.37.3\src\lib.rs", "lib.rs"),
        ] {
            assert_eq!(without_build_path(file), reported);
        }
    }

    #[test]
    fn a_line_that_does_not_fit_is_cut_and_still_ends() {
        let mut line = Line::new();
        line.push(b"a\0b\n");
        line.push("é".as_bytes());
        assert_eq!(line.as_c_str(), c"a?b???");
        line.push(&[b'x'; 1000]);
        assert_eq!(line.as_c_str().to_bytes().len(), 255);
        // Of a long path the end counts.
        assert_eq!(last_bytes("a/long/file.rs", 7), b"file.rs");
    }
}
