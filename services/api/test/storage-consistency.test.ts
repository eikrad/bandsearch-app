import { resolveRecommendationFacadeInput } from "../src/recommendations.js";
import test from "node:test";
import assert from "node:assert/strict";
import { link, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { withStorageDirectory } from "./helpers/storageDirectory.js";
import { createClient } from "@libsql/client";
import { createApp } from "../src/app.js";
import { createTursoUserRepository } from "../src/auth/tursoUserRepository.js";
import { createTursoChatSessionRepository } from "../src/sessions/tursoChatSessionRepository.js";
import { createStorage, openAdminStorage, openStorage } from "../src/storage/createStorage.js";
import type { StorageRepositories } from "../src/storage/storageRepositories.js";
import { createTursoSyncRepositories } from "../src/turso/tursoSyncRepositories.js";
import { assertArray, assertRecord } from "./helpers/typeAssertions.js";

const jwtSecret = "storage-consistency-test-secret";

async function withApp(
  app: ReturnType<typeof createApp>,
  run: (
    request: (method: string, route: string, body?: unknown, token?: string) => Promise<Record<string, unknown>>,
    statusOf: (method: string, route: string, token?: string, body?: unknown) => Promise<number>,
  ) => Promise<void>,
) {
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(async (method, route, body, token) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${route}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const result: unknown = await response.json();
      assert.ok(response.ok, `${method} ${route}: ${response.status} ${JSON.stringify(result)}`);
      assertRecord(result);
      return result;
    }, async (method, route, token, body) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${route}`, {
        method,
        headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      await response.arrayBuffer();
      return response.status;
    });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

async function applyMigrations(client: { execute(sql: string): Promise<unknown> }) {
  const directory = path.join(__dirname, "..", "migrations");
  for (const file of (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort()) {
    const schema = await readFile(path.join(directory, file), "utf8");
    for (const statement of schema.split(";").map((part) => part.trim()).filter(Boolean)) {
      await client.execute(statement);
    }
  }
}

async function exerciseAccountLifecycle(storage: StorageRepositories) {
  const eventId = "event-1";
  const feedback = { query: "slowcore", mode: "fresh", obscurityTarget: "underground", bandNames: ["Bedhead"] };
  // The eval dashboard stays off, as in production: feedback must not need it.
  const app = createApp({ storage, runtimeConfig: { jwtSecret } });
  await withApp(app, async (request) => {
    const account = await request("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
    const other = await request("POST", "/auth/register", { email: "two@example.com", displayName: "Two", password: "pw" });
    assert.equal(typeof account.token, "string");
    assert.equal(typeof other.token, "string");
    const token = String(account.token);
    const otherToken = String(other.token);
    assertRecord(account.user);
    const userId = String(account.user.id);
    await request("POST", `/recommendations/${eventId}/feedback`, { ...feedback, feedbackType: "good" }, token);
    await request("POST", `/recommendations/${eventId}/feedback`, { ...feedback, feedbackType: "wrong_direction" }, otherToken);
    const band = { musicbrainzArtistId: "mb-codeine", name: "Codeine", rating: 5, categories: ["slowcore"], note: "sparse" };
    await request("POST", "/preferences", band, token);
    await request("POST", "/preferences", { ...band, name: "Other user's band" }, otherToken);
    const savedBands = await storage.preferenceRepository.listSavedBands(userId);
    const createdGroup = await storage.preferenceRepository.createGroup("Slowcore", userId);
    assert.ok(createdGroup.ok && createdGroup.group);
    assert.equal((await storage.preferenceRepository.addArtistToGroup(createdGroup.group.id, savedBands[0].id, userId)).ok, true);
    const created = await request("POST", "/sessions", { title: "Slowcore" }, token);
    assertRecord(created.session);
    const sessionId = String(created.session.id);
    await request("POST", `/sessions/${sessionId}/messages`, { role: "user", content: "bands like Codeine" }, token);

    const question = { chatId: sessionId, turnId: "turn2", query: "more slowcore", userId };
    const cards = [{ artist: "Bedhead", why: "Sparse guitars", sourceSignals: [], evidenceUrls: [], listenerCount: null }];
    assert.equal(await storage.chatSessionRepository.writeTurn({ ...question, userId: "stranger" }), false);
    assert.ok(await storage.chatSessionRepository.writeTurn(question));
    assert.ok(await storage.chatSessionRepository.writeTurn(question), "retry uses the original question");
    assert.ok(await storage.chatSessionRepository.writeTurn(question, { content: "Try Bedhead", batch: { recommendations: cards, mode: "fresh", eventId } }));
    const restored = await request("GET", `/sessions/${sessionId}`, undefined, token);
    assert.equal(restored.feedbackEventId, eventId);

    const later = { ...question, turnId: "turn3", query: "another band" };
    await storage.chatSessionRepository.writeTurn(later);
    await storage.chatSessionRepository.writeTurn(later, { content: "More picks", batch: { recommendations: cards, mode: "fresh", eventId: "no-feedback-record" } });
    const updated = await request("GET", `/sessions/${sessionId}`, undefined, token);
    assert.equal(updated.feedbackEventId, undefined, "a missing record on the newest batch hides feedback on all batches");

    const exported = await request("GET", "/account/export", undefined, token);
    assertRecord(exported.user);
    assert.equal(exported.user.email, "one@example.com");
    assertArray(exported.recommendationFeedback);
    assert.equal(exported.recommendationFeedback.length, 1);
    assertRecord(exported.recommendationFeedback[0]);
    assert.equal(exported.recommendationFeedback[0].feedbackType, "good");
    assert.equal(exported.recommendationFeedback[0].query, "slowcore");
    assert.deepEqual(exported.recommendationFeedback[0].bandNames, ["Bedhead"]);
    assertArray(exported.savedBands);
    assert.equal(exported.savedBands.length, 1);
    assertRecord(exported.savedBands[0]);
    assert.equal(exported.savedBands[0].name, "Codeine");
    assert.deepEqual(exported.artistGroups, [{ id: createdGroup.group.id, name: "Slowcore", memberIds: [savedBands[0].id] }]);
    assertArray(exported.chatSessions);
    assert.equal(exported.chatSessions.length, 1);
    assertRecord(exported.chatSessions[0]);
    assert.equal(exported.chatSessions[0].title, "Slowcore");
    assertArray(exported.chatSessions[0].messages);
    assert.equal(exported.chatSessions[0].messages.length, 5);
    assertRecord(exported.chatSessions[0].messages[2]);
    assert.deepEqual(exported.chatSessions[0].messages[2].recommendations, cards);
    assertRecord(exported.chatSessions[0].messages[0]);
    assert.equal(exported.chatSessions[0].messages[0].content, "bands like Codeine");

    await request("POST", "/account/delete", { password: "pw" }, token);
    assert.equal(await storage.userRepository.findById(userId), null);
    const remainingFeedback = await storage.recommendationFeedbackRepository.listSince("2000-01-01T00:00:00.000Z");
    assert.deepEqual(remainingFeedback.map((row) => row.feedbackType), ["wrong_direction"]);
    assert.notEqual(remainingFeedback[0].userId, userId);
    assert.deepEqual(await storage.preferenceRepository.listSavedBands(userId), []);
    assert.deepEqual(await storage.preferenceRepository.listGroups(userId), []);
    assert.deepEqual(await storage.chatSessionRepository.listSessions(userId), []);
    assert.deepEqual(await storage.chatSessionRepository.getMessages(sessionId, userId), []);
    const surviving = await request("GET", "/account/export", undefined, otherToken);
    assertRecord(surviving.user);
    assert.equal(surviving.user.email, "two@example.com");
    assertArray(surviving.recommendationFeedback);
    assert.equal(surviving.recommendationFeedback.length, 1);
    assertRecord(surviving.recommendationFeedback[0]);
    assert.equal(surviving.recommendationFeedback[0].feedbackType, "wrong_direction");
    assertArray(surviving.savedBands);
    assert.equal(surviving.savedBands.length, 1);
  });
}

/** Past chats (#373): the list a user picks from, and deleting one for good. */
async function exerciseChatHistory(storage: StorageRepositories) {
  const chats = storage.chatSessionRepository;
  const app = createApp({ storage, runtimeConfig: { jwtSecret } });
  await withApp(app, async (request, statusOf) => {
    const account = await request("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
    const other = await request("POST", "/auth/register", { email: "two@example.com", displayName: "Two", password: "pw" });
    const token = String(account.token);
    const otherToken = String(other.token);
    assertRecord(account.user);
    assertRecord(other.user);
    const userId = String(account.user.id);
    const otherUserId = String(other.user.id);
    const listedChats = async (as: string) => {
      const listed = await request("GET", "/sessions", undefined, as);
      assertArray(listed.sessions);
      return listed.sessions.map((s) => { assertRecord(s); return [s.id, s.title]; });
    };

    // An older client: an "Untitled" chat created empty, then filled through the message route.
    const legacy = await request("POST", "/sessions", {}, token);
    assertRecord(legacy.session);
    const legacyId = String(legacy.session.id);
    const longQuestion = "Bands that sound like a rainy Sunday in a small harbour town, slow and sparse, please";
    await request("POST", `/sessions/${legacyId}/messages`, { role: "user", content: longQuestion }, token);
    await request("POST", `/sessions/${legacyId}/messages`, { role: "assistant", content: "Try Low." }, token);
    // Chats nobody ever wrote in stay out of the list.
    await request("POST", "/sessions", {}, token);
    await request("POST", "/sessions", { title: "Named but empty" }, token);
    await new Promise((resolve) => setTimeout(resolve, 5));
    // A current client: the chat is created by its first question.
    const question = { chatId: "chat-current", turnId: "t1", query: "more slowcore", userId };
    assert.ok(await chats.writeTurn(question));
    assert.ok(await chats.writeTurn(question, { content: "Try Bedhead", batch: { recommendations: [], mode: "fresh" } }));
    assert.ok(await chats.writeTurn({ chatId: "chat-other", turnId: "t1", query: "shoegaze", userId: otherUserId }));

    assert.deepEqual(await listedChats(token), [
      ["chat-current", "more slowcore"],
      [legacyId, "Bands that sound like a rainy Sunday in a small harbour…"],
    ], "newest first, no empty chats, a legacy chat named from its first question");

    // Someone else's chat, or one that does not exist, is not found and stays as it was.
    assert.equal(await statusOf("DELETE", "/sessions/chat-other", token), 404);
    assert.equal(await statusOf("DELETE", "/sessions/no-such-chat", token), 404);
    assert.deepEqual(await listedChats(otherToken), [["chat-other", "shoegaze"]]);
    assert.deepEqual(await chats.getMessages("chat-other", userId), [], "a foreign chat id reveals no messages");
    assert.equal((await chats.getMessages("chat-other", otherUserId)).length, 1);

    assert.equal(await statusOf("DELETE", "/sessions/chat-current", token), 204);
    assert.equal(await statusOf("GET", "/sessions/chat-current", token), 404);
    assert.deepEqual(await chats.getMessages("chat-current", userId), [], "its messages are gone with it");
    assert.equal(await statusOf("DELETE", "/sessions/chat-current", token), 404, "deleted means gone");
    assert.equal(await statusOf("DELETE", `/sessions/${legacyId}`, token), 204, "a legacy chat deletes the same way");
    assert.deepEqual(await listedChats(token), []);

    // An answer that arrives after the delete does not bring the chat back.
    assert.equal(await chats.writeTurn(question, { content: "Late", batch: { recommendations: [], mode: "fresh" } }), false);
    assert.deepEqual(await listedChats(token), []);
    assert.equal(await statusOf("GET", "/sessions/chat-current", token), 404);
    assert.deepEqual(await listedChats(otherToken), [["chat-other", "shoegaze"]]);
  });
}

/** Renaming a chat (#374): the user's name is kept on the server, for every device, until they change it. */
async function exerciseChatRename(storage: StorageRepositories) {
  const chats = storage.chatSessionRepository;
  const app = createApp({ storage, runtimeConfig: { jwtSecret } });
  await withApp(app, async (request, statusOf) => {
    const account = await request("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
    const other = await request("POST", "/auth/register", { email: "two@example.com", displayName: "Two", password: "pw" });
    const token = String(account.token);
    const otherToken = String(other.token);
    assertRecord(account.user);
    assertRecord(other.user);
    const userId = String(account.user.id);
    const listed = async (as: string) => {
      const result = await request("GET", "/sessions", undefined, as);
      assertArray(result.sessions);
      return result.sessions.map((s) => { assertRecord(s); return { id: s.id, title: s.title, updatedAt: s.updatedAt }; });
    };

    const first = { chatId: "chat-first", turnId: "t1", query: "Sparse slowcore with brushed drums", userId };
    assert.ok(await chats.writeTurn(first));
    assert.ok(await chats.writeTurn(first, { content: "Try Low.", batch: { recommendations: [], mode: "fresh" } }));
    await new Promise((resolve) => setTimeout(resolve, 5));
    const second = { chatId: "chat-second", turnId: "t1", query: "shoegaze with drum machines", userId };
    assert.ok(await chats.writeTurn(second));
    assert.ok(await chats.writeTurn({ chatId: "chat-theirs", turnId: "t1", query: "doom", userId: String(other.user.id) }));
    const before = await listed(token);

    // The name the user typed, trimmed and on one line, replaces the automatic one.
    const renamed = await request("PATCH", "/sessions/chat-first", { title: "  Rainy\nSunday  " }, token);
    assertRecord(renamed.session);
    assert.equal(renamed.session.id, "chat-first");
    assert.equal(renamed.session.title, "Rainy Sunday");
    const after = await listed(token);
    assert.deepEqual(after.map((c) => [c.id, c.title]), [["chat-second", "shoegaze with drum machines"], ["chat-first", "Rainy Sunday"]],
      "a rename does not move the chat up the list");
    assert.deepEqual(after.map((c) => c.updatedAt), before.map((c) => c.updatedAt), "nor does it count as a change for the launch restore");
    assert.equal(renamed.session.updatedAt, before[1]!.updatedAt);

    // Later questions and answers, a retried one included, never overwrite it.
    const later = { ...first, turnId: "t2", query: "more like that" };
    assert.ok(await chats.writeTurn(later));
    assert.ok(await chats.writeTurn(later, { content: "Try Duster.", batch: { recommendations: [], mode: "fresh" } }));
    assert.ok(await chats.writeTurn(first));
    assert.equal((await listed(token)).find((c) => c.id === "chat-first")?.title, "Rainy Sunday");

    // 60 characters, counted as characters: 60 guitars fit, 61 do not.
    assert.equal(await statusOf("PATCH", "/sessions/chat-first", token, { title: "🎸".repeat(60) }), 200);
    assert.equal(await statusOf("PATCH", "/sessions/chat-first", token, { title: "x".repeat(61) }), 400);
    for (const title of ["", "  \n ", "\u0000", 42, null]) {
      assert.equal(await statusOf("PATCH", "/sessions/chat-first", token, { title }), 400, JSON.stringify(title));
    }
    assert.equal(await statusOf("PATCH", "/sessions/chat-first", token, {}), 400);
    assert.equal((await listed(token)).find((c) => c.id === "chat-first")?.title, "🎸".repeat(60), "a refused name changes nothing");

    // Someone else's chat, or one that does not exist, is not found; nothing is created.
    assert.equal(await statusOf("PATCH", "/sessions/chat-theirs", token, { title: "Mine now" }), 404);
    assert.deepEqual((await listed(otherToken)).map((c) => c.title), ["doom"]);
    assert.equal(await statusOf("PATCH", "/sessions/no-such-chat", token, { title: "Ghost" }), 404);
    assert.equal(await statusOf("GET", "/sessions/no-such-chat", token), 404);
    assert.equal((await listed(token)).length, 2);

    // A legacy chat ("Untitled", named from its first question in the list) keeps the name the user gave it,
    // even when that name is "Untitled".
    const legacy = await request("POST", "/sessions", {}, token);
    assertRecord(legacy.session);
    const legacyId = String(legacy.session.id);
    await request("POST", `/sessions/${legacyId}/messages`, { role: "user", content: "bands like Codeine" }, token);
    assert.equal((await listed(token)).find((c) => c.id === legacyId)?.title, "bands like Codeine");
    await request("PATCH", `/sessions/${legacyId}`, { title: "Untitled" }, token);
    assert.equal((await listed(token)).find((c) => c.id === legacyId)?.title, "Untitled");

    // A deleted chat cannot be renamed back into existence.
    assert.equal(await statusOf("DELETE", "/sessions/chat-second", token), 204);
    assert.equal(await statusOf("PATCH", "/sessions/chat-second", token, { title: "Back" }), 404);
    assert.equal((await listed(token)).some((c) => c.id === "chat-second"), false);

    // The account export carries the name the user chose.
    if (storage.userDataStore) {
      const exported = await request("GET", "/account/export", undefined, token);
      assertArray(exported.chatSessions);
      const chat = exported.chatSessions.find((c) => { assertRecord(c); return c.id === "chat-first"; });
      assertRecord(chat);
      assert.equal(chat.title, "🎸".repeat(60));
      assert.equal(typeof chat.renamedAt, "string");
      const untouched = exported.chatSessions.find((c) => { assertRecord(c); return c.id !== "chat-first" && c.id !== legacyId; });
      if (untouched) { assertRecord(untouched); assert.equal(untouched.renamedAt, null); }
    }
  });
}

for (const backend of ["memory", "sqlite", "turso", "turso-sync"] as const) {
  test(`${backend} keeps the name a user gives a chat`, async (context) => withStorageDirectory(context.name, __filename, async (directory) => {
    const storage = await openBackend(backend, directory);
    try {
      await exerciseChatRename(storage);
    } finally {
      await storage.close();
    }
  }));
}

for (const backend of ["sqlite", "turso", "turso-sync"] as const) {
  test(`${backend} accounts export and erase the bands and chat history they actually use`, async (context) => withStorageDirectory(context.name, __filename, async (directory) => {
    const storage = await openBackend(backend, directory);
    try {
      await exerciseAccountLifecycle(storage);
    } finally {
      await storage.close();
    }
  }));
}

for (const backend of ["memory", "sqlite", "turso", "turso-sync"] as const) {
  test(`${backend} lists a user's past chats and deletes one for good`, async (context) => withStorageDirectory(context.name, __filename, async (directory) => {
    const storage = await openBackend(backend, directory);
    try {
      await exerciseChatHistory(storage);
    } finally {
      await storage.close();
    }
  }));
}

async function openBackend(backend: "memory" | "sqlite" | "turso" | "turso-sync", directory: string) {
  const databasePath = path.join(directory, "account.db");
  // Cloud and replica schemas are normally installed by the operator. Exercise
  // the real adapters locally with every migration, without cloud access.
  if (backend === "turso") {
    const client = createClient({ url: `file:${databasePath}` });
    try { await applyMigrations(client); } finally { client.close(); }
  } else if (backend === "turso-sync") {
    const repositories = await createTursoSyncRepositories({ tursoSyncPath: databasePath });
    try { await applyMigrations(repositories.client); } finally { await repositories.client.close(); }
  }
  return openStorage({
    preferenceStore: backend,
    databasePath,
    tursoDatabaseUrl: backend === "turso" ? `file:${databasePath}` : undefined,
    tursoSyncPath: databasePath,
  });
}

for (const override of ["userRepository", "chatSessionRepository"] as const) {
  test(`overriding ${override} leaves the other Turso repositories on Turso`, async (context) => withStorageDirectory(context.name, __filename, async (directory) => {
    const url = `file:${path.join(directory, "turso.db")}`;
    const client = createClient({ url });
    try {
      await applyMigrations(client);
      const overrides = override === "userRepository"
        ? { userRepository: createTursoUserRepository({ client }) }
        : { chatSessionRepository: createTursoChatSessionRepository({ client }) };
      const storage = createStorage({ preferenceStore: "turso", tursoDatabaseUrl: url }, overrides);
      try {
        const app = createApp({ storage, runtimeConfig: { jwtSecret } });
        await withApp(app, async (request) => {
          const account = await request("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
          const token = String(account.token);
          await request("POST", "/preferences", { musicbrainzArtistId: "mb-1", name: "Codeine", rating: null, categories: [], note: "" }, token);
          await request("POST", "/sessions", { title: "Slowcore" }, token);
          const exported = await request("GET", "/account/export", undefined, token);
          assertRecord(exported.user);
          assert.equal(exported.user.email, "one@example.com");
          assertArray(exported.savedBands);
          assert.equal(exported.savedBands.length, 1);
          assertArray(exported.chatSessions);
          assert.equal(exported.chatSessions.length, 1);
        });
      } finally {
        await storage.close();
      }
    } finally {
      client.close();
    }
  }));
}

test("a default SQLite account exports saved bands from its in-memory database", async () => {
  await withApp(createApp({ runtimeConfig: { jwtSecret } }), async (request) => {
    const account = await request("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
    const token = String(account.token);
    await request("POST", "/preferences", { musicbrainzArtistId: "mb-1", name: "Codeine", rating: null, categories: [], note: "" }, token);
    const exported = await request("GET", "/account/export", undefined, token);
    assertArray(exported.savedBands);
    assert.equal(exported.savedBands.length, 1);
    assertRecord(exported.savedBands[0]);
    assert.equal(exported.savedBands[0].name, "Codeine");
  });
});

test("memory storage keeps accounts, invitations and sessions ephemeral even with a database path", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "storage-memory-"));
  const config = { preferenceStore: "memory", databasePath: path.join(directory, "should-not-exist.db") };
  const storage = createStorage(config);
  try {
    const user = await storage.userRepository.create({ email: "one@example.com", displayName: "One", passwordHash: "hash", recoveryCodeHash: "hash" });
    await storage.inviteRepository.create({ email: "two@example.com", codeHash: "invite", expiresAt: "2999-01-01" });
    const session = await storage.chatSessionRepository.createSession({ title: "Slowcore" }, user.id);
    await storage.chatSessionRepository.addMessage(String(session.id), { role: "user", content: "bands like Codeine" });
    assert.equal(await storage.userRepository.countUsers(), 1);
    assert.equal((await storage.inviteRepository.list()).length, 1);
    assert.equal((await storage.chatSessionRepository.listSessions(user.id)).length, 1);
    assert.equal(storage.userDataStore, null, "memory storage does not claim durable export/erasure");
    await storage.close();
    const restarted = createStorage(config);
    try {
      assert.equal(await restarted.userRepository.countUsers(), 0);
      assert.deepEqual(await restarted.inviteRepository.list(), []);
      assert.deepEqual(await restarted.chatSessionRepository.listSessions(user.id), []);
      assert.deepEqual(await readdir(directory), [], "memory mode must not create a SQLite file");
    } finally {
      await restarted.close();
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an unavailable SQLite backend refuses startup instead of mixing in memory repositories", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "storage-unavailable-"));
  try {
    assert.throws(() => createApp({
      preferenceRepository: createStorage({ preferenceStore: "memory" }).preferenceRepository,
      runtimeConfig: { databasePath: path.join(directory, "missing", "account.db"), jwtSecret },
    }), /Cannot open database/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("an incomplete sync repository set refuses startup instead of filling gaps with SQLite", () => {
  const memory = createStorage({ preferenceStore: "memory" });
  assert.throws(() => createApp({
    preferenceRepository: memory.preferenceRepository,
    userRepository: memory.userRepository,
    chatSessionRepository: memory.chatSessionRepository,
    runtimeConfig: { preferenceStore: "turso-sync" },
  }), /createTursoSyncRepositories/);
});

test("admin storage under turso-sync talks to the cloud database, not a replica", async (context) => withStorageDirectory(context.name, __filename, async (directory) => {
  const cloudUrl = `file:${path.join(directory, "cloud.db")}`;
  const replicaPath = path.join(directory, "replica.db");
  const cloud = createClient({ url: cloudUrl });
  try {
    await applyMigrations(cloud);
    const storage = openAdminStorage({ preferenceStore: "turso-sync", tursoDatabaseUrl: cloudUrl, tursoSyncPath: replicaPath });
    try {
      await storage.userRepository.create({ email: "one@example.com", displayName: "One", passwordHash: "h", recoveryCodeHash: "h" });
    } finally {
      await storage.close();
    }
    const rows = await cloud.execute("SELECT email FROM users");
    assert.deepEqual(rows.rows.map((row) => row.email), ["one@example.com"]);
    assert.deepEqual((await readdir(directory)).filter((name) => name.startsWith("replica")), [], "no replica is opened");
  } finally {
    cloud.close();
  }
}));

test("admin storage refuses a memory store, which has nothing to administer", () => {
  assert.throws(() => openAdminStorage({ preferenceStore: "memory" }), /durable database/);
});

for (const backend of ["memory", "sqlite", "turso", "turso-sync"] as const) {
  test(`${backend} keeps only owned chat references and restores the subset after an override`, async (context) => withStorageDirectory(context.name, __filename, async (directory) => {
    const storage = await openBackend(backend, directory);
    const contexts: string[] = [];
    const app = createApp({ storage, runtimeConfig: { jwtSecret }, recommendationPipeline: {
      async recommend(req) {
        const input = await resolveRecommendationFacadeInput(req, storage.preferenceRepository);
        contexts.push(input.preferenceContext);
        return { recommendations: [], assistantReply: "done", meta: { turn: "answer" } };
      },
    } });
    try {
      await withApp(app, async (request, statusOf) => {
        async function register(email: string) {
          return String((await request("POST", "/auth/register", { email, password: "pw", displayName: "Listener" })).token);
        }
        const token = await register("listener@example.com");
        const other = await register("other@example.com");
        async function save(name: string, owner = token) {
          const { savedBand } = await request("POST", "/preferences", { name, musicbrainzArtistId: "mb-" + name, rating: 4, categories: [], note: "" }, owner);
          assertRecord(savedBand);
          return String(savedBand.id);
        }
        const fen = await save("Fen");
        const low = await save("Low");
        const foreign = await save("Foreign", other);
        async function ask(turnId: string, extra: Record<string, unknown> = {}) {
          const { jobId } = await request("POST", "/recommendations/jobs", {
            chatId: "references", query: turnId, turnId, mode: "preference-aware", ...extra,
          }, token);
          let job = await request("GET", "/recommendations/jobs/" + jobId, undefined, token);
          for (let attempts = 0; job.status === "running" && attempts < 100; attempts++) {
            job = await request("GET", "/recommendations/jobs/" + jobId, undefined, token);
          }
          assert.equal(job.status, "done", JSON.stringify(job));
          return contexts.at(-1);
        }
        assert.match((await ask("first", { referenceArtistIds: [fen, foreign, fen] }))!, /^Fen /);
        const { session } = await request("GET", "/sessions/references", undefined, token);
        assertRecord(session);
        assert.deepEqual(session.referenceArtistIds, [fen]);
        assert.equal(await statusOf("GET", "/sessions/references", other), 404);
        await ask("first", { referenceArtistIds: [low] });
        assert.equal(contexts.length, 1, "retry replays the stored answer");
        assert.match((await ask("override", { selectedArtistIds: [low], referenceArtistIds: [low], resumeMode: "fresh" }))!, /^Low /);
        const override = await request("GET", "/sessions/references", undefined, token);
        assertArray(override.messages);
        const answer = override.messages.at(-1);
        assertRecord(answer);
        assert.equal(answer.mode, "preference-aware");
        assert.equal(answer.resumeMode, "fresh");
        assert.match((await ask("default"))!, /^Fen /);
        if (storage.userDataStore) {
          const { chatSessions } = await request("GET", "/account/export", undefined, token);
          assertArray(chatSessions);
          assertRecord(chatSessions[0]);
          assert.deepEqual(chatSessions[0].referenceArtistIds, [fen]);
        }
        await Promise.all([
          ask("first-fen", { chatId: "race", referenceArtistIds: [fen] }),
          ask("first-low", { chatId: "race", referenceArtistIds: [low] }),
        ]);
        const race = await request("GET", "/sessions/race", undefined, token);
        assertRecord(race.session);
        assertArray(race.session.referenceArtistIds);
        const winner = race.session.referenceArtistIds[0];
        assert.ok(winner === fen || winner === low);
        const expectedContext = winner === fen ? /^Fen / : /^Low /;
        for (const context of contexts.slice(-2)) assert.match(context, expectedContext);
        await request("DELETE", "/preferences/" + fen, undefined, token);
        await save("Fen");
        assert.equal(await ask("after-delete"), "");
        assert.equal(await ask("unowned", { chatId: "foreign-only", referenceArtistIds: [foreign] }), "");
        assert.equal(await ask("clean", { chatId: "clean", mode: "fresh" }), "");
        const reopened = await request("GET", "/sessions/references", undefined, token);
        assertRecord(reopened.session);
        assert.deepEqual(reopened.session.referenceArtistIds, []);
      });
    } finally {
      await storage.close();
    }
  }));
}

// better-sqlite3 cannot share the replica's file with the sync engine: merely
// opening it removes the replica's WAL, and what is written next gets lost.
for (const [description, linkTo] of [
  ["the same path", async (_directory: string, replica: string) => replica],
  ["a linked file", async (directory: string, replica: string) => {
    const linked = path.join(directory, "linked.db");
    await symlink(replica, linked, "file");
    return linked;
  }],
  ["a hard link", async (directory: string, replica: string) => {
    const linked = path.join(directory, "hard-linked.db");
    await link(replica, linked);
    return linked;
  }],
  ["a linked directory", async (directory: string, replica: string) => {
    const linked = path.join(directory, "linked");
    await symlink(path.dirname(replica), linked, "junction");
    return path.join(linked, path.basename(replica));
  }],
  // better-sqlite3 trims file names. Checking the untrimmed name would examine
  // this empty decoy and then open the replica. (Windows drops the space itself.)
  ["a name with a trailing space", async (_directory: string, replica: string) => {
    if (process.platform !== "win32") await writeFile(`${replica} `, "");
    return `${replica} `;
  }],
] as const) {
  test(`the eval purge never opens the turso-sync replica through ${description}`, async (context) => withStorageDirectory(context, __filename, async (directory) => {
    const tursoSyncPath = path.join(directory, "data", "replica.db");
    await mkdir(path.dirname(tursoSyncPath));
    const { client } = await createTursoSyncRepositories({ tursoSyncPath });
    try { await applyMigrations(client); } finally { await client.close(); }
    let databasePath: string;
    try {
      databasePath = await linkTo(directory, tursoSyncPath);
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "EPERM") return context.skip("this system does not allow symlinks");
      throw error;
    }
    const config = { preferenceStore: "turso-sync", tursoSyncPath, databasePath };
    const addUser = (storage: StorageRepositories, email: string) =>
      storage.userRepository.create({ email, displayName: "User", passwordHash: "h", recoveryCodeHash: "h" });

    const errors: Record<string, unknown>[] = [];
    const storage = await openStorage(config);
    try {
      await addUser(storage, "before@example.com");
      createApp({ storage, runtimeConfig: config, logger: { warn() {}, error: (entry) => { errors.push(entry); } } });
      await new Promise((resolve) => setImmediate(resolve));
      await addUser(storage, "after@example.com");
    } finally {
      await storage.close();
    }

    const reopened = await openStorage(config);
    try {
      assert.ok(await reopened.userRepository.findByEmail("before@example.com"));
      assert.ok(await reopened.userRepository.findByEmail("after@example.com"), "written after the purge");
    } finally {
      await reopened.close();
    }
    const reports = errors.filter((entry) => entry.component === "eval_retention");
    assert.equal(reports.length, 1);
    assert.match(String(reports[0].message), /DATABASE_PATH.*TURSO_SYNC_PATH/);
    assert.equal(JSON.stringify(reports).includes(directory), false, "paths stay out of the log");
  }));
}

// With SQLITE_USE_URI=1 better-sqlite3 opens "file:replica.db" as replica.db,
// while file checks look for a file with that literal name. The driver reads
// the variable when it loads, hence the child process.
for (const backend of ["sqlite", "turso", "turso-sync"]) {
  test(`${backend}: a DATABASE_PATH written as a URI stops startup before any file is touched`, async (context) => withStorageDirectory(context, __filename, async (directory) => {
    const evalPath = path.join(directory, "eval.db");
    for (const databasePath of [`file:${evalPath}`, ` file:${evalPath}`, `FILE:${evalPath}`, `file:${evalPath}?mode=rwc`]) {
      for (const evalDashboardEnabled of [false, true]) {
        await assert.rejects(openStorage({
          preferenceStore: backend,
          databasePath,
          evalDashboardEnabled,
          tursoDatabaseUrl: backend === "turso" ? `file:${path.join(directory, "turso.db")}` : undefined,
          tursoSyncPath: path.join(directory, "replica.db"),
        }), /DATABASE_PATH must be a plain file path/, databasePath);
      }
    }
    assert.deepEqual(await readdir(directory), []);
  }, { SQLITE_USE_URI: "1" }));
}

// Only the "file:" prefix makes a URI. A question mark is an ordinary character
// in Unix names, and Windows writes long paths as \\\\?\\C:\\...
for (const [description, databasePathIn] of process.platform === "win32"
  ? [["an extended-length Windows path", (directory: string) => `\\\\?\\${path.join(directory, "eval.db")}`]] as const
  : [
      ["a question mark in the name", (directory: string) => path.join(directory, "question?mark.db")],
      ["a name like an extended-length Windows path", (directory: string) => path.join(directory, "\\\\?\\C:\\eval.db")],
    ] as const) {
  test(`eval records are kept and purged in a database with ${description}`, async (context) => withStorageDirectory(context, __filename, async (directory) => {
    const config = { preferenceStore: "sqlite", databasePath: databasePathIn(directory) };
    const recording = await openStorage({ ...config, evalDashboardEnabled: true });
    try {
      await recording.evalRepository.logEvent({
        query: "slowcore", mode: "fresh", pipelineVersion: "test", recommendationCount: 1,
        pipelineDiagnostics: { braveHitCount: 1, extractedCandidateCount: 1, verifiedCount: 1, reflectionTriggered: false, searchBudgetUsed: 1 },
      });
    } finally {
      await recording.close();
    }
    assert.deepEqual(await readdir(directory), [path.basename(config.databasePath)]);

    const retired = await openStorage(config);
    try {
      assert.equal(await retired.evalRepository.purgeEventsOlderThan("2999-01-01T00:00:00.000Z"), 1);
    } finally {
      await retired.close();
    }
  }, { SQLITE_USE_URI: "1" }));
}
