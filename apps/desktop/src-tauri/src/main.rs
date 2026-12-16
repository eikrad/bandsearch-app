#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// The desktop binary. The app itself lives in the library (lib.rs), which Android
// loads directly through its mobile entry point.
fn main() {
    bandsearch_lib::run()
}
