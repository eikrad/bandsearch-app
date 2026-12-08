import { t } from "./i18n/i18n.js";
import type { ChatSession, OpenChatResult } from "./domain.js";
import type { ChatDeletions } from "./chatDeletions.js";
import type { ChatsViewProps } from "./ui/viewTypes.js";
import { createStatusMessage, type StatusMessage, type StatusMessageOptions } from "./statusMessage.js";
import { parseChatTitle } from "../../../shared/schemas/src/chatTitle.js";

/** The slice of the bootstrapped app the Chats screen drives. */
export type ChatsShellCollaborator = {
  listSessions(): Promise<ChatSession[]>;
  /** The chat as the server keeps it after the rename, or null when the server no longer has it (#374). */
  renameSession(id: string, title: string): Promise<ChatSession | null>;
  getState(): { currentSessionId?: string | null };
  chatDeletions: ChatDeletions;
};

/**
 * The Chats screen (#373): the user's past chats, newest first, to open one,
 * rename it (#374) or delete it with undo. Every failure is reported in its status line, never
 * thrown into a click handler.
 *
 * Deletions outlive the screen (they belong to the app), so a deletion that
 * fails after the user left still brings the chat back here and reports
 * itself; `getDeletionStatus` lets the chat screen show that report
 * meanwhile, until the shared status slot (#156) shows it everywhere.
 */
export function createChatsShell({
  app,
  status: statusOptions,
}: {
  app: ChatsShellCollaborator;
  status?: StatusMessageOptions;
}) {
  const status = createStatusMessage(statusOptions);
  // A deletion's failure, kept apart: the chat screen shows it too.
  const deletionStatus = createStatusMessage(statusOptions);
  const listeners = new Set<() => void>();
  type State = {
    load: ChatsViewProps["state"];
    chats: ChatSession[];
    openingId: string | null;
    renaming: { id: string; saving: boolean } | null;
  };
  const empty: State = { load: "loading", chats: [], openingId: null, renaming: null };
  let state: State = empty;
  // Each load, so an answer for an earlier load or account does not overwrite a later one.
  let loads = 0;
  // Each account, so a rename that answers after sign-out changes nothing.
  let account = 0;

  function changed() {
    for (const listener of listeners) listener();
  }

  status.subscribe(changed);
  deletionStatus.subscribe(changed);
  app.chatDeletions.subscribe((event) => {
    if (event.type === "deleted") {
      state = { ...state, chats: state.chats.filter((chat) => chat.id !== event.chat.id) };
    }
    if (event.type === "failed") {
      deletionStatus.show({ type: "error", message: t("chats.status.deleteFailed", { title: event.chat.title }) });
    }
    changed();
  });

  async function load() {
    const current = ++loads;
    // A form left open does not come back with the screen; a save under way stays.
    state = { ...state, load: "loading", renaming: state.renaming?.saving ? state.renaming : null };
    changed();
    try {
      const chats = await app.listSessions();
      if (current !== loads) return;
      state = { ...state, load: "ready", chats };
    } catch {
      if (current !== loads) return;
      state = { ...state, load: "failed" };
    }
    changed();
  }

  return {
    getViewProps(): ChatsViewProps {
      return {
        state: state.load,
        chats: state.chats
          .filter((chat) => !app.chatDeletions.isPending(chat.id))
          // Newest first, as the API lists them; kept so here too, whatever the order that arrived.
          .sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
          .map((chat) => ({ id: chat.id, title: chat.title, updatedAt: chat.updatedAt ?? "" })),
        pendingDeletions: app.chatDeletions.undoable(),
        openingId: state.openingId,
        renaming: state.renaming && state.chats.some((chat) => chat.id === state.renaming?.id) ? state.renaming : null,
        statusMessage: status.get() ?? deletionStatus.get(),
      };
    },
    /** A deletion that failed, for the chat screen to report while the user is there. */
    getDeletionStatus(): StatusMessage | null {
      return deletionStatus.get();
    },
    /** Calls `listener` whenever the screen changed on its own. Returns an unsubscribe. */
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    load,
    /**
     * Opens a chat through `open` and reports why it did not open. True when
     * the chat is on screen, so the caller can go there.
     */
    async openChat(id: string, open: (id: string) => Promise<OpenChatResult>): Promise<boolean> {
      state = { ...state, openingId: id };
      changed();
      let result: OpenChatResult | "failed";
      try {
        result = await open(id);
      } catch {
        result = "failed";
      }
      state = { ...state, openingId: state.openingId === id ? null : state.openingId };
      if (result === "opened") {
        status.clear();
        return true;
      }
      if (result === "missing") {
        // Deleted elsewhere, perhaps on another device: the list is out of date.
        status.show({ type: "error", message: t("chats.status.gone") });
        await load();
      }
      if (result === "failed") status.show({ type: "error", message: t("chats.status.openFailed") });
      changed();
      return false;
    },
    /** Opens the rename form on the chat's row; one chat at a time. */
    startRename(id: string) {
      if (state.renaming?.saving) return;
      status.clear();
      state = { ...state, renaming: { id, saving: false } };
      changed();
    },
    /** Closes the form unchanged, and with it the error of a save that failed. */
    cancelRename() {
      if (state.renaming?.saving) return;
      status.clear();
      state = { ...state, renaming: null };
      changed();
    },
    /**
     * Saves the name the user typed (#374). An invalid name is not sent (the
     * form says why); a failed save keeps the form open with the error in the
     * status line. True once the chat has its new name.
     */
    async renameChat(id: string, typed: string): Promise<boolean> {
      const chat = state.chats.find((candidate) => candidate.id === id);
      const parsed = parseChatTitle(typed);
      if (!chat || !parsed.ok || state.renaming?.saving) return false;
      if (parsed.title === chat.title) {
        state = { ...state, renaming: null };
        changed();
        return true;
      }
      const asked = account;
      state = { ...state, renaming: { id, saving: true } };
      changed();
      let renamed: ChatSession | null;
      try {
        renamed = await app.renameSession(id, parsed.title);
      } catch {
        if (asked !== account) return false;
        state = { ...state, renaming: { id, saving: false } };
        status.show({ type: "error", message: t("chats.status.renameFailed") });
        changed();
        return false;
      }
      if (asked !== account) return false;
      state = { ...state, renaming: null };
      if (!renamed) {
        // Deleted elsewhere, perhaps on another device: the list is out of date.
        status.show({ type: "error", message: t("chats.status.gone") });
        await load();
        return false;
      }
      const kept = renamed;
      state = {
        ...state,
        chats: state.chats.map((candidate) => candidate.id === id
          ? { ...candidate, title: kept.title, updatedAt: kept.updatedAt ?? candidate.updatedAt }
          : candidate),
      };
      status.clear();
      changed();
      return true;
    },
    /** Deletes a chat with undo. True when it is the chat on screen, which then has to make way for an empty one. */
    deleteChat(id: string): boolean {
      const chat = state.chats.find((candidate) => candidate.id === id);
      if (!chat) return false;
      if (state.renaming?.id === id) state = { ...state, renaming: null };
      app.chatDeletions.schedule({ id: chat.id, title: chat.title });
      return app.getState().currentSessionId === id;
    },
    undoDelete(id: string) {
      app.chatDeletions.undo(id);
    },
    /** Another account: nothing of this one's chats stays on screen. */
    reset() {
      loads++;
      account++;
      status.clear();
      deletionStatus.clear();
      state = empty;
      changed();
    },
  };
}

export type ChatsShell = ReturnType<typeof createChatsShell>;
