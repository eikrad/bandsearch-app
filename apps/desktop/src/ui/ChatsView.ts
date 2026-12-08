import * as React from "react";
import { formatDateTime, t } from "../i18n/i18n.js";
import { StatusBanner } from "./StatusBanner.js";
import type { ChatsHandlers, ChatsViewProps } from "./viewTypes.js";
import {
  CHAT_TITLE_MAX_LENGTH, chatTitleLength, normalizeChatTitle, parseChatTitle,
} from "../../../../shared/schemas/src/chatTitle.js";

/**
 * The list of past chats (#373): an edge screen with a ← back to the chat.
 * Each row opens its chat, renames it (#374) or deletes it.
 * Chat names are the user's own text, so they are only ever rendered as text.
 * Layout and touch targets live in styles.css (`.chats-*`): 44 px controls,
 * usable at 360 px.
 */

function UndoRow({ chat, onUndo }: { chat: { id: string; title: string }; onUndo?: (id: string) => unknown }) {
  return React.createElement(
    "li",
    { className: "chats-undo-row" },
    React.createElement("span", { className: "chats-undo-text" }, t("chats.deleted", { title: chat.title })),
    React.createElement(
      "button",
      {
        type: "button",
        className: "action-btn chats-undo-btn",
        "aria-label": t("chats.undoLabel", { title: chat.title }),
        onClick: () => onUndo?.(chat.id),
      },
      t("chats.undo"),
    ),
  );
}

/**
 * The rename form in the row's place (#374). The draft lives here; the limit
 * is counted in characters as the server counts it, so no `maxLength`, which
 * counts UTF-16 units. Enter saves, Escape cancels.
 */
function RenameForm({
  chat,
  saving,
  handlers,
}: {
  chat: ChatsViewProps["chats"][number];
  saving: boolean;
  handlers: ChatsHandlers;
}) {
  const [draft, setDraft] = React.useState(chat.title);
  const hintId = React.useId();
  const parsed = parseChatTitle(draft);
  const hint = parsed.ok
    ? null
    : parsed.reason === "too_long"
      ? t("chats.nameTooLong", { max: CHAT_TITLE_MAX_LENGTH, length: chatTitleLength(normalizeChatTitle(draft)) })
      : t("chats.nameEmpty");
  return React.createElement(
    "form",
    {
      className: "chats-rename-form",
      onSubmit: (event: React.FormEvent) => {
        event.preventDefault();
        if (parsed.ok && !saving) handlers.onRenameSave?.(chat.id, draft);
      },
    },
    React.createElement("input", {
      type: "text",
      className: "chats-name-input",
      "aria-label": t("chats.nameLabel"),
      "aria-invalid": hint ? true : undefined,
      "aria-describedby": hint ? hintId : undefined,
      value: draft,
      readOnly: saving,
      autoFocus: true,
      autoComplete: "off",
      enterKeyHint: "done",
      onFocus: (event: React.FocusEvent<HTMLInputElement>) => event.currentTarget.select(),
      onChange: (event: React.ChangeEvent<HTMLInputElement>) => setDraft(event.currentTarget.value),
      onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
        // An Escape that ends an input method's composition is not a cancel.
        if (event.key === "Escape" && !event.nativeEvent.isComposing && !saving) {
          event.preventDefault();
          handlers.onRenameCancel?.();
        }
      },
    }),
    React.createElement(
      "div",
      { className: "chats-rename-actions" },
      React.createElement(
        "button",
        { type: "submit", className: "action-btn chats-rename-save", disabled: saving || !parsed.ok, "aria-busy": saving || undefined },
        saving ? t("chats.saving") : t("chats.save"),
      ),
      React.createElement(
        "button",
        { type: "button", className: "action-btn chats-rename-cancel", disabled: saving, onClick: () => handlers.onRenameCancel?.() },
        t("chats.cancel"),
      ),
    ),
    hint && React.createElement("p", { id: hintId, className: "chats-name-hint" }, hint),
  );
}

function ChatRow({
  chat,
  opening,
  busy,
  renaming,
  formOpen,
  handlers,
}: {
  chat: ChatsViewProps["chats"][number];
  opening: boolean;
  busy: boolean;
  renaming: { saving: boolean } | null;
  /** Some row, this one or another, shows the rename form. */
  formOpen: boolean;
  handlers: ChatsHandlers;
}) {
  const date = formatDateTime(chat.updatedAt);
  // Back from the form, focus returns to Rename, where the keyboard left off;
  // not when the form moved to another row, whose input has it.
  const renameButton = React.useRef<HTMLButtonElement | null>(null);
  const isRenaming = renaming !== null;
  const wasRenaming = React.useRef(isRenaming);
  React.useEffect(() => {
    if (wasRenaming.current && !isRenaming && !formOpen) renameButton.current?.focus();
    wasRenaming.current = isRenaming;
  }, [isRenaming, formOpen]);
  if (renaming) {
    return React.createElement(
      "li",
      { className: "chats-item chats-item-renaming" },
      React.createElement(RenameForm, { chat, saving: renaming.saving, handlers }),
    );
  }
  return React.createElement(
    "li",
    { className: "chats-item" },
    React.createElement(
      "button",
      {
        type: "button",
        className: "action-btn chats-open",
        disabled: busy,
        "aria-busy": opening || undefined,
        onClick: () => handlers.onOpen?.(chat.id),
      },
      React.createElement("span", { className: "chats-title" }, chat.title),
      opening
        ? React.createElement("span", { className: "chats-date" }, t("chats.opening"))
        : date && React.createElement("time", { className: "chats-date", dateTime: chat.updatedAt }, date),
    ),
    React.createElement(
      "button",
      {
        type: "button",
        ref: renameButton,
        className: "action-btn chats-rename",
        "aria-label": t("chats.renameLabel", { title: chat.title }),
        disabled: busy,
        onClick: () => handlers.onRename?.(chat.id),
      },
      t("chats.rename"),
    ),
    React.createElement(
      "button",
      {
        type: "button",
        className: "action-btn chats-delete",
        title: t("chats.delete"),
        "aria-label": t("chats.deleteLabel", { title: chat.title }),
        disabled: busy,
        onClick: () => handlers.onDelete?.(chat.id),
      },
      "×",
    ),
  );
}

function ChatsBody({ viewProps, handlers }: { viewProps: ChatsViewProps; handlers: ChatsHandlers }) {
  if (viewProps.state === "failed") {
    return React.createElement(
      "div",
      { className: "chats-message" },
      React.createElement("p", { role: "alert" }, t("chats.loadFailed")),
      React.createElement(
        "button",
        { type: "button", className: "action-btn chats-retry", onClick: () => handlers.onRetry?.() },
        t("chats.retry"),
      ),
    );
  }
  if (viewProps.state === "loading" && viewProps.chats.length === 0) {
    return React.createElement("p", { className: "chats-message", role: "status" }, t("chats.loading"));
  }
  if (viewProps.chats.length === 0) {
    return React.createElement("p", { className: "chats-message" }, t("chats.empty"));
  }
  // While a chat opens or a name is saved, the other rows wait.
  const busy = viewProps.openingId !== null || viewProps.renaming?.saving === true;
  return React.createElement(
    "ul",
    { className: "chats-list", "aria-busy": viewProps.state === "loading" || undefined },
    viewProps.chats.map((chat) =>
      React.createElement(ChatRow, {
        key: chat.id,
        chat,
        opening: viewProps.openingId === chat.id,
        busy,
        renaming: viewProps.renaming?.id === chat.id ? { saving: viewProps.renaming.saving } : null,
        formOpen: viewProps.renaming !== null,
        handlers,
      }),
    ),
  );
}

export function ChatsView({ viewProps, handlers }: { viewProps: ChatsViewProps; handlers: ChatsHandlers }) {
  return React.createElement(
    "main",
    { className: "bandsearch-chats-view" },
    React.createElement(
      "header",
      { className: "chats-header" },
      React.createElement(
        "button",
        {
          type: "button",
          className: "action-btn chats-back",
          "aria-label": t("chats.back"),
          title: t("chats.back"),
          onClick: () => handlers.onBack?.(),
        },
        "←",
      ),
      React.createElement("h1", { className: "chats-heading" }, t("chats.title")),
    ),
    React.createElement(StatusBanner, { status: viewProps.statusMessage }),
    // Until the shared status slot (#156), undo lives on this screen.
    viewProps.pendingDeletions.length > 0 &&
      React.createElement(
        "ul",
        { className: "chats-undo", role: "status" },
        viewProps.pendingDeletions.map((chat) =>
          React.createElement(UndoRow, { key: chat.id, chat, onUndo: handlers.onUndo }),
        ),
      ),
    React.createElement(ChatsBody, { viewProps, handlers }),
  );
}
