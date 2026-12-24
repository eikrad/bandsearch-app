// What the window may ask of Tauri, on every platform. `build.rs` fails the build
// over it, and the tests of this crate check the platforms they do not run on.

use std::collections::{BTreeMap, BTreeSet};
use tauri_utils::acl::capability::{Capability, PermissionEntry};
use tauri_utils::acl::get_capabilities;
use tauri_utils::config::Config;
use tauri_utils::platform::Target;

/// The permissions besides those for the app's own commands.
const PLUGIN_PERMISSIONS: &[&str] = &[
    // listen() for the update-available event, among the core defaults.
    "core:default",
    // openExternalLink's openUrl: allow-default-urls is only a URL scope, the command
    // needs allow-open-url. opener:default would add reveal-item-in-dir, unused.
    "opener:allow-default-urls",
    "opener:allow-open-url",
    // No updater:* permission: the frontend installs through the app's own
    // install_update command, and the Rust updater API is not behind the ACL.
];

/// An error unless the capabilities that apply on `target` give the main window of
/// the app itself, and nothing else, the permissions above and `allow-<name>` for
/// each of `commands`.
///
/// Compared as a whole, so a new kind of grant or denial fails here instead of
/// being overlooked. `files` are the capability files; the config can replace or
/// select them, as Tauri does it. What a permission like `core:default` contains is
/// Tauri's to say and not checked.
pub fn check_capabilities(
    files: BTreeMap<String, Capability>,
    config: &Config,
    target: Target,
    commands: &[&str],
) -> Result<(), String> {
    let mut granted = BTreeSet::new();
    let capabilities = get_capabilities(config, files, None).map_err(|e| e.to_string())?;
    for capability in capabilities.into_values().filter(|c| c.is_active(&target)) {
        let only_our_main_window = capability.local
            && capability.remote.is_none()
            && capability.windows == ["main"]
            && capability.webviews.is_empty();
        if !only_our_main_window {
            return Err(format!(
                "capability \"{}\" must be for the local window \"main\" only",
                capability.identifier
            ));
        }
        for permission in capability.permissions {
            match permission {
                PermissionEntry::PermissionRef(identifier) => {
                    granted.insert(identifier.get().to_string());
                }
                PermissionEntry::ExtendedPermission { identifier, .. } => {
                    return Err(format!("{} must not have a scope of its own", identifier.get()));
                }
            }
        }
    }

    let expected: BTreeSet<String> = commands
        .iter()
        .map(|command| format!("allow-{}", command.replace('_', "-")))
        .chain(PLUGIN_PERMISSIONS.iter().map(|permission| permission.to_string()))
        .collect();
    if granted != expected {
        let missing: Vec<_> = expected.difference(&granted).collect();
        let unexpected: Vec<_> = granted.difference(&expected).collect();
        return Err(format!("{target}: missing {missing:?}, unexpected {unexpected:?}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    const ANDROID_COMMANDS: &[&str] = &["llm_config_status", "save_api_endpoint_url"];

    /// Checks the capabilities of this app on `target` after `change` to the files,
    /// with the config as it is, or with `in_config` as its capabilities.
    fn check(target: Target, change: impl Fn(&mut Value), in_config: Option<Value>) -> Result<(), String> {
        let files = include_str!(concat!(env!("OUT_DIR"), "/capabilities.json"));
        let mut files: Value = serde_json::from_str(files).unwrap();
        change(&mut files);
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let (mut config, _) = tauri_utils::config::parse::read_from(target, root).unwrap();
        if let Some(capabilities) = in_config {
            config["app"]["security"]["capabilities"] = capabilities;
        }
        let commands = match target {
            Target::Android => ANDROID_COMMANDS,
            _ => desktop_commands!(command_names),
        };
        let files = serde_json::from_value(files).unwrap();
        check_capabilities(files, &serde_json::from_value(config).unwrap(), target, commands)
    }

    #[test]
    fn every_platform_has_exactly_its_permissions() {
        for target in [Target::Android, Target::Linux, Target::MacOS, Target::Windows] {
            assert_eq!(check(target, |_| (), None), Ok(()), "{target:?}");
        }
    }

    #[test]
    fn any_other_permission_is_an_error() {
        for extra in [
            json!("allow-install-update"),
            json!("deny-llm-config-status"),
            json!("opener:allow-reveal-item-in-dir"),
            json!("updater:allow-install"),
            // The right permission, but for more addresses than it has by itself.
            json!({ "identifier": "opener:allow-open-url", "allow": [{ "url": "file://*" }] }),
        ] {
            let add = |files: &mut Value| {
                files["default"]["permissions"].as_array_mut().unwrap().push(extra.clone());
            };
            assert!(check(Target::Android, add, None).is_err(), "{extra}");
        }
        let remove = |files: &mut Value| drop(files["default"]["permissions"].as_array_mut().unwrap().pop());
        assert!(check(Target::Android, remove, None).is_err());
    }

    #[test]
    fn a_grant_to_anything_but_our_own_main_window_is_an_error() {
        for (key, value) in [
            ("windows", json!(["*"])),
            ("windows", json!(["main", "other"])),
            ("webviews", json!(["*"])),
            ("remote", json!({ "urls": ["https://example.com"] })),
            ("local", json!(false)),
        ] {
            let set = |files: &mut Value| files["default"][key] = value.clone();
            assert!(check(Target::Android, set, None).is_err(), "{key}: {value}");
        }
    }

    #[test]
    fn capabilities_in_the_config_count_too() {
        let every_webview = json!({
            "identifier": "inline",
            "webviews": ["*"],
            "permissions": ["allow-save-api-endpoint-url", "opener:allow-reveal-item-in-dir"]
        });
        assert!(check(Target::Android, |_| (), Some(json!(["default", every_webview]))).is_err());
        // Naming only one of the files switches the other off.
        assert!(check(Target::Linux, |_| (), Some(json!(["default"]))).is_err());
        assert_eq!(check(Target::Linux, |_| (), Some(json!(["default", "desktop"]))), Ok(()));
    }
}
