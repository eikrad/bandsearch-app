import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import {
  createInMemoryEvalRepository,
  createNoOpEvalRepository,
  createSqliteEvalRepository,
} from "../../src/eval/evalRepository.js";
import { createSqliteFeedbackRepository } from "../../src/feedback/feedbackRepository.js";

const sampleDiagnostics = {
  braveHitCount: 10,
  extractedCandidateCount: 6,
  verifiedCount: 4,
  reflectionTriggered: false,
  searchBudgetUsed: 4,
};

const sampleEvent = {
  query: "dark ambient like Lustmord",
  mode: "fresh",
  obscurityTarget: "obscure",
  pipelineVersion: "0.4.0-alpha.0",
  pipelineDiagnostics: sampleDiagnostics,
  recommendationCount: 5,
};

test("createInMemoryEvalRepository: logEvent returns a non-empty string id", async () => {
  const repo = createInMemoryEvalRepository();
  const id = await repo.logEvent(sampleEvent);
  assert.ok(typeof id === "string" && id.length > 0);
});

test("createInMemoryEvalRepository: logEvent round-trips the full event shape", async () => {
  const repo = createInMemoryEvalRepository();
  await repo.logEvent(sampleEvent);
  const events = await repo.listEvents();
  assert.equal(events.length, 1);
  assert.equal(events[0].query, sampleEvent.query);
  assert.equal(events[0].mode, sampleEvent.mode);
  assert.equal(events[0].obscurityTarget, sampleEvent.obscurityTarget);
  assert.equal(events[0].recommendationCount, sampleEvent.recommendationCount);
  assert.equal(events[0].pipelineDiagnostics.braveHitCount, sampleDiagnostics.braveHitCount);
  assert.equal(events[0].pipelineDiagnostics.verifiedCount, sampleDiagnostics.verifiedCount);
  assert.equal(events[0].pipelineDiagnostics.reflectionTriggered, false);
  assert.ok(typeof events[0].id === "string" && events[0].id.length > 0);
  assert.ok(typeof events[0].createdAt === "string" && events[0].createdAt.length > 0);
});

test("createInMemoryEvalRepository: listEvents respects limit", async () => {
  const repo = createInMemoryEvalRepository();
  for (let i = 0; i < 5; i++) {
    await repo.logEvent({ ...sampleEvent, query: `query ${i}` });
  }
  const events = await repo.listEvents(3);
  assert.equal(events.length, 3);
});

test("createInMemoryEvalRepository: listEvents returns most recent first", async () => {
  const repo = createInMemoryEvalRepository();
  await repo.logEvent({ ...sampleEvent, query: "first" });
  await new Promise((r) => setTimeout(r, 5));
  await repo.logEvent({ ...sampleEvent, query: "second" });
  const events = await repo.listEvents();
  assert.equal(events[0].query, "second");
});

test("createNoOpEvalRepository: logEvent returns a string", async () => {
  const repo = createNoOpEvalRepository();
  const id = await repo.logEvent(sampleEvent);
  assert.ok(typeof id === "string");
});

test("createNoOpEvalRepository: listEvents returns empty array", async () => {
  const repo = createNoOpEvalRepository();
  const events = await repo.listEvents();
  assert.deepEqual(events, []);
});

test("createInMemoryEvalRepository: upsertBandEvalScores stores and lists scores per event", async () => {
  const repo = createInMemoryEvalRepository();
  const eventId = await repo.logEvent(sampleEvent);

  await repo.upsertBandEvalScores([{ eventId, bandName: "Lustmord", listeners: 30000, obscurityTier: "cult" }]);
  await repo.upsertBandEvalScores([{ eventId, bandName: "Raison d'être", listeners: 1500, obscurityTier: "obscure" }]);

  const scores = await repo.listBandEvalScores(eventId);
  assert.equal(scores.length, 2);
  const lustmord = scores.find((s) => s.bandName === "Lustmord");
  assert.ok(lustmord, "Lustmord score should exist");
  assert.equal(lustmord.listeners, 30000);
  assert.equal(lustmord.obscurityTier, "cult");
});

test("createInMemoryEvalRepository: upsertBandEvalScores merges fields for the same (event, band)", async () => {
  const repo = createInMemoryEvalRepository();
  const eventId = await repo.logEvent(sampleEvent);

  await repo.upsertBandEvalScores([{ eventId, bandName: "Lustmord", listeners: 30000, obscurityTier: "cult" }]);
  await repo.upsertBandEvalScores([{ eventId, bandName: "Lustmord", sourceQuality: "high" }]);

  const scores = await repo.listBandEvalScores(eventId);
  assert.equal(scores.length, 1);
  assert.equal(scores[0].listeners, 30000);
  assert.equal(scores[0].obscurityTier, "cult");
  assert.equal(scores[0].sourceQuality, "high");
});

test("createInMemoryEvalRepository: listBandEvalScores returns empty for unknown event", async () => {
  const repo = createInMemoryEvalRepository();
  const scores = await repo.listBandEvalScores("does-not-exist");
  assert.deepEqual(scores, []);
});

test("createNoOpEvalRepository: band score methods are safe no-ops", async () => {
  const repo = createNoOpEvalRepository();
  await repo.upsertBandEvalScores([{ eventId: "x", bandName: "y" }]);
  assert.deepEqual(await repo.listBandEvalScores("x"), []);
});

/** Insert an event with an explicit age — logEvent always stamps "now". */
function seedEvent(db: InstanceType<typeof Database>, id: string, createdAt: string) {
  db.prepare(
    `INSERT INTO recommendation_events (id, query, mode, pipeline_version, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(id, "post-black metal", "fresh", "0.0.0-test", createdAt);
}

test("recommendation events past the retention period are purged", async () => {
  const db = new Database(":memory:");
  const repo = createSqliteEvalRepository({ db });
  seedEvent(db, "ev-old", new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString());
  seedEvent(db, "ev-new", new Date().toISOString());

  const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString();
  const purged = await repo.purgeEventsOlderThan(cutoff);

  assert.equal(purged, 1);
  const remaining = await repo.listEvents(100);
  assert.deepEqual(remaining.map((e) => e.id), ["ev-new"], "only the expired event is gone");
});

test("events inside the retention period are kept", async () => {
  const db = new Database(":memory:");
  const repo = createSqliteEvalRepository({ db });
  seedEvent(db, "ev-recent", new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString());

  await repo.purgeEventsOlderThan(new Date(Date.now() - 90 * 24 * 60 * 60 * 1000).toISOString());

  const remaining = await repo.listEvents(100);
  assert.equal(remaining.length, 1, "a ten-day-old event survives a ninety-day window");
});

test("purging an event removes its scores", async () => {
  const db = new Database(":memory:");
  const repo = createSqliteEvalRepository({ db });
  seedEvent(db, "ev-old", new Date(Date.now() - 200 * 24 * 60 * 60 * 1000).toISOString());
  await repo.upsertBandEvalScores([{ eventId: "ev-old", bandName: "Fen", relevance: 1 }]);

  await repo.purgeEventsOlderThan(new Date().toISOString());

  const scores = await repo.listBandEvalScores("ev-old");
  assert.deepEqual(scores, [], "child scores go with the purged event");
});

/** Runs against a database file, closed before the directory goes (Windows). */
async function withDatabaseFile(run: (db: InstanceType<typeof Database>, file: string) => Promise<void>) {
  const directory = mkdtempSync(path.join(tmpdir(), "eval-repository-"));
  const file = path.join(directory, "eval.db");
  const db = new Database(file);
  try {
    await run(db, file);
  } finally {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const idsIn = (db: InstanceType<typeof Database>, table: string) =>
  (db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as { id: string }[]).map((row) => row.id);

test("an expired event goes together with the feedback that eval stores kept before #307", async () => {
  await withDatabaseFile(async (db) => {
    const repo = createSqliteEvalRepository({ db });
    // The table as the eval store created it until 2026-11-18.
    db.exec(`CREATE TABLE recommendation_feedback (
      id            TEXT PRIMARY KEY,
      event_id      TEXT NOT NULL REFERENCES recommendation_events(id),
      user_id       TEXT NOT NULL DEFAULT 'anonymous',
      feedback_type TEXT NOT NULL,
      created_at    TEXT NOT NULL
    )`);
    const insertFeedback = db.prepare("INSERT INTO recommendation_feedback VALUES (?, ?, 'user-1', 'good', ?)");
    for (const [id, createdAt] of [["old", "2026-01-01T00:00:00.000Z"], ["recent", "2026-06-01T00:00:00.000Z"]]) {
      seedEvent(db, id, createdAt);
      insertFeedback.run(id, id, createdAt);
    }

    assert.equal(await repo.purgeEventsOlderThan("2026-03-01T00:00:00.000Z"), 1);

    assert.deepEqual(idsIn(db, "recommendation_events"), ["recent"]);
    assert.deepEqual(idsIn(db, "recommendation_feedback"), ["recent"]);
  });
});

test("purging events leaves today's recommendation feedback and the baselines alone", async () => {
  await withDatabaseFile(async (db) => {
    const repo = createSqliteEvalRepository({ db });
    const feedback = createSqliteFeedbackRepository({ db });
    seedEvent(db, "old", "2026-01-01T00:00:00.000Z");
    await feedback.upsert({
      id: "verdict", eventId: "old", userId: "user-1", feedbackType: "good", query: "slowcore", mode: "fresh",
      obscurityTarget: null, bandNames: ["Bedhead"], createdAt: "2026-01-01T00:00:00.000Z",
    });
    db.prepare("INSERT INTO eval_baselines VALUES ('baseline', 'before', '{}', '2026-01-01T00:00:00.000Z')").run();

    await repo.purgeEventsOlderThan("2026-03-01T00:00:00.000Z");

    assert.deepEqual(idsIn(db, "recommendation_events"), []);
    assert.deepEqual(idsIn(db, "recommendation_feedback"), ["verdict"]);
    assert.deepEqual(idsIn(db, "eval_baselines"), ["baseline"]);
  });
});

test("the search text of a purged event cannot be read back from the database file", async () => {
  await withDatabaseFile(async (db, file) => {
    const repo = createSqliteEvalRepository({ db });
    const query = "very private search text";
    for (let i = 0; i < 500; i += 1) await repo.logEvent({ ...sampleEvent, id: `event-${i}`, query });
    assert.equal(readFileSync(file).includes(query), true, "the text is in the file before the purge");

    await repo.purgeEventsOlderThan("2999-01-01T00:00:00.000Z");

    assert.equal(readFileSync(file).includes(query), false);
  });
});

test("a purge leaves the lock timeout of the store's own writes as it was", async () => {
  await withDatabaseFile(async (db) => {
    const repo = createSqliteEvalRepository({ db });
    const before = db.pragma("busy_timeout", { simple: true });
    await repo.purgeEventsOlderThan("2026-03-01T00:00:00.000Z");
    assert.equal(db.pragma("busy_timeout", { simple: true }), before);
  });
});

test("scores that arrive together are stored together or not at all", async () => {
  const db = new Database(":memory:");
  const repo = createSqliteEvalRepository({ db });
  const eventId = await repo.logEvent(sampleEvent);
  db.exec(`CREATE TRIGGER refuse BEFORE INSERT ON band_eval_scores WHEN NEW.band_name = 'Refused'
    BEGIN SELECT RAISE(ABORT, 'disk full'); END`);

  await assert.rejects(repo.upsertBandEvalScores([
    { eventId, bandName: "Codeine", relevance: 0.9 },
    { eventId, bandName: "Refused", relevance: 0.1 },
  ]), /disk full/);
  assert.deepEqual(await repo.listBandEvalScores(eventId), []);
});

test("an event whose scores cannot be stored is not stored either", async () => {
  const db = new Database(":memory:");
  const repo = createSqliteEvalRepository({ db });
  db.exec("CREATE TRIGGER refuse BEFORE INSERT ON band_eval_scores BEGIN SELECT RAISE(ABORT, 'disk full'); END");

  await assert.rejects(repo.logEvent({
    query: "slowcore", mode: "fresh", pipelineVersion: "test", recommendationCount: 1,
    pipelineDiagnostics: { braveHitCount: 0, extractedCandidateCount: 0, verifiedCount: 0, reflectionTriggered: false, searchBudgetUsed: 0 },
  }, [{ bandName: "Codeine", listeners: 1 }]), /disk full/);
  assert.deepEqual(await repo.listEvents(), []);
});
