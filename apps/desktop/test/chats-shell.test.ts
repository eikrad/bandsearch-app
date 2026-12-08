import test from "node:test";
import assert from "node:assert/strict";

import { createChatsShell, type ChatsShellCollaborator } from "../src/createChatsShell.js";
import { createChatDeletions } from "../src/chatDeletions.js";
import type { ChatSession } from "../src/domain.js";

/**
 * The Chats screen (#373): every past chat with its name and date, newest
 * first; loading, empty and failure states; deletion with undo; and nothing
 * on it fails without a word.
 */

const listed: ChatSession[] = [
  { id: "b", title: "Shoegaze", updatedAt: "2026-12-08T10:00:00Z" },
  { id: "a", title: "Slowcore", updatedAt: "2026-12-07T10:00:00Z" },
];

function setup({
  list = async () => listed,
  deleteChat = async () => {},
  current = null,
}: {
  list?: () => Promise<ChatSession[]>;
  deleteChat?: (id: string) => Promise<void>;
  current?: string | null;
} = {}) {
  const deletions = createChatDeletions({ deleteChat, undoMs: 0 });
  const app: ChatsShellCollaborator = {
    listSessions: list,
    getState: () => ({ currentSessionId: current }),
    chatDeletions: deletions,
  };
  const shell = createChatsShell({ app });
  let changes = 0;
  shell.subscribe(() => { changes++; });
  return { shell, deletions, changes: () => changes };
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

test("the list loads newest first, with a loading state before it", async () => {
  let finish!: (chats: ChatSession[]) => void;
  const { shell, changes } = setup({ list: () => new Promise((resolve) => { finish = resolve; }) });
  const loading = shell.load();
  assert.equal(shell.getViewProps().state, "loading");
  finish([listed[1]!, listed[0]!]);
  await loading;
  assert.equal(shell.getViewProps().state, "ready");
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.title), ["Shoegaze", "Slowcore"]);
  assert.ok(changes() > 0, "the screen hears that the list arrived");
});

test("no chats is its own state", async () => {
  const { shell } = setup({ list: async () => [] });
  await shell.load();
  assert.equal(shell.getViewProps().state, "ready");
  assert.deepEqual(shell.getViewProps().chats, []);
});

test("a list that cannot be loaded says so and can be tried again", async () => {
  let fail = true;
  const { shell } = setup({ list: async () => { if (fail) throw new TypeError("offline"); return listed; } });
  await shell.load();
  assert.equal(shell.getViewProps().state, "failed");
  fail = false;
  await shell.load();
  assert.equal(shell.getViewProps().state, "ready");
  assert.equal(shell.getViewProps().chats.length, 2);
});

test("a deleted chat leaves the list at once, comes back on undo, and is gone once deleted", async () => {
  const { shell, deletions } = setup();
  await shell.load();
  assert.equal(shell.deleteChat("a"), false);
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b"]);
  assert.deepEqual(shell.getViewProps().pendingDeletions, [{ id: "a", title: "Slowcore" }]);
  shell.undoDelete("a");
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b", "a"]);
  assert.deepEqual(shell.getViewProps().pendingDeletions, []);

  shell.deleteChat("a");
  await settle();
  assert.equal(deletions.isPending("a"), false);
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b"]);
  assert.equal(shell.getViewProps().statusMessage, null);
});

test("a list loaded while a deletion waits leaves that chat out", async () => {
  const deletions = createChatDeletions({ deleteChat: async () => {}, undoMs: 60_000 });
  const shell = createChatsShell({ app: { listSessions: async () => listed, getState: () => ({ currentSessionId: null }), chatDeletions: deletions } });
  await shell.load();
  shell.deleteChat("a");
  await shell.load();
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b"]);
  deletions.clear();
});

test("a failed deletion brings the chat back with an error naming it", async () => {
  const { shell } = setup({ deleteChat: async () => { throw new Error("500"); } });
  await shell.load();
  shell.deleteChat("a");
  await settle();
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b", "a"]);
  const status = shell.getViewProps().statusMessage;
  assert.equal(status?.type, "error");
  assert.match(status?.message ?? "", /Slowcore/);
  assert.deepEqual(shell.getDeletionStatus(), status, "also shown on the chat screen, where the user may be by now");
});

test("deleting the chat on screen is reported, so the chat screen can start an empty chat", async () => {
  const { shell } = setup({ current: "b" });
  await shell.load();
  assert.equal(shell.deleteChat("b"), true);
});

test("opening a chat that is gone says so and refreshes the list; a failure to open says so too", async () => {
  let chats = listed;
  const { shell } = setup({ list: async () => chats });
  await shell.load();
  chats = [listed[0]!];
  assert.equal(await shell.openChat("a", async () => "missing"), false);
  assert.match(shell.getViewProps().statusMessage?.message ?? "", /no longer exists/);
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b"]);

  assert.equal(await shell.openChat("b", async () => { throw new TypeError("offline"); }), false);
  assert.match(shell.getViewProps().statusMessage?.message ?? "", /could not open/i);

  assert.equal(await shell.openChat("b", async () => "overtaken"), false);
  assert.equal(await shell.openChat("b", async () => "opened"), true);
  assert.equal(shell.getViewProps().statusMessage, null, "the error does not wait for the user's return");
  assert.equal(shell.getDeletionStatus(), null, "an error about opening stays on this screen");
});

test("while a chat opens, the screen shows which one", async () => {
  let finish!: (result: "opened") => void;
  const { shell } = setup();
  await shell.load();
  const opening = shell.openChat("a", () => new Promise((resolve) => { finish = resolve; }));
  assert.equal(shell.getViewProps().openingId, "a");
  finish("opened");
  await opening;
  assert.equal(shell.getViewProps().openingId, null);
});

test("reset forgets the list and the status line of the account that signed out", async () => {
  const { shell } = setup({ deleteChat: async () => { throw new Error("500"); } });
  await shell.load();
  shell.deleteChat("a");
  await settle();
  shell.reset();
  assert.deepEqual(shell.getViewProps().chats, []);
  assert.equal(shell.getViewProps().state, "loading");
  assert.equal(shell.getViewProps().statusMessage, null);
});
