import type { Recommendation } from "../../../../shared/schemas/src/contracts.js";
import { CHAT_TITLE_MAX_LENGTH, normalizeChatTitle } from "../../../../shared/schemas/src/chatTitle.js";

export type ChatQuestion = {
  chatId: string;
  referenceArtistIds?: string[];
  turnId: string;
  query: string;
  userId?: string;
};

/** Absent on legacy chats. An empty subset still restricts the search. */
export function chatReferences(row: Record<string, unknown> | null, library?: { id: string }[]) {
  if (typeof row?.reference_ids !== "string") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.reference_ids);
  } catch {
    return { referenceArtistIds: [] };
  }
  const ids = new Set<string>(Array.isArray(parsed) ? parsed.filter(id => typeof id === "string") : []);
  return { referenceArtistIds: library ? library.filter(band => ids.has(band.id)).map(band => band.id) : [...ids] };
}

export type StoredBatch = {
  recommendations: Recommendation[];
  mode: string;
  resumeMode?: string;
  obscurityTarget?: string | null;
  eventId?: string;
  meta?: Record<string, unknown>;
};

/** The automatic name: the first question, cut at a word boundary to the length a user's own name may have. */
export function titleFromQuestion(query: string): string {
  const title = normalizeChatTitle(query);
  const chars = Array.from(title);
  if (chars.length <= CHAT_TITLE_MAX_LENGTH) return title;
  const prefix = chars.slice(0, CHAT_TITLE_MAX_LENGTH - 1).join("");
  const wholeWords = /\s/u.test(chars[CHAT_TITLE_MAX_LENGTH - 1]!) ? prefix : prefix.replace(/\s+\S*$/u, "");
  return wholeWords.trimEnd() + "…";
}

export function messageId({ chatId, turnId }: ChatQuestion, role: "user" | "assistant") {
  return `${chatId}:${turnId}:${role}`;
}

/** One transaction claims a fresh chat and writes its first question. Every
 * subsequent write is guarded by the same owner, including after deletion. */
export function turnStatements(question: ChatQuestion, answer?: { content: string; batch: StoredBatch }) {
  const { chatId, query, userId = "anonymous" } = question;
  const now = new Date().toISOString();
  const role = answer ? "assistant" : "user";
  const id = messageId(question, role);
  return [
    ...(!answer ? [{
      sql: `INSERT INTO chat_sessions (id, title, user_id, created_at, updated_at, reference_ids)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      args: [chatId, titleFromQuestion(query), userId, now, now, question.referenceArtistIds ? JSON.stringify(question.referenceArtistIds) : null],
    }] : []),
    {
      sql: `INSERT INTO chat_messages (id, session_id, role, content, created_at, batch_json)
            SELECT ?, id, ?, ?, ?, ? FROM chat_sessions WHERE id = ? AND user_id = ?
            ON CONFLICT(id) DO NOTHING`,
      args: [id, role, answer?.content ?? query, now, answer ? JSON.stringify(answer.batch) : null, chatId, userId],
    },
    {
      sql: "UPDATE chat_sessions SET updated_at = ? WHERE id = ? AND user_id = ? AND changes() > 0",
      args: [now, chatId, userId],
    },
    {
      sql: `SELECT a.content, a.batch_json FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
            LEFT JOIN chat_messages a ON a.id = ? AND a.session_id = s.id
            WHERE m.id = ? AND s.id = ? AND s.user_id = ? AND (m.role = 'assistant' OR m.content = ?)`,
      args: [messageId(question, "assistant"), id, chatId, userId, answer?.content ?? query],
    },
  ];
}

/** A retried job returns the same cards, reply and feedback id as the first delivery. */
export function turnResult(row?: Record<string, unknown>) {
  if (!row) return false;
  if (typeof row.batch_json !== "string") return true;
  const batch: StoredBatch = JSON.parse(row.batch_json);
  return { assistantReply: String(row.content), recommendations: batch.recommendations, meta: batch.meta ?? {} };
}

/** The title of a chat made before chats were named from their first question. */
export const UNTITLED = "Untitled";

/** A chat in the user's list of past chats. */
export type ListedChat = { id: string; title: string; updatedAt: string };

/**
 * The user's chats someone wrote in, newest first, each with its first
 * question. Chats an older client created and never wrote in are left out.
 */
export function listChatsStatement(userId: string) {
  return {
    sql: `SELECT s.id, s.title, s.updated_at, s.renamed_at,
            (SELECT m.content FROM chat_messages m WHERE m.session_id = s.id AND m.role = 'user'
             ORDER BY m.created_at ASC, m.rowid ASC LIMIT 1) AS first_question
          FROM chat_sessions s
          WHERE s.user_id = ? AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = s.id)
          ORDER BY s.updated_at DESC, s.rowid DESC`,
    args: [userId],
  };
}

/**
 * A chat still called "Untitled" is listed under its first question, named as
 * a new chat would be. A name the user chose is theirs, "Untitled" included.
 */
export function listedChat(row: Record<string, unknown>): ListedChat {
  const title = String(row.title ?? "");
  const firstQuestion = typeof row.first_question === "string" ? titleFromQuestion(row.first_question) : "";
  const renamed = typeof row.renamed_at === "string" || typeof row.renamedAt === "string";
  const untitled = !renamed && (title.trim() === "" || title === UNTITLED);
  return {
    id: String(row.id),
    title: untitled ? firstQuestion || UNTITLED : title,
    updatedAt: String(row.updated_at ?? row.updatedAt),
  };
}

/**
 * Gives the owner's chat the name they chose (#374). It leaves `updated_at`
 * alone: a rename neither moves the chat up the list nor decides which chat
 * opens at launch. No row, no change: a rename never creates a chat. The
 * name is checked by `parseChatTitle` before it gets here.
 */
export function renameChatStatement(chatId: string, userId: string, title: string, now = new Date().toISOString()) {
  return {
    sql: "UPDATE chat_sessions SET title = ?, renamed_at = ? WHERE id = ? AND user_id = ?",
    args: [title, now, chatId, userId],
  };
}

/** The chat as the rename answers it: listed the way the list would show it. */
export function renamedChatStatement(chatId: string, userId: string) {
  return {
    sql: "SELECT id, title, updated_at, renamed_at FROM chat_sessions WHERE id = ? AND user_id = ?",
    args: [chatId, userId],
  };
}

/**
 * Deletes the owner's chat and its messages in one transaction. The last
 * statement deletes the chat, so its change count says whether there was one.
 */
export function deleteChatStatements(chatId: string, userId: string) {
  return [
    {
      sql: "DELETE FROM chat_messages WHERE session_id IN (SELECT id FROM chat_sessions WHERE id = ? AND user_id = ?)",
      args: [chatId, userId],
    },
    { sql: "DELETE FROM chat_sessions WHERE id = ? AND user_id = ?", args: [chatId, userId] },
  ];
}

/** Reads the owner's messages and their saved cards in the order they were written. */
export function chatMessagesStatement(chatId: string, userId: string) {
  return {
    sql: `SELECT m.* FROM chat_messages m JOIN chat_sessions s ON s.id = m.session_id
          WHERE s.id = ? AND s.user_id = ? ORDER BY m.created_at ASC, m.rowid ASC`,
    args: [chatId, userId],
  };
}

/** The account export and the chat endpoint expose the same stored message. */
export function storedMessage(row: Record<string, unknown>) {
  const batch: StoredBatch | null = typeof row.batch_json === "string" ? JSON.parse(row.batch_json) : null;
  return {
    id: String(row.id), role: String(row.role), content: String(row.content),
    createdAt: String(row.created_at ?? row.createdAt),
    ...(batch ?? {}),
  };
}
