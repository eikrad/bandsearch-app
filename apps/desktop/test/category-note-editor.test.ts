import test from "node:test";
import assert from "node:assert/strict";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CategoryNoteEditor, type EditorTheme } from "../src/ui/CategoryNoteEditor.js";

const THEME: EditorTheme = {
  pageBg: "#0d0f14",
  border: "#1e2a3a",
  textPrimary: "#f0f4f8",
  textSecondary: "#8896a8",
  textTertiary: "#5a6880",
  accent: "#7aa7d9",
  inputBg: "#0b0e18",
  inputBorder: "#1e2a3a",
};

function render(source: { categories: string[]; note: string; noteEdited: boolean }): string {
  return renderToStaticMarkup(
    React.createElement(CategoryNoteEditor, { source, theme: THEME, onSave: () => {}, onClose: () => {} }),
  );
}

test("the editor's labels carry their grid style, so the AI hint sits under \"Note\" (#379)", () => {
  const html = render({ categories: [], note: "Model's own words", noteEdited: false });

  const labels = html.match(/<label[^>]*>/g) ?? [];
  assert.equal(labels.length, 2, "Category and Note are the editor's two labelled fields");
  for (const label of labels) {
    assert.match(label, /style="[^"]*display:grid/, `label has no grid style: ${label}`);
  }
  assert.match(html, /AI-suggested/, "the fixture shows the AI hint");
});

test("the editor says in as many words that a category shapes recommendations and a group does not", () => {
  const html = render({ categories: ["blackgaze"], note: "", noteEdited: true });
  assert.match(html, /Category shapes what gets recommended next/);
  assert.match(html, /does not affect recommendations/);
  assert.match(html, /value="blackgaze"/);
});

test("a note the user wrote shows no AI hint", () => {
  const html = render({ categories: [], note: "My own words", noteEdited: true });
  assert.doesNotMatch(html, /AI-suggested/);
});
