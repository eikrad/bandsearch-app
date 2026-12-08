import * as React from "react";
import { formatDateTime, t } from "../i18n/i18n.js";
import { StatusBanner } from "./StatusBanner.js";
import type { ChatsHandlers, ChatsViewProps } from "./viewTypes.js";

/**
 * The list of past chats (#373): an edge screen with a ← back to the chat.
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

function ChatRow({
  chat,
  opening,
  busy,
  handlers,
}: {
  chat: ChatsViewProps["chats"][number];
  opening: boolean;
  busy: boolean;
  handlers: ChatsHandlers;
}) {
  const date = formatDateTime(chat.updatedAt);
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
  const busy = viewProps.openingId !== null;
  return React.createElement(
    "ul",
    { className: "chats-list", "aria-busy": viewProps.state === "loading" || undefined },
    viewProps.chats.map((chat) =>
      React.createElement(ChatRow, { key: chat.id, chat, opening: viewProps.openingId === chat.id, busy, handlers }),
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
