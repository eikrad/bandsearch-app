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
  rename = async (id, title) => ({ ...listed.find((chat) => chat.id === id)!, title: title.trim() }),
  current = null,
}: {
  list?: () => Promise<ChatSession[]>;
  deleteChat?: (id: string) => Promise<void>;
  rename?: (id: string, title: string) => Promise<ChatSession | null>;
  current?: string | null;
} = {}) {
  const deletions = createChatDeletions({ deleteChat, undoMs: 0 });
  const app: ChatsShellCollaborator = {
    listSessions: list,
    renameSession: rename,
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
  const shell = createChatsShell({ app: { listSessions: async () => listed, renameSession: async () => null, getState: () => ({ currentSessionId: null }), chatDeletions: deletions } });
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

/* Renaming a chat (#374), on its row of the Chats screen. */

test("a renamed chat shows the name the server kept, in the same place in the list", async () => {
  const sent: Array<[string, string]> = [];
  const { shell } = setup({
    rename: async (id, title) => { sent.push([id, title]); return { id, title: "Rainy Sunday", updatedAt: "2026-12-07T10:00:00Z" }; },
  });
  await shell.load();
  shell.startRename("a");
  assert.deepEqual(shell.getViewProps().renaming, { id: "a", saving: false });
  assert.equal(await shell.renameChat("a", "  Rainy\nSunday "), true);
  assert.deepEqual(sent, [["a", "Rainy Sunday"]], "sent as it will be kept");
  assert.deepEqual(shell.getViewProps().chats.map((c) => [c.id, c.title]), [["b", "Shoegaze"], ["a", "Rainy Sunday"]]);
  assert.equal(shell.getViewProps().chats[1]!.updatedAt, "2026-12-07T10:00:00Z", "a rename is not a change that moves the chat");
  assert.equal(shell.getViewProps().renaming, null);
  assert.equal(shell.getViewProps().statusMessage, null);
});

test("an empty name, or one over 60 characters, is not sent and keeps the form open", async () => {
  const sent: string[] = [];
  const { shell } = setup({ rename: async (_id, title) => { sent.push(title); return null; } });
  await shell.load();
  shell.startRename("a");
  assert.equal(await shell.renameChat("a", "  \n "), false);
  assert.equal(await shell.renameChat("a", "x".repeat(61)), false);
  assert.deepEqual(sent, []);
  assert.deepEqual(shell.getViewProps().renaming, { id: "a", saving: false });
});

test("60 characters outside the Basic Multilingual Plane are a valid name", async () => {
  const sent: string[] = [];
  const { shell } = setup({ rename: async (id, title) => { sent.push(title); return { id, title }; } });
  await shell.load();
  shell.startRename("a");
  assert.equal(await shell.renameChat("a", "🎸".repeat(60)), true);
  assert.deepEqual(sent, ["🎸".repeat(60)]);
});

test("keeping the same name closes the form without asking the server", async () => {
  const sent: string[] = [];
  const { shell } = setup({ rename: async (_id, title) => { sent.push(title); return null; } });
  await shell.load();
  shell.startRename("a");
  assert.equal(await shell.renameChat("a", " Slowcore "), true);
  assert.deepEqual(sent, []);
  assert.equal(shell.getViewProps().renaming, null);
});

test("while the name is saved the form says so and a second save is not sent", async () => {
  let finish!: (chat: ChatSession) => void;
  let calls = 0;
  const { shell } = setup({ rename: () => { calls++; return new Promise((resolve) => { finish = resolve; }); } });
  await shell.load();
  shell.startRename("a");
  const saving = shell.renameChat("a", "Doom");
  assert.deepEqual(shell.getViewProps().renaming, { id: "a", saving: true });
  assert.equal(await shell.renameChat("a", "Drone"), false);
  assert.equal(calls, 1);
  finish({ id: "a", title: "Doom" });
  assert.equal(await saving, true);
  assert.equal(shell.getViewProps().chats.find((c) => c.id === "a")?.title, "Doom");
});

test("a rename that fails, offline or refused, says so and keeps the form open to try again", async () => {
  let fail = true;
  const { shell } = setup({
    rename: async (id, title) => { if (fail) throw new TypeError("Failed to fetch"); return { id, title }; },
  });
  await shell.load();
  shell.startRename("a");
  assert.equal(await shell.renameChat("a", "Doom"), false);
  assert.deepEqual(shell.getViewProps().renaming, { id: "a", saving: false });
  const status = shell.getViewProps().statusMessage;
  assert.equal(status?.type, "error");
  assert.match(status?.message ?? "", /could not rename/i);
  assert.equal(shell.getViewProps().chats.find((c) => c.id === "a")?.title, "Slowcore", "the old name stays until the server kept the new one");
  fail = false;
  assert.equal(await shell.renameChat("a", "Doom"), true);
  assert.equal(shell.getViewProps().statusMessage, null);

  fail = true;
  shell.startRename("b");
  await shell.renameChat("b", "Drone");
  shell.cancelRename();
  assert.equal(shell.getViewProps().statusMessage, null, "cancelling also closes the error of the failed save");
});

test("renaming a chat deleted elsewhere says it is gone and refreshes the list", async () => {
  let chats = listed;
  const { shell } = setup({ list: async () => chats, rename: async () => null });
  await shell.load();
  chats = [listed[0]!];
  shell.startRename("a");
  assert.equal(await shell.renameChat("a", "Doom"), false);
  assert.match(shell.getViewProps().statusMessage?.message ?? "", /no longer exists/);
  assert.equal(shell.getViewProps().renaming, null);
  assert.deepEqual(shell.getViewProps().chats.map((c) => c.id), ["b"]);
});

test("one chat is renamed at a time; cancel, deleting it, or another account closes the form", async () => {
  const { shell } = setup();
  await shell.load();
  shell.startRename("a");
  shell.startRename("b");
  assert.deepEqual(shell.getViewProps().renaming, { id: "b", saving: false });
  shell.cancelRename();
  assert.equal(shell.getViewProps().renaming, null);

  shell.startRename("a");
  shell.deleteChat("a");
  assert.equal(shell.getViewProps().renaming, null);

  shell.startRename("b");
  shell.reset();
  assert.equal(shell.getViewProps().renaming, null);
});

test("a rename that answers after the user signed out changes nothing", async () => {
  let finish!: (chat: ChatSession) => void;
  const { shell } = setup({ rename: () => new Promise((resolve) => { finish = resolve; }) });
  await shell.load();
  shell.startRename("a");
  const saving = shell.renameChat("a", "Doom");
  shell.reset();
  finish({ id: "a", title: "Doom" });
  assert.equal(await saving, false);
  assert.deepEqual(shell.getViewProps().chats, []);
  assert.equal(shell.getViewProps().renaming, null);
});

test("loading the list again, as on coming back to the screen, closes a form left open", async () => {
  const { shell } = setup();
  await shell.load();
  shell.startRename("a");

  const loading = shell.load();

  assert.equal(shell.getViewProps().renaming, null, "closed before the first paint, not once the list arrives");
  await loading;
});

test("loading the list again keeps a name that is still being saved on its row", async () => {
  let finish: (chat: ChatSession) => void = () => {};
  const { shell } = setup({ rename: () => new Promise((resolve) => { finish = resolve; }) });
  await shell.load();
  shell.startRename("a");
  const saving = shell.renameChat("a", "Doom");

  await shell.load();

  assert.deepEqual(shell.getViewProps().renaming, { id: "a", saving: true });
  finish({ id: "a", title: "Doom" });
  await saving;
});

