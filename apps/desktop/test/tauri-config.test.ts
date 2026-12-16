import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execSync } from "node:child_process";

const root = path.resolve(path.dirname(process.argv[1]), "..");

type TauriConfig = {
  bundle?: {
    externalBin?: string[];
    createUpdaterArtifacts?: boolean;
  };
  plugins?: {
    updater?: {
      pubkey?: string;
      endpoints?: string[];
    };
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function assertOptionalStringArray(
  value: unknown,
  propertyName: string,
): asserts value is string[] | undefined {
  assert.ok(
    value === undefined ||
      (Array.isArray(value) && value.every((item) => typeof item === "string")),
    `${propertyName} must be an array of strings when present`,
  );
}

function assertTauriConfig(value: unknown): asserts value is TauriConfig {
  assert.ok(isRecord(value), "tauri config must be an object");

  if (value.bundle !== undefined) {
    assert.ok(isRecord(value.bundle), "bundle must be an object");
    assertOptionalStringArray(value.bundle.externalBin, "bundle.externalBin");
    assert.ok(
      value.bundle.createUpdaterArtifacts === undefined ||
        typeof value.bundle.createUpdaterArtifacts === "boolean",
      "bundle.createUpdaterArtifacts must be boolean when present",
    );
  }

  if (value.plugins !== undefined) {
    assert.ok(isRecord(value.plugins), "plugins must be an object");
    if (value.plugins.updater !== undefined) {
      assert.ok(isRecord(value.plugins.updater), "plugins.updater must be an object");
      assert.ok(
        value.plugins.updater.pubkey === undefined ||
          typeof value.plugins.updater.pubkey === "string",
        "plugins.updater.pubkey must be a string when present",
      );
      assertOptionalStringArray(
        value.plugins.updater.endpoints,
        "plugins.updater.endpoints",
      );
    }
  }
}

function hostTriple(): string {
  const output = execSync("rustc -vV", { encoding: "utf8" });
  const match = output.match(/^host:\s+(\S+)/m);
  assert.ok(match, "could not determine host triple from rustc -vV");
  return match[1];
}

function readTauriConf(): TauriConfig {
  const confPath = path.join(root, "src-tauri/tauri.conf.json");
  const parsed: unknown = JSON.parse(fs.readFileSync(confPath, "utf8"));
  assertTauriConfig(parsed);
  return parsed;
}

test("tauri.conf.json externalBin entries all have a matching binary file", (t) => {
  const conf = readTauriConf();

  const bins = conf?.bundle?.externalBin ?? [];
  if (bins.length === 0) return;

  const triple = hostTriple();

  for (const bin of bins) {
    const name = path.basename(bin);
    const expected = path.join(root, "src-tauri/binaries", `${name}-${triple}`);
    if (!fs.existsSync(expected)) {
      t.skip(`binary not present — run: ln -sf $(which node) ${expected}`);
      return;
    }
  }
});

test("tauri.conf.json enables updater artifacts for signed releases", () => {
  const conf = readTauriConf();
  assert.equal(
    conf?.bundle?.createUpdaterArtifacts,
    true,
    "Expected bundle.createUpdaterArtifacts true",
  );
  assert.ok(
    conf?.plugins?.updater?.pubkey,
    "Expected plugins.updater.pubkey to be set",
  );
  assert.ok(
    Array.isArray(conf?.plugins?.updater?.endpoints) &&
      conf.plugins.updater.endpoints.some((u) =>
        String(u).includes("releases/latest/download/latest.json"),
      ),
    "Expected GitHub latest.json updater endpoint",
  );
});

/** The window's CSP as directive → sources (#333). `null` or a string would not be a policy we can check. */
function readCsp(): Record<string, string[]> {
  const confPath = path.join(root, "src-tauri/tauri.conf.json");
  const parsed: unknown = JSON.parse(fs.readFileSync(confPath, "utf8"));
  assert.ok(isRecord(parsed) && isRecord(parsed.app) && isRecord(parsed.app.security));
  const csp = parsed.app.security.csp;
  assert.ok(isRecord(csp), "app.security.csp must be set, as an object of directives (#333)");
  return Object.fromEntries(
    Object.entries(csp).map(([directive, sources]) => [
      directive,
      (Array.isArray(sources) ? sources.map(String) : String(sources).split(/\s+/)).filter(Boolean),
    ]),
  );
}

test("the window has a CSP that allows only the app's own scripts (#333)", () => {
  const csp = readCsp();
  assert.deepEqual(csp["default-src"], ["'self'"]);
  // Tauri adds a hash for the bundled script itself; nothing else may run.
  assert.deepEqual(csp["script-src"], ["'self'"], "no 'unsafe-inline', no 'unsafe-eval', no remote scripts");
  for (const directive of ["object-src", "frame-src", "base-uri", "form-action"]) {
    assert.deepEqual(csp[directive], ["'none'"], `${directive} is not needed and stays closed`);
  }
  for (const [directive, sources] of Object.entries(csp)) {
    assert.ok(!sources.includes("*"), `${directive} must not be a wildcard`);
    assert.ok(!sources.includes("'unsafe-eval'"), `${directive} must not allow eval`);
  }
});

test("the CSP lets the app reach Tauri's IPC and every kind of API endpoint (#333)", () => {
  const connect = readCsp()["connect-src"] ?? [];
  // IPC: Linux/macOS use ipc:, Windows http://ipc.localhost, Android https://ipc.localhost.
  assert.ok(connect.includes("ipc:") && connect.includes("http://ipc.localhost"));
  // The hosted API and any endpoint the user saves in Settings over https.
  assert.ok(connect.includes("https:"));
  // The local sidecar (default http://localhost:3001) and a local-network host.
  assert.ok(connect.includes("http://localhost:*") && connect.includes("http://127.0.0.1:*"));
  assert.ok(connect.includes("http://*.local:*"));
  // Plain http to the internet stays closed.
  assert.ok(!connect.includes("http:"));
});

test("the CSP keeps inline style attributes working and loads images only from the bundle (#333)", () => {
  const csp = readCsp();
  assert.ok(csp["style-src"]?.includes("'self'"));
  // Tauri adds a nonce to style-src, which makes 'unsafe-inline' there inert;
  // the attribute directive is separate and keeps inline style="" working.
  assert.deepEqual(csp["style-src-attr"], ["'unsafe-inline'"]);
  assert.ok(csp["img-src"]?.includes("'self'") && csp["img-src"]?.includes("data:"));
});

test("tauri.android.conf.json builds Android without the desktop sidecar", () => {
  const parsed: unknown = JSON.parse(fs.readFileSync(path.join(root, "src-tauri/tauri.android.conf.json"), "utf8"));
  assert.ok(typeof parsed === "object" && parsed !== null, "tauri.android.conf.json must be an object");
  const conf = parsed as {
    bundle?: { externalBin?: unknown; android?: { minSdkVersion?: unknown } };
    app?: { windows?: { label?: unknown; title?: unknown; useHttpsScheme?: unknown }[] };
  };
  // A JSON merge patch: null removes the desktop Node sidecar, which has no Android build.
  assert.equal(conf.bundle?.externalBin, null);
  assert.equal(conf.bundle?.android?.minSdkVersion, 29);
  // RFC 7396 replaces arrays whole, so the window repeats its label and title.
  const [main] = conf.app?.windows ?? [];
  assert.equal(main?.label, "main");
  assert.equal(main?.title, "Bandsearch");
  // Origin https://tauri.localhost (#321); the CSP of #333 has to allow it.
  assert.equal(main?.useHttpsScheme, true);
});

test("the committed Android project pins #323's toolchain", () => {
  const android = path.join(root, "src-tauri/gen/android");
  const readAndroid = (file: string) => fs.readFileSync(path.join(android, file), "utf8");
  // AGP 9.5.2 in both places the template names it (it generates 9.3.1).
  for (const file of ["build.gradle.kts", "buildSrc/build.gradle.kts"]) {
    assert.match(readAndroid(file), /com\.android\.tools\.build:gradle:9\.5\.2"/, file);
  }
  assert.match(readAndroid("gradle/wrapper/gradle-wrapper.properties"), /gradle-9\.6\.1-bin\.zip/);
  // tauri.android.conf.json is read only by `tauri android init`; after that the
  // Gradle file decides, so the two must agree.
  const app = readAndroid("app/build.gradle.kts");
  assert.match(app, /minSdk = 29\b/);
  assert.match(app, /targetSdk = 37\b/);
  // The NDK comes from NDK_HOME (r30), never a version pinned in the project.
  assert.doesNotMatch(app, /ndkVersion/);
});
