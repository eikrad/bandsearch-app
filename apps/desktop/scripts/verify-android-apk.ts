// Checks a built APK before anyone gets it:
//
//   npx tsx scripts/verify-android-apk.ts <apk> [--probe]
//
// It must contain exactly one native library, ours for arm64, and must not be the
// test build that panics on purpose (--probe: must be that build). Every build says
// what it is through one exported symbol, so a release is recognized by what it
// has, not by what was not found. Searching the file for text proves nothing,
// because the optimizer may drop or inline text. Whatever cannot be read fails the
// check.
import { execFileSync } from "node:child_process";

export type Build = "release" | "probe";

const LIBRARY = "lib/arm64-v8a/libbandsearch_lib.so";
// Defined in src-tauri/src/build_marker.rs.
const MARKERS: Record<Build, string> = {
  release: "bandsearch_panic_probe_absent",
  probe: "bandsearch_panic_probe_enabled",
};
// The Java side starts the app through this one.
const ENTRY_SYMBOL = "Java_app_bandsearch_Rust_onCreate";

const SHT_DYNSYM = 11;
const EM_AARCH64 = 183;
const SYMBOL_BYTES = 24;

/** The names a 64-bit ARM library exports, from its dynamic symbol table. */
export function exportedSymbols(elf: Buffer): Set<string> {
  const isElf64LittleEndian = elf.subarray(0, 6).equals(Buffer.from("\x7fELF\x02\x01", "latin1"));
  if (!isElf64LittleEndian || elf.readUInt16LE(18) !== EM_AARCH64) {
    throw new Error("not a 64-bit ARM library");
  }
  const sectionTable = Number(elf.readBigUInt64LE(40));
  const sectionBytes = elf.readUInt16LE(58);
  const sections = Array.from({ length: elf.readUInt16LE(60) }, (_, i) => {
    const at = sectionTable + i * sectionBytes;
    return {
      type: elf.readUInt32LE(at + 4),
      offset: Number(elf.readBigUInt64LE(at + 24)),
      size: Number(elf.readBigUInt64LE(at + 32)),
      link: elf.readUInt32LE(at + 40),
    };
  });
  const symbols = sections.find((section) => section.type === SHT_DYNSYM);
  const names = symbols && sections[symbols.link];
  if (!names) throw new Error("no dynamic symbol table");

  const exported = new Set<string>();
  for (let at = symbols.offset; at < symbols.offset + symbols.size; at += SYMBOL_BYTES) {
    const isDefined = elf.readUInt16LE(at + 6) !== 0;
    if (!isDefined) continue;
    const start = names.offset + elf.readUInt32LE(at);
    exported.add(elf.toString("latin1", start, elf.indexOf(0, start)));
  }
  return exported;
}

/** Throws unless the APK's files are those of the expected build. */
export function verifyApk(files: string[], read: (file: string) => Buffer, expected: Build): void {
  const libraries = files.filter((file) => file.startsWith("lib/") || file.endsWith(".so"));
  if (libraries.length !== 1 || libraries[0] !== LIBRARY) {
    throw new Error(`expected only ${LIBRARY}, found: ${libraries.join(", ") || "no library"}`);
  }
  const symbols = exportedSymbols(read(LIBRARY));
  if (!symbols.has(ENTRY_SYMBOL)) throw new Error(`${ENTRY_SYMBOL} is not exported`);
  const builds = (Object.keys(MARKERS) as Build[]).filter((build) => symbols.has(MARKERS[build]));
  const [actual] = builds;
  if (builds.length !== 1) {
    throw new Error(`expected exactly one build marker, found ${builds.join(" and ") || "none"}`);
  }
  if (actual !== expected) throw new Error(`this is a ${actual} build, expected a ${expected} build`);
}

function main(): void {
  const args = process.argv.slice(2);
  const expected: Build = args.includes("--probe") ? "probe" : "release";
  const [apk, ...rest] = args.filter((arg) => arg !== "--probe");
  if (!apk || rest.length > 0) throw new Error("usage: verify-android-apk.ts <apk> [--probe]");

  const unzip = (...options: string[]) => execFileSync("unzip", options, { maxBuffer: 2 ** 30 });
  const files = unzip("-Z1", apk).toString("utf8").split("\n").filter(Boolean);
  verifyApk(files, (file) => unzip("-p", apk, file), expected);
  console.log(`${apk}: ${expected} build, arm64 only`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    console.error(`APK check failed: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
