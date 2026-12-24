// The app's own IPC commands: the one list of them. `lib.rs` registers exactly
// these with `generate_handler!`, and `build.rs` (which includes this file)
// generates an `allow-<name>` permission for each. Tauri rejects an app command
// whose permission is not granted, so the build fails unless the capability files
// grant the target platform exactly its commands.
//
// Adding a command: write the `#[tauri::command]` fn, then
// - for every platform: add its name to `shared_commands!` and grant
//   `"allow-<name-with-dashes>"` in `capabilities/default.json`
// - for desktops only: `desktop_commands!` and `capabilities/desktop.json`

/// Calls the macro `$then!` with the commands every platform has, followed by any
/// `$extra` ones, so a `generate_handler!` and a list of names can both be produced
/// from this one list.
macro_rules! shared_commands {
    ($then:ident $(, $extra:ident)*) => {
        $then![llm_config_status, save_api_endpoint_url $(, $extra)*]
    };
}

/// The same with the commands of a desktop app: the shared ones and its own.
#[allow(unused_macros)]
macro_rules! desktop_commands {
    ($then:ident) => {
        shared_commands!(
            $then,
            save_llm_api_key,
            save_brave_api_key,
            save_turso_config,
            clear_turso_config,
            complete_onboarding,
            install_update
        )
    };
}

/// Turns a list of command idents into their names.
#[allow(unused_macros)]
macro_rules! command_names {
    ($($command:ident),* $(,)?) => {
        &[$(stringify!($command)),*]
    };
}
