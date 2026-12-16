//! The Bandsearch app shell, shared by the desktop binary (main.rs) and Android,
//! which loads this library through `tauri::mobile_entry_point`. Desktop-only parts
//! (menu, updater, local API sidecar and its secrets) live in `desktop.rs`.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, State};

#[macro_use]
mod app_commands;
mod config;
#[cfg(desktop)]
mod desktop;
mod diagnostics;

use config::{BandsearchConfig, ConfigError, ConfigStore};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct LlmConfigStatus {
    has_stored_key: bool,
    has_brave_key: bool,
    onboarding_complete: bool,
    has_turso_config: bool,
    llm_key_from_env: bool,
    brave_key_from_env: bool,
    turso_from_env: bool,
    /// The stored override; blank means the platform default.
    api_endpoint_url: String,
    /// Set when the settings file could not be read; the other fields are then
    /// defaults, and the frontend must show this rather than act on them.
    config_error: Option<String>,
}

/// Returns true when the named environment variable is set to a non-blank value.
fn env_non_empty(name: &str) -> bool {
    std::env::var(name).map(|v| !v.trim().is_empty()).unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveApiEndpointUrlRequest {
    url: String,
}

/// Defensive http(s) URL check for the configured remote endpoint. The friendly,
/// user-facing validation lives in the settings controller (`new URL(...)`); this
/// is a last-resort guard so a malformed value never reaches the spawn logic.
fn is_valid_http_url(value: &str) -> bool {
    let v = value.trim();
    (v.starts_with("http://") && v.len() > "http://".len())
        || (v.starts_with("https://") && v.len() > "https://".len())
}

/// Name of the variable the API reads its LLM key from (Scaleway, ADR 0004).
const LLM_KEY_ENV: &str = "SCW_SECRET_KEY";

/// What `llm_config_status` reports for a load result. An unreadable file still
/// answers (with defaults and the error): a failed command reads to the frontend
/// as "no Tauri host" and sends it to browser storage instead.
fn config_status(loaded: Result<BandsearchConfig, ConfigError>) -> LlmConfigStatus {
    let (cfg, config_error) = match loaded {
        Ok(cfg) => (cfg, None),
        Err(error) => {
            eprintln!("[bandsearch] {error}");
            (BandsearchConfig::default(), Some(error.to_string()))
        }
    };
    let llm_in_config = !cfg.llm_api_key.trim().is_empty();
    let brave_in_config = !cfg.brave_api_key.trim().is_empty();
    let turso_in_config = !cfg.turso_database_url.trim().is_empty();

    let llm_key_from_env = !llm_in_config && env_non_empty(LLM_KEY_ENV);
    let brave_key_from_env = !brave_in_config && (env_non_empty("BRAVE_API_KEY") || env_non_empty("BRAVE_SEARCH_API_KEY"));
    let turso_from_env = !turso_in_config && env_non_empty("TURSO_DATABASE_URL");

    LlmConfigStatus {
        has_stored_key: llm_in_config || llm_key_from_env,
        has_brave_key: brave_in_config || brave_key_from_env,
        onboarding_complete: cfg.onboarding_completed,
        has_turso_config: turso_in_config || turso_from_env,
        llm_key_from_env,
        brave_key_from_env,
        turso_from_env,
        api_endpoint_url: cfg.api_endpoint_url.trim().to_string(),
        config_error,
    }
}

#[tauri::command]
fn llm_config_status(store: State<'_, ConfigStore>) -> Result<LlmConfigStatus, String> {
    Ok(config_status(store.load()))
}

#[tauri::command]
fn save_api_endpoint_url(
    app: AppHandle,
    store: State<'_, ConfigStore>,
    req: SaveApiEndpointUrlRequest,
) -> Result<(), String> {
    let trimmed = req.url.trim();
    if !trimmed.is_empty() && !is_valid_http_url(trimmed) {
        return Err("API endpoint must be an http(s) URL".into());
    }
    store.update(|cfg| cfg.api_endpoint_url = trimmed.to_string())?;
    // On desktop a remote endpoint stops the local sidecar; clearing it (blank
    // URL) restarts the sidecar with the stored keys.
    on_config_changed(&app);
    Ok(())
}

#[tauri::command]
fn complete_onboarding(store: State<'_, ConfigStore>) -> Result<(), String> {
    Ok(store.update(|cfg| cfg.onboarding_completed = true)?)
}

/// Lets the platform react to a config change made by a shared command.
#[cfg(desktop)]
fn on_config_changed(app: &AppHandle) {
    desktop::on_config_changed(app);
}

/// Nothing to reconcile on mobile: there is no local sidecar.
#[cfg(mobile)]
fn on_config_changed(_app: &AppHandle) {}

/// `generate_handler!` for the list in app_commands.rs: the shared commands
/// everywhere, the desktop ones only in a desktop build.
macro_rules! app_handler {
    (shared: [$($shared:ident),* $(,)?], desktop: [$($desktop:ident),* $(,)?] $(,)?) => {
        tauri::generate_handler![$(#[cfg(desktop)] desktop::$desktop,)* $($shared),*]
    };
}

/// Builds and runs the app. The desktop binary calls this from `main`; on Android
/// it is the library's entry point.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // First, so a panic anywhere after this reaches logcat in a release build.
    #[cfg(target_os = "android")]
    diagnostics::install_panic_hook(diagnostics::android_log_sink);

    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(app_commands!(app_handler))
        .setup(|app| {
            let config_dir = app
                .path()
                .config_dir()
                .map_err(|error| format!("no config directory for the settings file: {error}"))?;
            let store = ConfigStore::in_config_dir(&config_dir);
            eprintln!("[bandsearch] settings file: {}", store.path().display());
            app.manage(store);
            #[cfg(desktop)]
            desktop::setup(app)?;
            #[cfg(feature = "panic-test-trigger")]
            diagnostics::schedule_test_panic();
            Ok(())
        });
    #[cfg(desktop)]
    let builder = desktop::configure(builder);
    builder
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}


#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    /// Sends `command` from the main window through tauri's IPC, ACL check included.
    fn invoke_from(
        webview: &tauri::WebviewWindow<tauri::test::MockRuntime>,
        command: &str,
    ) -> Result<(), serde_json::Value> {
        tauri::test::get_ipc_response(
            webview,
            tauri::webview::InvokeRequest {
                cmd: command.into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(any(windows, target_os = "android")) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::default(),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|_| ())
    }

    /// The app on the mock runtime with this crate's real ACL (`generate_context!`
    /// carries the capabilities and the app manifest the build resolved), and a stub
    /// handler that answers every command without running it, so only the ACL
    /// decides whether a command gets through.
    fn mock_main_window() -> tauri::WebviewWindow<tauri::test::MockRuntime> {
        let app = tauri::test::mock_builder()
            .invoke_handler(|invoke| {
                invoke.resolver.resolve("reached the handler");
                true
            })
            .build(tauri::generate_context!())
            .expect("mock app must build");
        match app.get_webview_window("main") {
            Some(window) => window,
            None => tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
                .build()
                .expect("main window must build"),
        }
    }

    #[test]
    fn the_acl_lets_the_main_window_call_every_app_command() {
        let webview = mock_main_window();
        // The host is a desktop, so the mock app registers every command.
        let commands = app_commands::commands_for_target(std::env::consts::OS);
        let rejected: Vec<_> = commands
            .iter()
            .filter_map(|command| invoke_from(&webview, command).err().map(|e| (*command, e)))
            .collect();
        assert!(rejected.is_empty(), "rejected by the ACL: {rejected:#?}");
    }

    #[test]
    fn the_acl_rejects_a_command_no_permission_allows() {
        let webview = mock_main_window();
        let rejection = invoke_from(&webview, "not_an_app_command")
            .expect_err("the stub handler answers everything, so only the ACL can reject");
        assert!(
            rejection.to_string().contains("not allowed"),
            "expected an ACL rejection, got {rejection}"
        );
    }

    #[test]
    fn window_title_is_configured() {
        let conf = include_str!("../tauri.conf.json");
        let parsed: serde_json::Value =
            serde_json::from_str(conf).expect("tauri.conf.json must be valid JSON");
        let title = parsed["app"]["windows"][0]["title"]
            .as_str()
            .expect("window title must be set");
        assert_eq!(title, "Bandsearch");
    }

    #[test]
    fn product_name_is_bandsearch() {
        let conf = include_str!("../tauri.conf.json");
        let parsed: serde_json::Value =
            serde_json::from_str(conf).expect("tauri.conf.json must be valid JSON");
        let name = parsed["productName"].as_str().expect("productName must be set");
        assert_eq!(name, "Bandsearch");
    }

    #[test]
    fn env_non_empty_true_when_var_set() {
        let key = "BANDSEARCH_TEST_ENV_NON_EMPTY_SET";
        std::env::set_var(key, "value");
        assert!(env_non_empty(key));
        std::env::remove_var(key);
    }

    #[test]
    fn env_non_empty_false_when_var_absent() {
        let key = "BANDSEARCH_TEST_ENV_NON_EMPTY_ABSENT";
        std::env::remove_var(key);
        assert!(!env_non_empty(key));
    }

    #[test]
    fn env_non_empty_false_when_var_whitespace() {
        let key = "BANDSEARCH_TEST_ENV_NON_EMPTY_WS";
        std::env::set_var(key, "   ");
        assert!(!env_non_empty(key));
        std::env::remove_var(key);
    }

    #[test]
    fn is_valid_http_url_accepts_http_and_https() {
        assert!(is_valid_http_url("http://localhost:3001"));
        assert!(is_valid_http_url("https://bandsearch.onrender.com"));
        assert!(is_valid_http_url("  https://example.com  "));
    }

    #[test]
    fn is_valid_http_url_rejects_non_http_and_empty() {
        assert!(!is_valid_http_url(""));
        assert!(!is_valid_http_url("   "));
        assert!(!is_valid_http_url("ftp://example.com"));
        assert!(!is_valid_http_url("javascript:alert(1)"));
        assert!(!is_valid_http_url("http://"));
        assert!(!is_valid_http_url("https://"));
        assert!(!is_valid_http_url("bandsearch.onrender.com"));
    }

    #[test]
    fn config_round_trips_api_endpoint_url() {
        let cfg: BandsearchConfig =
            serde_json::from_str(r#"{"api_endpoint_url":"https://remote.example"}"#)
                .expect("config with api_endpoint_url must parse");
        assert_eq!(cfg.api_endpoint_url, "https://remote.example");
    }

    #[test]
    fn llm_config_status_serializes_camel_case() {
        let status = LlmConfigStatus {
            has_stored_key: false,
            has_brave_key: false,
            onboarding_complete: false,
            has_turso_config: false,
            llm_key_from_env: true,
            brave_key_from_env: false,
            turso_from_env: false,
            api_endpoint_url: "https://remote.example".to_string(),
            config_error: None,
        };
        let value = serde_json::to_value(&status).expect("status must serialize");
        assert_eq!(value["apiEndpointUrl"], "https://remote.example");
        assert_eq!(value["llmKeyFromEnv"], true);
    }

    #[test]
    fn llm_config_status_serializes_no_config_error_as_null() {
        let value = serde_json::to_value(config_status(Ok(BandsearchConfig::default()))).unwrap();
        assert_eq!(value["configError"], serde_json::Value::Null);
    }

    #[test]
    fn an_unreadable_config_still_answers_with_defaults_and_the_error() {
        let error = ConfigError::Malformed {
            path: "/cfg/bandsearch/config.json".into(),
            reason: "expected value at line 1 column 1".into(),
        };
        let value = serde_json::to_value(config_status(Err(error))).unwrap();
        assert_eq!(value["apiEndpointUrl"], "");
        assert_eq!(value["onboardingComplete"], false);
        let message = value["configError"].as_str().expect("the error reaches the frontend");
        assert!(message.contains("/cfg/bandsearch/config.json"), "{message}");
    }

    #[test]
    fn the_settings_file_stays_where_desktop_kept_it() {
        // Tauri's config_dir must be the directory dirs::config_dir() gave before
        // the split, or existing desktop users would lose their settings.
        let app = tauri::test::mock_app();
        assert_eq!(app.path().config_dir().ok(), dirs::config_dir());
    }

    #[test]
    fn android_registers_no_desktop_only_command() {
        let android = app_commands::commands_for_target("android");
        for desktop_only in [
            "save_llm_api_key",
            "save_brave_api_key",
            "save_turso_config",
            "clear_turso_config",
            "install_update",
        ] {
            assert!(!android.contains(&desktop_only), "{desktop_only} must not exist on Android");
        }
        assert_eq!(android, ["llm_config_status", "save_api_endpoint_url", "complete_onboarding"]);
    }

    #[test]
    fn desktop_registers_every_command() {
        for os in ["linux", "macos", "windows"] {
            let commands = app_commands::commands_for_target(os);
            assert!(commands.contains(&"save_llm_api_key"), "{os}");
            assert!(commands.contains(&"install_update"), "{os}");
            assert!(commands.contains(&"llm_config_status"), "{os}");
        }
    }

    #[test]
    fn capability_platform_names_match_tauri() {
        assert_eq!(app_commands::capability_platform("macos"), "macOS");
        assert_eq!(app_commands::capability_platform("ios"), "iOS");
        assert_eq!(app_commands::capability_platform("android"), "android");
        assert_eq!(app_commands::capability_platform("linux"), "linux");
    }
}
