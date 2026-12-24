//! The Bandsearch app shell. `run` is the entry point on every platform; what
//! only a desktop can do lives in `desktop`.

use config::{is_valid_http_url, BandsearchConfig, ConfigStore, DEFAULT_API_ENDPOINT_URL};
use serde::{Deserialize, Serialize};
use tauri::{generate_handler, Manager, State};

#[macro_use]
mod app_commands;
mod config;
#[cfg(desktop)]
mod desktop;
#[cfg(any(target_os = "android", test))]
mod panic_report;
#[cfg(all(target_os = "android", feature = "panic-probe"))]
#[allow(non_upper_case_globals)]
mod panic_probe;

#[cfg(desktop)]
use desktop::*;

/// What the settings screen shows about the API that runs on this computer.
#[derive(Default)]
struct LocalApiStatus {
    port: u16,
    available: bool,
    running: bool,
    has_llm_key: bool,
    has_brave_key: bool,
    has_turso_config: bool,
    llm_key_from_env: bool,
    brave_key_from_env: bool,
    turso_from_env: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LlmConfigStatus {
    has_stored_key: bool,
    has_brave_key: bool,
    onboarding_complete: bool,
    has_turso_config: bool,
    llm_key_from_env: bool,
    brave_key_from_env: bool,
    turso_from_env: bool,
    api_base_url: String,
    default_api_endpoint_url: &'static str,
    uses_local_api: bool,
    local_api_available: bool,
    local_api_start_failed: bool,
    api_endpoint_url: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveApiEndpointUrlRequest {
    url: String,
    #[serde(default)]
    use_local_api: bool,
}

/// `local` is `None` on a platform that cannot run the API itself. Settings that
/// ask for it there are an error: neither a request to localhost nor a quiet
/// switch to the hosted server is what they say.
fn config_status(
    cfg: &BandsearchConfig,
    local: Option<LocalApiStatus>,
) -> Result<LlmConfigStatus, String> {
    if cfg.uses_local_api() && local.is_none() {
        return Err("config.json selects the local API, which this platform cannot run".into());
    }
    let local = local.unwrap_or_default();
    Ok(LlmConfigStatus {
        api_base_url: cfg.api_base_url(local.port),
        default_api_endpoint_url: DEFAULT_API_ENDPOINT_URL,
        uses_local_api: cfg.uses_local_api(),
        local_api_available: local.available,
        local_api_start_failed: cfg.uses_local_api() && !local.running,
        has_stored_key: local.has_llm_key,
        has_brave_key: local.has_brave_key,
        onboarding_complete: cfg.onboarding_completed,
        has_turso_config: local.has_turso_config,
        llm_key_from_env: local.llm_key_from_env,
        brave_key_from_env: local.brave_key_from_env,
        turso_from_env: local.turso_from_env,
        api_endpoint_url: cfg.api_endpoint_url.trim().to_string(),
    })
}

#[tauri::command]
fn llm_config_status(
    app: tauri::AppHandle,
    config: State<'_, ConfigStore>,
) -> Result<LlmConfigStatus, String> {
    let cfg = config.load()?;
    config_status(&cfg, local_api_status(&app, &cfg)?)
}

#[tauri::command(async)]
fn save_api_endpoint_url(
    app: tauri::AppHandle,
    config: State<'_, ConfigStore>,
    req: SaveApiEndpointUrlRequest,
) -> Result<(), String> {
    let trimmed = req.url.trim();
    if !trimmed.is_empty() && !is_valid_http_url(trimmed) {
        return Err("API endpoint must be an http(s) URL".into());
    }
    if req.use_local_api && (!trimmed.is_empty() || !local_api_available(&app)) {
        return Err("Local API unavailable or conflicting endpoint".into());
    }
    config.update(|cfg| {
        cfg.api_endpoint_url = trimmed.to_string();
        cfg.use_local_api = req.use_local_api;
    })?;
    // Local is now selected, even if missing keys stop the process. Reload
    // into local Settings so the user can supply them without contacting a host.
    restart_local_api(&app)
}

/// Phones cannot run the Node sidecar, so there is no local API to report,
/// choose or restart.
#[cfg(mobile)]
mod no_local_api {
    use super::{BandsearchConfig, LocalApiStatus};
    use tauri::AppHandle;

    pub fn local_api_status(
        _: &AppHandle,
        _: &BandsearchConfig,
    ) -> Result<Option<LocalApiStatus>, String> {
        Ok(None)
    }

    pub fn local_api_available(_: &AppHandle) -> bool {
        false
    }

    pub fn restart_local_api(_: &AppHandle) -> Result<(), String> {
        Ok(())
    }
}
#[cfg(mobile)]
use no_local_api::*;

fn config_store(app: &tauri::AppHandle) -> ConfigStore {
    ConfigStore::new(app.path().config_dir().map_err(|e| e.to_string()))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // First, so that it also reports a panic while the app starts.
    #[cfg(target_os = "android")]
    panic_report::install(panic_report::write_to_system_log);
    #[cfg(all(target_os = "android", feature = "panic-probe"))]
    panic_probe::start();

    let builder = tauri::Builder::default().plugin(tauri_plugin_opener::init());
    #[cfg(mobile)]
    let builder = builder.invoke_handler(shared_commands!(generate_handler));
    #[cfg(desktop)]
    let builder = desktop::configure(builder.invoke_handler(desktop_commands!(generate_handler)));

    let app = builder
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    // Before `run`, which creates the window: the page may ask for the settings
    // right away. Desktop does this in its setup, where .env is loaded first.
    #[cfg(mobile)]
    app.manage(config_store(app.handle()));
    app.run(|_, _| {});
}

#[cfg(test)]
mod tests {
    use super::*;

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
        let commands: &[&str] = desktop_commands!(command_names);
        let rejected: Vec<_> = commands
            .iter()
            .filter_map(|command| invoke_from(&webview, command).err().map(|e| (*command, e)))
            .collect();
        assert!(rejected.is_empty(), "rejected by the ACL: {rejected:#?}");
    }

    /// The app commands Tauri's own resolver lets the main window call on `target`,
    /// from the capability files and permissions this build read.
    fn commands_allowed_on(target: tauri::utils::platform::Target) -> Vec<String> {
        use tauri::utils::acl::resolved::Resolved;
        let acl = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json")))
            .expect("the ACL manifests of this build");
        let capabilities = serde_json::from_str(include_str!(concat!(env!("OUT_DIR"), "/capabilities.json")))
            .expect("the capabilities of this build");
        Resolved::resolve(&acl, capabilities, target)
            .expect("the ACL must resolve")
            .allowed_commands
            .into_iter()
            .filter(|(name, _)| !name.starts_with("plugin:"))
            .filter(|(_, grants)| grants.iter().any(|g| g.windows.iter().any(|w| w.matches("main"))))
            .map(|(name, _)| name)
            .collect()
    }

    #[test]
    fn android_may_call_only_the_two_shared_commands() {
        use tauri::utils::platform::Target;
        assert_eq!(
            commands_allowed_on(Target::Android),
            ["llm_config_status", "save_api_endpoint_url"]
        );
        for desktop in [Target::Linux, Target::MacOS, Target::Windows] {
            assert_eq!(commands_allowed_on(desktop).len(), 8, "{desktop:?}");
        }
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
    fn llm_config_status_serializes_camel_case() {
        let cfg = BandsearchConfig { api_endpoint_url: "https://remote.example".into(), ..Default::default() };
        let status = config_status(&cfg, None).unwrap();
        let value = serde_json::to_value(&status).expect("status must serialize");
        assert_eq!(value["apiEndpointUrl"], "https://remote.example");
        assert!(value["llmKeyFromEnv"].is_boolean());
        assert_eq!(value["apiBaseUrl"], "https://remote.example");
    }

    #[test]
    fn choosing_local_on_a_platform_without_it_is_an_error() {
        let cfg = BandsearchConfig { use_local_api: true, ..Default::default() };
        assert!(config_status(&cfg, None).is_err());
        // A stored server address wins over the local choice, as everywhere.
        let cfg = BandsearchConfig { api_endpoint_url: "https://remote.example".into(), ..cfg };
        assert_eq!(config_status(&cfg, None).unwrap().api_base_url, "https://remote.example");
    }
}
