// Tauri rejects an app command that no granted permission allows (#330). These
// checks run in CI, which does not build the Rust crate, so they read what the
// build produced and committed: the app's ACL manifest in gen/schemas. The Rust
// side enforces the same at build time (build.rs) and end to end on the mock
// runtime (main.rs tests).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const tauriDir = path.resolve(path.dirname(process.argv[1]), "..", "src-tauri");

function read(relativePath: string): string {
  return fs.readFileSync(path.join(tauriDir, relativePath), "utf8");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown, what: string): string[] {
  assert.ok(
    Array.isArray(value) && value.every((item) => typeof item === "string"),
    `${what} must be an array of strings`,
  );
  return value;
}

/** One section of the command list in src/app_commands.rs: `shared: [...]` or `desktop: [...]`. */
function commandSection(section: "shared" | "desktop"): string[] {
  const source = read("src/app_commands.rs");
  const list = source.match(new RegExp(`${section}:\\s*\\[([^\\]]*)\\]`));
  assert.ok(list, `src/app_commands.rs must list the ${section} commands as ${section}: [...]`);
  const names = list[1]
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  assert.ok(names.length > 0, `the ${section} command list must not be empty`);
  return names;
}

/** Commands every platform registers, Android included. */
const sharedCommands = (): string[] => commandSection("shared");
/** Desktop-only commands: provisioning secrets for the local sidecar, and the in-app updater. */
const desktopCommands = (): string[] => commandSection("desktop");

/** App permission identifier -> the commands it allows, as the last build generated them. */
function appPermissions(): Map<string, string[]> {
  const manifests: unknown = JSON.parse(read("gen/schemas/acl-manifests.json"));
  assert.ok(isRecord(manifests), "acl-manifests.json must be an object");
  const app = manifests["__app-acl__"];
  assert.ok(isRecord(app) && isRecord(app.permissions), "acl-manifests.json must hold the app ACL");
  const permissions = new Map<string, string[]>();
  for (const [identifier, permission] of Object.entries(app.permissions)) {
    assert.ok(isRecord(permission) && isRecord(permission.commands), `${identifier} must list commands`);
    permissions.set(identifier, stringArray(permission.commands.allow, `${identifier} commands.allow`));
  }
  return permissions;
}

interface Capability {
  windows: unknown;
  platforms?: unknown;
  permissions: string[];
}

function capability(file: string): Capability {
  const parsed: unknown = JSON.parse(read(`capabilities/${file}`));
  assert.ok(isRecord(parsed), `capabilities/${file} must be an object`);
  return {
    windows: parsed.windows,
    platforms: parsed.platforms,
    permissions: stringArray(parsed.permissions, `${file} permissions`),
  };
}

/** Granted on every platform, Android included. */
const sharedCapability = (): Capability => capability("default.json");
/** Granted only on the desktop platforms. */
const desktopCapability = (): Capability => capability("desktop.json");

/** The commands no permission granted by `granted` allows. */
function notAllowed(commands: string[], granted: string[]): string[] {
  const permissions = appPermissions();
  const grantedSet = new Set(granted);
  return commands.filter(
    (command) =>
      ![...permissions].some(([identifier, allows]) => grantedSet.has(identifier) && allows.includes(command)),
  );
}

test("lib.rs registers the app commands from the one list in app_commands.rs", () => {
  const lib = read("src/lib.rs");
  assert.match(lib, /\.invoke_handler\(app_commands!\(app_handler\)\)/);
  assert.doesNotMatch(lib, /generate_handler!\s*\[\s*\w/, "no second, hand-written command list");
});

test("main.rs only starts the library, so desktop and Android run the same app", () => {
  const main = read("src/main.rs");
  assert.match(main, /bandsearch_lib::run\(\)/);
  assert.doesNotMatch(main, /tauri::Builder/);
});

test("the desktop capability applies to the desktop platforms only", () => {
  const desktop = desktopCapability();
  assert.deepEqual(desktop.windows, ["main"]);
  assert.deepEqual(desktop.platforms, ["linux", "macOS", "windows"]);
});

test("the shared capability applies to every platform", () => {
  const shared = sharedCapability();
  assert.deepEqual(shared.windows, ["main"]);
  assert.equal(shared.platforms, undefined, "a platform list here would drop Android or desktop");
});

test("every shared command has a permission and the shared capability grants it", () => {
  assert.deepEqual(
    notAllowed(sharedCommands(), sharedCapability().permissions),
    [],
    "add the command to app_commands.rs and its allow-<name> permission to capabilities/default.json, " +
      "then build once (cargo check) so gen/schemas/acl-manifests.json is regenerated",
  );
});

test("every desktop command has a permission and the desktop capability grants it", () => {
  assert.deepEqual(
    notAllowed(desktopCommands(), desktopCapability().permissions),
    [],
    "add the command to app_commands.rs and its allow-<name> permission to capabilities/desktop.json, " +
      "then build once (cargo check) so gen/schemas/acl-manifests.json is regenerated",
  );
});

test("Android is granted no desktop-only command", () => {
  const permissions = appPermissions();
  const desktopOnly = new Set(desktopCommands());
  const leaked = sharedCapability().permissions.filter((identifier) =>
    (permissions.get(identifier) ?? []).some((command) => desktopOnly.has(command)),
  );
  assert.deepEqual(leaked, [], "desktop-only permissions belong in capabilities/desktop.json");
});

test("no capability grants an app permission beyond its registered commands", () => {
  const permissions = appPermissions();
  const surplus = (granted: string[], commands: Set<string>) =>
    granted
      .filter((identifier) => !identifier.includes(":"))
      .filter((identifier) => !(permissions.get(identifier) ?? []).some((c) => commands.has(c)));

  assert.deepEqual(surplus(sharedCapability().permissions, new Set(sharedCommands())), []);
  assert.deepEqual(surplus(desktopCapability().permissions, new Set(desktopCommands())), []);
});

test("the main window gets exactly the plugin permissions the frontend uses", () => {
  const plugin = sharedCapability().permissions.filter((identifier) => identifier.includes(":"));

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
  assert.deepEqual(
    desktopCapability().permissions.filter((identifier) => identifier.includes(":")),
    [],
    "the desktop capability grants app commands only",
  );
});
