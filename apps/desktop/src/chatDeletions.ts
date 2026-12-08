import type { TimerHandle } from "./statusMessage.js";

/** How long a deleted chat can be brought back before it is deleted on the server (#373). */
export const CHAT_DELETION_UNDO_MS = 8000;

/** What a chat deletion needs to know of the chat: which one, and its name to show. */
export type DeletedChat = { id: string; title: string };

export type ChatDeletionEvent =
  | { type: "changed" }
  | { type: "deleted"; chat: DeletedChat }
  | { type: "failed"; chat: DeletedChat };

/**
 * Deleting a chat with inline undo, no confirmation dialog (#373). A chat is
 * pending from the moment it is deleted until the server has answered: the
 * list and the launch restore leave it out. The server is asked only once the
 * undo window has passed, wherever the user is by then; a failure brings the
 * chat back. Kept in memory only: an app that is closed within the window
 * leaves the chat as it was.
 */
export function createChatDeletions({
  deleteChat,
  undoMs = CHAT_DELETION_UNDO_MS,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}: {
  deleteChat: (id: string) => Promise<void>;
  undoMs?: number;
  setTimeoutImpl?: (handler: () => void, timeout: number) => TimerHandle;
  clearTimeoutImpl?: (handle: TimerHandle) => void;
}) {
  // Newest first; `timer` is null once the server has been asked.
  let pending: Array<{ chat: DeletedChat; timer: TimerHandle | null }> = [];
  const listeners = new Set<(event: ChatDeletionEvent) => void>();
  // Bumped by clear(): an answer for an earlier account is not reported.
  let generation = 0;

  function emit(event: ChatDeletionEvent) {
    for (const listener of listeners) listener(event);
  }

  function drop(id: string) {
    pending = pending.filter((entry) => entry.chat.id !== id);
  }

  async function send(chat: DeletedChat) {
    const asked = generation;
    try {
      await deleteChat(chat.id);
    } catch {
      if (asked !== generation) return;
      drop(chat.id);
      emit({ type: "failed", chat });
      return;
    }
    if (asked !== generation) return;
    drop(chat.id);
    emit({ type: "deleted", chat });
  }

  return {
    /** Takes the chat out of view now and deletes it on the server once the undo window has passed. */
    schedule(chat: DeletedChat) {
      if (pending.some((entry) => entry.chat.id === chat.id)) return;
      const entry = { chat, timer: null as TimerHandle | null };
      entry.timer = setTimeoutImpl(() => {
        entry.timer = null;
        emit({ type: "changed" });
        void send(chat);
      }, undoMs);
      pending = [entry, ...pending];
      emit({ type: "changed" });
    },
    /** Brings the chat back, unless the server has already been asked. */
    undo(id: string) {
      const entry = pending.find((candidate) => candidate.chat.id === id);
      if (!entry || entry.timer === null) return;
      clearTimeoutImpl(entry.timer);
      drop(id);
      emit({ type: "changed" });
    },
    isPending(id: string): boolean {
      return pending.some((entry) => entry.chat.id === id);
    },
    /** The chats being deleted, newest first. */
    pending(): DeletedChat[] {
      return pending.map((entry) => entry.chat);
    },
    /** Those the server has not been asked about yet, so Undo still works. */
    undoable(): DeletedChat[] {
      return pending.filter((entry) => entry.timer !== null).map((entry) => entry.chat);
    },
    /** Forgets every pending deletion without deleting anything: on sign-out, so nothing reaches another account. */
    clear() {
      generation++;
      for (const entry of pending) if (entry.timer !== null) clearTimeoutImpl(entry.timer);
      pending = [];
      emit({ type: "changed" });
    },
    /** Calls `listener` on every change. Returns an unsubscribe. */
    subscribe(listener: (event: ChatDeletionEvent) => void): () => void {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export type ChatDeletions = ReturnType<typeof createChatDeletions>;
