//! Says in the finished Android library which build it is: every build exports
//! exactly one of these symbols. scripts/verify-android-apk.ts reads them.
#![allow(non_upper_case_globals)]

#[cfg(not(feature = "panic-probe"))]
#[no_mangle]
pub static bandsearch_panic_probe_absent: u8 = 1;

#[cfg(feature = "panic-probe")]
#[no_mangle]
pub static bandsearch_panic_probe_enabled: u8 = 1;
