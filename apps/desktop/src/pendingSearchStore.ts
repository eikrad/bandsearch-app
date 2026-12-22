/**
 * The searches the app is waiting for, kept on the device so the app can pick
 * one up again after the system stopped it (ADR 0006) or after the user came
 * back to its chat (#373): the job id, the chat and turn it answers, and the
 * question with how it was asked, to show it again and to offer Retry.
 *
 * One search per chat. The server runs one search per user, so starting a
 * search marks every other kept search `superseded`: it was stopped, unless it
 * had already finished. A superseded search is still picked up when its chat
 * is opened, but never decides which chat opens at launch.
 *
 * A search is forgotten once its answer or error was shown, the user stopped
 * it, its chat was deleted, or the account signed out.
 */
export type PendingSearch = {
  jobId: string;
  /** Missing on the one search an app from before #393 kept. */
  chatId?: string;
  turnId?: string;
  query: string;
  mode: string;
  obscurityTarget?: string;
  /** A newer search of the user replaced this one on the server. */
  superseded?: true;
};

export type PendingSearchStore = {
  /** Every kept search, the newest first. */
  all(): PendingSearch[];
  /** Keeps a search just started: the newest, replacing its chat's earlier one and superseding the rest. */
  add(search: PendingSearch): void;
  /** Forgets the search of this job. */
  remove(jobId: string): void;
  /** Forgets the searches of this chat. */
  removeChat(chatId: string): void;
  /** Forgets every kept search: they belong to the account that was signed in. */
  clear(): void;
};

export const PENDING_SEARCH_KEY = "bandsearch_pending_search";

/** Enough for every chat a user plausibly leaves a search in; older ones are dropped first. */
export const MAX_KEPT_SEARCHES = 20;

type KeyValueStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function parseOne(value: unknown): PendingSearch | null {
  if (typeof value !== "object" || value === null) return null;
  const { jobId, query, mode, obscurityTarget, chatId, turnId, superseded } = value as Record<string, unknown>;
  if (typeof jobId !== "string" || !jobId || typeof query !== "string" || typeof mode !== "string") return null;
  return {
    jobId, query, mode,
    ...(typeof chatId === "string" && { chatId }),
    ...(typeof turnId === "string" && { turnId }),
    ...(typeof obscurityTarget === "string" && { obscurityTarget }),
    ...(superseded === true && { superseded: true as const }),
  };
}

function parse(raw: string | null): PendingSearch[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    // Before #373 the device kept one search as a single object.
    const entries = Array.isArray(value) ? value : [value];
    return entries.map(parseOne).filter((entry): entry is PendingSearch => entry !== null);
  } catch {
    return [];
  }
}

/**
 * Local storage can be missing, full or refused (private mode, a locked-down
 * webview): every access is guarded, and without it the app works as before,
 * only without picking a search up after a restart.
 */
export function createPendingSearchStore(
  storage: () => KeyValueStorage | undefined = () => globalThis.localStorage,
): PendingSearchStore {
  function read(): PendingSearch[] {
    try {
      return parse(storage()?.getItem(PENDING_SEARCH_KEY) ?? null);
    } catch {
      return [];
    }
  }
  function write(entries: PendingSearch[]) {
    try {
      if (entries.length === 0) storage()?.removeItem(PENDING_SEARCH_KEY);
      else storage()?.setItem(PENDING_SEARCH_KEY, JSON.stringify(entries.slice(0, MAX_KEPT_SEARCHES)));
    } catch { /* the search still runs; it just cannot be picked up after a restart */ }
  }
  return {
    all: read,
    add(search) {
      const { superseded: _ignored, ...fresh } = search;
      void _ignored;
      const others = read()
        .filter((entry) => !(search.chatId !== undefined && entry.chatId === search.chatId) && entry.jobId !== search.jobId)
        .map((entry) => ({ ...entry, superseded: true as const }));
      write([fresh, ...others]);
    },
    remove(jobId) {
      write(read().filter((entry) => entry.jobId !== jobId));
    },
    removeChat(chatId) {
      write(read().filter((entry) => entry.chatId !== chatId));
    },
    clear() {
      try {
        storage()?.removeItem(PENDING_SEARCH_KEY);
      } catch { /* nothing to clear */ }
    },
  };
}

/**
 * The search kept for `chatId`: its own, or the one an app from before #393
 * kept without a chat, which belongs to the chat that app remembered
 * (`legacyChatId`); when it remembered none, to the chat that asks.
 */
export function keptForChat(store: PendingSearchStore, chatId: string | null, legacyChatId: string | null): PendingSearch | null {
  const all = store.all();
  return (chatId !== null && all.find((entry) => entry.chatId === chatId))
    || ((legacyChatId === null || chatId === legacyChatId) && all.find((entry) => entry.chatId === undefined && !entry.superseded))
    || null;
}

/** The search whose chat opens at launch: the user's newest, unless a newer one replaced it. */
export function keptAtLaunch(store: PendingSearchStore): PendingSearch | null {
  const newest = store.all()[0];
  return newest && !newest.superseded ? newest : null;
}
