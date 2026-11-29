import BetterSqlite3, { type Database } from "better-sqlite3";
import { nameKeys } from "../agent/research/artistNames.js";
import {
  countryOf,
  lifeSpanOf,
  type AreaResponse,
  type LifeSpanResponse,
  type MusicBrainzArtistRecord,
  type MusicBrainzLifeSpan,
} from "./musicbrainz.js";

/**
 * A local copy of the MusicBrainz artist facts the search reads, built from
 * the JSON dump (`artist.tar.xz`, one artist per line). Looking a name up here
 * takes milliseconds; the web service allows one request a second and is often
 * busy.
 */

const LINE_FEED = 0x0a;

/**
 * The dump's lines, split at line feeds only. Names hold U+0085, U+2028 and
 * carriage returns inside their JSON strings, and readline ends a line at some
 * of them. A line feed byte never occurs inside a UTF-8 character, so each
 * line decodes whole.
 */
export async function* dumpLines(chunks: AsyncIterable<Buffer>): AsyncGenerator<string> {
  let rest = Buffer.alloc(0);
  for await (const chunk of chunks) {
    let buffer = rest.length > 0 ? Buffer.concat([rest, chunk]) : chunk;
    let start = 0;
    for (let end = buffer.indexOf(LINE_FEED, start); end !== -1; end = buffer.indexOf(LINE_FEED, start)) {
      yield buffer.toString("utf8", start, end);
      start = end + 1;
    }
    buffer = buffer.subarray(start);
    rest = Buffer.from(buffer);
  }
  if (rest.length > 0) yield rest.toString("utf8");
}

type Counted = { name?: string; count?: number | null };

/** One line of the dump; the shape of the web service's artist with every inc. */
export type DumpArtist = {
  id?: string;
  name?: string;
  disambiguation?: string | null;
  type?: string | null;
  country?: string | null;
  area?: AreaResponse | null;
  "life-span"?: LifeSpanResponse | null;
  aliases?: Array<{ name?: string }> | null;
  tags?: Counted[] | null;
  genres?: Counted[] | null;
  rating?: { "votes-count"?: number | null } | null;
  relations?: Array<{
    type?: string;
    direction?: string;
    artist?: { id?: string };
    url?: { resource?: string };
  }> | null;
};

export type ExtractArtistRow = {
  mbid: string;
  name: string;
  disambiguation: string;
  aliases: string[];
  country: string | null;
  lifeSpan: MusicBrainzLifeSpan;
  /** Most votes first. */
  tags: string[];
  genres: string[];
  /** MusicBrainz ids of the band's members, past and present. */
  members: string[];
  /**
   * How much MusicBrainz knows about the artist: tag votes, rating votes and
   * relations. Decides between artists of the same name, as the search score
   * of the web service did.
   */
  weight: number;
  /** nameKeys of the name and every alias. */
  keys: string[];
};

const list = <T>(value: T[] | null | undefined): T[] => (Array.isArray(value) ? value : []);

function byVotes(items: Counted[] | null | undefined): string[] {
  return list(items)
    .filter((item): item is Counted & { name: string } => typeof item?.name === "string" && item.name !== "")
    .map((item, index) => ({ name: item.name, count: item.count ?? 0, index }))
    .sort((a, b) => b.count - a.count || a.index - b.index)
    .map((item) => item.name);
}

export function artistRowFromDump(artist: DumpArtist): ExtractArtistRow | null {
  if (!artist.id || !artist.name) return null;
  const aliases = list(artist.aliases)
    .map((alias) => alias?.name)
    .filter((name): name is string => typeof name === "string" && name !== "");
  const relations = list(artist.relations);
  const members = relations
    .filter((rel) => rel?.type === "member of band" && rel.direction === "backward")
    .map((rel) => rel.artist?.id)
    .filter((id): id is string => typeof id === "string" && id !== "");
  const tagVotes = list(artist.tags).reduce((sum, tag) => sum + (tag?.count ?? 0), 0);
  return {
    mbid: artist.id,
    name: artist.name,
    disambiguation: artist.disambiguation ?? "",
    aliases,
    country: countryOf(artist),
    lifeSpan: lifeSpanOf(artist["life-span"]),
    tags: byVotes(artist.tags),
    genres: byVotes(artist.genres),
    members,
    weight: tagVotes + (artist.rating?.["votes-count"] ?? 0) + relations.length,
    keys: [...new Set([artist.name, ...aliases].flatMap(nameKeys))],
  };
}

const SCHEMA = `
CREATE TABLE artist (
  id INTEGER PRIMARY KEY,
  mbid TEXT NOT NULL,
  name TEXT NOT NULL,
  disambiguation TEXT NOT NULL,
  aliases TEXT NOT NULL,
  country TEXT,
  begin TEXT,
  end TEXT,
  ended INTEGER NOT NULL,
  tags TEXT NOT NULL,
  genres TEXT NOT NULL,
  members TEXT NOT NULL,
  weight INTEGER NOT NULL
);
CREATE TEMP TABLE name_key_staging (key TEXT NOT NULL, artist INTEGER NOT NULL);
CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`;

/**
 * Writes rows into an empty database. The name index is sorted once at the
 * end: inserting four million keys in name order into a B-tree as they come
 * is several times slower.
 */
export function createExtractWriter(db: Database) {
  db.exec(SCHEMA);
  db.exec("BEGIN");
  const insertArtist = db.prepare(
    `INSERT INTO artist (mbid, name, disambiguation, aliases, country, begin, end, ended, tags, genres, members, weight)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertKey = db.prepare("INSERT INTO temp.name_key_staging (key, artist) VALUES (?, ?)");
  let artists = 0;
  let keys = 0;

  return {
    add(row: ExtractArtistRow) {
      const { lastInsertRowid } = insertArtist.run(
        row.mbid,
        row.name,
        row.disambiguation,
        JSON.stringify(row.aliases),
        row.country,
        row.lifeSpan.begin ?? null,
        row.lifeSpan.end ?? null,
        row.lifeSpan.ended ? 1 : 0,
        JSON.stringify(row.tags),
        JSON.stringify(row.genres),
        JSON.stringify(row.members),
        row.weight,
      );
      for (const key of row.keys) insertKey.run(key, lastInsertRowid);
      artists += 1;
      keys += row.keys.length;
    },

    /** Builds the indexes and records where the data came from. */
    finish(meta: Record<string, string> = {}) {
      db.exec(`
        CREATE UNIQUE INDEX artist_mbid ON artist (mbid);
        CREATE TABLE name_key (key TEXT NOT NULL, artist INTEGER NOT NULL, PRIMARY KEY (key, artist)) WITHOUT ROWID;
        INSERT INTO name_key SELECT DISTINCT key, artist FROM temp.name_key_staging ORDER BY key, artist;
        DROP TABLE temp.name_key_staging;
      `);
      const insertMeta = db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)");
      for (const [key, value] of Object.entries(meta)) insertMeta.run(key, value);
      db.exec("COMMIT");
      return { artists, keys };
    },
  };
}

type StoredArtist = {
  mbid: string;
  name: string;
  aliases: string;
  country: string | null;
  begin: string | null;
  end: string | null;
  ended: number;
  tags: string;
  genres: string;
  weight: number;
};

/** What the extract knows about one artist, in the shape of the web service's lookup. */
export type ExtractArtistFacts = {
  id: string;
  name: string;
  tags: string[];
  genres: string[];
  lifeSpan: MusicBrainzLifeSpan;
  country: string | null;
};

const COLUMNS = "a.mbid, a.name, a.aliases, a.country, a.begin, a.end, a.ended, a.tags, a.genres, a.weight";

const lifeSpanOfRow = (row: StoredArtist): MusicBrainzLifeSpan => ({
  begin: row.begin ?? undefined,
  end: row.end ?? undefined,
  ended: row.ended === 1,
});

/** Reads an extract built by createExtractWriter. */
export function openExtract(db: Database) {
  const byKeys = db.prepare(
    `SELECT DISTINCT ${COLUMNS}
     FROM name_key k JOIN artist a ON a.id = k.artist
     WHERE k.key IN (SELECT value FROM json_each(?))
     ORDER BY a.id`,
  );
  const byMbid = db.prepare(`SELECT ${COLUMNS} FROM artist a WHERE a.mbid = ?`);

  return {
    /**
     * Every artist whose name or alias could be one of the names, in one query:
     * the web service's name search, without its one request a second. The
     * caller decides which of them is meant, with findArtistNamed.
     */
    findArtistsByName(names: string[]): MusicBrainzArtistRecord[] {
      const keys = [...new Set(names.filter((name) => name.trim()).flatMap(nameKeys))];
      if (keys.length === 0) return [];
      return (byKeys.all(JSON.stringify(keys)) as StoredArtist[]).map((row) => ({
        id: row.mbid,
        name: row.name,
        score: row.weight,
        aliases: JSON.parse(row.aliases) as string[],
        tags: JSON.parse(row.tags) as string[],
        lifeSpan: lifeSpanOfRow(row),
        country: row.country,
      }));
    },

    /** The artist with this MusicBrainz id; null when the dump has none. */
    lookupArtist(mbid: string): ExtractArtistFacts | null {
      const row = byMbid.get(mbid) as StoredArtist | undefined;
      if (!row) return null;
      return {
        id: row.mbid,
        name: row.name,
        tags: JSON.parse(row.tags) as string[],
        genres: JSON.parse(row.genres) as string[],
        lifeSpan: lifeSpanOfRow(row),
        country: row.country,
      };
    },

    /** Where the data came from, as given to finish(). */
    meta(): Record<string, string> {
      const rows = db.prepare("SELECT key, value FROM meta").all() as Array<{ key: string; value: string }>;
      return Object.fromEntries(rows.map((row) => [row.key, row.value]));
    },
  };
}

export type MusicBrainzExtract = ReturnType<typeof openExtract>;

/** Opens an extract file read-only; a missing file is an error, not an empty extract. */
export function openExtractFile(path: string): MusicBrainzExtract {
  try {
    return openExtract(new BetterSqlite3(path, { readonly: true, fileMustExist: true }));
  } catch (error) {
    throw new Error(`MUSICBRAINZ_EXTRACT_PATH: cannot open the MusicBrainz extract at ${path}`, { cause: error });
  }
}

/**
 * The web client with its lookups by id answered from the extract. The web
 * service is asked only for artists the dump does not have yet.
 */
export function withMusicBrainzExtract<Web extends { lookupArtist: (mbid: string) => Promise<ExtractArtistFacts> }>(
  web: Web,
  extract: MusicBrainzExtract,
): Omit<Web, "lookupArtist"> & { lookupArtist: (mbid: string) => Promise<ExtractArtistFacts> } {
  return {
    ...web,
    async lookupArtist(mbid: string) {
      return extract.lookupArtist(mbid) ?? web.lookupArtist(mbid);
    },
  };
}
