//! build.rs must refuse the feature `panic-probe`, which makes the app crash on
//! purpose, unless BANDSEARCH_PANIC_PROBE=1 asks for it.

use std::process::{Command, Output};

/// Builds this crate as `cargo test` does, so the dependencies are there already.
fn build_with_all_features(opt_in: Option<&str>) -> Output {
    let mut cargo = Command::new(env!("CARGO"));
    cargo
        .args(["test", "--locked", "--no-run", "--lib", "--all-features"])
        .current_dir(env!("CARGO_MANIFEST_DIR"))
        .env_remove("BANDSEARCH_PANIC_PROBE");
    if let Some(value) = opt_in {
        cargo.env("BANDSEARCH_PANIC_PROBE", value);
    }
    cargo.output().expect("cargo runs")
}

#[test]
fn the_probe_needs_an_explicit_opt_in_every_time() {
    let requested = build_with_all_features(Some("1"));
    let stderr = String::from_utf8_lossy(&requested.stderr);
    assert!(requested.status.success(), "{stderr}");

    // The build above must not have opened the door for these.
    for opt_in in [None, Some("0")] {
        let refused = build_with_all_features(opt_in);
        let stderr = String::from_utf8_lossy(&refused.stderr);
        assert!(!refused.status.success(), "built without being asked: {opt_in:?}");
        assert!(stderr.contains("builds an app that crashes on purpose"), "{stderr}");
    }
}
