import test from "node:test";
import assert from "node:assert/strict";
import type { ReactElement } from "react";

import { createDesktopReactMount, type DesktopReactMountOptions } from "../src/ui/mountDesktopReactApp.js";
import { createChatsShell } from "../src/createChatsShell.js";
import { createChatDeletions } from "../src/chatDeletions.js";
import type { Route } from "../src/createHashRouter.js";
import type { OpenChatResult } from "../src/domain.js";
import { fakeContainer, fakeReactRoot, routedViewOf } from "./helpers/fakeDom.js";

/**
 * The Chats screen in the routed app (#373): reached from the Chat header,
 * left by ← or by opening a chat; deleting the open chat leaves an empty chat.
 */

type MountShell = DesktopReactMountOptions["shell"];

function makeRouter(initial: Route = "home") {
  let route = initial;
  const listeners: Array<() => void> = [];
  return {
    getRoute: () => route,
    navigate(next: Route) { route = next; listeners.forEach((fn) => fn()); },
    onRouteChange(fn: () => void) { listeners.push(fn); },
  };
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

function setup({
  current = null,
  open = async () => "opened",
}: { current?: string | null; open?: (id: string) => Promise<OpenChatResult> } = {}) {
  const calls: string[] = [];
  const renders: ReactElement[] = [];
  const deletions = createChatDeletions({ deleteChat: async () => { throw new Error("refused"); }, undoMs: 0 });
  const chatsShell = createChatsShell({
    app: {
      listSessions: async () => [
        { id: "a", title: "Slowcore", updatedAt: "2026-12-07T10:00:00Z" },
        { id: "b", title: "Shoegaze", updatedAt: "2026-12-08T10:00:00Z" },
      ],
      renameSession: async (id: string, title: string) => { calls.push(`rename:${id}:${title}`); return { id, title }; },
      getState: () => ({ currentSessionId: current }),
      chatDeletions: deletions,
    },
  });
  const shell: MountShell = {
    getViewProps: () => ({ cards: [], actionStatus: null }),
    updateMode: async () => {},
    submitQuery: async () => {},
    newChat: () => { calls.push("newChat"); },
    openChat: async (id: string) => { calls.push(`open:${id}`); return open(id); },
  };
  const router = makeRouter();
  const mount = createDesktopReactMount({
    shell,
    router,
    chatsShell,
    createRootImpl: () => fakeReactRoot((element) => renders.push(routedViewOf(element))),
    resolveContainer: () => fakeContainer(),
  });
  const screen = () => renders.at(-1)!;
  const name = () => (screen().type as { name?: string }).name;
  const props = () => screen().props as { viewProps: Record<string, unknown>; handlers: Record<string, (...args: unknown[]) => unknown> };
  return { mount, router, calls, name, props };
}

test("the Chat header's Chats button opens the list on its own route, loaded on entry", async () => {
  const { mount, router, name, props } = setup();
  await mount.mount();
  await props().handlers.onNavigateChats!();
  assert.equal(router.getRoute(), "chats");
  assert.equal(name(), "ChatsView");
  await settle();
  assert.deepEqual((props().viewProps.chats as Array<{ id: string }>).map((c) => c.id), ["b", "a"]);
});

test("← goes back to the chat", async () => {
  const { mount, router, name, props } = setup();
  await mount.mount();
  await props().handlers.onNavigateChats!();
  await props().handlers.onBack!();
  assert.equal(router.getRoute(), "home");
  assert.equal(name(), "ChatAppView");
});

test("opening a chat shows it in the chat; one that cannot open keeps the user on the list", async () => {
  let result: OpenChatResult = "missing";
  const { mount, router, calls, props } = setup({ open: async () => result });
  await mount.mount();
  await props().handlers.onNavigateChats!();
  await settle();
  await props().handlers.onOpen!("a");
  assert.equal(router.getRoute(), "chats");
  assert.match(String((props().viewProps.statusMessage as { message: string }).message), /no longer exists/);
  result = "opened";
  await props().handlers.onOpen!("b");
  assert.equal(router.getRoute(), "home");
  assert.deepEqual(calls, ["open:a", "open:b"]);
});

test("deleting the chat that is open leaves an empty new chat; another chat does not touch it", async () => {
  const { mount, calls, props } = setup({ current: "b" });
  await mount.mount();
  await props().handlers.onNavigateChats!();
  await settle();
  await props().handlers.onDelete!("a");
  assert.deepEqual(calls, []);
  await props().handlers.onDelete!("b");
  assert.deepEqual(calls, ["newChat"]);
});

test("a deletion that fails while the user is back in the chat is reported there", async () => {
  const { mount, props, name } = setup();
  await mount.mount();
  await props().handlers.onNavigateChats!();
  await settle();
  await props().handlers.onDelete!("a");
  await props().handlers.onBack!();
  await settle();
  assert.equal(name(), "ChatAppView");
  assert.match(String((props().viewProps.actionStatus as { message: string }).message), /Slowcore/);
});

test("Rename opens the form on the chat's row, Save keeps the new name, Cancel closes it, all on the Chats screen (#374)", async () => {
  const { mount, router, calls, name, props } = setup({ current: "a" });
  await mount.mount();
  await props().handlers.onNavigateChats!();
  await settle();
  await props().handlers.onRename!("a");
  assert.deepEqual(props().viewProps.renaming, { id: "a", saving: false });
  await props().handlers.onRenameCancel!();
  assert.equal(props().viewProps.renaming, null);

  await props().handlers.onRename!("a");
  await props().handlers.onRenameSave!("a", "Rainy Sunday");
  await settle();
  assert.ok(calls.includes("rename:a:Rainy Sunday"));
  assert.equal(props().viewProps.renaming, null);
  assert.deepEqual((props().viewProps.chats as Array<{ id: string; title: string }>).map((c) => c.title), ["Shoegaze", "Rainy Sunday"]);
  assert.equal(router.getRoute(), "chats", "renaming, even the open chat, stays on the list");
  assert.equal(name(), "ChatsView");
  assert.equal(calls.includes("newChat"), false);
});
