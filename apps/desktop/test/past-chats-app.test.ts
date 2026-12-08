import test from "node:test";
import assert from "node:assert/strict";

import { bootstrapDesktopApp } from "../src/bootstrapDesktopApp.js";
import { bootstrapDesktopReactShell } from "../src/index.js";
import { createPendingSearchStore, keptForChat, type PendingSearch, type PendingSearchStore } from "../src/pendingSearchStore.js";
import { jsonResponse } from "./helpers/fakeResponse.js";
import { frame, jobNotFound, liveSseResponse, sseResponse } from "./helpers/fakeSearchJobApi.js";

/**
 * Past chats (#373), driven through the real app, model and shell against a
 * fake API: a search stays with the chat it was asked in while the user moves
 * between chats, a chat being deleted is out of reach, and nothing of one
 * account is left for the next.
 */

type StoredMessage = { id: string; role: string; content: string; recommendations?: Array<{ artist: string; musicbrainzArtistId?: string }>; eventId?: string };
type StoredChat = { title: string; updatedAt: string; messages: StoredMessage[]; feedbackEventId?: string };

const answer = (artist = "Fen") => ({
  type: "done",
  response: { recommendations: [{ artist, why: "Fits", sourceSignals: [] }], assistantReply: `Try ${artist}.`, meta: { turn: "search", eventId: `ev-${artist}` } },
});

function memoryStore(initial: PendingSearch[] = []): PendingSearchStore {
  let raw: string | null = initial.length ? JSON.stringify(initial) : null;
  return createPendingSearchStore(() => ({
    getItem: () => raw,
    setItem: (_key, value) => { raw = value; },
    removeItem: () => { raw = null; },
  }));
}

type Follow = (jobId: string, attempt: number, signal: AbortSignal | null | undefined) => Response | Promise<Response>;

function server({
  chats = {},
  follow,
  savedBands = [],
  pendingSearch = memoryStore(),
  deleteStatus = () => 204,
  beforeRead = async () => {},
}: {
  chats?: Record<string, StoredChat>;
  follow: Follow;
  savedBands?: unknown[];
  pendingSearch?: PendingSearchStore;
  deleteStatus?: (id: string) => number;
  beforeRead?: (id: string) => Promise<void>;
}) {
  const started: Array<Record<string, unknown>> = [];
  const stopped: string[] = [];
  const deleted: string[] = [];
  const reads: string[] = [];
  const attempts = new Map<string, number>();
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const address = new URL(String(url));
    const path = address.pathname;
    const method = init.method ?? "GET";
    if (path === "/preferences") return jsonResponse({ savedBands });
    if (path === "/sessions" && method === "GET") {
      const listed = Object.entries(chats)
        .filter(([, chat]) => chat.messages.length > 0)
        .sort((a, b) => b[1].updatedAt.localeCompare(a[1].updatedAt))
        .map(([id, chat]) => ({ id, title: chat.title, updatedAt: chat.updatedAt }));
      return jsonResponse({ sessions: listed });
    }
    const session = /^\/sessions\/([^/]+)$/.exec(path)?.[1];
    if (session && method === "GET") {
      reads.push(session);
      await beforeRead(session);
      const chat = chats[session];
      if (!chat) return jsonResponse({ error: { code: "not_found", message: "session not found" } }, { status: 404 });
      return jsonResponse({
        session: { id: session, title: chat.title },
        messages: chat.messages.map((m) => ({ ...m, createdAt: "" })),
        ...(chat.feedbackEventId && { feedbackEventId: chat.feedbackEventId }),
      });
    }
    if (session && method === "DELETE") {
      deleted.push(session);
      const status = deleteStatus(session);
      if (status === 204) delete chats[session];
      return status === 204 ? new Response(null, { status }) : jsonResponse({ error: { code: "x", message: "x" } }, { status });
    }
    if (path === "/recommendations/jobs" && method === "POST") {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      started.push(body);
      // The server writes the question into its chat as the job starts.
      const chatId = String(body.chatId);
      chats[chatId] ??= { title: String(body.query), updatedAt: `2026-12-08T10:0${started.length}:00Z`, messages: [] };
      chats[chatId].messages.push({ id: `${chatId}:${String(body.turnId)}:user`, role: "user", content: String(body.query) });
      return jsonResponse({ jobId: `job-${started.length}` }, { status: 202 });
    }
    const job = /^\/recommendations\/jobs\/([^/]+)$/.exec(path)?.[1];
    if (job && method === "DELETE") {
      stopped.push(job);
      return new Response(null, { status: 204 });
    }
    if (job) {
      const attempt = attempts.get(job) ?? 0;
      attempts.set(job, attempt + 1);
      return follow(job, attempt, init.signal);
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;

  const app = bootstrapDesktopApp({ apiBaseUrl: "http://api.test", fetchImpl, pendingSearch, sleep: async () => {}, chatDeletionUndoMs: 0 });
  const shell = bootstrapDesktopReactShell({ app });
  return { app, shell, started, stopped, deleted, reads, pendingSearch, chats };
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const chatOf = (shell: ReturnType<typeof bootstrapDesktopReactShell>) =>
  (shell.getViewProps().messages ?? []).map((m) => `${m.role}: ${m.content}`);

const slowcoreChat = (): StoredChat => ({
  title: "Slowcore", updatedAt: "2026-12-07T10:00:00Z",
  messages: [
    { id: "q", role: "user", content: "slowcore" },
    { id: "a", role: "assistant", content: "Try Low.", recommendations: [{ artist: "Low", musicbrainzArtistId: "mb-low" }], eventId: "ev-low" },
  ],
});

test("New chat leaves a running search with its chat; opening that chat again shows its progress, then its answer", async () => {
  let live!: ReturnType<typeof liveSseResponse>;
  const { shell, started, stopped } = server({ follow: (_job, _n, signal) => (live = liveSseResponse(signal)).response });
  const first = shell.submitQuery("slowcore");
  await settle();
  const chatId = String(started[0]!.chatId);

  shell.newChat();
  await first;
  assert.deepEqual(stopped, [], "the job is not cancelled");
  assert.deepEqual(chatOf(shell), []);

  assert.equal(await shell.openChat(chatId), "opened");
  assert.deepEqual(chatOf(shell), ["user: slowcore"]);
  const resumed = shell.resumeSearch();
  await settle();
  live.send({ type: "progress", progress: { stage: "checking", found: 4 } }, 1);
  await settle();
  assert.equal(shell.getViewProps().isLoading, true);
  assert.equal(shell.getViewProps().progressLabel, "Found 4 bands, checking them…");
  live.send(answer("Duster"), 2);
  await resumed;
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Duster."]);
  assert.equal(started.length, 1, "nothing is asked again");
});

test("a search that finished while its chat was closed shows its stored answer, without following the job", async () => {
  const pendingSearch = memoryStore([{ jobId: "job-9", chatId: "a", turnId: "t", query: "slowcore", mode: "fresh" }]);
  const follows: string[] = [];
  const { shell } = server({
    pendingSearch,
    chats: { a: { title: "Slowcore", updatedAt: "2026-12-07T10:00:00Z", messages: [
      { id: "a:t:user", role: "user", content: "slowcore" },
      { id: "a:t:assistant", role: "assistant", content: "Try Low.", recommendations: [{ artist: "Low" }] },
    ] } },
    follow: (job) => { follows.push(job); return jobNotFound(); },
  });
  await shell.openChat("a");
  await shell.resumeSearch();
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Low."]);
  assert.deepEqual(follows, []);
  assert.deepEqual(pendingSearch.all(), []);
});

test("a late event from one chat's search never paints into another chat", async () => {
  let live!: ReturnType<typeof liveSseResponse>;
  let release!: () => void;
  const { shell } = server({
    chats: { b: slowcoreChat() },
    beforeRead: () => new Promise<void>((resolve) => { release = resolve; }),
    follow: (_job, _n, signal) => (live = liveSseResponse(signal)).response,
  });
  const first = shell.submitQuery("shoegaze");
  await settle();
  const opening = shell.openChat("b");
  await settle();
  // Frames already on their way when the other chat comes on screen.
  live.send({ type: "progress", progress: { stage: "thinking" } }, 1);
  live.send({ type: "reply", text: "Late words" }, 2);
  live.send(answer("Slowdive"), 3);
  release();
  await opening;
  await first;
  await settle();
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Low."]);
  assert.equal(shell.getViewProps().isLoading, false);
  assert.equal(shell.getViewProps().actionStatus, null);
});

for (const replaced of ["cancelled", "forgotten"] as const) {
  test(`asking in another chat replaces the first chat's search; opening it then says it was stopped, with Retry (${replaced})`, async () => {
    const { shell, started } = server({
      follow: (job, _n, signal) => {
        if (job === "job-1" && started.length === 1) return liveSseResponse(signal).response;
        if (job === "job-1") return replaced === "cancelled" ? sseResponse([frame({ type: "cancelled" }, 1)]) : jobNotFound();
        return sseResponse([frame(answer("Low"), 1)]);
      },
    });
    const first = shell.submitQuery("slowcore");
    await settle();
    const chatA = String(started[0]!.chatId);
    shell.newChat();
    await first;
    await shell.submitQuery("more like Low");

    await shell.openChat(chatA);
    await assert.rejects(shell.resumeSearch());
    assert.match(shell.getViewProps().actionStatus?.message ?? "", /stopped/i);
    assert.equal(shell.getViewProps().searchFailed, true, "Retry stays in view");
    assert.deepEqual(chatOf(shell), ["user: slowcore"]);

    await shell.retryLastSearch();
    assert.equal(started[2]?.chatId, chatA, "Retry asks again in the same chat");
    assert.equal(started[2]?.query, "slowcore");
    assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Low."]);
  });
}

test("Stop forgets only that chat's search and shows no error", async () => {
  const pendingSearch = memoryStore([{ jobId: "job-old", chatId: "other", query: "q", mode: "fresh" }]);
  const { shell, stopped } = server({ pendingSearch, follow: (_job, _n, signal) => liveSseResponse(signal).response });
  const searching = shell.submitQuery("slowcore");
  await settle();
  shell.cancelSearch();
  await searching;
  assert.deepEqual(stopped, ["job-1"]);
  assert.equal(shell.getViewProps().actionStatus, null);
  assert.deepEqual(pendingSearch.all().map((s) => s.jobId), ["job-old"]);
});

test("at launch the newest search opens its chat, but one a newer search replaced never does", async () => {
  const chats = () => ({ a: slowcoreChat(), b: { ...slowcoreChat(), updatedAt: "2026-12-08T10:00:00Z" } });
  const newest = server({ chats: chats(), pendingSearch: memoryStore([{ jobId: "j", chatId: "a", query: "slowcore", mode: "fresh" }]), follow: () => jobNotFound() });
  await newest.app.restoreLastChat();
  assert.equal(newest.app.getState().currentSessionId, "a");

  const replaced = server({ chats: chats(), pendingSearch: memoryStore([{ jobId: "j", chatId: "a", query: "slowcore", mode: "fresh", superseded: true }]), follow: () => jobNotFound() });
  await replaced.app.restoreLastChat();
  assert.equal(replaced.app.getState().currentSessionId, "b", "the server's latest chat opens instead");
});

test("opening a chat shows its cards with the current saved state; feedback only on a batch whose record exists", async () => {
  const { shell } = server({
    chats: {
      judged: { ...slowcoreChat(), feedbackEventId: "ev-low" },
      expired: slowcoreChat(),
    },
    savedBands: [{ id: "s1", name: "Low", musicbrainzArtistId: "mb-low", rating: 4 }],
    follow: () => sseResponse([frame(answer("Fen"), 1)]),
  });
  await shell.submitQuery("blackgaze");
  assert.equal(shell.getViewProps().showFeedbackBar, true);

  await shell.openChat("judged");
  const card = shell.getViewProps().cards[0];
  assert.equal(card?.title, "Low");
  assert.equal(card?.saved, true);
  assert.equal(card?.rating, 4);
  assert.equal(shell.getViewProps().showFeedbackBar, true);

  await shell.openChat("expired");
  assert.equal(shell.getViewProps().showFeedbackBar, false, "the earlier chat's batch is not judged here");
  assert.equal(shell.getViewProps().showRestoreBar, undefined);
});

test("opening a chat that no longer exists leaves the chat on screen as it was", async () => {
  const { app, shell } = server({ chats: { a: slowcoreChat() }, follow: () => jobNotFound() });
  await shell.openChat("a");
  assert.equal(await shell.openChat("gone"), "missing");
  assert.equal(app.getState().currentSessionId, "a");
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Low."]);
});

test("opening the chat already on screen does not load it again", async () => {
  const { shell, reads } = server({ chats: { a: slowcoreChat() }, follow: () => jobNotFound() });
  await shell.openChat("a");
  assert.equal(await shell.openChat("a"), "opened");
  assert.deepEqual(reads, ["a"]);
});

test("a chat being deleted is not reopened at launch, by its search or as the latest chat", async () => {
  const chats = { a: { ...slowcoreChat(), updatedAt: "2026-12-08T10:00:00Z" }, b: slowcoreChat() };
  const { app } = server({ chats, pendingSearch: memoryStore([{ jobId: "j", chatId: "a", query: "slowcore", mode: "fresh" }]), follow: () => jobNotFound() });
  app.chatDeletions.schedule({ id: "a", title: "Slowcore" });
  await app.restoreLastChat();
  assert.equal(app.getState().currentSessionId, "b");
});

test("once the server deleted a chat, its kept search is forgotten; a chat already gone counts as deleted", async () => {
  const pendingSearch = memoryStore([
    { jobId: "j1", chatId: "a", query: "q", mode: "fresh" },
    { jobId: "j2", chatId: "gone", query: "q", mode: "fresh", superseded: true },
  ]);
  const { app, deleted } = server({ chats: { a: slowcoreChat() }, pendingSearch, deleteStatus: (id) => id === "gone" ? 404 : 204, follow: () => jobNotFound() });
  const failures: string[] = [];
  app.chatDeletions.subscribe((event) => { if (event.type === "failed") failures.push(event.chat.id); });
  app.chatDeletions.schedule({ id: "a", title: "Slowcore" });
  app.chatDeletions.schedule({ id: "gone", title: "Old" });
  await settle(20);
  assert.deepEqual(deleted.sort(), ["a", "gone"]);
  assert.deepEqual(failures, []);
  assert.deepEqual(pendingSearch.all(), []);
});

test("a deletion the server refuses keeps the chat's search", async () => {
  const pendingSearch = memoryStore([{ jobId: "j1", chatId: "a", query: "q", mode: "fresh" }]);
  const { app } = server({ chats: { a: slowcoreChat() }, pendingSearch, deleteStatus: () => 500, follow: () => jobNotFound() });
  app.chatDeletions.schedule({ id: "a", title: "Slowcore" });
  await settle(20);
  assert.equal(keptForChat(pendingSearch, "a", null)?.jobId, "j1");
  assert.equal(app.chatDeletions.isPending("a"), false);
});

test("signing out forgets every kept search and pending deletion, so nothing reaches the next account", async () => {
  const pendingSearch = memoryStore([{ jobId: "j1", chatId: "a", query: "private", mode: "fresh" }]);
  const { app, deleted } = bootstrapWithSlowDeletion(pendingSearch);
  app.chatDeletions.schedule({ id: "a", title: "Private" });
  app.clearAccountState();
  assert.deepEqual(pendingSearch.all(), []);
  assert.deepEqual(app.chatDeletions.pending(), []);
  await settle(30);
  assert.deepEqual(deleted, [], "the chat survives, as if the app had been closed");
});

function bootstrapWithSlowDeletion(pendingSearch: PendingSearchStore) {
  const deleted: string[] = [];
  const app = bootstrapDesktopApp({
    apiBaseUrl: "http://api.test",
    pendingSearch,
    chatDeletionUndoMs: 10,
    fetchImpl: (async (url: string, init: RequestInit = {}) => {
      if (init.method === "DELETE") deleted.push(String(url));
      return jsonResponse({});
    }) as unknown as typeof fetch,
  });
  return { app, deleted };
}
