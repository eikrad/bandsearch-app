// The Android project in src-tauri/gen/android is generated once and then edited by
// hand. Running `tauri android init` again silently undoes the edits, so they are
// checked here, together with the config the Android build merges over
// tauri.conf.json. The reasons are in docs/development.md, "Android".
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const tauriDir = path.resolve(path.dirname(process.argv[1]), "..", "src-tauri");
const project = path.join(tauriDir, "gen", "android");

function read(...parts: string[]): string {
  return fs.readFileSync(path.join(...parts), "utf8");
}

test("the Android app keeps the main window on a secure, stable origin", () => {
  const { app } = JSON.parse(read(tauriDir, "tauri.android.conf.json"));
  // The merge replaces the whole array, so label and title are repeated. Changing
  // useHttpsScheme later changes the origin and signs everyone out (#321).
  assert.deepEqual(app, {
    windows: [{ label: "main", title: "Bandsearch", useHttpsScheme: true }],
  });
});

test("only the Android build drops the Node sidecar", () => {
  const android = JSON.parse(read(tauriDir, "tauri.android.conf.json"));
  assert.equal(android.bundle.externalBin, null);
  assert.deepEqual(JSON.parse(read(tauriDir, "tauri.conf.json")).bundle.externalBin, ["binaries/node"]);
});

test("the Android build tools are the pinned versions", () => {
  for (const file of ["build.gradle.kts", "buildSrc/build.gradle.kts"]) {
    assert.match(read(project, file), /com\.android\.tools\.build:gradle:9\.5\.2"/, file);
  }
  const app = read(project, "app", "build.gradle.kts");
  assert.match(app, /minSdk = 29\b/);
  assert.match(app, /applicationId = "app\.bandsearch"/);
  // NDK_HOME alone decides the NDK.
  assert.doesNotMatch(app, /ndkVersion/);
});

test("Gradle is verified before it runs", () => {
  const wrapper = read(project, "gradle", "wrapper", "gradle-wrapper.properties");
  assert.match(wrapper, /gradle-9\.6\.1-bin\.zip/);
  // Both published by Gradle: https://gradle.org/release-checksums/
  assert.match(
    wrapper,
    /^distributionSha256Sum=9c0f7faeeb306cb14e4279a3e084ca6b596894089a0638e68a07c945a32c9e14\r?$/m,
  );
  const jar = fs.readFileSync(path.join(project, "gradle", "wrapper", "gradle-wrapper.jar"));
  assert.equal(
    createHash("sha256").update(jar).digest("hex"),
    "497c8c2a7e5031f6aa847f88104aa80a93532ec32ee17bdb8d1d2f67a194a9c7",
  );
});

// Cloud backup only: a transfer to a new phone may still copy the token. The rules
// for that come with #391.
test("Android's cloud backup leaves the login token out", () => {
  assert.match(read(project, "app", "src", "main", "AndroidManifest.xml"), /android:allowBackup="false"/);
});

test("a signing key cannot be committed by accident", () => {
  const ignored = read(project, ".gitignore").split(/\r?\n/);
  for (const pattern of ["*.jks", "*.keystore"]) assert.ok(ignored.includes(pattern), pattern);
});
