import test from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import i18next from "i18next";

import { ChatsView } from "../src/ui/ChatsView.js";
import { formatDateTime } from "../src/i18n/i18n.js";
import type { ChatsViewProps } from "../src/ui/viewTypes.js";
import { untranslatedText } from "./helpers/untranslated.js";

/** The Chats screen (#373) renders each of its states from the catalog, and a chat's name only as text. */

const base: ChatsViewProps = { state: "ready", chats: [], pendingDeletions: [], openingId: null, renaming: null, statusMessage: null };
const chats = [
  { id: "b", title: "Shoegaze", updatedAt: "2026-12-08T10:00:00Z" },
  { id: "a", title: "Slowcore", updatedAt: "2026-12-07T10:00:00Z" },
];
const render = (viewProps: Partial<ChatsViewProps>) =>
  renderToStaticMarkup(React.createElement(ChatsView, { viewProps: { ...base, ...viewProps }, handlers: {} }));

test("every state has no text of its own outside the catalog", async () => {
  const states: Array<Partial<ChatsViewProps>> = [
    { state: "loading" },
    { state: "failed" },
    { state: "ready" },
    { chats, pendingDeletions: [{ id: "c", title: "Doom" }], openingId: "a" },
    { chats, renaming: { id: "a", saving: false } },
    { chats, renaming: { id: "a", saving: true } },
  ];
  for (const viewProps of states) {
    const element = React.createElement(ChatsView, { viewProps: { ...base, ...viewProps }, handlers: {} });
    const dates = chats.map((chat) => formatDateTime(chat.updatedAt));
    assert.deepEqual(await untranslatedText(element, ["Shoegaze", "Slowcore", "Doom", ...dates]), []);
  }
});

test("loading, empty and failure each say what is going on", () => {
  assert.match(render({ state: "loading" }), /Loading your chats/);
  assert.match(render({ state: "ready" }), /No chats yet/);
  const failed = render({ state: "failed" });
  assert.match(failed, /role="alert"[^>]*>Your chats could not be loaded/);
  assert.match(failed, />Try again</);
});

test("each chat shows its name and date, newest first, with its own delete", () => {
  const html = render({ chats });
  assert.ok(html.indexOf("Shoegaze") < html.indexOf("Slowcore"));
  assert.match(html, /<time class="chats-date" dateTime="2026-12-08T10:00:00Z">/);
  assert.match(html, /aria-label="Delete the chat “Slowcore”"/);
  assert.match(html, /aria-label="Back to the chat"/);
});

test("a chat's name is the user's text, never markup", () => {
  const html = render({ chats: [{ id: "x", title: "<img src=x onerror=alert(1)>", updatedAt: "" }] });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test("a deleted chat offers its undo, one per chat", () => {
  const html = render({ chats, pendingDeletions: [{ id: "c", title: "Doom" }, { id: "d", title: "Drone" }] });
  assert.match(html, /Deleted “Doom”\./);
  assert.match(html, /aria-label="Undo deleting “Drone”"/);
});

test("the date follows the UI language", async () => {
  const english = formatDateTime("2026-12-08T10:00:00Z");
  await i18next.changeLanguage("de");
  try {
    const german = formatDateTime("2026-12-08T10:00:00Z");
    assert.equal(german, new Intl.DateTimeFormat("de", { dateStyle: "medium", timeStyle: "short" }).format(new Date("2026-12-08T10:00:00Z")));
    assert.notEqual(german, english);
  } finally {
    await i18next.changeLanguage("en");
  }
  assert.equal(formatDateTime("not a date"), "");
});

/* Renaming (#374): a Rename button on each row opens a form in its place. */

test("each chat has its own Rename button, named after the chat", () => {
  const html = render({ chats });
  assert.match(html, /aria-label="Rename the chat “Slowcore”"[^>]*>Rename</);
  assert.match(html, /aria-label="Rename the chat “Shoegaze”"/);
});

test("the rename form takes the row's place, filled with the current name, with Save and Cancel", () => {
  const html = render({ chats, renaming: { id: "a", saving: false } });
  assert.match(html, /<form[^>]*class="chats-rename-form"/);
  assert.match(html, /<input[^>]*aria-label="Name of the chat"[^>]*value="Slowcore"/);
  assert.match(html, /<button type="submit"[^>]*>Save</);
  assert.match(html, />Cancel</);
  assert.doesNotMatch(html, /Delete the chat “Slowcore”/, "no delete while the chat is being renamed");
  assert.doesNotMatch(html, /Rename the chat “Slowcore”/);
  assert.match(html, /Delete the chat “Shoegaze”/, "the other rows stay as they are");
  assert.doesNotMatch(html, /maxLength|maxlength/, "the limit counts characters, not the UTF-16 units maxlength counts");
});

test("while the name is saved, the form says so and cannot be changed", () => {
  const html = render({ chats, renaming: { id: "a", saving: true } });
  assert.match(html, /<button type="submit"[^>]*disabled=""[^>]*>Saving…</);
  assert.match(html, /<input[^>]*readOnly=""/);
  assert.match(html, /<button type="button"[^>]*disabled=""[^>]*>Cancel</);
});

test("a name over 60 characters says so and cannot be saved", () => {
  const long = "🎸".repeat(61);
  const html = render({ chats: [{ id: "x", title: long, updatedAt: "" }], renaming: { id: "x", saving: false } });
  assert.match(html, /A name can have at most 60 characters\. This one has 61\./);
  assert.match(html, /aria-invalid="true"/);
  assert.match(html, /<button type="submit"[^>]*disabled=""/);
});

test("a name of 60 characters outside the Basic Multilingual Plane can be saved", () => {
  const html = render({ chats: [{ id: "x", title: "🎸".repeat(60), updatedAt: "" }], renaming: { id: "x", saving: false } });
  assert.doesNotMatch(html, /at most 60 characters/);
  assert.doesNotMatch(html, /<button type="submit"[^>]*disabled=""/);
});
