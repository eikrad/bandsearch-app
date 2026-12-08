/**
 * A chat's name (#374): the one home of the rule, read by the API that keeps
 * the name and by the app that lets the user type it.
 *
 * Names are the user's own text, shown on one line in the list of chats. An
 * automatic name (the first question) and a name the user chose obey the same
 * limit.
 */

/** At most this many characters, counted as Unicode code points, not UTF-16 units. */
export const CHAT_TITLE_MAX_LENGTH = 60;

/** Characters that are never kept: C0/C1 controls, and bidi embeddings, overrides and isolates. */
const INVISIBLE = /[\p{Cc}‪-‮⁦-⁩]/gu;

/** The name as it is kept: one line, without control characters, trimmed. */
export function normalizeChatTitle(text: string): string {
  return text.replace(/\s+/gu, " ").replace(INVISIBLE, "").replace(/\s+/gu, " ").trim();
}

/** How many characters a name has, as the limit counts them. */
export function chatTitleLength(title: string): number {
  return Array.from(title).length;
}

export type ParsedChatTitle =
  | { ok: true; title: string }
  | { ok: false; reason: "not_text" | "empty" | "too_long" };

/** Checks a name the user typed and returns it as it is kept. */
export function parseChatTitle(value: unknown): ParsedChatTitle {
  if (typeof value !== "string") return { ok: false, reason: "not_text" };
  const title = normalizeChatTitle(value);
  if (title === "") return { ok: false, reason: "empty" };
  if (chatTitleLength(title) > CHAT_TITLE_MAX_LENGTH) return { ok: false, reason: "too_long" };
  return { ok: true, title };
}
