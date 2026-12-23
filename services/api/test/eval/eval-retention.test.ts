import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { createApp } from "../../src/app.js";
import { aggregateMetrics } from "../../src/eval/evalAggregator.js";
import { EvalPurgeRefusedError } from "../../src/eval/evalPurge.js";
import { createInMemoryEvalRepository } from "../../src/eval/evalRepository.js";
import { openStorage, type StorageConfig } from "../../src/storage/createStorage.js";
import { captureErrors, configFor, settle, stored, type LogEntry } from "../helpers/evalRetention.js";
import { withStorageDirectory } from "../helpers/storageDirectory.js";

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
    Object.assign(new EvalPurgeRefusedError("EVAL_DATABASE_IS_REPLICA"), { code: secret }),
    Object.assign(new EvalPurgeRefusedError("EVAL_DATABASE_IS_REPLICA"), { message: secret }),
    Object.assign(new Error("broken"), { code: [secret] }),
    named, throwing, secret, undefined,
  ]) {
    const { entries, logger } = captureErrors();
    await startWithFailingPurge(error, logger);
    assert.equal(entries.length, 1);
    assert.doesNotMatch(JSON.stringify(entries), /slowcore|eval\.db/i);
  }
});

test("a refused purge says what the operator has to change", async () => {
  const { entries, logger } = captureErrors();
  await startWithFailingPurge(new EvalPurgeRefusedError("EVAL_DATABASE_IS_REPLICA"), logger);
  assert.equal(entries[0].code, "EVAL_DATABASE_IS_REPLICA");
  assert.match(String(entries[0].message), /DATABASE_PATH and TURSO_SYNC_PATH/);
});

test("a purge report survives a server log that cannot be written", async (t) => {
  t.mock.method(console, "error", () => { throw new Error("broken pipe"); });
  // An unhandled rejection would fail this test.
  await startWithFailingPurge(new Error("broken"));
  await settle();
});

for (const [description, error] of [
  ["alters the entry and throws", (entry: LogEntry) => {
    Object.assign(entry, { size: 1n, code: "slowcore" });
    throw new Error("cannot write");
  }],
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
    for (const id of Object.keys(ages)) await storage.evalRepository.upsertBandEvalScores([{ eventId: id, bandName: "Bedhead", relevance: 1 }]);
    await storage.evalRepository.createBaseline("before", aggregateMetrics([], []));
  } finally {
    await storage.close();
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

for (const mode of ["off", "on"]) {
  test(`with eval ${mode}, a purge that meets a short lock on the file still completes at startup`, async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
    freezeClock(t);
    const config = { ...configFor("turso", directory), evalDashboardEnabled: mode === "on" };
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

  test(`with eval ${mode}, a file that stays locked is reported once and purged on the next daily run`, async (t) => withStorageDirectory(t.name, __filename, async (directory) => {
    freezeClock(t);
    const config = { ...configFor("turso", directory), evalDashboardEnabled: mode === "on" };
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
}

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
