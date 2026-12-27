//! The settings file (`bandsearch/config.json`) and the API endpoint it selects.

use serde::{Deserialize, Serialize};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard, PoisonError};

#[derive(Clone, Default, Deserialize, PartialEq, Serialize)]
pub(crate) struct BandsearchConfig {
    /// Key for the API's LLM provider (Scaleway by default, ADR 0004), handed to
    /// the local sidecar. Named for its role, not a vendor, so a provider change
    /// does not touch the config file, the commands or their permissions again.
    #[serde(default)]
    pub llm_api_key: String,
    /// Read from configs written before the Scaleway switch, never written back:
    /// a Gemini key cannot run the default provider, and an unusable secret on
    /// disk is data kept for nothing.
    #[serde(default, skip_serializing)]
    pub gemini_api_key: String,
    #[serde(default)]
    pub brave_api_key: String,
    #[serde(default)]
    pub onboarding_completed: bool,
    #[serde(default)]
    pub turso_database_url: String,
    #[serde(default)]
    pub turso_auth_token: String,
    #[serde(default)]
    pub jwt_secret: String,
    #[serde(default)]
    pub api_endpoint_url: String,
    #[serde(default)]
    pub use_local_api: bool,
}

pub(crate) const DEFAULT_API_ENDPOINT_URL: &str = "https://bandsearch-api.onrender.com";

impl BandsearchConfig {
    pub fn uses_local_api(&self) -> bool {
        self.use_local_api && self.api_endpoint_url.trim().is_empty()
    }

    /// The one place that combines the stored override, the local choice and the
    /// built-in default into the server the app talks to.
    pub fn api_base_url(&self, port: u16) -> String {
        if self.uses_local_api() {
            format!("http://localhost:{port}")
        } else if self.api_endpoint_url.trim().is_empty() {
            DEFAULT_API_ENDPOINT_URL.into()
        } else {
            self.api_endpoint_url.trim().into()
        }
    }
}

/// Defensive http(s) URL check for the configured remote endpoint. The friendly,
/// user-facing validation lives in the settings controller (`new URL(...)`); this
/// is a last-resort guard so a malformed value never reaches the spawn logic.
pub(crate) fn is_valid_http_url(value: &str) -> bool {
    let v = value.trim().to_ascii_lowercase();
    (v.starts_with("http://") && v.len() > "http://".len())
        || (v.starts_with("https://") && v.len() > "https://".len())
}

/// The error of a save that found other settings than those it had read. A code:
/// the frontend has the words for it, in the user's language (desktopSettings.ts).
pub(crate) const CHANGED_MEANWHILE: &str = "config_changed_meanwhile";

/// The code for settings that exist but cannot be understood. What is wrong with
/// them goes to the log.
fn unreadable(why: impl std::fmt::Display) -> String {
    eprintln!("[bandsearch] config.json {why}");
    "config_unreadable".into()
}

/// The settings file of this process. Reads and writes go through one lock, so
/// two saves at the same time cannot drop each other's change.
pub(crate) struct ConfigStore {
    /// An unknown config directory is kept as an error: the first command reports
    /// it and the app shows its config-error screen instead of guessing defaults.
    path: Result<PathBuf, String>,
    lock: Mutex<()>,
}

impl ConfigStore {
    /// `config_dir` is the platform's config directory, as Tauri resolves it.
    pub fn new(config_dir: Result<PathBuf, String>) -> Self {
        Self {
            path: config_dir.map(|dir| dir.join("bandsearch").join("config.json")),
            lock: Mutex::new(()),
        }
    }

    pub fn load(&self) -> Result<BandsearchConfig, String> {
        let (path, _guard) = self.locked()?;
        let stored = Stored::read(path)?;
        let cfg = stored.parse()?;
        Ok(stored.without_legacy_key(path, cfg))
    }

    /// Changes the stored settings: reads the latest ones, applies `change` and
    /// writes the file only if something is different. A file we cannot
    /// understand, or that someone else changed meanwhile, is never replaced.
    pub fn update<T>(&self, change: impl FnOnce(&mut BandsearchConfig) -> T) -> Result<T, String> {
        let (path, _guard) = self.locked()?;
        let stored = Stored::read(path)?;
        let mut before = stored.parse()?;
        // Not a change of its own: any write drops the old key, but the key alone
        // must not force a write that may fail. `load` removes it when it can.
        before.gemini_api_key.clear();
        let mut cfg = before.clone();
        let result = change(&mut cfg);
        if cfg != before {
            stored.replace(path, &cfg)?;
        }
        Ok(result)
    }

    fn locked(&self) -> Result<(&Path, MutexGuard<'_, ()>), String> {
        let path = self.path.as_deref().map_err(Clone::clone)?;
        // The lock guards no data, so a panic elsewhere cannot have broken any.
        Ok((path, self.lock.lock().unwrap_or_else(PoisonError::into_inner)))
    }
}

/// The settings file as it was read. A save may replace exactly this state: an
/// editor or a second instance of the app knows nothing of our lock.
#[derive(PartialEq)]
struct Stored {
    /// Where the settings are, or would be created, behind any links.
    file: PathBuf,
    /// `None` while there is no file.
    text: Option<String>,
}

impl Stored {
    fn read(path: &Path) -> Result<Self, String> {
        let file = resolve(path)?;
        let text = match std::fs::read_to_string(&file) {
            Ok(text) => Some(text),
            Err(e) if e.kind() == ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        Ok(Self { file, text })
    }

    fn parse(&self) -> Result<BandsearchConfig, String> {
        let Some(text) = &self.text else {
            return Ok(BandsearchConfig::default());
        };
        // Serde also accepts positional arrays for structs, including [] as all defaults.
        if !text.trim_start().starts_with('{') {
            return Err("Expected a JSON object in config.json".into());
        }
        // Only the position: serde's message quotes the offending value, which may be a key.
        let cfg: BandsearchConfig = serde_json::from_str(text).map_err(|e| {
            unreadable(format_args!("is not valid at line {}, column {}", e.line(), e.column()))
        })?;
        if !cfg.api_endpoint_url.trim().is_empty() && !is_valid_http_url(&cfg.api_endpoint_url) {
            return Err("Invalid API endpoint in config.json".into());
        }
        Ok(cfg)
    }

    /// Drops the key no version uses any more. Best effort: a file that cannot be
    /// written, or that someone else just changed, must not keep the app from
    /// starting. The next load tries again.
    fn without_legacy_key(&self, path: &Path, mut cfg: BandsearchConfig) -> BandsearchConfig {
        if !cfg.gemini_api_key.is_empty() {
            cfg.gemini_api_key.clear();
            let _ = self.replace(path, &cfg);
        }
        cfg
    }

    /// Replaces the file in one step: readers see the old or the new settings.
    ///
    /// Fails if `path` no longer leads to what was read. No file system can compare
    /// and rename in one step, so an edit in the instant between the two is still
    /// lost. Everything slow comes before the comparison to keep that instant short.
    /// Whoever replaces folders in exactly that instant can also redirect the file;
    /// they can write to the config folder anyway.
    fn replace(&self, path: &Path, cfg: &BandsearchConfig) -> Result<(), String> {
        let dir = self.file.parent().ok_or("config.json has no folder")?;
        std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
        let data = serde_json::to_vec_pretty(cfg).map_err(|e| e.to_string())?;
        let temp = self.file.with_extension(format!("{}.tmp", random_hex()));
        let written = write_private(&temp, &data).and_then(|()| {
            if Self::read(path).as_ref() != Ok(self) {
                return Err(CHANGED_MEANWHILE.into());
            }
            std::fs::rename(&temp, &self.file).map_err(|e| e.to_string())
        });
        if written.is_err() {
            let _ = std::fs::remove_file(&temp);
        }
        written?;
        // Best effort, so the rename also survives a power cut. The new file is
        // already in place: a failure here must not be reported as a failed save.
        #[cfg(unix)]
        let _ = std::fs::File::open(dir).and_then(|dir| dir.sync_all());
        Ok(())
    }
}

/// Creates a file only its owner can read, and waits until it is on disk.
fn write_private(path: &Path, data: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut options = std::fs::OpenOptions::new();
    options.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path).map_err(|e| e.to_string())?;
    file.write_all(data).and_then(|()| file.sync_all()).map_err(|e| e.to_string())
}

/// Where `path` leads once every link in it is followed. What does not exist yet is
/// appended to the nearest folder that does.
///
/// A link to nowhere is an error. It gives "not found" too, but the settings behind
/// it exist somewhere, so they must not turn into the defaults.
fn resolve(path: &Path) -> Result<PathBuf, String> {
    for existing in path.ancestors() {
        match existing.symlink_metadata() {
            Ok(_) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        }
        let resolved = std::fs::canonicalize(existing).map_err(|e| match e.kind() {
            ErrorKind::NotFound => unreadable("is behind a broken link"),
            _ => e.to_string(),
        })?;
        // Component by component: joining an empty rest would add a slash.
        let missing = path.strip_prefix(existing).unwrap_or(Path::new(""));
        return Ok(resolved.components().chain(missing.components()).collect());
    }
    Err("config directory not found".into())
}

/// Generates a 32-byte hex secret from /dev/urandom (Unix) or RandomState fallback.
pub(crate) fn random_hex() -> String {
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

#[cfg(test)]
mod tests {
    use super::*;

    const HOSTED: &str = "https://bandsearch-api.onrender.com";

    /// A config directory of its own per test, removed afterwards.
    struct TestDir(PathBuf);

    impl TestDir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("bandsearch-{}", random_hex()));
            std::fs::create_dir(&dir).unwrap();
            Self(dir)
        }
        fn store(&self) -> ConfigStore {
            ConfigStore::new(Ok(self.0.clone()))
        }
        fn file(&self) -> PathBuf {
            self.0.join("bandsearch").join("config.json")
        }
        fn write(&self, text: &str) {
            std::fs::create_dir_all(self.0.join("bandsearch")).unwrap();
            std::fs::write(self.file(), text).unwrap();
        }
        fn text(&self) -> String {
            std::fs::read_to_string(self.file()).unwrap()
        }
    }

    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_broken_link_is_an_error_and_not_the_hosted_default() {
        use std::os::unix::fs::symlink;
        // The file itself.
        let dir = TestDir::new();
        std::fs::create_dir(dir.0.join("bandsearch")).unwrap();
        symlink(dir.0.join("gone.json"), dir.file()).unwrap();
        assert_eq!(dir.store().load().err().unwrap(), "config_unreadable");
        assert!(dir.store().update(|cfg| cfg.use_local_api = true).is_err());
        assert!(dir.file().is_symlink(), "a save must not replace the link");
        // The bandsearch folder, and the config directory above it.
        let dir = TestDir::new();
        symlink(dir.0.join("gone"), dir.0.join("bandsearch")).unwrap();
        assert!(dir.store().load().is_err());
        symlink(dir.0.join("gone"), dir.0.join("config")).unwrap();
        assert!(ConfigStore::new(Ok(dir.0.join("config"))).load().is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_save_goes_through_a_link_into_a_private_file() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = TestDir::new();
        let real = dir.0.join("dotfiles.json");
        std::fs::create_dir(dir.0.join("bandsearch")).unwrap();
        std::fs::write(&real, "{}").unwrap();
        symlink(&real, dir.file()).unwrap();
        dir.store().update(|cfg| cfg.brave_api_key = "k".into()).unwrap();
        assert!(dir.file().is_symlink());
        assert!(std::fs::read_to_string(&real).unwrap().contains("\"k\""));
        assert_eq!(std::fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
        let names: Vec<_> = std::fs::read_dir(&dir.0).unwrap().map(|e| e.unwrap().file_name()).collect();
        assert_eq!(names.len(), 2, "no temporary file stays behind: {names:?}");
    }

    #[test]
    fn a_save_that_starts_during_another_waits_and_keeps_both_changes() {
        let dir = TestDir::new();
        let store = dir.store();
        let (started, second_started) = std::sync::mpsc::channel();
        std::thread::scope(|scope| {
            store
                .update(|cfg| {
                    let store = &store;
                    scope.spawn(move || {
                        started.send(()).unwrap();
                        store.update(|cfg| cfg.brave_api_key = "second".into()).unwrap();
                    });
                    second_started.recv().unwrap();
                    // Not a matter of timing: the second save cannot read or
                    // write anything while this one holds the lock.
                    assert!(store.lock.try_lock().is_err());
                    cfg.llm_api_key = "first".into();
                })
                .unwrap();
        });
        let cfg = store.load().unwrap();
        assert_eq!((cfg.llm_api_key.as_str(), cfg.brave_api_key.as_str()), ("first", "second"));
    }

    #[test]
    fn a_file_we_cannot_read_gives_a_code_and_not_its_content() {
        let dir = TestDir::new();
        dir.write(r#"{"onboarding_completed":"scw-secret"}"#);
        assert_eq!(dir.store().load().err().unwrap(), "config_unreadable");
    }

    #[test]
    fn an_update_that_changes_nothing_writes_nothing() {
        let dir = TestDir::new();
        dir.store().update(|cfg| cfg.api_endpoint_url.clear()).unwrap();
        assert!(!dir.file().exists());
        let text = r#"{ "jwt_secret": "kept" }"#;
        dir.write(text);
        dir.store().update(|cfg| cfg.jwt_secret = "kept".into()).unwrap();
        assert_eq!(dir.text(), text);
    }

    #[test]
    fn a_save_never_overwrites_what_someone_else_wrote_meanwhile() {
        let before = r#"{"brave_api_key":"old"}"#;
        for (stored, meanwhile) in [
            (Some(before), Some("{ half an edit, secret-value")),
            (Some(before), Some(r#"{"brave_api_key":"secret-value"}"#)),
            (Some(before), None),
            (None, Some(r#"{"brave_api_key":"secret-value"}"#)),
        ] {
            let dir = TestDir::new();
            std::fs::create_dir(dir.0.join("bandsearch")).unwrap();
            let put = |text: Option<&str>| match text {
                Some(text) => std::fs::write(dir.file(), text).unwrap(),
                None => drop(std::fs::remove_file(dir.file())),
            };
            put(stored);
            // The change runs after the read and before the write.
            let result = dir.store().update(|cfg| {
                put(meanwhile);
                cfg.brave_api_key = "ours".into();
            });
            assert_eq!(std::fs::read_to_string(dir.file()).ok().as_deref(), meanwhile);
            assert!(!result.unwrap_err().contains("secret-value"));
            let files = std::fs::read_dir(dir.0.join("bandsearch")).unwrap().count();
            assert_eq!(files, meanwhile.iter().count(), "no temporary file stays behind");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_save_does_not_follow_a_link_that_was_moved_meanwhile() {
        use std::os::unix::fs::symlink;
        let dir = TestDir::new();
        std::fs::create_dir(dir.0.join("bandsearch")).unwrap();
        for name in ["one", "two"] {
            std::fs::write(dir.0.join(name), "{}").unwrap();
        }
        symlink(dir.0.join("one"), dir.file()).unwrap();
        let result = dir.store().update(|cfg| {
            std::fs::remove_file(dir.file()).unwrap();
            symlink(dir.0.join("two"), dir.file()).unwrap();
            cfg.brave_api_key = "ours".into();
        });
        assert!(result.is_err());
        for name in ["one", "two"] {
            assert_eq!(std::fs::read_to_string(dir.0.join(name)).unwrap(), "{}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn a_first_save_does_not_follow_a_folder_link_that_was_moved_meanwhile() {
        use std::os::unix::fs::symlink;
        // The link is the bandsearch folder, or the config directory above it.
        for link in ["bandsearch", "config"] {
            let dir = TestDir::new();
            let (a, b, link_path) = (dir.0.join("a"), dir.0.join("b"), dir.0.join(link));
            std::fs::create_dir(&a).unwrap();
            std::fs::create_dir(&b).unwrap();
            symlink(&a, &link_path).unwrap();
            let store = match link {
                "config" => ConfigStore::new(Ok(link_path.clone())),
                _ => dir.store(),
            };
            let result = store.update(|cfg| {
                std::fs::remove_file(&link_path).unwrap();
                symlink(&b, &link_path).unwrap();
                cfg.brave_api_key = "ours".into();
            });
            assert_eq!(result.unwrap_err(), CHANGED_MEANWHILE);
            assert_eq!(std::fs::read_dir(&b).unwrap().count(), 0);
            // Without another move the first save arrives, through the link.
            store.update(|cfg| cfg.brave_api_key = "ours".into()).unwrap();
            assert_eq!(store.load().unwrap().brave_api_key, "ours");
            assert!(link_path.is_symlink());
            assert_ne!(std::fs::read_dir(&b).unwrap().count(), 0);
        }
    }

    #[test]
    fn removing_the_legacy_key_gives_way_to_an_outside_edit() {
        let dir = TestDir::new();
        dir.write(r#"{"gemini_api_key":"old","brave_api_key":"b"}"#);
        let stored = Stored::read(&dir.file()).unwrap();
        let cfg = stored.parse().unwrap();
        for edit in ["{ half an edit", r#"{"brave_api_key":"newer"}"#] {
            dir.write(edit);
            let cfg = stored.without_legacy_key(&dir.file(), cfg.clone());
            assert_eq!(dir.text(), edit);
            // The app starts with what it read, without the key.
            assert_eq!((cfg.gemini_api_key.as_str(), cfg.brave_api_key.as_str()), ("", "b"));
        }
    }

    #[test]
    fn an_unknown_config_directory_is_reported_and_not_replaced_by_defaults() {
        let store = ConfigStore::new(Err("no home".into()));
        assert_eq!(store.load().err().as_deref(), Some("no home"));
        assert!(store.update(|_| ()).is_err());
    }

    #[test]
    fn the_legacy_gemini_key_is_removed_from_disk_when_settings_load() {
        // A Gemini key cannot run the Scaleway default; keeping an unusable
        // secret on disk would only be data held for nothing.
        let dir = TestDir::new();
        dir.write(r#"{"gemini_api_key":"old-gemini","brave_api_key":"b"}"#);
        let cfg = dir.store().load().unwrap();
        assert_eq!((cfg.llm_api_key.as_str(), cfg.brave_api_key.as_str()), ("", "b"));
        assert!(!dir.text().contains("gemini"));
        assert!(dir.text().contains("\"b\""));
    }

    #[test]
    fn local_is_an_additive_persistent_choice() {
        let dir = TestDir::new();
        dir.write(r#"{"onboarding_completed":true,"llm_api_key":"key","api_endpoint_url":" "}"#);
        assert_eq!(dir.store().load().unwrap().api_base_url(3001), HOSTED);
        dir.store().update(|cfg| cfg.use_local_api = true).unwrap();
        let loaded = dir.store().load().unwrap();
        assert!(loaded.uses_local_api());
        assert!(loaded.onboarding_completed);
        assert_eq!(loaded.llm_api_key, "key");
    }

    #[test]
    fn only_a_missing_config_gets_defaults_and_bad_files_survive_saves() {
        let dir = TestDir::new();
        let store = dir.store();
        assert_eq!(store.load().unwrap().api_endpoint_url, "");
        store.update(|cfg| cfg.api_endpoint_url = "https://music.example".into()).unwrap();
        assert_eq!(store.load().unwrap().api_endpoint_url, "https://music.example");
        for bad in ["{", "null", "[]", r#"{"api_endpoint_url":4}"#, r#"{"api_endpoint_url":"broken"}"#] {
            dir.write(bad);
            assert!(store.load().is_err());
            assert!(store.update(|cfg| cfg.use_local_api = true).is_err());
            assert_eq!(dir.text(), bad);
        }
        std::fs::remove_file(dir.file()).unwrap();
        std::fs::create_dir(dir.file()).unwrap();
        assert!(store.load().is_err());
    }

    #[test]
    fn only_explicit_local_without_an_override_selects_the_sidecar() {
        let hosted = "https://bandsearch-api.onrender.com";
        let custom = "https://remote.example/base";
        for (url, local, expected) in [
            ("", false, hosted),
            ("  ", false, hosted),
            ("", true, "http://localhost:3012"),
            (custom, false, custom),
            (custom, true, custom),
            ("http://localhost:3001", false, "http://localhost:3001"),
        ] {
            let cfg = BandsearchConfig {
                api_endpoint_url: url.into(),
                use_local_api: local,
                ..Default::default()
            };
            assert_eq!(cfg.api_base_url(3012), expected);
            assert_eq!(cfg.uses_local_api(), expected == "http://localhost:3012");
        }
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
    fn config_defaults_api_endpoint_url_to_empty_when_absent() {
        // Older config.json files predate the field; serde(default) must keep them valid.
        let cfg: BandsearchConfig = serde_json::from_str(r#"{"brave_api_key":"k"}"#)
            .expect("config without api_endpoint_url must still parse");
        assert_eq!(cfg.api_endpoint_url, "");
        assert!(!cfg.uses_local_api());
        assert_eq!(cfg.api_base_url(3001), "https://bandsearch-api.onrender.com");
    }

    #[test]
    fn config_round_trips_api_endpoint_url() {
        let cfg: BandsearchConfig =
            serde_json::from_str(r#"{"api_endpoint_url":"https://remote.example"}"#)
                .expect("config with api_endpoint_url must parse");
        assert_eq!(cfg.api_endpoint_url, "https://remote.example");
        assert!(!cfg.uses_local_api());
    }
}
