// What Tauri will let the main window call. Shared by `build.rs`, which fails the
// build over it, and the tests of this crate, which check every platform.

use std::collections::BTreeMap;
use tauri_utils::acl::capability::Capability;
use tauri_utils::acl::manifest::Manifest;
use tauri_utils::acl::resolved::{Resolved, ResolvedCommand};
use tauri_utils::acl::{get_capabilities, ExecutionContext};
use tauri_utils::config::Config;
use tauri_utils::platform::Target;

/// The app commands the main window may call on `target`, sorted. Follows what
/// Tauri does at runtime: capabilities in the config replace or select those from
/// the files, and a denied command stays denied whatever else allows it.
///
/// An error if a web page from elsewhere is granted anything, or if Tauri would
/// not check app commands at all.
pub fn main_window_commands(
    acl: &BTreeMap<String, Manifest>,
    files: BTreeMap<String, Capability>,
    config: &Config,
    target: Target,
) -> Result<Vec<String>, String> {
    let capabilities = get_capabilities(config, files, None).map_err(|e| e.to_string())?;
    if let Some(remote) = capabilities.values().find(|c| c.remote.is_some()) {
        return Err(format!("capability \"{}\" grants commands to remote pages", remote.identifier));
    }
    let resolved = Resolved::resolve(acl, capabilities, target).map_err(|e| e.to_string())?;
    if !resolved.has_app_acl {
        return Err("no permissions for the app's own commands: Tauri would allow them all".into());
    }

    let is_local = |grant: &ResolvedCommand| matches!(grant.context, ExecutionContext::Local);
    // Like Tauri, without looking at the window a denial names.
    let is_denied = |name: &String| {
        resolved.denied_commands.get(name).is_some_and(|denials| denials.iter().any(is_local))
    };
    let is_for_main = |grant: &ResolvedCommand| {
        is_local(grant) && grant.windows.iter().chain(&grant.webviews).any(|label| label.matches("main"))
    };
    Ok(resolved
        .allowed_commands
        .iter()
        .filter(|(name, _)| !name.starts_with("plugin:"))
        .filter(|(name, grants)| grants.iter().any(is_for_main) && !is_denied(name))
        .map(|(name, _)| name.clone())
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    /// What `target` is granted if `change` were made to the default capability,
    /// or `security` to `app > security` in the config.
    fn commands(target: Target, change: impl Fn(&mut Value), security: Value) -> Result<Vec<String>, String> {
        let acl = include_str!(concat!(env!("OUT_DIR"), "/acl-manifests.json"));
        let files = include_str!(concat!(env!("OUT_DIR"), "/capabilities.json"));
        let mut files: Value = serde_json::from_str(files).unwrap();
        change(&mut files["default"]);
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        let (mut config, _) = tauri_utils::config::parse::read_from(target, root).unwrap();
        for (key, value) in security.as_object().unwrap() {
            config["app"]["security"][key] = value.clone();
        }
        main_window_commands(
            &serde_json::from_str(acl).unwrap(),
            serde_json::from_value(files).unwrap(),
            &serde_json::from_value(config).unwrap(),
            target,
        )
    }

    #[test]
    fn android_may_call_only_the_two_shared_commands() {
        let granted = |target| commands(target, |_| (), json!({})).unwrap();
        assert_eq!(granted(Target::Android), ["llm_config_status", "save_api_endpoint_url"]);
        for desktop in [Target::Linux, Target::MacOS, Target::Windows] {
            assert_eq!(granted(desktop).len(), 8, "{desktop:?}");
        }
    }

    #[test]
    fn a_denied_command_does_not_count_as_granted() {
        let deny = |default: &mut Value| {
            default["permissions"].as_array_mut().unwrap().push(json!("deny-llm-config-status"));
        };
        assert_eq!(commands(Target::Android, deny, json!({})).unwrap(), ["save_api_endpoint_url"]);
    }

    #[test]
    fn a_grant_to_remote_pages_is_an_error() {
        let remote = |default: &mut Value| default["remote"] = json!({ "urls": ["https://example.com"] });
        assert!(commands(Target::Android, remote, json!({})).unwrap_err().contains("remote"));
    }

    #[test]
    fn capabilities_in_the_config_are_what_counts() {
        let inline = json!({ "capabilities": [{
            "identifier": "inline", "windows": ["main"], "permissions": ["allow-llm-config-status"]
        }] });
        assert_eq!(commands(Target::Android, |_| (), inline).unwrap(), ["llm_config_status"]);
        let only_shared = json!({ "capabilities": ["default"] });
        assert_eq!(commands(Target::Linux, |_| (), only_shared).unwrap().len(), 2);
    }
}
