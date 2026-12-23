import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { applyMigrations, listMigrations } from "../../scripts/migrationFiles.js";
import { createApp } from "../../src/app.js";
import { openStorage } from "../../src/storage/createStorage.js";
import { captureErrors, configFor, settle, stored } from "../helpers/evalRetention.js";

// The purge deletes for good, so it must accept every table shape eval ever
// created and refuse everything else.

const EVENTS_TABLE = `CREATE TABLE recommendation_events (
  id TEXT PRIMARY KEY, session_id TEXT, query TEXT NOT NULL, mode TEXT NOT NULL, obscurity_target TEXT,
  pipeline_version TEXT NOT NULL, brave_hit_count INTEGER NOT NULL DEFAULT 0, extracted_count INTEGER NOT NULL DEFAULT 0,
  verified_count INTEGER NOT NULL DEFAULT 0, reflection_triggered INTEGER NOT NULL DEFAULT 0,
  search_budget_used INTEGER NOT NULL DEFAULT 0, recommendation_count INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);`;
const SCORES_COLUMNS = `id TEXT PRIMARY KEY, band_name TEXT NOT NULL, listeners INTEGER, obscurity_tier TEXT, source_quality TEXT,
  citation_support_rate REAL, generic_why_flag INTEGER, relevance REAL, obscurity_fit REAL, evidence_quality REAL,
  discovery_value REAL, judge_reasoning TEXT, judge_prompt_hash TEXT, model_id TEXT, created_at TEXT NOT NULL`;
const SCORES_TABLE = `CREATE TABLE band_eval_scores (${SCORES_COLUMNS}, event_id TEXT NOT NULL REFERENCES recommendation_events(id), UNIQUE(event_id, band_name));`;

const migrationSql = (upTo: string) =>
  listMigrations().filter(({ filename }) => filename <= upTo).map(({ sql }) => sql).join("\n");

const insertEvent = (id: string, createdAt: string) =>
  `INSERT INTO recommendation_events (id, query, mode, pipeline_version, created_at) VALUES ('${id}', 'slowcore', 'fresh', 'test', '${createdAt}');`;
const insertScore = (eventId: string) =>
  `INSERT INTO band_eval_scores (id, event_id, band_name, created_at) VALUES ('score-${eventId}', '${eventId}', 'Bedhead', '2026-12-01T00:00:00.000Z');`;

async function inDirectory(run: (directory: string) => Promise<void>) {
  const directory = mkdtempSync(path.join(tmpdir(), "eval-purge-schema-"));
  try {
    await run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** Every row of every table, in stable order. */
function contents(databasePath: string | undefined) {
  const db = new Database(databasePath, { readonly: true });
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").pluck().all();
    return tables.map((table) => ({ table, rows: db.prepare(`SELECT * FROM ${String(table)} ORDER BY rowid`).all() }));
  } finally {
    db.close();
  }
}

/**
 * Builds the database file with plain SQL and starts the API on it with eval
 * off. The accounts live in memory, so no other file needs to be released.
 */
async function startOnDatabase(directory: string, sql: string) {
  const config = { ...configFor("turso", directory), tursoDatabaseUrl: "file::memory:" };
  const db = new Database(config.databasePath);
  try { db.exec(sql); } finally { db.close(); }
  const { entries, logger } = captureErrors();
  const storage = await openStorage(config);
  try {
    createApp({ storage, logger, runtimeConfig: config });
    await settle();
  } finally {
    await storage.close();
  }
  return { databasePath: config.databasePath, entries };
}

for (const [description, schema, legacyFeedback] of [
  ["the first eval store (2026-06)", EVENTS_TABLE + SCORES_TABLE, false],
  ["migration 002, with feedback tied to events", migrationSql("002_full_schema.sql"), true],
  ["migration 006, with today's feedback", migrationSql("006_recommendation_feedback.sql"), false],
  ["all migrations", migrationSql("999"), false],
] as const) {
  test(`expired records are purged from a database made by ${description}`, () => inDirectory(async (directory) => {
    const { databasePath, entries } = await startOnDatabase(directory, [
      schema,
      insertEvent("expired", "2020-01-01T00:00:00.000Z"), insertScore("expired"),
      insertEvent("recent", new Date().toISOString()), insertScore("recent"),
      legacyFeedback ? "INSERT INTO recommendation_feedback VALUES ('verdict', 'expired', 'user-1', 'good', '2020-01-01T00:00:00.000Z');" : "",
    ].join("\n"));
    assert.deepEqual(entries, []);
    assert.deepEqual(stored(databasePath, "recommendation_events"), ["recent"]);
    assert.deepEqual(stored(databasePath, "band_eval_scores", "event_id"), ["recent"]);
    if (legacyFeedback) assert.deepEqual(stored(databasePath, "recommendation_feedback"), []);
  }));
}

// If this fails after a change to an eval or feedback table, add the new shape
// to evalPurge.ts. Until then the purge refuses every production database.
for (const migrated of [true, false]) {
  test(`the purge accepts the database this version creates ${migrated ? "after all migrations" : "from nothing"}`, async () => inDirectory(async (directory) => {
    const config = configFor("sqlite", directory);
    if (migrated) {
      const db = new Database(config.databasePath);
      try { applyMigrations(db); } finally { db.close(); }
    }
    const recording = await openStorage({ ...config, evalDashboardEnabled: true });
    await recording.close();
    const db = new Database(config.databasePath);
    try { db.exec(insertEvent("expired", "2020-01-01T00:00:00.000Z") + insertScore("expired")); } finally { db.close(); }

    const { entries, logger } = captureErrors();
    const storage = await openStorage(config);
    try {
      createApp({ storage, logger, runtimeConfig: config });
      await settle();
    } finally {
      await storage.close();
    }
    assert.deepEqual(entries, []);
    assert.deepEqual(stored(config.databasePath, "recommendation_events"), []);
    assert.deepEqual(stored(config.databasePath, "band_eval_scores"), []);
  }));
}

// Until 2026-06-01 the eval store created feedback without the reference.
// CREATE TABLE IF NOT EXISTS never added it to an existing table.
const LEGACY_FEEDBACK_COLUMNS = `id TEXT PRIMARY KEY, event_id TEXT NOT NULL, user_id TEXT NOT NULL DEFAULT 'anonymous',
  feedback_type TEXT NOT NULL, created_at TEXT NOT NULL`;
const insertLegacyFeedback = (eventId: string, createdAt = "2020-01-01T00:00:00.000Z") =>
  `INSERT INTO recommendation_feedback (id, event_id, user_id, feedback_type, created_at) VALUES ('verdict-${eventId}', '${eventId}', 'user-1', 'good', '${createdAt}');`;
// What the purge ran between #307 and #429. It left such feedback behind.
const PURGE_BEFORE_429 = `
  DELETE FROM band_eval_scores WHERE event_id IN (SELECT id FROM recommendation_events WHERE created_at < '2021-01-01T00:00:00.000Z');
  DELETE FROM recommendation_events WHERE created_at < '2021-01-01T00:00:00.000Z';`;

test("expired feedback goes even if an earlier version already deleted its event", async () => inDirectory(async (directory) => {
  const { databasePath, entries } = await startOnDatabase(directory, `
    ${EVENTS_TABLE}${SCORES_TABLE}CREATE TABLE recommendation_feedback (${LEGACY_FEEDBACK_COLUMNS});
    ${insertEvent("expired", "2020-01-01T00:00:00.000Z")}${insertScore("expired")}${insertLegacyFeedback("expired")}
    ${insertEvent("expired-too", "2020-01-01T00:00:00.000Z")}${insertLegacyFeedback("expired-too", new Date().toISOString())}
    ${PURGE_BEFORE_429}
    ${insertEvent("recent", new Date().toISOString())}${insertLegacyFeedback("recent")}`);
  assert.deepEqual(entries, []);
  // Kept: young feedback without an event, and any feedback of an event that is kept.
  assert.deepEqual(stored(databasePath, "recommendation_feedback", "event_id"), ["expired-too", "recent"]);
}));

test("feedback from the first eval store goes with its expired event, although nothing links the tables", () => inDirectory(async (directory) => {
  const { databasePath, entries } = await startOnDatabase(directory, `
    ${EVENTS_TABLE}${SCORES_TABLE}CREATE TABLE recommendation_feedback (${LEGACY_FEEDBACK_COLUMNS});
    ${insertEvent("expired", "2020-01-01T00:00:00.000Z")}${insertLegacyFeedback("expired")}
    ${insertEvent("recent", new Date().toISOString())}${insertLegacyFeedback("recent")}`);
  assert.deepEqual(entries, []);
  assert.deepEqual(stored(databasePath, "recommendation_events"), ["recent"]);
  assert.deepEqual(stored(databasePath, "recommendation_feedback", "event_id"), ["recent"]);
}));

test("a score with a malformed date of its own still goes with its expired event", () => inDirectory(async (directory) => {
  const { databasePath, entries } = await startOnDatabase(directory, `
    ${EVENTS_TABLE}${SCORES_TABLE}${insertEvent("expired", "2020-01-01T00:00:00.000Z")}${insertScore("expired")}
    UPDATE band_eval_scores SET created_at = 'yesterday';`);
  assert.deepEqual(entries, []);
  assert.deepEqual(stored(databasePath, "band_eval_scores"), []);
}));

const OLD_EVENT_AND_SCORE = insertEvent("old", "2020-01-01T00:00:00.000Z") + insertScore("old");
const scoresWith = (reference: string) =>
  `CREATE TABLE band_eval_scores (${SCORES_COLUMNS}, event_id TEXT NOT NULL ${reference}, UNIQUE(event_id, band_name));`;
const eventsWithout = (text: string, replacement = "") => {
  assert.ok(EVENTS_TABLE.includes(text));
  return EVENTS_TABLE.replace(text, replacement);
};
const COMPOSITE_REFERENCE = "FOREIGN KEY (event_id, model_id) REFERENCES recommendation_events (id, session_id)";

const UNFAMILIAR = "EVAL_DATABASE_NOT_RECOGNISED";
const BAD_DATES = "EVAL_DATES_INVALID";
for (const [description, code, sql] of [
  ["other tables of the same names, dated in unix seconds", UNFAMILIAR, `
    CREATE TABLE recommendation_events (id INTEGER PRIMARY KEY, created_at INTEGER);
    CREATE TABLE band_eval_scores (event_id INTEGER);
    INSERT INTO recommendation_events VALUES (1, 4102444800);
    INSERT INTO band_eval_scores VALUES (1);`],
  ["no score table", UNFAMILIAR, EVENTS_TABLE + insertEvent("old", "2020-01-01T00:00:00.000Z")],
  ["scores that do not refer to events", UNFAMILIAR, EVENTS_TABLE + scoresWith("") + OLD_EVENT_AND_SCORE],
  ["events without the search text column", UNFAMILIAR, `${eventsWithout("query TEXT NOT NULL,")}${SCORES_TABLE}
    INSERT INTO recommendation_events (id, mode, pipeline_version, created_at) VALUES ('old', 'fresh', 'test', '2020-01-01T00:00:00.000Z');
    ${insertScore("old")}`],
  ["a column eval never had", UNFAMILIAR, `${EVENTS_TABLE}${SCORES_TABLE}
    ALTER TABLE recommendation_events ADD COLUMN customer TEXT;${OLD_EVENT_AND_SCORE}`],
  // Two events share an id here. Deleting by id alone would take the score of the later one.
  ["events identified by two columns", UNFAMILIAR, `
    ${eventsWithout("id TEXT PRIMARY KEY", "id TEXT").replace(/\);$/, ", PRIMARY KEY (id, session_id));")}
    CREATE TABLE band_eval_scores (${SCORES_COLUMNS}, event_id TEXT NOT NULL, ${COMPOSITE_REFERENCE});
    INSERT INTO recommendation_events (id, session_id, query, mode, pipeline_version, created_at) VALUES
      ('same', 'a', 'slowcore', 'fresh', 'test', '2020-01-01T00:00:00.000Z'), ('same', 'b', 'slowcore', 'fresh', 'test', '2100-01-01T00:00:00.000Z');
    INSERT INTO band_eval_scores (id, event_id, model_id, band_name, created_at) VALUES ('later', 'same', 'b', 'Bedhead', '2100-01-01T00:00:00.000Z');`],
  ["scores that refer to events by two columns", UNFAMILIAR, `
    ${EVENTS_TABLE}CREATE UNIQUE INDEX by_session ON recommendation_events (id, session_id);
    CREATE TABLE band_eval_scores (${SCORES_COLUMNS}, event_id TEXT NOT NULL, ${COMPOSITE_REFERENCE});${OLD_EVENT_AND_SCORE}`],
  ["scores that cascade", UNFAMILIAR,
    EVENTS_TABLE + scoresWith("REFERENCES recommendation_events(id) ON DELETE CASCADE") + OLD_EVENT_AND_SCORE],
  ...["CASCADE", "SET NULL", "NO ACTION"].map((action) => [`another table that refers to events (${action})`, UNFAMILIAR, `
    ${EVENTS_TABLE}${SCORES_TABLE}
    CREATE TABLE notes (id TEXT PRIMARY KEY, event TEXT REFERENCES Recommendation_Events(id) ON DELETE ${action});
    ${OLD_EVENT_AND_SCORE}INSERT INTO notes VALUES ('note', 'old');`] as const),
  ["another table that refers to scores", UNFAMILIAR, `
    ${EVENTS_TABLE}${SCORES_TABLE}
    CREATE TABLE notes (id TEXT PRIMARY KEY, score TEXT REFERENCES band_eval_scores(id) ON DELETE CASCADE);
    ${OLD_EVENT_AND_SCORE}INSERT INTO notes VALUES ('note', 'score-old');`],
  ["a trigger on events", UNFAMILIAR, `
    ${EVENTS_TABLE}${SCORES_TABLE}CREATE TABLE notes (id TEXT);INSERT INTO notes VALUES ('note');
    CREATE TRIGGER clean AFTER DELETE ON recommendation_events BEGIN DELETE FROM notes; END;${OLD_EVENT_AND_SCORE}`],
  ["feedback of an unknown shape", UNFAMILIAR, `
    ${EVENTS_TABLE}${SCORES_TABLE}CREATE TABLE recommendation_feedback (${LEGACY_FEEDBACK_COLUMNS}, comment TEXT);
    ${OLD_EVENT_AND_SCORE}${insertLegacyFeedback("old")}`],
  ["old feedback that cascades", UNFAMILIAR, `
    ${EVENTS_TABLE}${SCORES_TABLE}
    CREATE TABLE recommendation_feedback (${LEGACY_FEEDBACK_COLUMNS}, FOREIGN KEY (event_id) REFERENCES recommendation_events(id) ON DELETE CASCADE);
    ${OLD_EVENT_AND_SCORE}${insertLegacyFeedback("old")}`],
  ["events that may lack a date", UNFAMILIAR, `
    ${eventsWithout("created_at TEXT NOT NULL", "created_at TEXT")}${SCORES_TABLE}${OLD_EVENT_AND_SCORE}
    INSERT INTO recommendation_events (id, query, mode, pipeline_version) VALUES ('undated', 'slowcore', 'fresh', 'test');`],
  ["one event dated in another format", BAD_DATES, `
    ${EVENTS_TABLE}${SCORES_TABLE}${OLD_EVENT_AND_SCORE}${insertEvent("other", "2020-01-01 00:00:00")}`],
  ["feedback without an event, dated in another format", BAD_DATES, `
    ${EVENTS_TABLE}${SCORES_TABLE}CREATE TABLE recommendation_feedback (${LEGACY_FEEDBACK_COLUMNS});
    ${OLD_EVENT_AND_SCORE}${insertLegacyFeedback("gone", "2020-01-01 00:00:00")}`],
] as const) {
  test(`a database with ${description} is reported and left alone`, () => inDirectory(async (directory) => {
    const original = path.join(directory, "original.db");
    const db = new Database(original);
    try { db.exec(sql); } finally { db.close(); }

    const { databasePath, entries } = await startOnDatabase(directory, sql);
    assert.deepEqual(contents(databasePath), contents(original));
    assert.deepEqual(entries.map((entry) => entry.code), [code]);
    assert.equal(JSON.stringify(entries).includes(directory), false);
  }));
}
