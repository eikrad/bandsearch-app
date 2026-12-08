import test from "node:test";
import assert from "node:assert/strict";

import { createChatDeletions, CHAT_DELETION_UNDO_MS, type ChatDeletionEvent } from "../src/chatDeletions.js";

/**
 * Deleting a chat (#373): it leaves the list at once and can be undone for 8
 * seconds; only then is it deleted on the server, wherever the user is by
 * then. A failed deletion brings the chat back. Nothing is written to the
 * device, so an app killed within the window leaves the chat as it was.
 */

function fakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; run: () => void }>();
  return {
    setTimeoutImpl: (run: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: now + ms, run });
      return id;
    },
    clearTimeoutImpl: (id: unknown) => { timers.delete(id as number); },
    async advance(ms: number) {
      now += ms;
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at > now) continue;
        timers.delete(id);
        timer.run();
      }
      for (let i = 0; i < 5; i++) await Promise.resolve();
    },
    pending: () => timers.size,
  };
}

function setup(deleteChat: (id: string) => Promise<void> = async () => {}) {
  const timers = fakeTimers();
  const deleted: string[] = [];
  const events: ChatDeletionEvent[] = [];
  const deletions = createChatDeletions({
    deleteChat: async (id) => { deleted.push(id); await deleteChat(id); },
    setTimeoutImpl: timers.setTimeoutImpl,
    clearTimeoutImpl: timers.clearTimeoutImpl,
  });
  deletions.subscribe((event) => events.push(event));
  return { deletions, timers, deleted, events };
}

const slowcore = { id: "a", title: "Slowcore" };
const shoegaze = { id: "b", title: "Shoegaze" };

test("the undo window is 8 seconds", () => {
  assert.equal(CHAT_DELETION_UNDO_MS, 8000);
});

test("a deleted chat is pending at once and deleted on the server only after the window", async () => {
  const { deletions, timers, deleted, events } = setup();
  deletions.schedule(slowcore);
  assert.equal(deletions.isPending("a"), true);
  assert.deepEqual(deletions.pending(), [slowcore]);
  await timers.advance(7999);
  assert.deepEqual(deleted, []);
  await timers.advance(1);
  assert.deepEqual(deleted, ["a"]);
  assert.equal(deletions.isPending("a"), false);
  assert.deepEqual(events.map((e) => e.type), ["changed", "changed", "deleted"]);
});

test("undo keeps the chat and nothing reaches the server", async () => {
  const { deletions, timers, deleted } = setup();
  deletions.schedule(slowcore);
  deletions.undo("a");
  assert.equal(deletions.isPending("a"), false);
  await timers.advance(10_000);
  assert.deepEqual(deleted, []);
  assert.equal(timers.pending(), 0);
});

test("several deletions in a row each keep their own window and undo", async () => {
  const { deletions, timers, deleted } = setup();
  deletions.schedule(slowcore);
  await timers.advance(3000);
  deletions.schedule(shoegaze);
  assert.deepEqual(deletions.pending().map((c) => c.id), ["b", "a"], "newest first");
  deletions.undo("b");
  await timers.advance(5000);
  assert.deepEqual(deleted, ["a"]);
  await timers.advance(10_000);
  assert.deepEqual(deleted, ["a"]);
});

test("deleting the same chat twice deletes it once", async () => {
  const { deletions, timers, deleted } = setup();
  deletions.schedule(slowcore);
  deletions.schedule(slowcore);
  await timers.advance(8000);
  assert.deepEqual(deleted, ["a"]);
});

test("a failed deletion brings the chat back and says which one", async () => {
  const { deletions, timers, events } = setup(async () => { throw new Error("offline"); });
  deletions.schedule(slowcore);
  await timers.advance(8000);
  assert.equal(deletions.isPending("a"), false);
  assert.deepEqual(events.at(-1), { type: "failed", chat: slowcore });
});

test("the chat stays hidden while its deletion is on the way to the server", async () => {
  let finish!: () => void;
  const { deletions, timers } = setup(() => new Promise<void>((resolve) => { finish = resolve; }));
  deletions.schedule(slowcore);
  await timers.advance(8000);
  assert.equal(deletions.isPending("a"), true);
  deletions.undo("a");
  assert.equal(deletions.isPending("a"), true, "too late to undo");
  finish();
  await timers.advance(0);
  assert.equal(deletions.isPending("a"), false);
});

test("clear forgets every pending deletion without deleting anything, as if the app had been closed", async () => {
  const { deletions, timers, deleted, events } = setup();
  deletions.schedule(slowcore);
  deletions.schedule(shoegaze);
  deletions.clear();
  assert.deepEqual(deletions.pending(), []);
  await timers.advance(10_000);
  assert.deepEqual(deleted, []);
  assert.equal(events.at(-1)?.type, "changed");
});

test("a deletion that a sign-out overtook reports nothing to the next account", async () => {
  let fail!: (error: Error) => void;
  const { deletions, timers, events } = setup(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  deletions.schedule(slowcore);
  await timers.advance(8000);
  deletions.clear();
  const before = events.length;
  fail(new Error("unauthorized"));
  await timers.advance(0);
  assert.equal(events.length, before);
});

test("once the server has been asked there is nothing left to undo, but the chat stays out of view", async () => {
  let answer = () => {};
  const { deletions, timers, events } = setup(() => new Promise<void>((resolve) => { answer = resolve; }));
  deletions.schedule(slowcore);
  assert.deepEqual(deletions.undoable(), [slowcore]);
  await timers.advance(CHAT_DELETION_UNDO_MS);
  assert.deepEqual(deletions.undoable(), []);
  assert.equal(deletions.isPending("a"), true);
  assert.deepEqual(events.map((e) => e.type), ["changed", "changed"], "the screen hears that Undo is gone");
  answer();
});
