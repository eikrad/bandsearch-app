/**
 * Builds the local MusicBrainz artist extract from the JSON dump.
 *
 *   npx tsx scripts/build-musicbrainz-extract.ts <artist.tar.xz> <out.sqlite> [dump-name]
 *
 * The dump is at https://data.metabrainz.org/pub/musicbrainz/data/json-dumps/
 * (`LATEST` names the newest directory). Needs `tar` with xz support.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import Database from "better-sqlite3";
import { artistRowFromDump, createExtractWriter, dumpLines, type DumpArtist } from "../src/integrations/musicbrainzExtract.js";

async function main(): Promise<void> {
  const [archive, out, dumpName = ""] = process.argv.slice(2);
  if (!archive || !out) {
    console.error("usage: build-musicbrainz-extract.ts <artist.tar.xz> <out.sqlite> [dump-name]");
    process.exit(2);
  }

  const partial = `${out}.partial`;
  fs.rmSync(partial, { force: true });
  const db = new Database(partial);
  db.pragma("journal_mode = OFF");
  db.pragma("synchronous = OFF");
  db.pragma("cache_size = -262144");
  const writer = createExtractWriter(db);

  const started = Date.now();
  const tar = spawn("tar", ["-xOJf", archive, "mbdump/artist"], { stdio: ["ignore", "pipe", "inherit"] });
  const exited = new Promise<number | null>((resolve) => tar.on("close", resolve));
  let skipped = 0;
  let seen = 0;
  for await (const line of dumpLines(tar.stdout)) {
    if (!line) continue;
    seen += 1;
    let artist: DumpArtist;
    try {
      artist = JSON.parse(line) as DumpArtist;
    } catch (error) {
      throw new Error(`line ${seen} is not JSON: ${line.slice(0, 300)}`, { cause: error });
    }
    const row = artistRowFromDump(artist);
    if (row) writer.add(row);
    else skipped += 1;
    if (seen % 250_000 === 0) console.log(`${seen} artists, ${Math.round((Date.now() - started) / 1000)} s`);
  }
  const code = await exited;
  if (code !== 0) {
    console.error(`tar exited with ${code}`);
    process.exit(1);
  }

  const { artists, keys } = writer.finish({ dump: dumpName, builtAt: new Date().toISOString() });
  db.close();
  fs.renameSync(partial, out);
  const mb = (fs.statSync(out).size / 1024 / 1024).toFixed(0);
  console.log(`${artists} artists, ${keys} name keys, ${skipped} skipped: ${out} (${mb} MB) in ${Math.round((Date.now() - started) / 1000)} s`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
