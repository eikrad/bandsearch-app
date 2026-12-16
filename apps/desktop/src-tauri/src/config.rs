//! The shell's settings file, `<config_dir>/bandsearch/config.json`, on every
//! platform. `config_dir` comes from Tauri's path resolver: on desktop it is the
//! same directory `dirs::config_dir()` gave before (so existing files stay where
//! they are), on Android the app's private data directory, where `dirs` finds none.
//!
//! A missing file means defaults. A file that cannot be read or parsed is an
//! error the caller has to show: falling back to defaults would quietly switch the
//! app to another endpoint (the hosted one on Android, the local sidecar on
//! desktop), and the next save would overwrite what the user stored.

use serde::{Deserialize, Serialize};
use std::fmt;
use std::io::Write;
use std::path::{Path, PathBuf};

#[derive(Default, Deserialize, Serialize)]
pub(crate) struct BandsearchConfig {
    /// Key for the API's LLM provider (Scaleway by default, ADR 0004), handed to
    /// the local sidecar. Named for its role, not a vendor, so a provider change
    /// does not touch the config file, the commands or their permissions again.
    #[serde(default)]
    pub(crate) llm_api_key: String,
    /// Read from configs written before the Scaleway switch, never written back:
    /// a Gemini key cannot run the default provider, and an unusable secret on
    /// disk is data kept for nothing. The next save drops it.
    #[serde(default, skip_serializing)]
    pub(crate) gemini_api_key: String,
    #[serde(default)]
    pub(crate) brave_api_key: String,
    #[serde(default)]
    pub(crate) onboarding_completed: bool,
    #[serde(default)]
    pub(crate) turso_database_url: String,
    #[serde(default)]
    pub(crate) turso_auth_token: String,
    #[serde(default)]
    pub(crate) jwt_secret: String,
    /// The user's endpoint override; blank means the platform default.
    #[serde(default)]
    pub(crate) api_endpoint_url: String,
}

impl BandsearchConfig {
    pub(crate) fn has_legacy_gemini_key(&self) -> bool {
        !self.gemini_api_key.trim().is_empty()
    }
}

/// Why the settings file could not be used. The message names the file.
#[derive(Debug)]
pub(crate) enum ConfigError {
    Unreadable { path: PathBuf, reason: String },
    Malformed { path: PathBuf, reason: String },
    NotSaved { path: PathBuf, reason: String },
}

impl fmt::Display for ConfigError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            ConfigError::Unreadable { path, reason } => {
                write!(f, "Settings file {} could not be read: {reason}", path.display())
            }
            ConfigError::Malformed { path, reason } => {
                write!(f, "Settings file {} is not valid JSON: {reason}", path.display())
            }
            ConfigError::NotSaved { path, reason } => {
                write!(f, "Settings file {} could not be saved: {reason}", path.display())
            }
        }
    }
}

impl From<ConfigError> for String {
    fn from(error: ConfigError) -> Self {
        error.to_string()
    }
}

/// Reads and writes the settings file. Managed as Tauri state.
pub(crate) struct ConfigStore {
    path: PathBuf,
}

impl ConfigStore {
    /// The store for `<config_dir>/bandsearch/config.json`.
    pub(crate) fn in_config_dir(config_dir: &Path) -> Self {
        ConfigStore { path: config_dir.join("bandsearch").join("config.json") }
    }

    pub(crate) fn path(&self) -> &Path {
        &self.path
    }

    /// The stored settings; defaults when there is no file yet.
    pub(crate) fn load(&self) -> Result<BandsearchConfig, ConfigError> {
        let data = match std::fs::read_to_string(&self.path) {
            Ok(data) => data,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Ok(BandsearchConfig::default())
            }
            Err(error) => {
                return Err(ConfigError::Unreadable { path: self.path.clone(), reason: error.to_string() })
            }
        };
        let cfg: BandsearchConfig = serde_json::from_str(&data)
            .map_err(|error| ConfigError::Malformed { path: self.path.clone(), reason: error.to_string() })?;
        if cfg.has_legacy_gemini_key() {
            // Rewriting the file is what drops the key (it is never serialized).
            if let Err(error) = self.save(&cfg) {
                eprintln!("[bandsearch] {error}");
            }
        }
        Ok(cfg)
    }

    /// Replaces the file atomically: the new content goes to a sibling file first
    /// and is renamed over the old one, so a crash mid-write leaves either the old
    /// or the new settings, never half of them.
    pub(crate) fn save(&self, cfg: &BandsearchConfig) -> Result<(), ConfigError> {
        let not_saved = |error: &dyn fmt::Display| ConfigError::NotSaved {
            path: self.path.clone(),
            reason: error.to_string(),
        };
        let data = serde_json::to_string_pretty(cfg).map_err(|e| not_saved(&e))?;
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent).map_err(|e| not_saved(&e))?;
        }
        let temp = self.temp_path();
        let written = (|| {
            let mut file = open_private(&temp)?;
            file.write_all(data.as_bytes())?;
            file.sync_all()?;
            std::fs::rename(&temp, &self.path)
        })();
        if let Err(error) = written {
            let _ = std::fs::remove_file(&temp);
            return Err(not_saved(&error));
        }
        Ok(())
    }

    /// Loads, applies `change`, saves. Refuses when the file cannot be read, so a
    /// save never replaces settings the app could not see.
    pub(crate) fn update(&self, change: impl FnOnce(&mut BandsearchConfig)) -> Result<(), ConfigError> {
        let mut cfg = self.load()?;
        change(&mut cfg);
        self.save(&cfg)
    }

    fn temp_path(&self) -> PathBuf {
        let mut name = self.path.file_name().unwrap_or_default().to_os_string();
        name.push(".tmp");
        self.path.with_file_name(name)
    }
}

/// Creates (or truncates) `path` readable by the owner only: the file holds API keys.
fn open_private(path: &Path) -> std::io::Result<std::fs::File> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A fresh, empty directory per test.
    fn temp_config_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir()
            .join(format!("bandsearch-config-test-{}-{name}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("create temp dir");
        dir
    }

    fn write_file(store: &ConfigStore, content: &str) {
        std::fs::create_dir_all(store.path().parent().unwrap()).unwrap();
        std::fs::write(store.path(), content).unwrap();
    }

    #[test]
    fn the_file_is_bandsearch_config_json_in_the_config_dir() {
        let store = ConfigStore::in_config_dir(Path::new("/base"));
        assert_eq!(store.path(), Path::new("/base/bandsearch/config.json"));
    }

    #[test]
    fn a_missing_file_means_defaults_and_creates_nothing() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("missing"));
        let cfg = store.load().expect("a missing file is not an error");
        assert_eq!(cfg.api_endpoint_url, "");
        assert!(!cfg.onboarding_completed);
        assert!(!store.path().exists());
    }

    #[test]
    fn a_malformed_file_is_an_error_that_names_the_file() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("malformed"));
        write_file(&store, "{ not json");
        let error = store.load().err().expect("malformed JSON must not read as defaults");
        assert!(matches!(error, ConfigError::Malformed { .. }));
        let message = error.to_string();
        assert!(message.contains(&store.path().display().to_string()), "{message}");
        assert!(message.contains("not valid JSON"), "{message}");
    }

    #[test]
    fn an_unreadable_file_is_an_error() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("unreadable"));
        // A directory where the file should be cannot be read as a file.
        std::fs::create_dir_all(store.path()).unwrap();
        let error = store.load().err().expect("an unreadable file must not read as defaults");
        assert!(matches!(error, ConfigError::Unreadable { .. }), "{error}");
    }

    #[test]
    fn an_update_never_overwrites_a_file_it_could_not_read() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("no-overwrite"));
        write_file(&store, r#"{"api_endpoint_url":"https://mine.example","#);
        let result = store.update(|cfg| cfg.onboarding_completed = true);
        assert!(result.is_err());
        assert_eq!(
            std::fs::read_to_string(store.path()).unwrap(),
            r#"{"api_endpoint_url":"https://mine.example","#,
            "the user's file must survive untouched"
        );
    }

    #[test]
    fn save_creates_the_directory_and_round_trips() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("round-trip"));
        store
            .update(|cfg| {
                cfg.api_endpoint_url = "https://remote.example".into();
                cfg.onboarding_completed = true;
            })
            .expect("save into a fresh directory");
        let cfg = store.load().unwrap();
        assert_eq!(cfg.api_endpoint_url, "https://remote.example");
        assert!(cfg.onboarding_completed);
    }

    #[test]
    fn save_replaces_the_whole_file_and_leaves_no_temp_file() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("replace"));
        write_file(&store, &format!(r#"{{"brave_api_key":"{}"}}"#, "x".repeat(4096)));
        store.save(&BandsearchConfig::default()).unwrap();
        let written = std::fs::read_to_string(store.path()).unwrap();
        serde_json::from_str::<serde_json::Value>(&written).expect("no tail of the longer old file");
        assert!(!written.contains("xxxx"));
        assert!(!store.temp_path().exists());
    }

    #[cfg(unix)]
    #[test]
    fn the_saved_file_is_readable_by_the_owner_only() {
        use std::os::unix::fs::PermissionsExt;
        let store = ConfigStore::in_config_dir(&temp_config_dir("private"));
        store.save(&BandsearchConfig::default()).unwrap();
        let mode = std::fs::metadata(store.path()).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_legacy_gemini_key_is_dropped_from_the_file_on_load() {
        let store = ConfigStore::in_config_dir(&temp_config_dir("gemini"));
        write_file(&store, r#"{"gemini_api_key":"old-gemini","brave_api_key":"b"}"#);
        let cfg = store.load().unwrap();
        assert_eq!(cfg.brave_api_key, "b");
        let written = std::fs::read_to_string(store.path()).unwrap();
        assert!(!written.contains("old-gemini"), "{written}");
    }

    #[test]
    fn config_defaults_api_endpoint_url_to_empty_when_absent() {
        // Older config.json files predate the field; serde(default) must keep them valid.
        let cfg: BandsearchConfig = serde_json::from_str(r#"{"brave_api_key":"k"}"#)
            .expect("config without api_endpoint_url must still parse");
        assert_eq!(cfg.api_endpoint_url, "");
    }

    #[test]
    fn a_legacy_gemini_key_is_read_but_never_written_back() {
        // A Gemini key cannot run the Scaleway default; keeping an unusable
        // secret on disk would only be data held for nothing.
        let cfg: BandsearchConfig =
            serde_json::from_str(r#"{"gemini_api_key":"old-gemini","brave_api_key":"b"}"#)
                .expect("an old config must still parse");
        assert!(cfg.has_legacy_gemini_key());
        assert_eq!(cfg.llm_api_key, "");
        let written = serde_json::to_value(&cfg).expect("config must serialize");
        assert!(written.get("gemini_api_key").is_none(), "the Gemini key is dropped on the next save");
        assert_eq!(written["brave_api_key"], "b");
    }
}
