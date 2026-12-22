import test from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PrivacyPolicyView } from "../src/ui/PrivacyPolicyView.js";
import { PRIVACY_POLICY } from "../src/ui/privacyPolicyText.js";
import { CONVERSATION_MEMORY_HOURS, SEARCH_JOB_KEEP_MINUTES } from "../../../shared/schemas/src/contracts.js";

function render() {
  return renderToStaticMarkup(React.createElement(PrivacyPolicyView, { handlers: { onBack: () => {} } }));
}

test("the privacy policy names every third party that receives user data", () => {
  const html = render();

  assert.match(html, /webview storage/i);
  assert.match(html, /sends (it|the token) to the API/i);
  // Brave's ToS §3b makes the query-text disclosure contractually mandatory on
  // top of the GDPR duty, so this test exists to keep it from being edited out.
  for (const processor of ["Render", "Brave", "MusicBrainz", "Last.fm", "Turso", "Scaleway"]) {
    assert.match(html, new RegExp(processor), `the policy must name ${processor}`);
  }
});

test("the privacy policy states how long data is kept and how to delete it", () => {
  const html = render();

  assert.match(html, /90 days/, "the stated retention period is visible");
  assert.match(html, /delete/i, "the policy explains how to exercise erasure");
});

test("the privacy policy states the minimum age", () => {
  const html = render();

  assert.match(html, /\b16\b/, "a minimum age is stated");
});

test("the privacy policy explains the profiling it performs", () => {
  const html = render();

  assert.match(html, /taste profile|profil/i, "the taste profile and its logic are disclosed");
});

test("a reader can get back out of the privacy policy", () => {
  const html = render();

  assert.match(html, /Back/i, "there is a way back to the app");
});

test("the privacy policy names Scaleway as the only AI provider", () => {
  const text = PRIVACY_POLICY.flatMap((s) => s.paragraphs).join("\n");
  assert.match(text, /^Scaleway[^\n]*search text and conversation context/m);
  assert.match(text, /^Scaleway[^\n]*cards saved earlier in the chat/m);
  // The Gemini rollback was removed (#303): no server can send data to Google any more.
  assert.doesNotMatch(text, /Gemini|Google/);
});

test("the privacy policy discloses stored recommendation feedback, who reads it and how long it is kept", () => {
  const html = render();

  // #307: feedback is stored with the batch it judges and read by the
  // operator; a user must be able to learn both before clicking the bar.
  assert.match(html, /feedback on recommendations/i, "stored feedback is disclosed");
  assert.match(html, /search text/i, "the stored context is named");
  assert.match(html, /operates the deployment reads it/i, "the operator as reader is named");
  assert.match(html, /Feedback on recommendations is deleted after 90 days/, "its retention is stated");
});

test("the privacy policy says how long a finished search waits on the server and what the device keeps", () => {
  const text = PRIVACY_POLICY.flatMap((s) => s.paragraphs).join("\n");
  // ADR 0006: a finished job can be replayed independently of the saved chat,
  // and the app keeps the question of a search it is waiting for.
  assert.match(text, /answer and its cards are saved with the chat/i);
  assert.match(text, new RegExp(`replay copy in memory for up to ${SEARCH_JOB_KEEP_MINUTES} minutes`));
  assert.match(text, /reads which bands you have seen from the saved cards/i);
  assert.match(text, new RegExp(`unseen bands stay in server memory for up to ${CONVERSATION_MEMORY_HOURS} hours`));
  assert.match(text, /keeps the question of each search whose answer you have not seen yet/);
});

test("the privacy policy says what deleting a single chat removes, and what it leaves until its own end (#373)", () => {
  const text = PRIVACY_POLICY.flatMap((s) => s.paragraphs).join("\n");
  assert.doesNotMatch(text, /conversations are kept for as long as your account exists/, "a chat can now go before the account");
  assert.match(text, /each conversation until you delete it or your account/);
  assert.match(text, /delete a single chat from the Chats list/);
  assert.match(text, /remembered bands are cleared/);
  assert.match(text, /permanently 8 seconds later, the time you have to undo it/);
  assert.match(text, /if the app is closed before then, the chat is kept/i);
  // The feedback row is not part of the chat: its query text outlives the chat.
  assert.match(text, /feedback you gave on its recommendations keeps its search text and the artists shown until it is deleted after 90 days or with your account/);
  assert.match(text, /with the chat it belongs to/);
  assert.match(text, /you delete its chat on this device or you sign out/);
  assert.match(text, /deleted on another device/);
  // turso-sync deletes locally first; the cloud copy follows when it can be reached.
  assert.match(text, /synced cloud copy/);
});

test("the privacy policy says each chat's name is kept, the automatic one or the user's own (#374)", () => {
  const text = PRIVACY_POLICY.flatMap((s) => s.paragraphs).join("\n");
  assert.match(text, /chat's name: taken from its first question, or the one you gave it/);
});

test("the policy explains account quality checks, linkable records, retention and voluntary feedback", () => {
  const text = PRIVACY_POLICY.flatMap(section => section.paragraphs).join("\n");
  assert.match(text, /Settings → Privacy & data → Allow automatic quality checks/);
  assert.match(text, /chat ID.*batch ID.*account/i);
  assert.doesNotMatch(text, /anonymous records|cannot be traced back/i);
  assert.match(text, /before you opt out.*90 days/i);
  assert.match(text, /feedback you choose to send is still stored/i);
});
