import test from "node:test";
import assert from "node:assert/strict";

import { createPendingSearchStore, keptAtLaunch, keptForChat } from "../src/pendingSearchStore.js";

/**
 * A search stays attached to the chat it was asked in (#373): the device keeps
 * one search per chat, and knows which of them is the user's newest, because
 * the server runs one search per user and a newer one replaces the others.
 */

function memoryStorage(initial: Record<string, string> = {}) {
  const values: Record<string, string> = { ...initial };
  return {
    values,
    storage: {
      getItem: (key: string) => values[key] ?? null,
      setItem: (key: string, value: string) => { values[key] = value; },
      removeItem: (key: string) => { delete values[key]; },
    },
  };
}

test("each chat keeps its own search; a newer search supersedes the others", () => {
  const { storage } = memoryStorage();
  const store = createPendingSearchStore(() => storage);
  store.add({ jobId: "job-1", chatId: "a", turnId: "t1", query: "slowcore", mode: "fresh" });
  store.add({ jobId: "job-2", chatId: "b", turnId: "t2", query: "shoegaze", mode: "fresh" });

  assert.equal(keptForChat(store, "a", null)?.jobId, "job-1");
  assert.equal(keptForChat(store, "a", null)?.superseded, true);
  assert.equal(keptForChat(store, "b", null)?.jobId, "job-2");
  assert.equal(keptForChat(store, "b", null)?.superseded, undefined);
  assert.equal(keptAtLaunch(store)?.chatId, "b");
});

test("a new search in the same chat replaces that chat's earlier one", () => {
  const { storage } = memoryStorage();
  const store = createPendingSearchStore(() => storage);
  store.add({ jobId: "job-1", chatId: "a", query: "slowcore", mode: "fresh" });
  store.add({ jobId: "job-2", chatId: "a", query: "more", mode: "fresh" });
  assert.deepEqual(store.all().map((s) => s.jobId), ["job-2"]);
});

test("a superseded search never decides which chat opens at launch, even once the newer one is collected", () => {
  const { storage } = memoryStorage();
  const store = createPendingSearchStore(() => storage);
  store.add({ jobId: "job-1", chatId: "a", query: "slowcore", mode: "fresh" });
  store.add({ jobId: "job-2", chatId: "b", query: "shoegaze", mode: "fresh" });
  store.remove("job-2");
  assert.equal(keptAtLaunch(store), null);
  assert.equal(keptForChat(store, "a", null)?.jobId, "job-1", "still re-attached when its chat is opened");
});

test("a chat's searches go when the chat is deleted, and all of them on clear", () => {
  const { storage, values } = memoryStorage();
  const store = createPendingSearchStore(() => storage);
  store.add({ jobId: "job-1", chatId: "a", query: "slowcore", mode: "fresh" });
  store.add({ jobId: "job-2", chatId: "b", query: "shoegaze", mode: "fresh" });
  store.removeChat("b");
  assert.deepEqual(store.all().map((s) => s.jobId), ["job-1"]);
  store.clear();
  assert.deepEqual(store.all(), []);
  assert.deepEqual(values, {});
});

test("the one search an older app version kept is read as the newest, belonging to no chat", () => {
  const { storage } = memoryStorage({ bandsearch_pending_search: JSON.stringify({ jobId: "job-7", query: "slowcore", mode: "fresh" }) });
  const store = createPendingSearchStore(() => storage);
  assert.deepEqual(keptAtLaunch(store), { jobId: "job-7", query: "slowcore", mode: "fresh" });
  assert.equal(keptForChat(store, "its-chat", "its-chat")?.jobId, "job-7", "picked up by the chat that app had open");
  assert.equal(keptForChat(store, "another-chat", "its-chat"), null, "never shown in another chat");
  assert.equal(keptForChat(store, null, "its-chat"), null, "New chat stays empty");
  assert.equal(keptForChat(store, null, null)?.jobId, "job-7", "with no chat remembered it is picked up as before");
});

test("a chat with no search of its own does not pick up another chat's", () => {
  const { storage } = memoryStorage();
  const store = createPendingSearchStore(() => storage);
  store.add({ jobId: "job-1", chatId: "a", query: "slowcore", mode: "fresh" });
  assert.equal(keptForChat(store, null, null), null, "New chat stays empty");
  assert.equal(keptForChat(store, "b", null), null);
});

test("entries that are not a search are dropped, and the list stays short", () => {
  const { storage } = memoryStorage({ bandsearch_pending_search: JSON.stringify([{ jobId: 42 }, { jobId: "ok", chatId: "a", query: "q", mode: "fresh" }]) });
  const store = createPendingSearchStore(() => storage);
  assert.deepEqual(store.all().map((s) => s.jobId), ["ok"]);
  for (let i = 0; i < 40; i++) store.add({ jobId: `job-${i}`, chatId: `chat-${i}`, query: "q", mode: "fresh" });
  assert.ok(store.all().length <= 20);
  assert.equal(store.all()[0]?.jobId, "job-39");
});

test("storage that refuses every access leaves an empty store that does not throw", () => {
  const store = createPendingSearchStore(() => { throw new Error("denied"); });
  assert.doesNotThrow(() => store.add({ jobId: "j", query: "q", mode: "fresh" }));
  assert.deepEqual(store.all(), []);
  assert.doesNotThrow(() => store.remove("j"));
  assert.doesNotThrow(() => store.clear());
});
