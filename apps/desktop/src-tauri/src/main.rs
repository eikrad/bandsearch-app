#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
use tauri::{generate_handler, Emitter, Manager, State, WindowEvent};
use tauri_plugin_updater::UpdaterExt;

#[macro_use]
mod app_commands;
mod config;

use config::{
    is_valid_http_url, random_hex, BandsearchConfig, ConfigStore, DEFAULT_API_ENDPOINT_URL,
};

struct ApiProcess(Mutex<Option<Child>>);

#[derive(Clone)]
struct WorkspaceRoot(PathBuf);

const API_ENTRY: &str = "services/api/src/server.ts";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UpdateAvailablePayload {
    version: String,
    can_auto_install: bool,
}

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
    api_base_url: String,
    default_api_endpoint_url: &'static str,
    uses_local_api: bool,
    local_api_available: bool,
    local_api_start_failed: bool,
    api_endpoint_url: String,
}

/// Returns true when the named environment variable is set to a non-blank value.
fn env_non_empty(name: &str) -> bool {
    std::env::var(name).map(|v| !v.trim().is_empty()).unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveLlmApiKeyRequest {
    api_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveBraveApiKeyRequest {
    api_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveTursoConfigRequest {
    database_url: String,
    auth_token: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveApiEndpointUrlRequest {
    url: String,
    #[serde(default)]
    use_local_api: bool,
}

fn llm_key_for_spawn(cfg: &BandsearchConfig) -> Option<String> {
    let trimmed = cfg.llm_api_key.trim();
    if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
}

fn brave_key_for_spawn(cfg: &BandsearchConfig) -> Option<String> {
    let trimmed = cfg.brave_api_key.trim();
    if !trimmed.is_empty() {
        return Some(trimmed.to_string());
    }
    // Fall back to env aliases so BRAVE_SEARCH_API_KEY in .env also works
    for name in &["BRAVE_API_KEY", "BRAVE_SEARCH_API_KEY"] {
        if let Ok(v) = std::env::var(name) {
            let v = v.trim().to_string();
            if !v.is_empty() { return Some(v); }
        }
    }
    None
}

/// Returns a stable JWT secret for the API sidecar.
/// Priority: JWT_SECRET env var → stored config value → generate + persist.
fn ensure_jwt_secret(from_env: Option<String>, config: &ConfigStore) -> Result<String, String> {
    if let Some(secret) = from_env.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
        return Ok(secret);
    }
    config.update(|cfg| {
        if cfg.jwt_secret.trim().is_empty() {
            cfg.jwt_secret = random_hex();
        }
        cfg.jwt_secret.trim().to_string()
    })
}

fn turso_for_spawn(cfg: &BandsearchConfig) -> (Option<String>, Option<String>) {
    let url = cfg.turso_database_url.trim().to_string();
    let token = cfg.turso_auth_token.trim().to_string();
    let url_opt = if url.is_empty() { None } else { Some(url) };
    let token_opt = if token.is_empty() { None } else { Some(token) };
    (url_opt, token_opt)
}

/// Anything already listening would receive the login token and passwords meant
/// for our own API. Connecting, unlike binding, also finds wildcard listeners.
fn ensure_port_free(port: u16) -> Result<(), String> {
    for ip in [IpAddr::from(Ipv4Addr::LOCALHOST), IpAddr::from(Ipv6Addr::LOCALHOST)] {
        if TcpStream::connect_timeout(&SocketAddr::new(ip, port), Duration::from_secs(1)).is_ok() {
            return Err(format!("Port {port} is already in use"));
        }
    }
    Ok(())
}

fn wait_for_api_tcp(child: &mut Child, port: u16) -> Result<(), String> {
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .expect("valid listen addr");
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if let Some(status) = child.try_wait().map_err(|e| e.to_string())? {
            return Err(format!("Local API exited before listening: {status}"));
        }
        if TcpStream::connect(addr).is_ok() {
            eprintln!("[bandsearch] API TCP ready on port {port}");
            return Ok(());
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    // Still alive, only slow: leave it running. Connecting keeps polling.
    eprintln!("[bandsearch] API not listening on port {port} after 30s, still starting");
    Ok(())
}

/// Returns the expected filename of the bundled Node sidecar for the current platform.
/// `env!("TARGET")` is the full Rust target triple baked in at compile time (e.g.
/// `x86_64-unknown-linux-gnu`, `x86_64-pc-windows-msvc`), matching the name Tauri's
/// bundler uses for the sidecar placed next to the executable.
fn sidecar_name() -> String {
    if cfg!(target_os = "windows") {
        format!("node-{}.exe", env!("TARGET"))
    } else {
        format!("node-{}", env!("TARGET"))
    }
}

/// Resolves the Node binary to use for spawning the API server.
/// Prefers a bundled sidecar binary placed next to the executable by `tauri build`;
/// falls back to the system `node` for dev and CI.
fn resolve_node_binary_in(exe_dir: &Path) -> String {
    let candidate = exe_dir.join(sidecar_name());
    if candidate.exists() {
        candidate.to_string_lossy().into_owned()
    } else {
        "node".to_string()
    }
}

fn resolve_node_binary() -> String {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(dir) = exe.parent() {
            return resolve_node_binary_in(dir);
        }
    }
    "node".to_string()
}

fn api_spawn_args(workspace_root: &Path) -> (String, Vec<String>) {
    let server_path = workspace_root.join(API_ENTRY);
    (
        resolve_node_binary(),
        vec![
            "--import".to_string(),
            "tsx".to_string(),
            server_path.to_string_lossy().into_owned(),
        ],
    )
}

/// Load a `.env` file into the current process environment without overriding existing vars.
fn load_dotenv(workspace_root: &Path) {
    let path = workspace_root.join(".env");
    let Ok(contents) = std::fs::read_to_string(&path) else { return };
    for line in contents.lines() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') { continue; }
        if let Some((key, value)) = line.split_once('=') {
            let key = key.trim();
            let value = value.trim().trim_matches('"').trim_matches('\'');
            if std::env::var(key).is_err() {
                std::env::set_var(key, value);
            }
        }
    }
}

/// Walk up from `start` until we find the repo root that contains `services/api/src/server.ts`.
fn resolve_workspace_root_from(start: &Path) -> Option<PathBuf> {
    for ancestor in start.ancestors() {
        if ancestor.join(API_ENTRY).is_file() {
            return Some(ancestor.to_path_buf());
        }
    }
    None
}

/// Prefer stable discovery from the executable path so release GUI launches do not rely on
/// `current_dir()` (which varies and causes SQLite to open different `bandsearch.db` files).
fn resolve_workspace_root() -> PathBuf {
    if let Ok(exe) = std::env::current_exe() {
        if let Some(root) = resolve_workspace_root_from(&exe) {
            return root;
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn absolute_bandsearch_db_path(workspace_root: &Path) -> String {
    let normalized_root = workspace_root.canonicalize().unwrap_or_else(|_| workspace_root.to_path_buf());
    normalized_root
        .join("bandsearch.db")
        .to_string_lossy()
        .into_owned()
}

/// Name of the variable the API reads its LLM key from (Scaleway, ADR 0004).
const LLM_KEY_ENV: &str = "SCW_SECRET_KEY";

/// The keys the local API sidecar is started with; blank values are left out
/// so the API's own .env or defaults apply.
fn sidecar_env(
    llm_key: Option<&str>,
    brave_key: Option<&str>,
    turso_url: Option<&str>,
    turso_token: Option<&str>,
) -> Vec<(&'static str, String)> {
    let mut env = Vec::new();
    let mut push = |name: &'static str, value: Option<&str>| {
        if let Some(v) = value {
            let t = v.trim();
            if !t.is_empty() {
                env.push((name, t.to_string()));
            }
        }
    };
    push(LLM_KEY_ENV, llm_key);
    push("BRAVE_API_KEY", brave_key);
    push("TURSO_DATABASE_URL", turso_url);
    let has_url = turso_url.map(|u| !u.trim().is_empty()).unwrap_or(false);
    if has_url {
        push("PREFERENCE_STORE", Some("turso"));
        push("TURSO_AUTH_TOKEN", turso_token);
    }
    env
}

fn spawn_api_child(
    workspace_root: &Path,
    llm_key: Option<&str>,
    brave_key: Option<&str>,
    turso_url: Option<&str>,
    turso_token: Option<&str>,
    jwt_secret: &str,
) -> Result<Child, std::io::Error> {
    let (binary, args) = api_spawn_args(workspace_root);
    let mut cmd = Command::new(&binary);
    cmd.args(&args).current_dir(workspace_root);
    cmd.env("DATABASE_PATH", absolute_bandsearch_db_path(workspace_root));
    cmd.env("JWT_SECRET", jwt_secret);
    for (name, value) in sidecar_env(llm_key, brave_key, turso_url, turso_token) {
        cmd.env(name, value);
    }
    cmd.spawn()
}

fn api_listen_port() -> u16 {
    std::env::var("PORT")
        .ok()
        .and_then(|s| s.parse().ok())
        .unwrap_or(3001)
}

/// Stops the running API sidecar child, if any.
fn stop_api_sidecar(slot: &mut Option<Child>) {
    if let Some(mut child) = slot.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

/// Setup and every configuration change apply the same sidecar decision.
///
/// Holding the process slot throughout makes overlapping restarts queue up. Each
/// reads the settings only once it is its turn, so the last one to run applies the
/// last save, and an earlier Local choice cannot come back.
fn reconcile_sidecar(api: &ApiProcess, root: &Path, config: &ConfigStore) -> Result<(), String> {
    let mut slot = api.0.lock().map_err(|e| e.to_string())?;
    stop_api_sidecar(&mut slot);
    let cfg = config.load()?;
    if !cfg.uses_local_api() {
        return Ok(());
    }
    if !root.join(API_ENTRY).is_file() {
        return Err("Local API sources missing".into());
    }
    ensure_port_free(api_listen_port())?;
    let jwt = ensure_jwt_secret(std::env::var("JWT_SECRET").ok(), config)?;
    let (url, token) = turso_for_spawn(&cfg);
    let mut child = spawn_api_child(
        root,
        llm_key_for_spawn(&cfg).as_deref(),
        brave_key_for_spawn(&cfg).as_deref(),
        url.as_deref(),
        token.as_deref(),
        &jwt,
    ).map_err(|e| e.to_string())?;
    if let Err(error) = wait_for_api_tcp(&mut child, api_listen_port()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    *slot = Some(child);
    Ok(())
}

/// For the save commands: the value is stored by now, only the start can fail.
fn restart_sidecar(api: &ApiProcess, root: &Path, config: &ConfigStore) -> Result<(), String> {
    reconcile_sidecar(api, root, config).map_err(|e| {
        eprintln!("[bandsearch] {e}");
        "local_api_start_failed".to_string()
    })
}

/// Whether this build can install an update in place. macOS ships no signed
/// updater artifact (see the auto-update plan's deviations), so its banner is
/// informational only. Single source of truth for the payload and its test.
fn can_auto_install() -> bool {
    cfg!(not(target_os = "macos"))
}

/// Checks the configured updater endpoint once and, on a hit, emits `update-available`
/// with the new version and whether this platform can auto-install it.
async fn check_for_update_and_notify(app: tauri::AppHandle) {
    let Ok(updater) = app.updater() else {
        eprintln!("[bandsearch] updater unavailable");
        return;
    };
    match updater.check().await {
        Ok(Some(update)) => {
            let payload = UpdateAvailablePayload {
                version: update.version,
                can_auto_install: can_auto_install(),
            };
            if let Err(e) = app.emit("update-available", payload) {
                eprintln!("[bandsearch] failed to emit update-available: {e}");
            }
        }
        Ok(None) => {}
        Err(e) => eprintln!("[bandsearch] update check failed: {e}"),
    }
}

fn build_app_menu(app: &tauri::AppHandle) -> tauri::Result<Menu<tauri::Wry>> {
    let quit = PredefinedMenuItem::quit(app, Some("Quit Bandsearch"))?;
    let about = PredefinedMenuItem::about(app, Some("About Bandsearch"), None)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let app_submenu = Submenu::with_items(app, "Bandsearch", true, &[&about, &separator, &quit])?;
    Menu::with_items(app, &[&app_submenu])
}

#[tauri::command]
fn llm_config_status(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    config: State<'_, ConfigStore>,
) -> Result<LlmConfigStatus, String> {
    // A sidecar that died after starting is reported too.
    let running = api.0.lock().map_err(|e| e.to_string())?
        .as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)));
    Ok(config_status(&config.load()?, &workspace.0, running))
}

fn config_status(cfg: &BandsearchConfig, root: &Path, running: bool) -> LlmConfigStatus {
    let llm_in_config = !cfg.llm_api_key.trim().is_empty();
    let brave_in_config = !cfg.brave_api_key.trim().is_empty();
    let turso_in_config = !cfg.turso_database_url.trim().is_empty();

    let llm_key_from_env = !llm_in_config && env_non_empty(LLM_KEY_ENV);
    let brave_key_from_env = !brave_in_config && (env_non_empty("BRAVE_API_KEY") || env_non_empty("BRAVE_SEARCH_API_KEY"));
    let turso_from_env = !turso_in_config && env_non_empty("TURSO_DATABASE_URL");

    LlmConfigStatus {
        api_base_url: cfg.api_base_url(api_listen_port()),
        default_api_endpoint_url: DEFAULT_API_ENDPOINT_URL,
        uses_local_api: cfg.uses_local_api(),
        local_api_available: root.join(API_ENTRY).is_file(),
        local_api_start_failed: cfg.uses_local_api() && !running,
        has_stored_key: llm_in_config || llm_key_from_env,
        has_brave_key: brave_in_config || brave_key_from_env,
        onboarding_complete: cfg.onboarding_completed,
        has_turso_config: turso_in_config || turso_from_env,
        llm_key_from_env,
        brave_key_from_env,
        turso_from_env,
        api_endpoint_url: cfg.api_endpoint_url.trim().to_string(),
    }
}

#[tauri::command(async)]
fn save_llm_api_key(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    config: State<'_, ConfigStore>,
    req: SaveLlmApiKeyRequest,
) -> Result<(), String> {
    let trimmed = req.api_key.trim();
    if trimmed.is_empty() {
        return Err("API key is empty".into());
    }
    config.update(|cfg| {
        cfg.llm_api_key = trimmed.to_string();
        cfg.onboarding_completed = true;
    })?;
    restart_sidecar(&api, &workspace.0, &config)
}

#[tauri::command(async)]
fn save_brave_api_key(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    config: State<'_, ConfigStore>,
    req: SaveBraveApiKeyRequest,
) -> Result<(), String> {
    let trimmed = req.api_key.trim();
    if trimmed.is_empty() {
        return Err("Brave API key is empty".into());
    }
    config.update(|cfg| cfg.brave_api_key = trimmed.to_string())?;
    restart_sidecar(&api, &workspace.0, &config)
}

#[tauri::command(async)]
fn save_turso_config(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    config: State<'_, ConfigStore>,
    req: SaveTursoConfigRequest,
) -> Result<(), String> {
    let url = req.database_url.trim();
    if url.is_empty() {
        return Err("database URL is empty".into());
    }
    config.update(|cfg| {
        cfg.turso_database_url = url.to_string();
        cfg.turso_auth_token = req.auth_token.trim().to_string();
    })?;
    restart_sidecar(&api, &workspace.0, &config)
}

#[tauri::command(async)]
fn clear_turso_config(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    config: State<'_, ConfigStore>,
) -> Result<(), String> {
    config.update(|cfg| {
        cfg.turso_database_url.clear();
        cfg.turso_auth_token.clear();
    })?;
    restart_sidecar(&api, &workspace.0, &config)
}

#[tauri::command(async)]
fn save_api_endpoint_url(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    config: State<'_, ConfigStore>,
    req: SaveApiEndpointUrlRequest,
) -> Result<(), String> {
    let trimmed = req.url.trim();
    if !trimmed.is_empty() && !is_valid_http_url(trimmed) {
        return Err("API endpoint must be an http(s) URL".into());
    }
    if req.use_local_api && (!trimmed.is_empty() || !workspace.0.join(API_ENTRY).is_file()) {
        return Err("Local API unavailable or conflicting endpoint".into());
    }
    config.update(|cfg| {
        cfg.api_endpoint_url = trimmed.to_string();
        cfg.use_local_api = req.use_local_api;
    })?;
    // Local is now selected, even if missing keys stop the process. Reload
    // into local Settings so the user can supply them without contacting a host.
    restart_sidecar(&api, &workspace.0, &config)
}

#[tauri::command]
fn complete_onboarding(config: State<'_, ConfigStore>) -> Result<(), String> {
    config.update(|cfg| cfg.onboarding_completed = true)
}

/// Re-checks for an update (rather than trusting the earlier `update-available` event)
/// so install always acts on a fresh, signature-verified release.
#[tauri::command]
async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
    let updater = app.updater().map_err(|e| e.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no update available".to_string())?;
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|e| e.to_string())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(app_commands!(generate_handler))
        .setup(|app| {
            let menu = build_app_menu(&app.handle())?;
            app.set_menu(menu)?;

            let workspace_root = resolve_workspace_root();
            load_dotenv(&workspace_root);
            eprintln!("[bandsearch] workspace_root: {}", workspace_root.display());
            eprintln!(
                "[bandsearch] DATABASE_PATH: {}",
                absolute_bandsearch_db_path(&workspace_root)
            );

            // Spawned before reconcile_sidecar, which blocks this thread in
            // wait_for_api_tcp for as long as the Node sidecar takes to listen.
            // The check needs no managed state, so starting it first lets the
            // network round trip overlap that wait instead of queueing behind it.
            // Event-driven, not polled: one check per launch is enough for a
            // tester-facing notification, and it keeps the untestable surface
            // (the actual network round trip) to a single spawned task.
            tauri::async_runtime::spawn(check_for_update_and_notify(app.handle().clone()));

            // After .env, which may move the config directory (XDG_CONFIG_HOME).
            let config = ConfigStore::new(app.path().config_dir().map_err(|e| e.to_string()));
            let api = ApiProcess(Mutex::new(None));
            // Keep the window alive so the webview can explain a broken config.
            if let Err(e) = reconcile_sidecar(&api, &workspace_root, &config) {
                eprintln!("[bandsearch] API setup failed: {e}");
            }

            app.manage(config);
            app.manage(api);
            app.manage(WorkspaceRoot(workspace_root));

            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                if window.label() == "main" {
                    if let Some(state) = window.try_state::<ApiProcess>() {
                        if let Ok(mut slot) = state.0.lock() {
                            stop_api_sidecar(&mut slot);
                        }
                    }
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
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
        let commands: &[&str] = app_commands!(command_names);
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
    fn api_spawn_args_points_to_server_js() {
        let root = PathBuf::from("/workspace");
        let (binary, args) = api_spawn_args(&root);
        assert_eq!(binary, "node");
        assert_eq!(args.len(), 3);
        assert_eq!(args[0], "--import");
        assert_eq!(args[1], "tsx");
        assert!(
            args[2].ends_with("services/api/src/server.ts"),
            "expected server.ts path, got: {}",
            args[2]
        );
    }

    #[test]
    fn api_spawn_args_binary_is_node() {
        let root = PathBuf::from("/any/root");
        let (binary, _) = api_spawn_args(&root);
        assert_eq!(binary, "node");
    }

    #[test]
    fn sidecar_name_reflects_current_os() {
        let name = sidecar_name();
        if cfg!(target_os = "windows") {
            assert!(name.ends_with(".exe"), "Windows sidecar must end with .exe, got: {name}");
            assert!(name.contains("windows"), "Windows sidecar must contain 'windows', got: {name}");
        } else if cfg!(target_os = "macos") {
            assert!(!name.ends_with(".exe"), "macOS sidecar must not end with .exe");
            assert!(name.contains("darwin"), "macOS sidecar must contain 'darwin', got: {name}");
        } else {
            assert!(!name.ends_with(".exe"), "Linux sidecar must not end with .exe");
            assert!(name.contains("linux"), "Linux sidecar must contain 'linux', got: {name}");
        }
    }

    #[test]
    fn resolve_node_binary_falls_back_to_system_node_when_no_sidecar() {
        let dir = std::env::temp_dir().join("bandsearch_test_no_sidecar");
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let binary = resolve_node_binary_in(&dir);
        assert_eq!(binary, "node", "should fall back to system node when sidecar absent");
    }

    #[test]
    fn resolve_node_binary_returns_sidecar_path_when_binary_exists() {
        let dir = std::env::temp_dir().join("bandsearch_test_sidecar");
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let sidecar = dir.join(sidecar_name());
        std::fs::write(&sidecar, b"").expect("write dummy sidecar");
        let binary = resolve_node_binary_in(&dir);
        assert_eq!(
            binary,
            sidecar.to_string_lossy(),
            "should return the sidecar path when binary exists",
        );
        let _ = std::fs::remove_file(&sidecar);
    }

    #[test]
    fn tauri_conf_has_external_bin_for_node_sidecar() {
        let conf = include_str!("../tauri.conf.json");
        let parsed: serde_json::Value =
            serde_json::from_str(conf).expect("tauri.conf.json must be valid JSON");
        let external_bin = parsed["bundle"]["externalBin"]
            .as_array()
            .expect("bundle.externalBin must be an array");
        assert!(
            external_bin.iter().any(|e| e.as_str() == Some("binaries/node")),
            "bundle.externalBin must contain 'binaries/node'",
        );
    }

    #[test]
    fn tauri_conf_enables_updater_artifacts_and_pubkey() {
        let conf = include_str!("../tauri.conf.json");
        let parsed: serde_json::Value =
            serde_json::from_str(conf).expect("tauri.conf.json must be valid JSON");
        assert_eq!(
            parsed["bundle"]["createUpdaterArtifacts"].as_bool(),
            Some(true),
            "bundle.createUpdaterArtifacts must be true for signed releases",
        );
        let pubkey = parsed["plugins"]["updater"]["pubkey"]
            .as_str()
            .expect("plugins.updater.pubkey must be a string");
        assert!(!pubkey.trim().is_empty(), "plugins.updater.pubkey must not be empty");
        let endpoints = parsed["plugins"]["updater"]["endpoints"]
            .as_array()
            .expect("plugins.updater.endpoints must be an array");
        assert!(
            endpoints.iter().any(|e| e
                .as_str()
                .is_some_and(|u| u.contains("releases/latest/download/latest.json"))),
            "plugins.updater.endpoints must include GitHub latest.json",
        );
    }

    #[test]
    fn resolve_workspace_root_from_finds_repo_from_cargo_manifest_dir() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let root = resolve_workspace_root_from(&manifest_dir).expect("repo root next to this crate");
        assert!(
            root.join("services").join("api").join("src").join("server.ts").is_file(),
            "expected services/api/src/server.ts under {:?}",
            root
        );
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
    fn an_exited_child_fails_without_waiting_for_the_tcp_deadline() {
        let mut child = Command::new(std::env::current_exe().unwrap()).arg("--list")
            .stdout(std::process::Stdio::null()).spawn().unwrap();
        child.wait().unwrap();
        let start = Instant::now();
        assert!(wait_for_api_tcp(&mut child, 0).is_err());
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn a_port_someone_else_listens_on_is_refused() {
        let other = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = other.local_addr().unwrap().port();
        assert!(ensure_port_free(port).is_err());
        drop(other);
    }

    #[test]
    fn a_local_choice_without_the_sources_is_reported_instead_of_falling_back() {
        let cfg = BandsearchConfig { use_local_api: true, ..Default::default() };
        let empty = std::env::temp_dir().join(random_hex());
        let value = serde_json::to_value(config_status(&cfg, &empty, false)).unwrap();
        assert_eq!(value["localApiAvailable"], false);
        assert_eq!(value["usesLocalApi"], true);
        assert_eq!(value["defaultApiEndpointUrl"], "https://bandsearch-api.onrender.com");
        assert!(value["apiBaseUrl"].as_str().unwrap().starts_with("http://localhost:"));
        let root = resolve_workspace_root_from(Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert!(config_status(&cfg, &root, true).local_api_available);
    }

    #[test]
    fn update_available_payload_serializes_camel_case() {
        let payload = UpdateAvailablePayload {
            version: "0.5.0".to_string(),
            can_auto_install: true,
        };
        let value = serde_json::to_value(&payload).expect("payload must serialize");
        assert_eq!(value["version"], "0.5.0");
        assert_eq!(value["canAutoInstall"], true);
    }

    #[test]
    fn update_payload_carries_the_platform_auto_install_flag() {
        // Goes through the real can_auto_install() rather than recomputing the
        // cfg!, so hardcoding the flag in the payload would fail this.
        let payload = UpdateAvailablePayload {
            version: "0.5.0".to_string(),
            can_auto_install: can_auto_install(),
        };
        let value = serde_json::to_value(&payload).expect("payload must serialize");
        assert_eq!(value["canAutoInstall"], cfg!(not(target_os = "macos")));
    }

    #[test]
    fn the_jwt_secret_comes_from_the_environment_or_is_created_once() {
        let dir = std::env::temp_dir().join(random_hex());
        let config = ConfigStore::new(Ok(dir.clone()));
        assert_eq!(ensure_jwt_secret(Some(" from-env ".into()), &config).unwrap(), "from-env");
        assert!(!dir.exists(), "a secret from the environment is not stored");
        let created = ensure_jwt_secret(Some("  ".into()), &config).unwrap();
        assert_eq!(created.len(), 64);
        assert_eq!(ensure_jwt_secret(None, &config).unwrap(), created);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_queued_restart_applies_the_last_save_and_not_the_one_that_caused_it() {
        let dir = std::env::temp_dir().join(random_hex());
        let config = ConfigStore::new(Ok(dir.clone()));
        let api = ApiProcess(Mutex::new(None));
        config.update(|cfg| cfg.use_local_api = true).unwrap();
        // Local was saved, but Hosted followed before the restart ran. With Local
        // still selected this would fail: there are no API sources in `dir`.
        config.update(|cfg| cfg.use_local_api = false).unwrap();
        assert_eq!(reconcile_sidecar(&api, &dir, &config), Ok(()));
        config.update(|cfg| cfg.use_local_api = true).unwrap();
        assert!(reconcile_sidecar(&api, &dir, &config).is_err());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn llm_config_status_serializes_camel_case() {
        let cfg = BandsearchConfig { api_endpoint_url: "https://remote.example".into(), ..Default::default() };
        let status = config_status(&cfg, Path::new("."), false);
        let value = serde_json::to_value(&status).expect("status must serialize");
        assert_eq!(value["apiEndpointUrl"], "https://remote.example");
        assert!(value["llmKeyFromEnv"].is_boolean());
        assert_eq!(value["apiBaseUrl"], "https://remote.example");
    }

    #[test]
    fn the_sidecar_gets_the_llm_key_as_scw_secret_key() {
        let env = sidecar_env(Some(" scw-key "), Some("brave"), None, None);
        assert!(env.contains(&("SCW_SECRET_KEY", "scw-key".to_string())));
        assert!(env.contains(&("BRAVE_API_KEY", "brave".to_string())));
        assert!(env.iter().all(|(name, _)| *name != "GEMINI_API_KEY"));
    }

    #[test]
    fn blank_keys_are_not_passed_to_the_sidecar() {
        let env = sidecar_env(Some("  "), None, Some(""), None);
        assert!(env.is_empty());
    }
}
