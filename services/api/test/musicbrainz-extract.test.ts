import test from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { findArtistNamed, nameKeys } from "../src/agent/research/artistNames.js";
import {
  artistRowFromDump,
  createExtractWriter,
  dumpLines,
  openExtract,
  withMusicBrainzExtract,
  type DumpArtist,
} from "../src/integrations/musicbrainzExtract.js";

const shares = (a: string, b: string) => nameKeys(a).some((key) => nameKeys(b).includes(key));

test("two spellings that name the same artist share a name key", () => {
  for (const [a, b] of [
    ["Capra", "capra"],
    ["LANTLOS", "Lantlôs"],
    ["The Moving Sidewalks", "Moving Sidewalks"],
    ["Cure, The", "The Cure"],
    ["!!!", "!!!"],
  ] as const) {
    assert.equal(findArtistNamed(a, [{ name: b, score: 0, aliases: [] }])?.name, b, `${a} / ${b} close`);
    assert.ok(shares(a, b), `${a} / ${b} share a key`);
  }
});

test("names that merely resemble each other share no key", () => {
  assert.equal(shares("Watching the Rain", "Oasis"), false);
  assert.equal(shares("Fen", "Fenriz"), false);
  // Only possibly the same artist (#366): verification does not accept it, so the index need not find it.
  assert.equal(shares("Motley Crue", "Mötley Crüe"), false);
});

const stooges: DumpArtist = {
  id: "794c6bf2-3241-416f-9b8f-24e2d84a1c4b",
  name: "The Stooges",
  disambiguation: "",
  type: "Group",
  country: "US",
  area: { "iso-3166-1-codes": ["US"] },
  "life-span": { begin: "1967", end: null, ended: false },
  aliases: [{ name: "Stooges" }, { name: "Iggy and the Stooges" }],
  tags: [{ name: "garage punk", count: 1 }, { name: "garage rock", count: 7 }, { name: "hard rock", count: 6 }],
  genres: [{ name: "garage punk", count: 1 }, { name: "garage rock", count: 7 }],
  rating: { "votes-count": 6 },
  relations: [
    { type: "member of band", direction: "backward", artist: { id: "f37b3f31-b1f8-4b88-8cb5-b34f709b17d7" } },
    { type: "member of band", direction: "forward", artist: { id: "not-a-member" } },
    { type: "official homepage", direction: "forward", url: { resource: "https://iggyandthestooges.com" } },
  ],
};

test("a dump record becomes a row with the facts the search reads", () => {
  const row = artistRowFromDump(stooges);

  assert.deepEqual(row && { ...row, keys: undefined }, {
    mbid: "794c6bf2-3241-416f-9b8f-24e2d84a1c4b",
    name: "The Stooges",
    disambiguation: "",
    aliases: ["Stooges", "Iggy and the Stooges"],
    country: "US",
    lifeSpan: { begin: "1967", end: undefined, ended: false },
    tags: ["garage rock", "hard rock", "garage punk"],
    genres: ["garage rock", "garage punk"],
    members: ["f37b3f31-b1f8-4b88-8cb5-b34f709b17d7"],
    weight: 6 + 14 + 3,
    keys: undefined,
  });
  assert.deepEqual(row?.keys, ["stooges", "iggyandthestooges"]);
});

test("a city area gives its country", () => {
  const row = artistRowFromDump({ ...stooges, country: null, area: { "iso-3166-2-codes": ["IS-1"] } });
  assert.equal(row?.country, "IS");
});

test("a record without id or name is skipped", () => {
  assert.equal(artistRowFromDump({ ...stooges, id: "" }), null);
  assert.equal(artistRowFromDump({ ...stooges, name: undefined }), null);
});

test("the extract finds artists by name key", () => {
  const db = new Database(":memory:");
  const writer = createExtractWriter(db);
  writer.add(artistRowFromDump(stooges)!);
  writer.add(artistRowFromDump({ ...stooges, id: "other-id", name: "Stooges", aliases: [], relations: [] })!);
  writer.finish();

  const ids = db
    .prepare("SELECT a.mbid FROM name_key k JOIN artist a ON a.id = k.artist WHERE k.key = ? ORDER BY a.mbid")
    .all("stooges")
    .map((r) => (r as { mbid: string }).mbid);
  assert.deepEqual(ids, ["794c6bf2-3241-416f-9b8f-24e2d84a1c4b", "other-id"]);
  const stored = db.prepare("SELECT tags, members FROM artist WHERE mbid = ?").get(stooges.id) as { tags: string; members: string };
  assert.deepEqual(JSON.parse(stored.tags), ["garage rock", "hard rock", "garage punk"]);
  assert.deepEqual(JSON.parse(stored.members), ["f37b3f31-b1f8-4b88-8cb5-b34f709b17d7"]);
});

function extractWith(...artists: DumpArtist[]) {
  const db = new Database(":memory:");
  const writer = createExtractWriter(db);
  for (const artist of artists) writer.add(artistRowFromDump(artist)!);
  writer.finish({ dump: "20261128-001001" });
  return openExtract(db);
}

test("the extract answers a name search as the web service does", () => {
  const extract = extractWith(stooges, { id: "fen-id", name: "Fen", tags: [{ name: "black metal", count: 2 }] });

  const found = extract.findArtistsByName(["the stooges", "Iggy and the Stooges", "Fenriz"]);

  assert.deepEqual(found, [
    {
      id: stooges.id,
      name: "The Stooges",
      score: 23,
      aliases: ["Stooges", "Iggy and the Stooges"],
      tags: ["garage rock", "hard rock", "garage punk"],
      lifeSpan: { begin: "1967", end: undefined, ended: false },
      country: "US",
    },
  ]);
  assert.equal(findArtistNamed("the stooges", found)?.id, stooges.id);
});

test("the extract says which dump it was built from", () => {
  assert.deepEqual(extractWith(stooges).meta(), { dump: "20261128-001001" });
});

test("no names, no lookup", () => {
  assert.deepEqual(extractWith(stooges).findArtistsByName(["", "  "]), []);
});

test("dump lines end only at a line feed, however the stream is cut", async () => {
  // Names in the dump hold U+0085, U+2028 and carriage returns inside their JSON strings.
  const lines = ['{"name":"New World\u0085 Beck"}', '{"name":"a\u2028b\rc"}', '{"name":"Mötley Crüe"}'];
  const bytes = Buffer.from(`${lines.join("\n")}\n`, "utf8");
  async function* inChunksOf(size: number) {
    for (let i = 0; i < bytes.length; i += size) yield bytes.subarray(i, i + size);
  }

  for (const size of [1, 3, 7, bytes.length]) {
    const read: string[] = [];
    for await (const line of dumpLines(inChunksOf(size))) read.push(line);
    assert.deepEqual(read, lines, `chunks of ${size}`);
  }
});

test("a last line without a line feed is read too", async () => {
  async function* once() {
    yield Buffer.from('{"a":1}\n{"b":2}');
  }
  const read: string[] = [];
  for await (const line of dumpLines(once())) read.push(line);
  assert.deepEqual(read, ['{"a":1}', '{"b":2}']);
});

test("the extract looks an artist up by its MusicBrainz id", () => {
  const extract = extractWith(stooges);

  assert.deepEqual(extract.lookupArtist(stooges.id!), {
    id: stooges.id,
    name: "The Stooges",
    tags: ["garage rock", "hard rock", "garage punk"],
    genres: ["garage rock", "garage punk"],
    lifeSpan: { begin: "1967", end: undefined, ended: false },
    country: "US",
  });
  assert.equal(extract.lookupArtist("not-in-the-dump"), null);
});

test("with the extract, the web service is asked only for artists newer than the dump", async () => {
  const asked: string[] = [];
  const web = {
    async searchArtists(query: string) {
      return [{ id: "x", name: query, score: 100, disambiguation: "" }];
    },
    async lookupArtist(mbid: string) {
      asked.push(mbid);
      return { id: mbid, name: "Brand New Band", tags: [], genres: ["shoegaze"], urls: [], lifeSpan: { ended: false }, country: null };
    },
  };
  const client = withMusicBrainzExtract(web, extractWith(stooges));

  assert.deepEqual((await client.lookupArtist(stooges.id!)).genres, ["garage rock", "garage punk"]);
  assert.deepEqual((await client.lookupArtist("new-id")).genres, ["shoegaze"]);
  assert.deepEqual(asked, ["new-id"]);
  assert.deepEqual(await client.searchArtists("Fen"), [{ id: "x", name: "Fen", score: 100, disambiguation: "" }]);
});
