import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";

const releasePath = resolve(
  __dirname,
  "../../../.github/workflows/release.yml",
);

test("release workflow file exists", () => {
  assert.ok(existsSync(releasePath), "Expected .github/workflows/release.yml");
});

const releaseYml = existsSync(releasePath)
  ? readFileSync(releasePath, "utf8")
  : "";

const releasePleasePath = resolve(
  __dirname,
  "../../../.github/workflows/release-please.yml",
);
const releasePleaseYml = existsSync(releasePleasePath)
  ? readFileSync(releasePleasePath, "utf8")
  : "";

test("release builds start from release-please or by hand, not from a tag push", () => {
  assert.ok(
    /workflow_call:/.test(releaseYml),
    "Expected a workflow_call trigger",
  );
  assert.ok(
    /workflow_dispatch:/.test(releaseYml),
    "Expected a workflow_dispatch trigger for test builds",
  );
  assert.ok(
    !/^\s*push:/m.test(releaseYml),
    "A tag push must not build: release-please's own tag would start a second build",
  );
  assert.ok(
    releasePleaseYml.includes("uses: ./.github/workflows/release.yml"),
    "Expected release-please.yml to call release.yml",
  );
});

test("release workflow matrix covers linux, windows, and macos", () => {
  assert.ok(releaseYml.includes("ubuntu-latest"), "Expected ubuntu-latest");
  assert.ok(releaseYml.includes("windows-latest"), "Expected windows-latest");
  assert.ok(releaseYml.includes("macos-latest"), "Expected macos-latest");
});

test("release workflow downloads Node sidecars for each platform", () => {
  assert.ok(
    releaseYml.includes("node-x86_64-unknown-linux-gnu"),
    "Expected Linux sidecar name",
  );
  assert.ok(
    releaseYml.includes("node-x86_64-pc-windows-msvc.exe"),
    "Expected Windows sidecar name",
  );
  assert.ok(
    releaseYml.includes("node-aarch64-apple-darwin"),
    "Expected macOS ARM sidecar name",
  );
});

test("release workflow bundles the Node sidecar version from .nvmrc", () => {
  // The installers ship this Node binary. Hardcoded, it stayed on 26.5.1 and
  // missed the 2026-10-21 Node security release.
  assert.ok(
    !/node-v\d+\.\d+\.\d+/.test(releaseYml),
    "Expected no hardcoded Node version in the sidecar downloads",
  );
  assert.ok(
    releaseYml.includes(".nvmrc"),
    "Expected the sidecar version read from .nvmrc",
  );
});

test("release workflow uses tauri-action with desktop projectPath", () => {
  assert.ok(
    releaseYml.includes("tauri-apps/tauri-action"),
    "Expected tauri-apps/tauri-action",
  );
  assert.ok(
    /projectPath:\s*apps\/desktop/.test(releaseYml),
    "Expected projectPath: apps/desktop",
  );
});

test("desktop package.json exposes tauri script for tauri-action", () => {
  const pkg = JSON.parse(
    readFileSync(
      resolve(__dirname, "../../../apps/desktop/package.json"),
      "utf8",
    ),
  );
  assert.equal(
    pkg.scripts?.tauri,
    "tauri",
    'Expected apps/desktop package.json scripts.tauri = "tauri"',
  );
});

test("release workflow signs updater artifacts via secrets", () => {
  assert.ok(
    releaseYml.includes("TAURI_SIGNING_PRIVATE_KEY"),
    "Expected TAURI_SIGNING_PRIVATE_KEY",
  );
  assert.ok(
    releaseYml.includes("TAURI_SIGNING_PRIVATE_KEY_PASSWORD"),
    "Expected TAURI_SIGNING_PRIVATE_KEY_PASSWORD",
  );
});

test("release builds go into a draft that is published only after every build", () => {
  assert.ok(
    /releaseDraft:\s*true/.test(releaseYml),
    "Expected releaseDraft: true",
  );
  assert.ok(
    /releaseId:\s*\$\{\{\s*inputs\.release_id/.test(releaseYml),
    "Expected uploads into the draft release-please created (releaseId)",
  );
  assert.ok(
    /needs:\s*\[release-please, build\]/.test(releasePleaseYml) &&
      releasePleaseYml.includes("--draft=false") &&
      releasePleaseYml.includes("--latest"),
    "Expected a publish job that needs the builds and marks the release latest",
  );
});

test("manual test builds create a draft prerelease", () => {
  assert.ok(
    /prerelease:\s*\$\{\{\s*!inputs\.release_id\s*\}\}/.test(releaseYml),
    "Expected prerelease when no release_id is given",
  );
});

test("a run that creates no release fails while a real release is still a draft (#245)", () => {
  // Re-running all jobs of a failed release finds the draft, so release-please
  // reports no new release and build and publish are skipped. That run must not
  // be green: green has to mean "published".
  const step = releasePleaseYml.match(/- name: Fail while a release is stuck as a draft[\s\S]*?(?=\n      - |\n  \w)/)?.[0];
  assert.ok(step, "Expected a step that fails while a release is stuck as a draft");
  assert.ok(
    step.includes("steps.release.outputs.release_created != 'true'"),
    "The check belongs to runs that created no release",
  );
  assert.ok(
    step.includes("RELEASE_PLEASE_TOKEN"),
    "Listing drafts needs the PAT; GITHUB_TOKEN here is read-only",
  );
  assert.ok(
    /isDraft/.test(step) && /isPrerelease/.test(step),
    "Test builds are draft pre-releases and must not count as stuck",
  );
  assert.ok(step.includes("exit 1"), "Expected the step to fail the run");
  assert.ok(
    releasePleaseYml.indexOf("Fail while a release is stuck as a draft") <
      releasePleaseYml.indexOf("Read the draft release's id"),
    "Check it before anything else runs",
  );
});
