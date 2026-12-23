import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

import { createApp } from "../src/app.js";
import { createTursoUserRepository } from "../src/auth/tursoUserRepository.js";
import { createInMemoryEvalRepository } from "../src/eval/evalRepository.js";
import { listMigrations } from "../scripts/migrationFiles.js";
import { createSqliteBackedTursoClient } from "./helpers/sqliteBackedTursoClient.js";
import { createEvalWorker } from "../src/eval/evalWorker.js";
import { createJudgeWorker } from "../src/eval/judgeWorker.js";
import { createStorage } from "../src/storage/createStorage.js";
import { createInMemoryUserRepository, createSqliteUserRepository } from "../src/auth/userRepository.js";
import { createPreferenceRepository } from "../src/preferences/preferenceRepository.js";
import { createSqliteUserDataStore } from "../src/privacy/userDataStore.js";

const JWT_SECRET = "test-secret-at-least-32-chars-long!!";
const SCHEMA_PATH = path.join(__dirname, "..", "migrations", "002_full_schema.sql");

function asRecord(value: unknown): asserts value is Record<string, unknown> {
  assert.equal(typeof value, "object");
  assert.notEqual(value, null);
  assert.equal(Array.isArray(value), false);
}

function stringField(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  assert.ok(typeof value === "string", `${key} must be a string`);
  return value;
}

/** An app backed by a real in-memory SQLite database with the production schema. */
function freshApp({ forgetUser }: { forgetUser?: (userId: string) => void } = {}) {
  const db = new Database(":memory:");
  db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  const app = createApp({
    userRepository: createSqliteUserRepository({ db }),
    userDataStore: createSqliteUserDataStore({ db }),
    preferenceRepository: createPreferenceRepository({ preferenceStore: "memory" }),
    runtimeConfig: { jwtSecret: JWT_SECRET },
    ...(forgetUser ? { recommendationPipeline: { recommend: async () => ({ recommendations: [] }), forgetUser } } : {}),
  });
  return { app, db };
}

async function req(
  app: ReturnType<typeof createApp>,
  method: string,
  path: string,
  payload?: unknown,
  token?: string,
) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (token) headers["authorization"] = `Bearer ${token}`;
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
      method,
      headers,
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const raw = await response.text();
    const data: unknown = raw ? JSON.parse(raw) : {};
    asRecord(data);
    return { status: response.status, data, headers: response.headers };
  } finally {
    server.close();
  }
}

async function registerUser(app: ReturnType<typeof createApp>, email: string, password = "pw") {
  const r = await req(app, "POST", "/auth/register", { email, displayName: "Someone", password });
  assert.equal(r.status, 201, "registration succeeded");
  return stringField(r.data, "token");
}

test("a user can delete their account and all of their data is gone", async () => {
  const { app, db } = freshApp();
  const token = await registerUser(app, "one@example.com");
  const userId = (db.prepare("SELECT id FROM users LIMIT 1").get() as { id: string }).id;
  db.prepare(
    "INSERT INTO saved_bands (id, user_id, musicbrainz_artist_id, name, rating, categories, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run("sb-1", userId, "mb-1", "Alcest", 5, "[]", "", "2026-01-01", "2026-01-01");

  const r = await req(app, "POST", "/account/delete", { password: "pw" }, token);

  assert.equal(r.status, 200);
  const users = db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number };
  const bands = db.prepare("SELECT COUNT(*) n FROM saved_bands WHERE user_id = ?").get(userId) as { n: number };
  assert.equal(users.n, 0, "the account is gone");
  assert.equal(bands.n, 0, "their saved bands went with it");
});

test("deleting an account also clears what its conversations left in memory", async () => {
  const forgotten: string[] = [];
  const { app, db } = freshApp({ forgetUser: (userId) => { forgotten.push(userId); } });
  const token = await registerUser(app, "one@example.com");
  const userId = (db.prepare("SELECT id FROM users LIMIT 1").get() as { id: string }).id;

  await req(app, "POST", "/account/delete", { password: "not-my-password" }, token);
  assert.deepEqual(forgotten, [], "not for a refused deletion");
  await req(app, "POST", "/account/delete", { password: "pw" }, token);
  assert.deepEqual(forgotten, [userId]);
});

test("a wrong password deletes nothing", async () => {
  const { app, db } = freshApp();
  const token = await registerUser(app, "one@example.com");

  const r = await req(app, "POST", "/account/delete", { password: "not-my-password" }, token);

  assert.equal(r.status, 401);
  const users = db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number };
  assert.equal(users.n, 1, "the account survives a wrong password");
});

test("deleting an account requires a password", async () => {
  const { app, db } = freshApp();
  const token = await registerUser(app, "one@example.com");

  const r = await req(app, "POST", "/account/delete", {}, token);

  assert.equal(r.status, 400);
  const users = db.prepare("SELECT COUNT(*) n FROM users").get() as { n: number };
  assert.equal(users.n, 1);
});

test("another user's account cannot be deleted with your own token", async () => {
  const { app, db } = freshApp();
  await registerUser(app, "one@example.com", "pw-one");
  const secondToken = await registerUser(app, "two@example.com", "pw-two");

  // The second user's own password, but it can only ever erase their own row.
  const r = await req(app, "POST", "/account/delete", { password: "pw-two" }, secondToken);

  assert.equal(r.status, 200);
  const remaining = db.prepare("SELECT email FROM users").all() as { email: string }[];
  assert.deepEqual(remaining.map((u) => u.email), ["one@example.com"], "only the caller's account was erased");
});

test("deleting the only account returns the install to first-run", async () => {
  const { app } = freshApp();
  const token = await registerUser(app, "one@example.com");

  await req(app, "POST", "/account/delete", { password: "pw" }, token);
  const status = await req(app, "GET", "/auth/status");

  assert.equal(status.data.userCount, 0, "a fresh install sees zero users again");
});

test("a user can download everything the app holds about them", async () => {
  const { app, db } = freshApp();
  const token = await registerUser(app, "one@example.com");
  const userId = (db.prepare("SELECT id FROM users LIMIT 1").get() as { id: string }).id;
  db.prepare("INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)")
    .run("cs-1", userId, "Session", "2026-01-01", "2026-01-01");
  db.prepare("INSERT INTO chat_messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)")
    .run("m-1", "cs-1", "user", "bands like Alcest", "2026-01-01");

  const r = await req(app, "GET", "/account/export", undefined, token);

  assert.equal(r.status, 200);
  const sessions = r.data.chatSessions;
  assert.ok(Array.isArray(sessions) && sessions.length === 1, "chat history is included, not just saved bands");
  assert.equal(stringField(r.data, "format"), "bandsearch-account-export/1");
});

test("the export is offered as a file download", async () => {
  const { app } = freshApp();
  const token = await registerUser(app, "one@example.com");

  const r = await req(app, "GET", "/account/export", undefined, token);

  assert.match(
    r.headers.get("content-disposition") ?? "",
    /attachment; filename="bandsearch-account-data\.json"/,
    "the browser is told to save it",
  );
});

test("account deletion reports unavailable when no store is configured", async () => {
  const app = createApp({
    userRepository: createInMemoryUserRepository(),
    preferenceRepository: createPreferenceRepository({ preferenceStore: "memory" }),
    runtimeConfig: { jwtSecret: JWT_SECRET, preferenceStore: "memory" },
  });
  const token = await registerUser(app, "one@example.com");

  const r = await req(app, "POST", "/account/delete", { password: "pw" }, token);

  assert.equal(r.status, 503, "an erasure that cannot erase says so rather than reporting success");
});

const telemetry = "/account/eval-telemetry";

test("each account can change its evaluation choice even with the dashboard off", async () => {
  const { app, db } = freshApp();
  const first = await registerUser(app, "one@example.com");
  const second = await registerUser(app, "two@example.com");
  assert.deepEqual((await req(app, "GET", telemetry, undefined, first)).data, { allowed: true });
  assert.deepEqual((await req(app, "PUT", telemetry, { allowed: false }, first)).data, { allowed: false });
  const restarted = createApp({ userRepository: createSqliteUserRepository({ db }), runtimeConfig: { jwtSecret: JWT_SECRET } });
  assert.deepEqual((await req(restarted, "GET", telemetry, undefined, first)).data, { allowed: false });
  assert.deepEqual((await req(restarted, "GET", telemetry, undefined, second)).data, { allowed: true });
  assert.deepEqual((await req(restarted, "PUT", telemetry, { allowed: true }, first)).data, { allowed: true });
  assert.deepEqual((await req(restarted, "GET", telemetry, undefined, first)).data, { allowed: true });
});

test("the evaluation choice requires an existing account and exactly one boolean", async () => {
  const { app } = freshApp();
  assert.equal((await req(app, "GET", telemetry)).status, 400);
  assert.equal((await req(app, "PUT", telemetry, { allowed: false })).status, 400);
  const token = await registerUser(app, "one@example.com");
  for (const body of [undefined, {}, [], { allowed: "false" }, { allowed: 0 }, { allowed: false, userId: "other" }, null, true]) {
    const response = await req(app, "PUT", telemetry, body, token);
    assert.equal(response.status, 400, JSON.stringify(body) ?? "missing body");
  }
  assert.deepEqual((await req(app, "GET", telemetry, undefined, token)).data, { allowed: true });
  await req(app, "POST", "/account/delete", { password: "pw" }, token);
  assert.equal((await req(app, "GET", telemetry, undefined, token)).status, 400);
  assert.equal((await req(app, "PUT", telemetry, { allowed: true }, token)).status, 400);
});

const recommendations = [{ artist: "Alcest", why: "dreamy", listenerCount: null, sourceSignals: [], evidenceUrls: [] }];

test("only allowed searches reach event storage, scores and the judge, while feedback stays available", async (t) => {
  const storage = createStorage({ evalDashboardEnabled: true });
  t.after(() => storage.close());
  const { evalRepository } = storage;
  const prompts: string[] = [];
  const judgeWorker = createJudgeWorker({
    evalRepository, modelId: "test",
    judgeModel: { async invoke(messages) {
      prompts.push(JSON.stringify(messages));
      return { content: '{"Alcest":{"relevance":0.9}}' };
    } },
  });
  const app = createApp({
    storage, runtimeConfig: { jwtSecret: JWT_SECRET },
    recommendationPipeline: { recommend: async () => ({ recommendations }) },
    evalWorker: createEvalWorker({ evalRepository, judgeWorker }),
  });
  const first = await registerUser(app, "one@example.com");
  const second = await registerUser(app, "two@example.com");
  await req(app, "PUT", telemetry, { allowed: false }, first);
  const privateQuery = "private search";
  const answer = await req(app, "POST", "/recommendations", { query: privateQuery }, first);
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.data.recommendations, recommendations);
  asRecord(answer.data.meta);
  const eventId = stringField(answer.data.meta, "eventId");
  const feedback = await req(app, "POST", `/recommendations/${eventId}/feedback`, {
    feedbackType: "good", query: privateQuery, mode: "fresh", bandNames: ["Alcest"],
  }, first);
  assert.equal(feedback.status, 200);
  assert.equal((await storage.recommendationFeedbackRepository.listSince("2000-01-01"))[0].eventId, eventId);
  const other = await req(app, "POST", "/recommendations", { query: "allowed search" }, second);
  assert.equal(other.status, 200);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /allowed search/);
  assert.deepEqual((await evalRepository.listEvents()).map(event => event.query), ["allowed search"]);
  assert.deepEqual(await evalRepository.listBandEvalScores(eventId), []);
});

test("the server's own evaluation worker honors the opt-out", async (t) => {
  const storage = createStorage({ evalDashboardEnabled: true });
  t.after(() => storage.close());
  const app = createApp({
    storage, runtimeConfig: { jwtSecret: JWT_SECRET, evalDashboardEnabled: true },
    recommendationPipeline: { recommend: async () => ({ recommendations }) },
  });
  const first = await registerUser(app, "one@example.com");
  const second = await registerUser(app, "two@example.com");
  await req(app, "PUT", telemetry, { allowed: false }, first);
  await req(app, "POST", "/recommendations", { query: "private search" }, first);
  await req(app, "POST", "/recommendations", { query: "allowed search" }, second);
  assert.deepEqual((await storage.evalRepository.listEvents()).map(event => event.query), ["allowed search"]);
});

// Migrations are applied by hand. Until 010 has run, nobody can have objected,
// so a search must not be recorded as if its account had agreed.
test("on a database without the opt-out column nothing is recorded or sent to the judge", async () => {
  const db = new Database(":memory:");
  for (const { filename, sql } of listMigrations()) if (filename < "010") db.exec(sql);
  const users = createTursoUserRepository({ client: createSqliteBackedTursoClient(db) });
  const evalRepository = createInMemoryEvalRepository();
  let judged = 0;
  const judgeWorker = createJudgeWorker({
    evalRepository, modelId: "test", judgeModel: { async invoke() { judged += 1; return { content: "{}" }; } },
  });
  const app = createApp({
    userRepository: users, runtimeConfig: { preferenceStore: "memory", jwtSecret: JWT_SECRET },
    recommendationPipeline: { recommend: async () => ({ recommendations }) },
    evalWorker: createEvalWorker({ evalRepository, judgeWorker }),
  });
  const token = await registerUser(app, "one@example.com");
  const search = () => req(app, "POST", "/recommendations", { query: "private search" }, token);

  assert.equal((await search()).status, 200);
  assert.deepEqual((await req(app, "GET", telemetry, undefined, token)).data, { allowed: false });
  assert.deepEqual([await evalRepository.listEvents(), judged], [[], 0]);

  for (const { filename, sql } of listMigrations()) if (filename >= "010") db.exec(sql);
  await search();
  assert.deepEqual([(await evalRepository.listEvents()).length, judged], [1, 1], "checks run once the column exists");
});

test("a malformed body is refused without reaching the log", async (t) => {
  const logged: string[] = [];
  for (const method of ["log", "warn", "error", "info"] as const) {
    t.mock.method(console, method, (...args: unknown[]) => { logged.push(args.map(String).join(" ")); });
  }
  const { app } = freshApp();
  const server = app.listen(0);
  t.after(() => server.close());
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const response = await fetch(`http://127.0.0.1:${address.port}${telemetry}`, {
    method: "PUT", headers: { "content-type": "application/json" }, body: '"secret-in-body"',
  });
  assert.equal(response.status, 400);
  assert.doesNotMatch(logged.join("\n"), /secret-in-body/);
});

test("opting out during a search stops automatic checks at completion", { timeout: 10000 }, async () => {
  let started!: () => void;
  let finish!: () => void;
  const searching = new Promise<void>(resolve => { started = resolve; });
  const held = new Promise<void>(resolve => { finish = resolve; });
  const recorded: string[] = [];
  const app = createApp({
    runtimeConfig: { jwtSecret: JWT_SECRET },
    recommendationPipeline: { async recommend() {
      started();
      await held;
      return { recommendations };
    } },
    evalWorker: { async processEvent(ctx) { recorded.push(ctx.query); } },
  });
  const token = await registerUser(app, "one@example.com");
  const pending = req(app, "POST", "/recommendations", { query: "held search" }, token);
  await searching;
  const change = await req(app, "PUT", telemetry, { allowed: false }, token);
  finish();
  assert.equal(change.status, 200);
  assert.equal((await pending).status, 200);
  await req(app, "PUT", telemetry, { allowed: true }, token);
  await req(app, "POST", "/recommendations", { query: "afterwards" }, token);
  assert.deepEqual(recorded, ["afterwards"]);
});

test("a progressive token that outlives its account cannot start evaluation", async () => {
  const recorded: string[] = [];
  const app = createApp({
    runtimeConfig: { jwtSecret: JWT_SECRET, evalDashboardEnabled: true },
    recommendationPipeline: { recommend: async () => ({ recommendations }) },
    evalWorker: { async processEvent(ctx) { recorded.push(ctx.query); } },
  });
  const token = await registerUser(app, "one@example.com");
  assert.equal((await req(app, "POST", "/account/delete", { password: "pw" }, token)).status, 200);
  assert.equal((await req(app, "POST", "/recommendations", { query: "deleted" }, token)).status, 200);
  await req(app, "POST", "/recommendations", { query: "no accounts" });
  assert.deepEqual(recorded, ["no accounts"]);
});

test("a failed account lookup skips evaluation and logs only the failure and batch ID", async () => {
  const users = createInMemoryUserRepository();
  const errors: Record<string, unknown>[] = [];
  const recorded: string[] = [];
  const app = createApp({
    userRepository: { ...users, async findById(id) { throw new Error("private " + id); } },
    runtimeConfig: { jwtSecret: JWT_SECRET },
    recommendationPipeline: { recommend: async () => ({ recommendations }) },
    evalWorker: { async processEvent(ctx) { recorded.push(ctx.query); } },
    logger: { warn() {}, error(entry) { errors.push(entry); } },
  });
  const token = await registerUser(app, "one@example.com");
  const answer = await req(app, "POST", "/recommendations", { query: "private query" }, token);
  assert.equal(answer.status, 200);
  asRecord(answer.data.meta);
  assert.deepEqual(errors, [{ component: "recommendations", event: "recommendation_eval_failed", eventId: answer.data.meta.eventId }]);
  assert.deepEqual(recorded, []);
});
