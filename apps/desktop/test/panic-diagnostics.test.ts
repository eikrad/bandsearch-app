// The release panic diagnostics (#390) can be checked on a phone with a build that
// carries a test trigger: it panics on purpose a few seconds after start. That
// build must never ship. CI does not build the Rust crate, so this checks the
// inputs instead: the feature is off by default, and nothing that builds the app
// (package scripts, Tauri config, workflows) turns it on.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const desktopDir = path.resolve(path.dirname(process.argv[1]), "..");
const repoRoot = path.resolve(desktopDir, "..", "..");
const FEATURE = "panic-test-trigger";

function read(file: string): string {
  return fs.readFileSync(file, "utf8");
}

/** The `[features]` table of Cargo.toml as name -> raw value. */
function cargoFeatures(): Map<string, string> {
  const cargo = read(path.join(desktopDir, "src-tauri", "Cargo.toml"));
  const table = cargo.match(/^\[features\]\n([\s\S]*?)(?=^\[)/m);
  assert.ok(table, "Cargo.toml must declare a [features] table");
  const features = new Map<string, string>();
  for (const line of table[1].split("\n")) {
    const entry = line.match(/^([\w-]+)\s*=\s*(.+)$/);
    if (entry) features.set(entry[1], entry[2].trim());
  }
  return features;
}

test("the panic test trigger is a feature that is off by default", () => {
  const features = cargoFeatures();
  assert.equal(features.get(FEATURE), "[]", `${FEATURE} must exist and enable nothing else`);
  assert.equal(features.get("default"), "[]", "a default feature would ship in every build");
});

test("no build script, Tauri config or workflow enables the panic test trigger", () => {
  const files = [
    path.join(repoRoot, "package.json"),
    path.join(desktopDir, "package.json"),
    ...fs
      .readdirSync(path.join(desktopDir, "src-tauri"))
      .filter((name) => /^tauri(\.[\w-]+)?\.conf\.json$/.test(name))
      .map((name) => path.join(desktopDir, "src-tauri", name)),
    ...fs
      .readdirSync(path.join(repoRoot, ".github", "workflows"))
      .map((name) => path.join(repoRoot, ".github", "workflows", name)),
  ];
  const enabling = files.filter((file) => read(file).includes(FEATURE)).map((file) => path.relative(repoRoot, file));
  assert.deepEqual(enabling, []);
});
