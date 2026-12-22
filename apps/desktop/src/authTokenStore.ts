import { CHAT_SESSION_ID_KEY } from "./chatSessionStore.js";
import { createPendingSearchStore, PENDING_SEARCH_KEY } from "./pendingSearchStore.js";

const AUTH_TOKEN_KEY = "bandsearch_auth_token";

/** An unmarked session may predate server selection. Never adopt it.
 * Let failed removals stop startup before a client can read stale credentials.
 */
export function bindSessionToServer(baseUrl: string): void {
  const storage = globalThis.localStorage;
  if (!storage || storage.getItem("bandsearch_server") === baseUrl) return;
  storage.removeItem(AUTH_TOKEN_KEY);
  storage.removeItem(PENDING_SEARCH_KEY);
  storage.removeItem(CHAT_SESSION_ID_KEY);
  storage.setItem("bandsearch_server", baseUrl);
}

export function getAuthToken(): string | null {
  try {
    return localStorage.getItem(AUTH_TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setAuthToken(token: string): void {
  try {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
  } catch { /* ignore */ }
}

export function clearAuthToken(): void {
  // A search belongs to the account whose credentials are being removed.
  createPendingSearchStore().clear();
  try {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  } catch { /* ignore */ }
}
