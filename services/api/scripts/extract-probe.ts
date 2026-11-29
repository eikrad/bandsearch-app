/**
 * Throwaway server for testing the MusicBrainz extract on a Render free
 * instance: is the file from the build still there after the instance wakes
 * up, and how fast is a lookup then? Not part of the app; delete it once the
 * search reads the extract.
 *
 *   npx tsx services/api/scripts/extract-probe.ts [path/to/musicbrainz-artists.sqlite]
 *
 * At start it looks up 50 real band names once from a cold disk and logs the
 * result as one JSON line, so the Render logs show it without a request.
 *
 * GET /health  → {"ok":true}
 * GET /probe   → file size, dump, and one more lookup with its time (also logged)
 */
import fs from "node:fs";
import http from "node:http";
import Database from "better-sqlite3";
import { findArtistNamed } from "../src/agent/research/artistNames.js";
import { openExtract } from "../src/integrations/musicbrainzExtract.js";

/** Band names from the golden eval runs; a few are unknown to MusicBrainz. */
const NAMES = [
  "God Alone.", "Atlantic Ridge", "Onryo Over October", "Bormavet", ".(((DEEP))).", "JAS2", "Burial Site",
  "Papangu", "Nightmarer", "Pensées Nocturnes", "The Pagan Minstrel", "Ildra", "Neon Odin", "USA Nails",
  "Rash Decision", "Praises", "Mother Of Satan", "FORES", "Scope of The Paradox", "Sylvanaut", "Eternal Lives",
  "Eyes Like Mirrors", "Substrata", "Anders Dixen", "Dea Artio", "Urban Nightmare", "Cruel Life Inside",
  "Gloaming", "Farson", "Vermilion", "Void Sector Zero", "Чур", "暴君", "PUFFER", "Nurseflesh",
  "Substrata Lucens", "Longheads", "Libido Fuzz", "Acid Rooster", "porcelainheart", "Whiteweek",
  "Undignified Cave", "Vexo", "Fungoid Stream", "Frog Myst", "Beyond Shame", "Nigh Ungodly",
  "Behold… the Arctopus", "Nova Collective", "Unreqvited",
];

const round = (ms: number) => Math.round(ms * 10) / 10;

function main(): void {
  const [file = "data/musicbrainz-artists.sqlite"] = process.argv.slice(2);
  const startedAt = new Date().toISOString();
  const present = fs.existsSync(file);
  const extract = present ? openExtract(new Database(file, { readonly: true, fileMustExist: true })) : null;
  let lookups = 0;
  let firstLookupMs: number | null = null;
  let listeningAfterMs = 0;

  const lookup = () => {
    const before = performance.now();
    const artists = extract!.findArtistsByName(NAMES);
    const ms = round(performance.now() - before);
    lookups += 1;
    firstLookupMs ??= ms;
    return { names: NAMES.length, found: NAMES.filter((name) => findArtistNamed(name, artists)).length, ms, nthSinceStart: lookups };
  };
  const rssMB = () => Math.round(process.memoryUsage().rss / 1024 / 1024);
  const sizeMB = () => Math.round(fs.statSync(file).size / 1024 / 1024);

  if (extract) {
    const cold = lookup();
    const warm = lookup();
    console.log(JSON.stringify({ event: "extract_probe_start", sizeMB: sizeMB(), meta: extract.meta(), cold, warm, rssMB: rssMB() }));
  } else {
    console.log(JSON.stringify({ event: "extract_probe_start", error: `no extract at ${file}` }));
  }

  const server = http.createServer((req, res) => {
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body, null, 2));
    };
    if (req.url === "/health") return send(200, { ok: true });
    if (req.url !== "/probe") return send(404, { error: "not found" });
    if (!extract) return send(500, { error: `no extract at ${file}`, startedAt });

    const result = {
      file,
      sizeMB: sizeMB(),
      meta: extract.meta(),
      startedAt,
      listeningAfterMs,
      uptimeSec: Math.round(process.uptime()),
      rssMB: rssMB(),
      /** The first lookup after start reads its pages from disk. */
      firstLookupMs,
      lookup: lookup(),
    };
    console.log(JSON.stringify({ event: "extract_probe_request", ...result }));
    return send(200, result);
  });

  server.listen(Number(process.env.PORT ?? 3000), () => {
    listeningAfterMs = Math.round(process.uptime() * 1000);
    console.log(`extract probe listening after ${listeningAfterMs} ms; extract ${present ? "present" : "missing"}`);
  });
}

main();
