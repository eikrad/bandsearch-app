import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { createApp } from "../../src/app.js";
import { aggregateMetrics } from "../../src/eval/evalAggregator.js";
import { createInMemoryEvalRepository } from "../../src/eval/evalRepository.js";
import { openStorage, type StorageConfig } from "../../src/storage/createStorage.js";
import { withStorageDirectory } from "../helpers/storageDirectory.js";

type LogEntry = Record<string, unknown>;

/** Lets a purge that was started but not awaited finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function captureErrors() {
  const entries: LogEntry[] = [];
  return { entries, logger: { warn() {}, error: (entry: LogEntry) => { entries.push(entry); } } };
}

test("a failed purge is reported without the stored search text or the file path", async () => {
  const { entries, logger } = captureErrors();
  const failure = Object.assign(new Error("cannot delete 'slowcore for a sad week' in /home/user/eval.db"), { code: "SQLITE_IOERR" });

  createApp({
    logger,
    runtimeConfig: { evalDashboardEnabled: true },
    evalRepository: { ...createInMemoryEvalRepository(), purgeEventsOlderThan: () => Promise.reject(failure) },
  });
  await settle();

  assert.equal(entries.length, 1);
  assert.equal(entries[0].component, "eval_retention");
  assert.equal(entries[0].code, "SQLITE_IOERR");
  assert.doesNotMatch(JSON.stringify(entries), /slowcore|eval\.db/);
});

/** Starts the API with an eval store whose purge fails with `error`. */
async function startWithFailingPurge(error: unknown, logger?: NonNullable<Parameters<typeof createApp>[0]>["logger"]) {
  createApp({
    logger,
    runtimeConfig: { evalDashboardEnabled: true },
    evalRepository: { ...createInMemoryEvalRepository(), purgeEventsOlderThan: () => Promise.reject(error) },
  });
  await settle();
}

test("a failed purge is reported to a logger whose methods need their object", async () => {
  class Logger {
    readonly entries: LogEntry[] = [];
    warn(entry: LogEntry) { this.entries.push(entry); }
    error(entry: LogEntry) { this.entries.push(entry); }
  }
  const logger = new Logger();
  await startWithFailingPurge(new Error("broken"), logger);
  assert.deepEqual(logger.entries.map((entry) => entry.component), ["eval_retention"]);
});

test("a purge report never repeats what an error claims about itself", async () => {
  const secret = "slowcore for a sad week in /home/user/eval.db";
  const named = new Error("broken");
  named.name = secret;
  const throwing = Object.defineProperty(new Error("broken"), "code", { get() { throw new Error(secret); } });
  for (const error of [
    Object.assign(new Error("broken"), { code: secret }),
    Object.assign(new Error("broken"), { code: `SQLITE_BUSY_${secret}` }),
    Object.assign(new Error("broken"), { code: "SQLITE_SLOWCORE" }),
    named, throwing, secret, undefined,
  ]) {
    const { entries, logger } = captureErrors();
    await startWithFailingPurge(error, logger);
    assert.equal(entries.length, 1);
    assert.doesNotMatch(JSON.stringify(entries), /slowcore|eval\.db/i);
  }
});

for (const [description, error] of [
  ["throws", () => { throw new Error("slowcore for a sad week"); }],
  ["rejects", () => Promise.reject(new Error("slowcore for a sad week"))],
] as const) {
  test(`a failed purge still reaches the server log when the logger ${description}`, async (t) => {
    const lines: string[] = [];
    t.mock.method(console, "error", (line: string) => { lines.push(line); });
    await startWithFailingPurge(Object.assign(new Error("broken"), { code: "SQLITE_FULL" }), { warn() {}, error });
    assert.equal(lines.length, 1);
    const entry = JSON.parse(lines[0]) as LogEntry;
    assert.equal(entry.component, "eval_retention");
    assert.equal(entry.code, "SQLITE_FULL");
    assert.doesNotMatch(lines[0], /slowcore/);
  });
}

test("a failed purge reaches the server log when no logger is configured", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => { lines.push(line); });

  createApp({
    runtimeConfig: { evalDashboardEnabled: true },
    evalRepository: { ...createInMemoryEvalRepository(), purgeEventsOlderThan: () => Promise.reject(new Error("broken")) },
  });
  await settle();

  assert.equal(lines.length, 1);
  assert.equal((JSON.parse(lines[0]) as LogEntry).component, "eval_retention");
});

test("a retention period that yields no valid date is reported and does not stop the API", async () => {
  const { entries, logger } = captureErrors();

  createApp({ logger, runtimeConfig: { evalDashboardEnabled: true, evalRetentionDays: 1e12 } });
  await settle();

  assert.deepEqual(entries.map((entry) => entry.component), ["eval_retention"]);
});

// ---------------------------------------------------------------------------
// Eval was on, then switched off (#429)
// ---------------------------------------------------------------------------

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2026-12-23T12:00:00.000Z");

const configFor = (preferenceStore: string, directory: string): StorageConfig => ({
  preferenceStore,
  databasePath: path.join(directory, "local.db"),
  tursoDatabaseUrl: preferenceStore === "turso" ? `file:${path.join(directory, "turso.db")}` : undefined,
  tursoSyncPath: path.join(directory, "replica.db"),
});

/** Freezes the clock. Records are written oldest first, so it only moves forward. */
function freezeClock(t: TestContext) {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: NOW - 400 * DAY_MS });
}

/** Runs the server's store with eval on and records one event per age, oldest first. */
async function recordWithEvalOn(t: TestContext, config: StorageConfig, ages: Record<string, number>) {
  const storage = await openStorage({ ...config, evalDashboardEnabled: true });
  try {
    for (const [id, ageMs] of Object.entries(ages)) {
      t.mock.timers.setTime(NOW - ageMs);
      await storage.evalRepository.logEvent({
        id, query: "slowcore for a sad week", mode: "fresh", pipelineVersion: "test", recommendationCount: 1,
        pipelineDiagnostics: { braveHitCount: 1, extractedCandidateCount: 1, verifiedCount: 1, reflectionTriggered: false, searchBudgetUsed: 1 },
      });
    }
    t.mock.timers.setTime(NOW);
    // The judge can answer late: its scores are younger than their event.
    for (const id of Object.keys(ages)) await storage.evalRepository.upsertBandEvalScore({ eventId: id, bandName: "Bedhead", relevance: 1 });
    await storage.evalRepository.createBaseline("before", aggregateMetrics([], []));
  } finally {
    await storage.close();
  }
}

/** Reads one column over a connection of its own, past the code under test. */
function stored(databasePath: string | undefined, table: string, column = "id"): unknown[] {
  const db = new Database(databasePath, { readonly: true });
  try {
    return db.prepare(`SELECT ${column} FROM ${table} ORDER BY ${column}`).pluck().all();
  } finally {
    db.close();
  }
}

for (const backend of ["sqlite", "turso", "turso-sync"]) {
  test(`${backend}: records past their retention go at startup and daily after eval is switched off`, async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
    freezeClock(t);
    const config = configFor(backend, directory);
    await recordWithEvalOn(t, config, { expired: 90 * DAY_MS + 1, "at-the-limit": 90 * DAY_MS, recent: DAY_MS });

    const { entries, logger } = captureErrors();
    const storage = await openStorage(config);
    try {
      createApp({ storage, logger, runtimeConfig: config });
      await settle();
      assert.deepEqual(stored(config.databasePath, "recommendation_events"), ["at-the-limit", "recent"]);
      assert.deepEqual(stored(config.databasePath, "band_eval_scores", "event_id"), ["at-the-limit", "recent"]);

      t.mock.timers.tick(DAY_MS);
      await settle();
      assert.deepEqual(stored(config.databasePath, "recommendation_events"), ["recent"]);
      assert.deepEqual(stored(config.databasePath, "eval_baselines", "label"), ["before"]);
      assert.deepEqual(entries, []);
    } finally {
      await storage.close();
    }
  }));
}

test("switching eval off keeps the account data that shares the file", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = configFor("sqlite", directory);
  await recordWithEvalOn(t, config, { expired: 91 * DAY_MS });

  const storage = await openStorage(config);
  try {
    await storage.preferenceRepository.addSavedBand({ musicbrainzArtistId: "mb-1", name: "Codeine", rating: 5, categories: [], note: "" });
    await storage.recommendationFeedbackRepository.upsert({
      id: "verdict", eventId: "expired", userId: null, feedbackType: "good", query: "slowcore", mode: "fresh",
      obscurityTarget: null, bandNames: ["Bedhead"], createdAt: new Date().toISOString(),
    });
    createApp({ storage, runtimeConfig: config });
    await settle();
  } finally {
    await storage.close();
  }

  assert.deepEqual(stored(config.databasePath, "recommendation_events"), []);
  assert.deepEqual(stored(config.databasePath, "saved_bands", "name"), ["Codeine"]);
  assert.deepEqual(stored(config.databasePath, "recommendation_feedback"), ["verdict"]);
}));

test("the operator's own retention period also applies after eval is switched off", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = configFor("turso", directory);
  await recordWithEvalOn(t, config, { "eleven-days": 11 * DAY_MS, "nine-days": 9 * DAY_MS });

  const storage = await openStorage(config);
  try {
    createApp({ storage, runtimeConfig: { ...config, evalRetentionDays: 10 } });
    await settle();
  } finally {
    await storage.close();
  }
  assert.deepEqual(stored(config.databasePath, "recommendation_events"), ["nine-days"]);
}));

test("a space around DATABASE_PATH does not hide the eval database from the purge", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = { ...configFor("turso", directory), databasePath: `${path.join(directory, "eval.db")} ` };
  await recordWithEvalOn(t, config, { expired: 91 * DAY_MS, recent: DAY_MS });

  const storage = await openStorage(config);
  try {
    createApp({ storage, runtimeConfig: config });
    await settle();
  } finally {
    await storage.close();
  }
  assert.deepEqual(stored(path.join(directory, "eval.db"), "recommendation_events"), ["recent"]);
}));

test("without an eval database nothing is created and nothing is reported", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  for (const databasePath of [path.join(directory, "none.db"), path.join(directory, "no-directory", "none.db")]) {
    const config = { ...configFor("turso", directory), databasePath };
    const { entries, logger } = captureErrors();
    const storage = await openStorage(config);
    try {
      createApp({ storage, logger, runtimeConfig: config });
      await settle();
    } finally {
      await storage.close();
    }
    assert.deepEqual(readdirSync(directory).filter((name) => name.startsWith("no")), []);
    assert.deepEqual(entries, []);
  }
}));

test("an account database that never recorded eval data gains no eval tables", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  const config = configFor("sqlite", directory);
  const { entries, logger } = captureErrors();
  const storage = await openStorage(config);
  try {
    createApp({ storage, logger, runtimeConfig: config });
    await settle();
  } finally {
    await storage.close();
  }
  const tables = stored(config.databasePath, "sqlite_master", "name");
  assert.ok(tables.includes("saved_bands"));
  assert.equal(tables.includes("recommendation_events"), false);
  assert.deepEqual(entries, []);
}));

test("a memory install leaves the database file of an earlier setup alone", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = configFor("sqlite", directory);
  await recordWithEvalOn(t, config, { expired: 91 * DAY_MS });

  const memory = { ...config, preferenceStore: "memory" };
  const storage = await openStorage(memory);
  createApp({ storage, runtimeConfig: memory });
  await settle();
  await storage.close();

  assert.deepEqual(stored(config.databasePath, "recommendation_events"), ["expired"]);
}));

test("an unreadable eval database is reported, and the API runs and purges once it is repaired", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = configFor("turso", directory);
  assert.ok(config.databasePath);
  writeFileSync(config.databasePath, "this is not a database ".repeat(100));

  const { entries, logger } = captureErrors();
  const storage = await openStorage(config);
  try {
    const server = createApp({ storage, logger, runtimeConfig: config }).listen(0);
    try {
      await new Promise<void>((resolve) => server.once("listening", resolve));
      const address = server.address();
      assert.ok(address && typeof address !== "string");
      assert.equal((await fetch(`http://127.0.0.1:${address.port}/health`)).status, 200);
      assert.deepEqual(entries.map((entry) => entry.code), ["SQLITE_NOTADB"]);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }

    writeFileSync(config.databasePath, "");
    t.mock.timers.setTime(NOW - 100 * DAY_MS);
    await recordWithEvalOn(t, config, { expired: 91 * DAY_MS });
    t.mock.timers.tick(DAY_MS);
    await settle();
    assert.deepEqual(stored(config.databasePath, "recommendation_events"), []);
    assert.equal(entries.length, 1, "the repaired run reports nothing");
  } finally {
    await storage.close();
  }
}));

async function waitFor(condition: () => boolean, what: string) {
  for (const deadline = performance.now() + 5000; !condition();) {
    assert.ok(performance.now() < deadline, `timed out waiting until ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

test("a purge that meets a short lock on the file still completes at startup", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = configFor("turso", directory);
  await recordWithEvalOn(t, config, { expired: 91 * DAY_MS });
  const { entries, logger } = captureErrors();
  const storage = await openStorage(config);
  const other = new Database(config.databasePath);
  try {
    other.exec("BEGIN IMMEDIATE");
    createApp({ storage, logger, runtimeConfig: config });
    other.exec("COMMIT");
    await waitFor(() => stored(config.databasePath, "recommendation_events").length === 0, "the expired record is gone");
    assert.deepEqual(entries, []);
  } finally {
    other.close();
    await storage.close();
  }
}));

test("a file that stays locked is reported once and purged on the next daily run", async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
  freezeClock(t);
  const config = configFor("turso", directory);
  await recordWithEvalOn(t, config, { expired: 91 * DAY_MS });
  const { entries, logger } = captureErrors();
  const storage = await openStorage(config);
  const other = new Database(config.databasePath);
  try {
    other.exec("BEGIN IMMEDIATE");
    const started = performance.now();
    createApp({ storage, logger, runtimeConfig: config });
    assert.ok(performance.now() - started < 3000, "startup does not wait for the lock for long");
    await waitFor(() => entries.length > 0, "the failure is reported");
    assert.deepEqual(entries.map((entry) => entry.code), ["SQLITE_BUSY"]);
    assert.deepEqual(stored(config.databasePath, "recommendation_events"), ["expired"]);

    other.exec("COMMIT");
    t.mock.timers.tick(DAY_MS);
    await settle();
    assert.deepEqual(stored(config.databasePath, "recommendation_events"), []);
    assert.equal(entries.length, 1);
  } finally {
    other.close();
    await storage.close();
  }
}));

for (const evalDashboardEnabled of [false, true]) {
  test(`closing the storage ends the daily purge with eval ${evalDashboardEnabled ? "on" : "off"}`, async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
    freezeClock(t);
    const config = { ...configFor("sqlite", directory), evalDashboardEnabled };
    await recordWithEvalOn(t, config, { "expires-tomorrow": 90 * DAY_MS - 1000 });
    const { entries, logger } = captureErrors();
    const storage = await openStorage(config);
    createApp({ storage, logger, runtimeConfig: config });
    await settle();
    await storage.close();

    t.mock.timers.tick(DAY_MS);
    await settle();
    assert.deepEqual(stored(config.databasePath, "recommendation_events"), ["expires-tomorrow"]);
    assert.deepEqual(entries, []);
  }));
}

// ---------------------------------------------------------------------------
// Only databases that eval itself wrote are purged
// ---------------------------------------------------------------------------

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
