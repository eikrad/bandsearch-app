//! What only the desktop app does: the menu, in-app updates and the API as a local
//! Node process, with the commands that store its keys.

use crate::config::{random_hex, BandsearchConfig, ConfigStore, CHANGED_MEANWHILE};
use crate::{config_store, LocalApiStatus};
use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent, Wry};
use tauri_plugin_updater::UpdaterExt;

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

/// Returns true when the named environment variable is set to a non-blank value.
fn env_non_empty(name: &str) -> bool {
    std::env::var(name).map(|v| !v.trim().is_empty()).unwrap_or(false)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveLlmApiKeyRequest {
    api_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveBraveApiKeyRequest {
    api_key: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SaveTursoConfigRequest {
    database_url: String,
    auth_token: String,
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

/// The settings to start the local API with, `jwt_secret` always set, or `None` if
/// it is not selected. Read, decided and stored in one step, so the API never
/// starts with settings that the file no longer holds.
///
/// `from_env` (JWT_SECRET) wins over the stored secret and is never stored.
fn settings_to_start(
    from_env: Option<String>,
    config: &ConfigStore,
    generate: impl Fn() -> String,
) -> Result<Option<BandsearchConfig>, String> {
    let from_env = from_env.filter(|secret| !secret.trim().is_empty());
    let settle = || {
        config.update(|cfg| {
            if !cfg.uses_local_api() {
                return None;
            }
            if from_env.is_none() && cfg.jwt_secret.trim().is_empty() {
                cfg.jwt_secret = generate();
            }
            Some(cfg.clone())
        })
    };
    // Nobody asked for this save, so an edit that got in between is no reason to
    // give up: decide once more, on top of that edit.
    let settled = settle().or_else(|e| if e == CHANGED_MEANWHILE { settle() } else { Err(e) })?;
    Ok(settled.map(|cfg| BandsearchConfig {
        jwt_secret: from_env.as_ref().unwrap_or(&cfg.jwt_secret).trim().to_string(),
        ..cfg
    }))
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
    // Decided once more: checking the port took a while. An edit after this is like
    // one made while the API runs: the next save or start applies it.
    let Some(cfg) = settings_to_start(std::env::var("JWT_SECRET").ok(), config, random_hex)? else {
        return Ok(());
    };
    let (url, token) = turso_for_spawn(&cfg);
    let mut child = spawn_api_child(
        root,
        llm_key_for_spawn(&cfg).as_deref(),
        brave_key_for_spawn(&cfg).as_deref(),
        url.as_deref(),
        token.as_deref(),
        &cfg.jwt_secret,
    ).map_err(|e| e.to_string())?;
    if let Err(error) = wait_for_api_tcp(&mut child, api_listen_port()) {
        let _ = child.kill();
        let _ = child.wait();
        return Err(error);
    }
    *slot = Some(child);
    Ok(())
}

/// Whether this build can install an update in place. macOS ships no signed
/// updater artifact (see the auto-update plan's deviations), so its banner is
/// informational only. Single source of truth for the payload and its test.
fn can_auto_install() -> bool {
    cfg!(not(target_os = "macos"))
}

/// Checks the configured updater endpoint once and, on a hit, emits `update-available`
/// with the new version and whether this platform can auto-install it.
async fn check_for_update_and_notify(app: AppHandle) {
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

fn build_app_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let quit = PredefinedMenuItem::quit(app, Some("Quit Bandsearch"))?;
    let about = PredefinedMenuItem::about(app, Some("About Bandsearch"), None)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let app_submenu = Submenu::with_items(app, "Bandsearch", true, &[&about, &separator, &quit])?;
    Menu::with_items(app, &[&app_submenu])
}

fn local_api_status_for(cfg: &BandsearchConfig, root: &Path, running: bool) -> LocalApiStatus {
    let llm_in_config = !cfg.llm_api_key.trim().is_empty();
    let brave_in_config = !cfg.brave_api_key.trim().is_empty();
    let turso_in_config = !cfg.turso_database_url.trim().is_empty();

    let llm_key_from_env = !llm_in_config && env_non_empty(LLM_KEY_ENV);
    let brave_key_from_env = !brave_in_config && (env_non_empty("BRAVE_API_KEY") || env_non_empty("BRAVE_SEARCH_API_KEY"));
    let turso_from_env = !turso_in_config && env_non_empty("TURSO_DATABASE_URL");

    LocalApiStatus {
        port: api_listen_port(),
        available: root.join(API_ENTRY).is_file(),
        running,
        has_llm_key: llm_in_config || llm_key_from_env,
        has_brave_key: brave_in_config || brave_key_from_env,
        has_turso_config: turso_in_config || turso_from_env,
        llm_key_from_env,
        brave_key_from_env,
        turso_from_env,
    }
}

pub(crate) fn local_api_status(
    app: &AppHandle,
    cfg: &BandsearchConfig,
) -> Result<Option<LocalApiStatus>, String> {
    // A sidecar that died after starting is reported too.
    let running = app.state::<ApiProcess>().0.lock().map_err(|e| e.to_string())?
        .as_mut().is_some_and(|child| matches!(child.try_wait(), Ok(None)));
    Ok(Some(local_api_status_for(cfg, &app.state::<WorkspaceRoot>().0, running)))
}

pub(crate) fn local_api_available(app: &AppHandle) -> bool {
    app.state::<WorkspaceRoot>().0.join(API_ENTRY).is_file()
}

/// For the save commands: the value is stored by now, only the start can fail.
pub(crate) fn restart_local_api(app: &AppHandle) -> Result<(), String> {
    let (api, root) = (app.state::<ApiProcess>(), app.state::<WorkspaceRoot>());
    reconcile_sidecar(&api, &root.0, &app.state::<ConfigStore>()).map_err(|e| {
        eprintln!("[bandsearch] {e}");
        "local_api_start_failed".to_string()
    })
}

#[tauri::command(async)]
pub(crate) fn save_llm_api_key(
    app: AppHandle,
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
    restart_local_api(&app)
}

#[tauri::command(async)]
pub(crate) fn save_brave_api_key(
    app: AppHandle,
    config: State<'_, ConfigStore>,
    req: SaveBraveApiKeyRequest,
) -> Result<(), String> {
    let trimmed = req.api_key.trim();
    if trimmed.is_empty() {
        return Err("Brave API key is empty".into());
    }
    config.update(|cfg| cfg.brave_api_key = trimmed.to_string())?;
    restart_local_api(&app)
}

#[tauri::command(async)]
pub(crate) fn save_turso_config(
    app: AppHandle,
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
    restart_local_api(&app)
}

#[tauri::command(async)]
pub(crate) fn clear_turso_config(
    app: AppHandle,
    config: State<'_, ConfigStore>,
) -> Result<(), String> {
    config.update(|cfg| {
        cfg.turso_database_url.clear();
        cfg.turso_auth_token.clear();
    })?;
    restart_local_api(&app)
}

#[tauri::command]
pub(crate) fn complete_onboarding(config: State<'_, ConfigStore>) -> Result<(), String> {
    config.update(|cfg| cfg.onboarding_completed = true)
}

/// Re-checks for an update (rather than trusting the earlier `update-available` event)
/// so install always acts on a fresh, signature-verified release.
#[tauri::command]
pub(crate) async fn install_update(app: AppHandle) -> Result<(), String> {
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

/// Adds what only the desktop app has to the shared app.
pub(crate) fn configure(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let menu = build_app_menu(app.handle())?;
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
            let config = config_store(app.handle());
            let api = ApiProcess(Mutex::new(None));
            // Keep the window alive so the webview can explain a broken config.
            if let Err(e) = reconcile_sidecar(&api, &workspace_root, &config) {
                eprintln!("[bandsearch] API setup failed: {e}");
            }

            app.manage(api);
            app.manage(WorkspaceRoot(workspace_root));
            // Last: a command gets this one injected, so the others are there too.
            app.manage(config);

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
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config_status;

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
        let value = serde_json::to_value(config_status(&cfg, Some(local_api_status_for(&cfg, &empty, false))).unwrap()).unwrap();
        assert_eq!(value["localApiAvailable"], false);
        assert_eq!(value["usesLocalApi"], true);
        assert_eq!(value["defaultApiEndpointUrl"], "https://bandsearch-api.onrender.com");
        assert!(value["apiBaseUrl"].as_str().unwrap().starts_with("http://localhost:"));
        let root = resolve_workspace_root_from(Path::new(env!("CARGO_MANIFEST_DIR"))).unwrap();
        assert!(local_api_status_for(&cfg, &root, true).available);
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

    /// A store in a folder of its own, with `text` as its config.json.
    fn store_with(text: &str) -> (PathBuf, PathBuf, ConfigStore) {
        let dir = std::env::temp_dir().join(random_hex());
        let file = dir.join("bandsearch").join("config.json");
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(&file, text).unwrap();
        (dir.clone(), file, ConfigStore::new(Ok(dir)))
    }

    #[test]
    fn the_jwt_secret_is_created_once_and_never_copied_from_the_environment() {
        let (dir, file, config) = store_with(r#"{"use_local_api":true,"llm_api_key":"key"}"#);
        let start = |env: Option<&str>| {
            settings_to_start(env.map(Into::into), &config, random_hex).unwrap().unwrap()
        };
        assert_eq!(start(Some(" from-env ")).jwt_secret, "from-env");
        assert!(!std::fs::read_to_string(&file).unwrap().contains("from-env"));
        let created = start(Some("  "));
        assert_eq!((created.jwt_secret.len(), created.llm_api_key.as_str()), (64, "key"));
        assert_eq!(start(None).jwt_secret, created.jwt_secret);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn an_old_gemini_key_in_a_read_only_folder_does_not_stop_the_local_api() {
        use std::os::unix::fs::PermissionsExt;
        let stored = r#"{"use_local_api":true,"gemini_api_key":"old","jwt_secret":"stored"}"#;
        let without_secret = r#"{"use_local_api":true,"gemini_api_key":"old"}"#;
        for (text, env, expected) in [
            (stored, None, Some("stored")),
            (without_secret, Some("from-env"), Some("from-env")),
            // A new secret has to be stored, or the next start would not know it.
            (without_secret, None, None),
        ] {
            let (dir, file, config) = store_with(text);
            let folder = file.parent().unwrap();
            let set_mode = |mode| {
                std::fs::set_permissions(folder, std::fs::Permissions::from_mode(mode)).unwrap()
            };
            set_mode(0o500);
            let loaded = config.load().is_ok();
            let started = settings_to_start(env.map(Into::into), &config, random_hex);
            let real_change = config.update(|cfg| cfg.brave_api_key = "new".into());
            let after = std::fs::read_to_string(&file).unwrap();
            // Before any assertion, so that a failure leaves no locked folder behind.
            set_mode(0o700);
            std::fs::remove_dir_all(dir).unwrap();

            // Also fails for root, who can write here: the test would prove nothing.
            assert!(real_change.is_err(), "the folder must not be writable (running as root?)");
            assert!(loaded);
            assert_eq!(after, text);
            match expected {
                Some(secret) => {
                    let cfg = started.unwrap().unwrap();
                    assert_eq!((cfg.jwt_secret.as_str(), cfg.gemini_api_key.as_str()), (secret, ""));
                }
                None => assert!(started.is_err()),
            }
        }
    }

    #[test]
    fn a_new_jwt_secret_is_stored_without_the_old_gemini_key() {
        let (dir, file, config) = store_with(r#"{"use_local_api":true,"gemini_api_key":"old"}"#);
        settings_to_start(None, &config, || "generated".into()).unwrap();
        let after = std::fs::read_to_string(&file).unwrap();
        std::fs::remove_dir_all(dir).unwrap();
        assert!(after.contains("generated") && !after.contains("gemini"));
    }

    /// What the local API is started with when someone changes config.json to `edit`
    /// (`None`: deletes it) while the secret is generated, and the file afterwards.
    fn start_during(edit: Option<&str>) -> (Result<Option<BandsearchConfig>, String>, Option<String>) {
        let (dir, file, config) = store_with(r#"{"use_local_api":true,"llm_api_key":"old"}"#);
        let edited = std::cell::Cell::new(false);
        let result = settings_to_start(None, &config, || {
            if !edited.replace(true) {
                match edit {
                    Some(text) => std::fs::write(&file, text).unwrap(),
                    None => std::fs::remove_file(&file).unwrap(),
                }
            }
            "generated".into()
        });
        let after = std::fs::read_to_string(&file).ok();
        std::fs::remove_dir_all(dir).unwrap();
        (result, after)
    }

    #[test]
    fn the_local_api_starts_with_an_edit_made_meanwhile() {
        let (result, after) = start_during(Some(r#"{"use_local_api":true,"llm_api_key":"new"}"#));
        let cfg = result.unwrap().unwrap();
        assert_eq!((cfg.llm_api_key.as_str(), cfg.jwt_secret.as_str()), ("new", "generated"));
        assert!(after.unwrap().contains("generated"));
    }

    #[test]
    fn the_local_api_does_not_start_once_local_is_no_longer_selected() {
        for edit in [Some(r#"{"llm_api_key":"new"}"#), None] {
            let (result, after) = start_during(edit);
            assert!(matches!(result, Ok(None)), "{edit:?}");
            assert_eq!(after.as_deref(), edit, "nothing is written, least of all a new file");
        }
    }

    #[test]
    fn a_broken_edit_made_meanwhile_is_kept_and_reported() {
        let (result, after) = start_during(Some("{ half an edit"));
        assert!(result.is_err());
        assert_eq!(after.as_deref(), Some("{ half an edit"));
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
