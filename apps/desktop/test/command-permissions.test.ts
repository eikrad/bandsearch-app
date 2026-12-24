// Tauri rejects an app command that no granted permission allows (#330). The Rust
// build enforces that each platform is granted exactly its commands (build.rs, with
// Tauri's own resolver). These checks read the source files, so they also run where
// the Rust crate is not built.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const tauriDir = path.resolve(path.dirname(process.argv[1]), "..", "src-tauri");

// Written out on purpose: derived from the Rust list, the checks below would agree
// with a command that was added for Android by mistake.
const ANDROID_COMMANDS = ["llm_config_status", "save_api_endpoint_url"];

function read(relativePath: string): string {
  return fs.readFileSync(path.join(tauriDir, relativePath), "utf8");
}

/** The words of a comma-separated Rust macro argument list. */
function names(list: string): string[] {
  return list
    .split(",")
    .map((name) => name.trim())
    .filter((name) => /^\w+$/.test(name));
}

function sharedCommands(): string[] {
  const list = read("src/app_commands.rs").match(/\$then!\[([^$]*)\$\(/);
  assert.ok(list, "app_commands.rs must list the shared commands in $then![...]");
  return names(list[1]);
}

function desktopOnlyCommands(): string[] {
  const list = read("src/app_commands.rs").match(/shared_commands!\(\s*\$then,([^)]*)\)/);
  assert.ok(list, "app_commands.rs must add the desktop commands to the shared ones");
  return names(list[1]);
}

type Capability = { windows: string[]; platforms?: string[]; permissions: string[] };

function capability(name: string): Capability {
  return JSON.parse(read(`capabilities/${name}.json`)) as Capability;
}

function permissionsFor(commands: string[]): string[] {
  return commands.map((command) => `allow-${command.replaceAll("_", "-")}`).sort();
}

const isAppPermission = (permission: string) => !permission.includes(":");

test("Android is registered and granted only the two shared commands", () => {
  assert.deepEqual(sharedCommands().sort(), ANDROID_COMMANDS);
  // default.json names no platform, so it applies to Android too.
  const shared = capability("default");
  assert.equal(shared.platforms, undefined);
  assert.deepEqual(shared.permissions.filter(isAppPermission).sort(), permissionsFor(ANDROID_COMMANDS));
});

test("the desktop commands are granted on desktop platforms only", () => {
  const desktop = capability("desktop");
  assert.deepEqual(desktop.platforms, ["linux", "macOS", "windows"]);
  assert.deepEqual([...desktop.permissions].sort(), permissionsFor(desktopOnlyCommands()));
  assert.deepEqual(fs.readdirSync(path.join(tauriDir, "capabilities")).sort(), ["default.json", "desktop.json"]);
});

test("only the main window gets permissions", () => {
  assert.deepEqual(capability("default").windows, ["main"]);
  assert.deepEqual(capability("desktop").windows, ["main"]);
});

test("the shell registers the app commands from the lists in app_commands.rs", () => {
  const lib = read("src/lib.rs");
  assert.match(lib, /invoke_handler\(shared_commands!\(generate_handler\)\)/);
  assert.match(lib, /invoke_handler\(desktop_commands!\(generate_handler\)\)/);
  assert.doesNotMatch(lib, /generate_handler!\s*\[/, "no second, hand-written command list");
});

test("the main window gets exactly the plugin permissions the frontend uses", () => {
  const plugin = capability("default").permissions.filter((permission) => !isAppPermission(permission));

  assert.deepEqual(plugin.sort(), [
    // listen() for the update-available event, among the core defaults.
    "core:default",
    // openExternalLink's openUrl: allow-default-urls is only a URL scope, the command
    // needs allow-open-url. opener:default would add reveal-item-in-dir, unused.
    "opener:allow-default-urls",
    "opener:allow-open-url",
    // No updater:* permission: the frontend installs through the app's own
    // install_update command, and the Rust updater API is not behind the ACL.
  ]);
});
