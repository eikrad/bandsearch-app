//! Desktop-only shell: app menu, in-app updater, the local Node API sidecar and the
//! commands that hand it secrets. Compiled only under `cfg(desktop)` (see lib.rs), so
//! an Android build has none of it: no sidecar, no provisioning commands, no updater.

use crate::config::{BandsearchConfig, ConfigStore};
use crate::LLM_KEY_ENV;
use serde::{Deserialize, Serialize};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::menu::{Menu, PredefinedMenuItem, Submenu};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent, Wry};
use tauri_plugin_updater::UpdaterExt;

pub(crate) struct ApiProcess(Mutex<Option<Child>>);

#[derive(Clone)]
pub(crate) struct WorkspaceRoot(PathBuf);

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
struct UpdateAvailablePayload {
    version: String,
    can_auto_install: bool,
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

/// The local API sidecar runs only when no remote endpoint is configured.
/// A blank (or whitespace-only) endpoint means "use the local sidecar".
fn should_run_local_sidecar(api_endpoint_url: &str) -> bool {
    api_endpoint_url.trim().is_empty()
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

/// Generates a 32-byte hex secret from /dev/urandom (Unix) or RandomState fallback.
fn generate_jwt_secret() -> String {
    #[cfg(unix)]
    {
        use std::io::Read;
        if let Ok(mut f) = std::fs::File::open("/dev/urandom") {
            let mut buf = [0u8; 32];
            if f.read_exact(&mut buf).is_ok() {
                return buf.iter().map(|b| format!("{:02x}", b)).collect();
            }
        }
    }
    // Fallback: combine multiple RandomState seeds (each seeded from OS entropy).
    use std::collections::hash_map::RandomState;
    use std::hash::{BuildHasher, Hasher};
    (0..4)
        .map(|_| format!("{:016x}", RandomState::new().build_hasher().finish()))
        .collect()
}

/// Returns a stable JWT secret for the API sidecar.
/// Priority: JWT_SECRET env var → stored config value → generate + persist.
fn ensure_jwt_secret(store: &ConfigStore, cfg: &mut BandsearchConfig) -> String {
    if let Ok(v) = std::env::var("JWT_SECRET") {
        let v = v.trim().to_string();
        if !v.is_empty() { return v; }
    }
    if !cfg.jwt_secret.trim().is_empty() {
        return cfg.jwt_secret.trim().to_string();
    }
    let secret = generate_jwt_secret();
    cfg.jwt_secret = secret.clone();
    if let Err(error) = store.save(cfg) {
        eprintln!("[bandsearch] {error}");
    }
    secret
}

fn turso_for_spawn(cfg: &BandsearchConfig) -> (Option<String>, Option<String>) {
    let url = cfg.turso_database_url.trim().to_string();
    let token = cfg.turso_auth_token.trim().to_string();
    let url_opt = if url.is_empty() { None } else { Some(url) };
    let token_opt = if token.is_empty() { None } else { Some(token) };
    (url_opt, token_opt)
}

fn wait_for_api_tcp(port: u16) {
    let addr: SocketAddr = format!("127.0.0.1:{port}")
        .parse()
        .expect("valid listen addr");
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if TcpStream::connect(addr).is_ok() {
            eprintln!("[bandsearch] API TCP ready on port {port}");
            return;
        }
        std::thread::sleep(Duration::from_millis(200));
    }
    eprintln!("[bandsearch] warning: API port {port} did not accept TCP within 30s");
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
    let server_path = workspace_root
        .join("services")
        .join("api")
        .join("src")
        .join("server.ts");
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
        let server_js = ancestor
            .join("services")
            .join("api")
            .join("src")
            .join("server.ts");
        if server_js.is_file() {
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

fn start_api_sidecar(
    api: &ApiProcess,
    workspace_root: &Path,
    llm_key: Option<&str>,
    brave_key: Option<&str>,
    turso_url: Option<&str>,
    turso_token: Option<&str>,
    jwt_secret: &str,
) {
    match spawn_api_child(workspace_root, llm_key, brave_key, turso_url, turso_token, jwt_secret) {
        Ok(child) => {
            if let Ok(mut guard) = api.0.lock() {
                *guard = Some(child);
            }
            wait_for_api_tcp(api_listen_port());
        }
        Err(e) => {
            eprintln!("failed to start API process: {e}");
            if let Ok(mut guard) = api.0.lock() {
                *guard = None;
            }
        }
    }
}

/// Kills the running API sidecar child, if any, and clears the slot.
pub(crate) fn stop_api_sidecar(api: &ApiProcess) {
    if let Ok(mut guard) = api.0.lock() {
        if let Some(mut child) = guard.take() {
            let _ = child.kill();
        }
    }
}

fn restart_api_sidecar(
    api: &ApiProcess,
    workspace_root: &Path,
    llm_key: Option<&str>,
    brave_key: Option<&str>,
    turso_url: Option<&str>,
    turso_token: Option<&str>,
    jwt_secret: &str,
) {
    stop_api_sidecar(api);
    start_api_sidecar(api, workspace_root, llm_key, brave_key, turso_url, turso_token, jwt_secret);
}

/// Single source of truth for the local-sidecar lifecycle. Reads the current config
/// and reconciles the running process with it: (re)start the sidecar when no remote
/// endpoint is set, otherwise stop it. Every settings change funnels through here so
/// the invariant "local sidecar runs iff no remote endpoint" holds in one place.
/// An unreadable settings file runs no sidecar: the stored endpoint is unknown, and
/// the Settings screen shows the error (llm_config_status).
pub(crate) fn reconcile_sidecar(api: &ApiProcess, workspace_root: &Path, store: &ConfigStore) {
    let mut cfg = match store.load() {
        Ok(cfg) => cfg,
        Err(error) => {
            eprintln!("[bandsearch] {error} — not starting the local API");
            stop_api_sidecar(api);
            return;
        }
    };
    if should_run_local_sidecar(&cfg.api_endpoint_url) {
        let llm = llm_key_for_spawn(&cfg);
        let brave = brave_key_for_spawn(&cfg);
        let (turso_url, turso_tok) = turso_for_spawn(&cfg);
        let jwt = ensure_jwt_secret(store, &mut cfg);
        restart_api_sidecar(api, workspace_root, llm.as_deref(), brave.as_deref(), turso_url.as_deref(), turso_tok.as_deref(), &jwt);
    } else {
        eprintln!("[bandsearch] remote API endpoint configured — stopping local sidecar");
        stop_api_sidecar(api);
    }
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
pub(crate) fn save_llm_api_key(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    store: State<'_, ConfigStore>,
    req: SaveLlmApiKeyRequest,
) -> Result<(), String> {
    let trimmed = req.api_key.trim();
    if trimmed.is_empty() {
        return Err("API key is empty".into());
    }
    store.update(|cfg| {
        cfg.llm_api_key = trimmed.to_string();
        cfg.onboarding_completed = true;
    })?;
    reconcile_sidecar(api.inner(), &workspace.0, store.inner());
    Ok(())
}

#[tauri::command]
pub(crate) fn save_brave_api_key(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    store: State<'_, ConfigStore>,
    req: SaveBraveApiKeyRequest,
) -> Result<(), String> {
    let trimmed = req.api_key.trim();
    if trimmed.is_empty() {
        return Err("Brave API key is empty".into());
    }
    store.update(|cfg| cfg.brave_api_key = trimmed.to_string())?;
    reconcile_sidecar(api.inner(), &workspace.0, store.inner());
    Ok(())
}

#[tauri::command]
pub(crate) fn save_turso_config(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    store: State<'_, ConfigStore>,
    req: SaveTursoConfigRequest,
) -> Result<(), String> {
    let url = req.database_url.trim();
    if url.is_empty() {
        return Err("database URL is empty".into());
    }
    store.update(|cfg| {
        cfg.turso_database_url = url.to_string();
        cfg.turso_auth_token = req.auth_token.trim().to_string();
    })?;
    reconcile_sidecar(api.inner(), &workspace.0, store.inner());
    Ok(())
}

#[tauri::command]
pub(crate) fn clear_turso_config(
    workspace: State<'_, WorkspaceRoot>,
    api: State<'_, ApiProcess>,
    store: State<'_, ConfigStore>,
) -> Result<(), String> {
    store.update(|cfg| {
        cfg.turso_database_url = String::new();
        cfg.turso_auth_token = String::new();
    })?;
    reconcile_sidecar(api.inner(), &workspace.0, store.inner());
    Ok(())
}

/// Re-checks for an update (rather than trusting the earlier `update-available` event)
/// so install always acts on a fresh, signature-verified release.
#[tauri::command]
pub(crate) async fn install_update(app: tauri::AppHandle) -> Result<(), String> {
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

/// Desktop plugins and window hooks, added to the shared builder in `run()`.
pub(crate) fn configure(builder: tauri::Builder<Wry>) -> tauri::Builder<Wry> {
    builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                if window.label() == "main" {
                    if let Some(state) = window.try_state::<ApiProcess>() {
                        stop_api_sidecar(&state);
                    }
                }
            }
        })
}

/// The desktop part of `setup`: menu, update check, local sidecar. Runs after the
/// shared setup has managed the ConfigStore.
pub(crate) fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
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

    let api = ApiProcess(Mutex::new(None));
    // Start the local sidecar only when no remote endpoint is configured.
    reconcile_sidecar(&api, &workspace_root, app.state::<ConfigStore>().inner());

    app.manage(api);
    app.manage(WorkspaceRoot(workspace_root));
    Ok(())
}

/// Reconciles the sidecar with the stored config after a shared command changed it.
pub(crate) fn on_config_changed(app: &AppHandle) {
    let (Some(api), Some(workspace), Some(store)) = (
        app.try_state::<ApiProcess>(),
        app.try_state::<WorkspaceRoot>(),
        app.try_state::<ConfigStore>(),
    ) else {
        return;
    };
    reconcile_sidecar(api.inner(), &workspace.0, store.inner());
}


#[cfg(test)]
mod tests {
    use super::*;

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
    fn should_run_local_sidecar_true_when_endpoint_blank() {
        assert!(should_run_local_sidecar(""));
    }

    #[test]
    fn should_run_local_sidecar_true_when_endpoint_whitespace() {
        assert!(should_run_local_sidecar("   "));
    }

    #[test]
    fn should_run_local_sidecar_false_when_endpoint_set() {
        assert!(!should_run_local_sidecar("https://bandsearch.onrender.com"));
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

    #[test]
    fn a_config_without_an_endpoint_runs_the_local_sidecar() {
        let cfg: BandsearchConfig = serde_json::from_str(r#"{"brave_api_key":"k"}"#)
            .expect("config without api_endpoint_url must still parse");
        assert!(should_run_local_sidecar(&cfg.api_endpoint_url));
    }

    #[test]
    fn a_config_with_an_endpoint_stops_the_local_sidecar() {
        let cfg: BandsearchConfig =
            serde_json::from_str(r#"{"api_endpoint_url":"https://remote.example"}"#)
                .expect("config with api_endpoint_url must parse");
        assert!(!should_run_local_sidecar(&cfg.api_endpoint_url));
    }
}
