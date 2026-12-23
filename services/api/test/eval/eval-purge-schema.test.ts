import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { createApp } from "../../src/app.js";
import { openStorage } from "../../src/storage/createStorage.js";
import { captureErrors, configFor, settle, stored } from "../helpers/evalRetention.js";
import { withStorageDirectory } from "../helpers/storageDirectory.js";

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

const migrationsDirectory = path.join(__dirname, "..", "..", "migrations");
const migrationSql = (upTo: string) => readdirSync(migrationsDirectory).sort().filter((name) => name <= upTo)
  .map((name) => readFileSync(path.join(migrationsDirectory, name), "utf8")).join("\n");

const insertEvent = (id: string, createdAt: string) =>
  `INSERT INTO recommendation_events (id, query, mode, pipeline_version, created_at) VALUES ('${id}', 'slowcore', 'fresh', 'test', '${createdAt}');`;
const insertScore = (eventId: string) =>
  `INSERT INTO band_eval_scores (id, event_id, band_name, created_at) VALUES ('score-${eventId}', '${eventId}', 'Bedhead', '2026-12-01T00:00:00.000Z');`;

/** Builds the database file with plain SQL and starts the API on it with eval off. */
async function startOnDatabase(directory: string, sql: string) {
  const config = configFor("turso", directory);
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
  test(`expired records are purged from a database made by ${description}`, async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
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

for (const [description, sql, scores] of [
  ["other tables of the same names, dated in unix seconds", `
    CREATE TABLE recommendation_events (id INTEGER PRIMARY KEY, created_at INTEGER);
    CREATE TABLE band_eval_scores (event_id INTEGER);
    INSERT INTO recommendation_events VALUES (1, 4102444800);
    INSERT INTO band_eval_scores VALUES (1);`, 1],
  ["no score table", EVENTS_TABLE + insertEvent("old", "2020-01-01T00:00:00.000Z"), null],
  ["scores that do not refer to events", `${EVENTS_TABLE}
    CREATE TABLE band_eval_scores (${SCORES_COLUMNS}, event_id TEXT NOT NULL);
    ${insertEvent("old", "2020-01-01T00:00:00.000Z")}${insertScore("old")}`, 1],
  ["events without the search text column", `${EVENTS_TABLE.replace("query TEXT NOT NULL,", "")}${SCORES_TABLE}
    INSERT INTO recommendation_events (id, mode, pipeline_version, created_at) VALUES ('old', 'fresh', 'test', '2020-01-01T00:00:00.000Z');
    ${insertScore("old")}`, 1],
  ["dates in another format", `${EVENTS_TABLE}${SCORES_TABLE}
    ${insertEvent("old", "2020-01-01 00:00:00")}${insertScore("old")}`, 1],
] as const) {
  test(`a database with ${description} is reported and left alone`, async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
    const { databasePath, entries } = await startOnDatabase(directory, sql);
    assert.equal(stored(databasePath, "recommendation_events").length, 1);
    if (scores !== null) assert.equal(stored(databasePath, "band_eval_scores", "event_id").length, scores);
    assert.deepEqual(entries.map((entry) => entry.code), ["EVAL_DATABASE_NOT_RECOGNISED"]);
    assert.equal(JSON.stringify(entries).includes(directory), false);
  }));
}
