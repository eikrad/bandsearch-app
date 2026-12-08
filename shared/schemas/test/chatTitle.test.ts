import assert from "node:assert/strict";
import test from "node:test";
import { CHAT_TITLE_MAX_LENGTH, chatTitleLength, parseChatTitle } from "../src/chatTitle.js";

/**
 * A chat's name (#374) is the user's own text: at most 60 characters, the
 * same as an automatic one, on one line, never empty.
 */

test("a name is at most 60 characters, the same limit as an automatic one", () => {
  assert.equal(CHAT_TITLE_MAX_LENGTH, 60);
  assert.deepEqual(parseChatTitle("x".repeat(60)), { ok: true, title: "x".repeat(60) });
  assert.deepEqual(parseChatTitle("x".repeat(61)), { ok: false, reason: "too_long" });
});

test("a character outside the Basic Multilingual Plane counts once", () => {
  const guitars = "🎸".repeat(60);
  assert.equal(guitars.length, 120, "two UTF-16 units each");
  assert.equal(chatTitleLength(guitars), 60);
  assert.deepEqual(parseChatTitle(guitars), { ok: true, title: guitars });
  assert.deepEqual(parseChatTitle(`${guitars}🎸`), { ok: false, reason: "too_long" });
});

test("spaces around the name are trimmed and inner runs of white space, line breaks included, become one space", () => {
  assert.deepEqual(parseChatTitle("  Sparse\n\nslowcore\t picks  "), { ok: true, title: "Sparse slowcore picks" });
  assert.deepEqual(parseChatTitle("Line break"), { ok: true, title: "Line break" });
  // The limit applies to the name as it is kept, not to the spaces around it.
  assert.deepEqual(parseChatTitle(`  ${"x".repeat(60)}  `), { ok: true, title: "x".repeat(60) });
});

test("control characters and text-direction overrides are dropped", () => {
  assert.deepEqual(parseChatTitle("Slow\u0000core\u0007"), { ok: true, title: "Slowcore" });
  assert.deepEqual(parseChatTitle("‮eroc wols"), { ok: true, title: "eroc wols" });
  assert.deepEqual(parseChatTitle("a⁦b⁩c"), { ok: true, title: "abc" });
});

test("emoji sequences joined by zero-width joiners stay whole", () => {
  const family = "👩‍👩‍👧";
  assert.deepEqual(parseChatTitle(`Songs for the ${family}`), { ok: true, title: `Songs for the ${family}` });
});

test("an empty name, or one of only spaces and control characters, is refused", () => {
  for (const blank of ["", "   ", "\n\t", "\u0000\u0001", "‮"]) {
    assert.deepEqual(parseChatTitle(blank), { ok: false, reason: "empty" }, JSON.stringify(blank));
  }
});

test("anything but text is refused", () => {
  for (const value of [undefined, null, 42, ["Slowcore"], { title: "Slowcore" }]) {
    assert.deepEqual(parseChatTitle(value), { ok: false, reason: "not_text" });
  }
});
