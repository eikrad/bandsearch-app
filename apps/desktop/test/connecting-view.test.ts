import test from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ConnectingView } from "../src/ui/ConnectingView.js";
import { findElement } from "./helpers/fakeDom.js";

const render = (viewProps: Parameters<typeof ConnectingView>[0]["viewProps"], onRetry = () => {}) =>
  renderToStaticMarkup(React.createElement(ConnectingView, { viewProps, handlers: { onRetry } }));

test("while waiting, the screen says the server is starting", () => {
  const html = render({ state: "waiting", attempt: 1 });

  // The whole point of #155: the user must learn the server is waking, not be
  // dropped into an app whose every request fails.
  assert.match(html, /starting/i);
  assert.match(html, /over a minute/i);
});

test("while waiting, no retry button is offered", () => {
  // Retrying by hand is meaningless while an automatic retry is already running.
  assert.equal(render({ state: "waiting", attempt: 3 }).includes("<button"), false);
});

test("a long wait changes the heading, per the locked spec", () => {
  // UI_GUIDELINES.md locks the Heading column: "Starting the server" while
  // waiting, "Still starting…" from the fourth attempt. The first version of
  // this test only checked for /still/i anywhere in the markup, which the body
  // paragraph satisfied — so it passed while the heading never changed.
  const early = render({ state: "waiting", attempt: 1 });
  const late = render({ state: "waiting", attempt: 6 });

  assert.match(early, /<h1[^>]*>Starting the server<\/h1>/);
  assert.match(late, /<h1[^>]*>Still starting/);
});

test("giving up offers a way to try again", () => {
  const html = render({ state: "failed" });

  assert.match(html, /could not|unreachable|reach/i);
  assert.match(html, /<button/);
});

test("the retry button is wired to the handler", () => {
  let retried = 0;
  // Called directly rather than through createElement: the component is pure, and
  // the assertion is about the handler it assigns, which markup cannot show.
  const tree = ConnectingView({
    viewProps: { state: "failed" },
    handlers: { onRetry: () => { retried += 1; } },
  });

  const button = findElement(tree, (el) => el.type === "button");
  assert.ok(button, "expected a retry button");
  (button.props as { onClick?: () => void }).onClick?.();
  assert.equal(retried, 1);
});


test("a configuration failure identifies the file and offers retry", () => {
  const html = render({ state: "config-error" });
  assert.match(html, /bandsearch\/config\.json/);
  assert.match(html, /Try again/);
});

test("a failed server check links to Settings", () => {
  const html = renderToStaticMarkup(React.createElement(ConnectingView, {
    viewProps: { state: "failed" }, handlers: { onNavigateSettings: () => {} },
  }));
  assert.match(html, /<button[^>]*>Settings<\/button>/);
});

test("a long wait already offers Settings, so a wrong address does not lock the user out", () => {
  const html = renderToStaticMarkup(React.createElement(ConnectingView, {
    viewProps: { state: "waiting", attempt: 4 }, handlers: { onNavigateSettings: () => {} },
  }));
  assert.match(html, /<button[^>]*>Settings<\/button>/);
});
