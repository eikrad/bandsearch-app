import * as React from "react";
import {
  categoryNoteUpdates,
  editCategories,
  editNote,
  startCategoryNoteDraft,
} from "../cardActionLogic.js";
import type { CategoryNoteUpdates } from "../savedBandActions.js";
import { t } from "../i18n/i18n.js";

/** The colours the editor uses; both the chat card's and the Saved Artists palettes supply them. */
export type EditorTheme = {
  pageBg: string;
  border: string;
  textPrimary: string;
  textSecondary: string;
  textTertiary: string;
  accent: string;
  inputBg: string;
  inputBorder: string;
};

/**
 * The Category/Note editor (UI_GUIDELINES.md, "Category/Note editor"), opened
 * from a recommendation card's `···` and from a Saved Artists row. UI_GUIDELINES:
 * "Category shapes what gets recommended... the distinction from an artist
 * group — which does not affect recommendations — is otherwise invisible," and
 * a note stays labelled as the model's own words until the user edits it
 * (ADR 0002).
 */
export function CategoryNoteEditor({
  source,
  theme,
  onSave,
  onClose,
}: {
  /** The band's current categories and note, and whether the note is the user's own. */
  source: { categories: string[]; note: string; noteEdited: boolean };
  theme: EditorTheme;
  onSave: (updates: CategoryNoteUpdates) => void;
  onClose: () => void;
}) {
  // What gets sent is decided by the draft (cardActionLogic.ts), not here.
  const [draft, setDraft] = React.useState(() => startCategoryNoteDraft(source));

  const fieldLabelStyle: React.CSSProperties = {
    display: "grid",
    gap: "4px",
    fontSize: "12px",
    color: theme.textTertiary,
  };
  const fieldStyle = {
    backgroundColor: theme.inputBg,
    color: theme.textPrimary,
    border: `1px solid ${theme.inputBorder}`,
    borderRadius: "6px",
    padding: "6px 10px",
    fontSize: "13px",
    fontFamily: "inherit",
  };

  return React.createElement(
    "div",
    {
      className: "category-note-sheet",
      style: {
        marginTop: "8px",
        padding: "10px",
        border: `1px solid ${theme.border}`,
        borderRadius: "8px",
        backgroundColor: theme.pageBg,
        display: "grid",
        gap: "8px",
      },
    },
    React.createElement(
      "p",
      { style: { fontSize: "12px", color: theme.textSecondary, margin: 0, lineHeight: 1.4 } },
      t("categoryNote.explain"),
    ),
    React.createElement(
      "label",
      { style: fieldLabelStyle },
      t("categoryNote.categoryLabel"),
      React.createElement("input", {
        type: "text",
        value: draft.categoriesText,
        onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
          const text = event.target.value;
          setDraft((current) => editCategories(current, text));
        },
        style: fieldStyle,
      }),
    ),
    React.createElement(
      "label",
      { style: fieldLabelStyle },
      t("categoryNote.noteLabel"),
      draft.noteIsAiSuggested
        ? React.createElement(
            "span",
            { style: { fontSize: "11px", fontStyle: "italic" } },
            t("categoryNote.aiSuggested"),
          )
        : null,
      React.createElement("textarea", {
        value: draft.note,
        onChange: (event: React.ChangeEvent<HTMLTextAreaElement>) => {
          const text = event.target.value;
          setDraft((current) => editNote(current, text));
        },
        rows: 3,
        style: { ...fieldStyle, resize: "vertical" as const },
      }),
    ),
    React.createElement(
      "div",
      { style: { display: "flex", gap: "8px", justifyContent: "flex-end" } },
      React.createElement(
        "button",
        {
          type: "button",
          onClick: onClose,
          style: {
            background: "transparent",
            border: `1px solid ${theme.border}`,
            borderRadius: "6px",
            color: theme.textSecondary,
            fontSize: "12px",
            padding: "5px 12px",
            cursor: "pointer",
          },
        },
        t("categoryNote.cancel"),
      ),
      React.createElement(
        "button",
        {
          type: "button",
          onClick: () => onSave(categoryNoteUpdates(draft)),
          style: {
            backgroundColor: theme.accent,
            color: "#0a0d14",
            border: "none",
            borderRadius: "6px",
            fontSize: "12px",
            fontWeight: 600,
            padding: "5px 12px",
            cursor: "pointer",
          },
        },
        t("categoryNote.save"),
      ),
    ),
  );
}
