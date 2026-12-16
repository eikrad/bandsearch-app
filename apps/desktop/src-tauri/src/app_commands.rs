// The app's own IPC commands: the one list of them. `lib.rs` registers exactly
// these with `generate_handler!`, and `build.rs` (which includes this file) hands
// the names for the target being built to `tauri_build::AppManifest::commands`,
// which generates an `allow-<name>` permission for each. Tauri rejects an app
// command whose permission is not granted, so the build fails when no capability
// for the target grants one.
//
// `shared` commands run on every platform and are granted in
// `capabilities/default.json`. `desktop` commands exist only on desktop (they
// live in `desktop.rs`: secrets for the local sidecar, and the in-app updater)
// and are granted in `capabilities/desktop.json`, which is limited to the
// desktop platforms. An Android build neither registers nor permits them.
//
// Adding a command: write the `#[tauri::command]` fn, add its name below, and add
// `"allow-<name-with-dashes>"` to the matching capability file. Then build once
// and commit the regenerated `gen/schemas/`.

/// Calls the macro `$then!` with the app's command names, so a `generate_handler!`
/// and the lists of names can all be produced from this one list.
macro_rules! app_commands {
    ($then:ident) => {
        $then! {
            shared: [
                llm_config_status,
                save_api_endpoint_url,
                complete_onboarding,
            ],
            desktop: [
                save_llm_api_key,
                save_brave_api_key,
                save_turso_config,
                clear_turso_config,
                install_update,
            ],
        }
    };
}

/// Turns the command list into `(shared names, desktop names)`, for `app_commands!`.
#[allow(unused_macros)]
macro_rules! command_names {
    (shared: [$($shared:ident),* $(,)?], desktop: [$($desktop:ident),* $(,)?] $(,)?) => {
        (
            &[$(stringify!($shared)),*] as &[&str],
            &[$(stringify!($desktop)),*] as &[&str],
        )
    };
}

/// Whether a Cargo `target_os` is a mobile platform (Tauri's `mobile` cfg alias).
#[allow(dead_code)]
pub fn is_mobile_target(target_os: &str) -> bool {
    matches!(target_os, "android" | "ios")
}

/// The commands a build for `target_os` registers. Takes the Cargo target, not the
/// host's `cfg!`, because `build.rs` runs on the host while building for the phone.
#[allow(dead_code)]
pub fn commands_for_target(target_os: &str) -> Vec<&'static str> {
    let (shared, desktop): (&[&'static str], &[&'static str]) = app_commands!(command_names);
    let mut commands = shared.to_vec();
    if !is_mobile_target(target_os) {
        commands.extend_from_slice(desktop);
    }
    commands
}

/// The name Tauri's capability `platforms` field uses for a Cargo `target_os`.
#[allow(dead_code)]
pub fn capability_platform(target_os: &str) -> &str {
    match target_os {
        "macos" => "macOS",
        "ios" => "iOS",
        other => other,
    }
}
