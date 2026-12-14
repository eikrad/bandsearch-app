import type { ArtistGroup, ArtistSearchResult } from "../domain.js";
import type { SavedArtistItemProps, SavedArtistsHandlers, SavedArtistsViewProps } from "./viewTypes.js";
import * as React from "react";
import { t } from "../i18n/i18n.js";
import { StatusBanner } from "./StatusBanner.js";
import { CategoryNoteEditor } from "./CategoryNoteEditor.js";
import type { CategoryNoteUpdates } from "../savedBandActions.js";

const theme = {
  pageBg: "#0d0f14",
  cardBg: "#111827",
  border: "#1e2a3a",
  textPrimary: "#f0f4f8",
  textSecondary: "#8896a8",
  textTertiary: "#5a6880",
  accent: "#7aa7d9",
  accentDim: "#1c2d42",
  buttonBg: "#161e2e",
  buttonBorder: "#243044",
  buttonText: "#c8d4e8",
  inputBg: "#0b0e18",
  inputBorder: "#1e2a3a",
};

function SavedArtistItem({ artist, handlers }: { artist: SavedArtistItemProps; handlers: SavedArtistsHandlers }) {
  // Open per row, and kept in the row: a failed save leaves what was typed in place.
  const [isEditing, setEditing] = React.useState(false);
  const itemStyles = {
    li: {
      padding: "10px 12px",
      backgroundColor: theme.cardBg,
      border: `1px solid ${theme.border}`,
      borderLeft: `3px solid ${artist.isSelected ? theme.accent : theme.border}`,
      borderRadius: "8px",
    },
    row: { display: "flex", alignItems: "center", justifyContent: "space-between" },
    name: { fontSize: "14px", fontWeight: "600", color: theme.textPrimary },
    meta: { fontSize: "12px", color: theme.textSecondary, marginTop: "2px" },
    actions: { display: "flex", gap: "6px", alignItems: "center" },
    editBtn: {
      background: "transparent",
      border: "none",
      color: isEditing ? theme.accent : theme.textTertiary,
      fontSize: "15px",
      cursor: "pointer",
      padding: "4px 8px",
    },
    tickBtn: {
      width: "28px",
      height: "28px",
      borderRadius: "50%",
      border: `1px solid ${artist.isSelected ? theme.accent : theme.border}`,
      backgroundColor: artist.isSelected ? theme.accentDim : "transparent",
      color: artist.isSelected ? theme.accent : theme.textTertiary,
      fontSize: "14px",
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      cursor: "pointer",
    },
    deleteBtn: {
      background: "transparent",
      border: "none",
      color: theme.textTertiary,
      fontSize: "13px",
      cursor: "pointer",
      padding: "4px 8px",
    },
  };

  const ratingText = artist.rating ? `${artist.rating}/5` : null;
  const tagsText = artist.categoryTags?.length ? artist.categoryTags.join(", ") : null;
  const metaParts = [ratingText, tagsText].filter(Boolean).join(" · ");

  return React.createElement(
    "li",
    { style: itemStyles.li },
    React.createElement(
      "div",
      { style: itemStyles.row },
      React.createElement(
        "div",
        null,
        React.createElement("p", { style: itemStyles.name }, artist.name),
        metaParts
          ? React.createElement("p", { style: itemStyles.meta }, metaParts)
          : null,
      ),
      React.createElement(
        "div",
        { style: itemStyles.actions },
        React.createElement(
          "button",
          {
            type: "button",
            className: "edit-btn",
            "aria-expanded": isEditing,
            style: itemStyles.editBtn,
            onClick: () => setEditing((open) => !open),
            title: t("savedArtists.edit", { name: artist.name }),
            "aria-label": t("savedArtists.edit", { name: artist.name }),
          },
          "···",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            className: "tick-btn",
            "aria-pressed": artist.isSelected,
            style: itemStyles.tickBtn,
            onClick: () => handlers.onToggleSelection?.(artist.id),
            title: t("savedArtists.useAsStyleRef"),
          },
          artist.isSelected ? "✓" : "○",
        ),
        React.createElement(
          "button",
          {
            type: "button",
            style: itemStyles.deleteBtn,
            onClick: () => handlers.onDelete?.(artist.id),
            "aria-label": t("savedArtists.remove", { name: artist.name }),
          },
          "×",
        ),
      ),
    ),
    isEditing
      ? React.createElement(CategoryNoteEditor, {
          source: { categories: artist.categoryTags, note: artist.note, noteEdited: artist.noteEdited },
          theme,
          onSave: async (updates: CategoryNoteUpdates) => {
            // Closes only once the save worked; on failure the status line says
            // so and the typed text stays.
            if ((await handlers.onSaveCategoryNote?.(artist.id, updates)) === true) setEditing(false);
          },
          onClose: () => setEditing(false),
        })
      : null,
  );
}

function SearchResultItem({ result, handlers }: { result: ArtistSearchResult; handlers: SavedArtistsHandlers }) {
  const styles = {
    li: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "8px 12px",
      backgroundColor: theme.cardBg,
      border: `1px solid ${theme.border}`,
      borderRadius: "8px",
    },
    name: { fontSize: "13px", fontWeight: "600", color: theme.textPrimary },
    disambiguation: { fontSize: "12px", color: theme.textSecondary, marginTop: "2px" },
    addBtn: {
      backgroundColor: theme.accentDim,
      color: theme.accent,
      border: `1px solid ${theme.accent}`,
      borderRadius: "6px",
      padding: "4px 10px",
      fontSize: "12px",
      cursor: "pointer",
      flexShrink: 0,
    },
  };

  return React.createElement(
    "li",
    { style: styles.li },
    React.createElement(
      "div",
      null,
      React.createElement("p", { style: styles.name }, result.name),
      result.disambiguation
        ? React.createElement("p", { style: styles.disambiguation }, result.disambiguation)
        : null,
    ),
    React.createElement(
      "button",
      {
        type: "button",
        style: styles.addBtn,
        onClick: () => handlers.onAddArtist?.({ id: result.id, name: result.name }),
      },
      t("savedArtists.add"),
    ),
  );
}

function SearchResultsList({ results, handlers }: { results: ArtistSearchResult[]; handlers: SavedArtistsHandlers }) {
  const listStyle = { display: "grid", gap: "6px", listStyle: "none", padding: "0", margin: "0" };
  return React.createElement(
    "ul",
    { style: listStyle },
    results.map((result) =>
      React.createElement(SearchResultItem, { key: result.id, result, handlers }),
    ),
  );
}

function SearchSection({ searchResults, isSearching, handlers }: { searchResults: ArtistSearchResult[]; isSearching: boolean; handlers: SavedArtistsHandlers }) {
  const styles = {
    section: { marginTop: "20px" },
    sectionTitle: { fontSize: "13px", fontWeight: "600", color: theme.textSecondary, marginBottom: "8px" },
    row: { display: "flex", gap: "8px", marginBottom: "12px" },
    input: {
      flex: 1,
      backgroundColor: theme.cardBg,
      border: `1px solid ${theme.border}`,
      borderRadius: "7px",
      padding: "7px 12px",
      fontSize: "13px",
      color: theme.textPrimary,
      outline: "none",
    },
    searchBtn: {
      backgroundColor: theme.buttonBg,
      color: theme.buttonText,
      border: `1px solid ${theme.buttonBorder}`,
      borderRadius: "7px",
      padding: "7px 14px",
      fontSize: "13px",
      cursor: "pointer",
    },
    hint: { fontSize: "12px", color: theme.textTertiary },
  };

  return React.createElement(
    "section",
    { style: styles.section },
    React.createElement("p", { style: styles.sectionTitle }, t("savedArtists.addArtist")),
    React.createElement(
      "form",
      {
        style: styles.row,
        onSubmit: (e: React.FormEvent<HTMLFormElement>) => {
          e.preventDefault();
          const q = (e.currentTarget.elements.namedItem("artist-search") as HTMLInputElement).value.trim();
          if (q) handlers.onSearch?.(q);
        },
      },
      React.createElement("input", {
        type: "text",
        name: "artist-search",
        placeholder: t("savedArtists.searchPlaceholder"),
        style: styles.input,
        autoComplete: "off",
      }),
      React.createElement(
        "button",
        { type: "submit", style: styles.searchBtn },
        t("savedArtists.search"),
      ),
    ),
    isSearching
      ? React.createElement("p", { style: styles.hint }, t("savedArtists.searching"))
      : searchResults.length > 0
        ? React.createElement(SearchResultsList, { results: searchResults, handlers })
        : null,
  );
}

function SelectionBar({ selectedCount, handlers }: { selectedCount: number; handlers: SavedArtistsHandlers }) {
  const styles = {
    bar: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      padding: "10px 14px",
      backgroundColor: theme.accentDim,
      border: `1px solid ${theme.accent}`,
      borderRadius: "8px",
      marginTop: "16px",
    },
    label: { fontSize: "13px", color: theme.accent },
    btn: {
      backgroundColor: theme.accent,
      color: "#0d0f14",
      border: "none",
      borderRadius: "6px",
      padding: "5px 12px",
      fontSize: "12px",
      fontWeight: "600",
      cursor: "pointer",
    },
  };

  return React.createElement(
    "div",
    { className: "saved-selection-bar", style: styles.bar },
    React.createElement("span", { style: styles.label }, t("savedArtists.selected", { count: selectedCount })),
    React.createElement(
      "button",
      {
        type: "button",
        style: styles.btn,
        onClick: () => handlers.onActivateStyleRef?.(),
      },
      t("savedArtists.useAsStyleRef"),
    ),
  );
}

function GroupSection({ group, artists, handlers }: { group: ArtistGroup; artists: SavedArtistItemProps[]; handlers: SavedArtistsHandlers }) {
  const memberArtists = artists.filter((a) => group.memberIds.includes(a.id));
  const styles = {
    section: { marginTop: "20px" },
    header: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: "8px",
    },
    title: { fontSize: "13px", fontWeight: "600", color: theme.textSecondary },
    deleteBtn: {
      background: "transparent",
      border: "none",
      color: theme.textTertiary,
      fontSize: "12px",
      cursor: "pointer",
      padding: "2px 6px",
    },
    list: { display: "grid", gap: "6px", listStyle: "none", padding: "0", margin: "0" },
    empty: { fontSize: "12px", color: theme.textTertiary, padding: "6px 0" },
  };

  return React.createElement(
    "section",
    { style: styles.section },
    React.createElement(
      "div",
      { style: styles.header },
      React.createElement("p", { style: styles.title }, group.name),
      React.createElement(
        "button",
        { type: "button", style: styles.deleteBtn, onClick: () => handlers.onDeleteGroup?.(group.id), "aria-label": t("savedArtists.deleteGroup", { name: group.name }) },
        "×",
      ),
    ),
    memberArtists.length === 0
      ? React.createElement("p", { style: styles.empty }, t("savedArtists.emptyGroup"))
      : React.createElement(
          "ul",
          { style: styles.list },
          memberArtists.map((artist) =>
            React.createElement(SavedArtistItem, { key: artist.id, artist, handlers }),
          ),
        ),
  );
}

function GroupsSection({ groups, artists, handlers }: { groups: ArtistGroup[]; artists: SavedArtistItemProps[]; handlers: SavedArtistsHandlers }) {
  const styles = {
    section: { marginTop: "24px" },
    toolbar: { display: "flex", gap: "8px", alignItems: "center", marginBottom: "12px" },
    autoBtn: {
      backgroundColor: theme.buttonBg,
      color: theme.buttonText,
      border: `1px solid ${theme.buttonBorder}`,
      borderRadius: "7px",
      padding: "6px 12px",
      fontSize: "12px",
      cursor: "pointer",
    },
    createInput: {
      flex: 1,
      backgroundColor: theme.cardBg,
      border: `1px solid ${theme.border}`,
      borderRadius: "7px",
      padding: "6px 10px",
      fontSize: "12px",
      color: theme.textPrimary,
      outline: "none",
    },
    createBtn: {
      backgroundColor: theme.buttonBg,
      color: theme.buttonText,
      border: `1px solid ${theme.buttonBorder}`,
      borderRadius: "7px",
      padding: "6px 10px",
      fontSize: "12px",
      cursor: "pointer",
    },
    divider: { border: "none", borderTop: `1px solid ${theme.border}`, margin: "16px 0 0" },
  };

  return React.createElement(
    "section",
    { style: styles.section },
    React.createElement("hr", { style: styles.divider }),
    React.createElement(
      "div",
      { style: { ...styles.toolbar, marginTop: "16px" } },
      React.createElement(
        "button",
        { type: "button", style: styles.autoBtn, onClick: () => handlers.onAutoGroup?.() },
        t("savedArtists.groupByGenre"),
      ),
      React.createElement(
        "form",
        {
          style: { display: "flex", gap: "6px", flex: 1 },
          onSubmit: (e: React.FormEvent<HTMLFormElement>) => {
            e.preventDefault();
            const input = e.currentTarget.elements.namedItem("create-group") as HTMLInputElement;
            const name = input.value.trim();
            if (name) {
              handlers.onCreateGroup?.(name);
              input.value = "";
            }
          },
        },
        React.createElement("input", {
          type: "text",
          name: "create-group",
          placeholder: t("savedArtists.newGroupPlaceholder"),
          style: styles.createInput,
          autoComplete: "off",
        }),
        React.createElement(
          "button",
          { type: "submit", style: styles.createBtn },
          t("savedArtists.createGroup"),
        ),
      ),
    ),
    groups.map((group) =>
      React.createElement(GroupSection, { key: group.id, group, artists, handlers }),
    ),
  );
}

export function SavedArtistsView({ viewProps, handlers }: { viewProps: SavedArtistsViewProps; handlers: SavedArtistsHandlers }) {
  const styles = {
    page: {
      backgroundColor: theme.pageBg,
      color: theme.textPrimary,
      minHeight: "100vh",
      padding: "32px 24px",
      maxWidth: "760px",
      margin: "0 auto",
    },
    header: { marginBottom: "24px" },
    headerRow: {
      display: "flex",
      alignItems: "center",
      justifyContent: "space-between",
      marginBottom: "16px",
    },
    title: { fontSize: "20px", fontWeight: "700", letterSpacing: "-0.02em", marginBottom: "3px" },
    subtitle: { fontSize: "13px", color: theme.textSecondary },
    backBtn: {
      backgroundColor: theme.buttonBg,
      color: theme.buttonText,
      border: `1px solid ${theme.buttonBorder}`,
      borderRadius: "7px",
      padding: "6px 14px",
      fontSize: "13px",
      cursor: "pointer",
    },
    divider: { border: "none", borderTop: `1px solid ${theme.border}`, margin: "0" },
    list: { display: "grid", gap: "8px", marginTop: "20px" },
    empty: {
      padding: "48px 0 24px",
      textAlign: "center" as const,
      fontSize: "14px",
      color: theme.textSecondary,
    },
  };

  const { artists = [], header, isLoading, searchResults = [], isSearching = false, selectedCount = 0, groups = [] } = viewProps;

  return React.createElement(
    "main",
    { className: selectedCount ? "saved-with-selection" : undefined, style: styles.page },
    React.createElement(
      "header",
      { style: styles.header },
      React.createElement(
        "div",
        { style: styles.headerRow },
        React.createElement(
          "div",
          null,
          React.createElement("h1", { style: styles.title }, header.title),
          React.createElement("p", { style: styles.subtitle }, header.subtitle),
        ),
        React.createElement(
          "div",
          { style: { display: "flex", gap: "8px", alignItems: "center" } },
          React.createElement(
            "button",
            {
              type: "button",
              style: styles.backBtn,
              onClick: () => handlers.onExport?.(),
            },
            t("savedArtists.export"),
          ),
          React.createElement(
            "label",
            {
              style: { ...styles.backBtn, cursor: "pointer", display: "inline-block" },
            },
            t("savedArtists.import"),
            React.createElement("input", {
              type: "file",
              accept: ".json,application/json",
              style: { display: "none" },
              onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
                const file = e.target.files?.[0];
                if (!file) return;
                handlers.onImportFile?.(file);
                e.target.value = "";
              },
            }),
          ),
          React.createElement(
            "button",
            {
              type: "button",
              style: styles.backBtn,
              onClick: () => handlers.onNavigate?.("chat"),
            },
            t("settings.back"),
          ),
        ),
      ),
      React.createElement("hr", { style: styles.divider }),
    ),
    viewProps.statusMessage
      ? React.createElement("div", { style: { marginTop: "16px" } }, React.createElement(StatusBanner, { status: viewProps.statusMessage }))
      : null,
    React.createElement(SearchSection, { searchResults, isSearching, handlers }),
    selectedCount > 0
      ? React.createElement(SelectionBar, { selectedCount, handlers })
      : null,
    isLoading
      ? React.createElement("p", { style: styles.empty }, t("common.loading"))
      : artists.length === 0
        ? React.createElement("p", { style: styles.empty }, t("savedArtists.empty"))
        : React.createElement(
            "ul",
            { style: { ...styles.list, listStyle: "none", padding: "0", margin: "0" } },
            artists.map((artist) =>
              React.createElement(SavedArtistItem, { key: artist.id, artist, handlers }),
            ),
          ),
    React.createElement(GroupsSection, { groups, artists, handlers }),
  );
}
