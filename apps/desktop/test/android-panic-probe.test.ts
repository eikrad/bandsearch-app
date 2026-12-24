// The panic probe is a test build that crashes on purpose. It must not reach users:
// no normal build enables it, and the APK check tells the two apart.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { exportedSymbols, verifyApk } from "../scripts/verify-android-apk.js";

const desktopDir = path.resolve(path.dirname(process.argv[1]), "..");
const LIBRARY = "lib/arm64-v8a/libbandsearch_lib.so";
const ENTRY = "Java_app_bandsearch_Rust_onCreate";
const PROBE = "bandsearch_panic_probe_enabled";
const NO_PROBE = "bandsearch_panic_probe_absent";

/** The smallest 64-bit ARM ELF file with a dynamic symbol table. */
function library(exported: string[], imported: string[] = []): Buffer {
  const all = [...exported, ...imported];
  const names = Buffer.from(`\0${all.map((name) => `${name}\0`).join("")}`, "latin1");
  const symbols = Buffer.alloc(24 * (all.length + 1));
  let nameAt = 1;
  all.forEach((name, i) => {
    const at = 24 * (i + 1);
    symbols.writeUInt32LE(nameAt, at);
    symbols.writeUInt16LE(i < exported.length ? 7 : 0, at + 6);
    nameAt += name.length + 1;
  });

  const header = Buffer.alloc(64);
  header.write("\x7fELF\x02\x01", "latin1");
  header.writeUInt16LE(183, 18);
  header.writeBigUInt64LE(BigInt(64 + symbols.length + names.length), 40);
  header.writeUInt16LE(64, 58);
  header.writeUInt16LE(3, 60);

  const section = (type: number, offset: number, size: number, link: number): Buffer => {
    const entry = Buffer.alloc(64);
    entry.writeUInt32LE(type, 4);
    entry.writeBigUInt64LE(BigInt(offset), 24);
    entry.writeBigUInt64LE(BigInt(size), 32);
    entry.writeUInt32LE(link, 40);
    return entry;
  };
  return Buffer.concat([
    header,
    symbols,
    names,
    section(0, 0, 0, 0),
    section(11, 64, symbols.length, 2),
    section(3, 64 + symbols.length, names.length, 0),
  ]);
}

const RELEASE = library([ENTRY, NO_PROBE]);
const PROBE_BUILD = library([ENTRY, PROBE]);
const verify = (lib: Buffer, expected: "release" | "probe", files = ["classes.dex", LIBRARY]) =>
  verifyApk(files, () => lib, expected);

test("the exported symbols are read, imported ones are not", () => {
  assert.deepEqual([...exportedSymbols(library([ENTRY, "b"], ["abort"]))], [ENTRY, "b"]);
});

test("a probe APK fails the release check, and a release APK the probe check", () => {
  verify(RELEASE, "release");
  verify(PROBE_BUILD, "probe");
  assert.throws(() => verify(PROBE_BUILD, "release"), /this is a probe build/);
  assert.throws(() => verify(RELEASE, "probe"), /this is a release build/);
});

test("an APK must say which build it is, and say only one thing", () => {
  // What a symbol table that was cut off or misread looks like.
  const silent = library([ENTRY]);
  const both = library([ENTRY, NO_PROBE, PROBE]);
  for (const expected of ["release", "probe"] as const) {
    assert.throws(() => verify(silent, expected), /exactly one build marker, found none/);
    assert.throws(() => verify(both, expected), /exactly one build marker, found/);
  }
});

test("an APK that cannot be judged fails the check", () => {
  assert.throws(() => verify(library([NO_PROBE]), "release"), /is not exported/);
  assert.throws(() => verify(Buffer.from("not a library at all"), "release"), /64-bit ARM/);
  assert.throws(() => verify(RELEASE.subarray(0, 100), "release"));
  assert.throws(() => verify(RELEASE, "release", ["classes.dex"]), /no library/);
  assert.throws(
    () => verify(RELEASE, "release", [LIBRARY, "lib/x86_64/libbandsearch_lib.so"]),
    /expected only/,
  );
});

test("each build exports its own marker and not the other's", () => {
  const markers = fs.readFileSync(path.join(desktopDir, "src-tauri", "src", "build_marker.rs"), "utf8")
    .replaceAll("\r\n", "\n");
  for (const [cfg, name] of [
    ['feature = "panic-probe"', PROBE],
    ['not(feature = "panic-probe")', NO_PROBE],
  ]) {
    assert.ok(markers.includes(`#[cfg(${cfg})]\n#[no_mangle]\npub static ${name}: u8 = 1;`), name);
  }
});

test("nothing enables the probe on its own", () => {
  const tauriDir = path.join(desktopDir, "src-tauri");
  const cargo = fs.readFileSync(path.join(tauriDir, "Cargo.toml"), "utf8");
  assert.match(cargo, /^panic-probe = \[\]$/m);
  assert.doesNotMatch(cargo, /^default\s*=/m);

  const configs = fs.readdirSync(tauriDir).filter((name) => /^tauri\..*conf\.json$/.test(name));
  assert.ok(configs.includes("tauri.conf.json"));
  for (const name of configs) {
    const { build } = JSON.parse(fs.readFileSync(path.join(tauriDir, name), "utf8"));
    assert.equal(build?.features, undefined, name);
  }

  const workflows = path.resolve(desktopDir, "..", "..", ".github", "workflows");
  for (const name of fs.readdirSync(workflows)) {
    const text = fs.readFileSync(path.join(workflows, name), "utf8");
    assert.doesNotMatch(text, /panic-probe|BANDSEARCH_PANIC_PROBE|--all-features/, name);
  }
});
