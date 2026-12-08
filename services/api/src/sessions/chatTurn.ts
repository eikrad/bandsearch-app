import type { Recommendation } from "../../../../shared/schemas/src/contracts.js";

export type ChatQuestion = {
  chatId: string;
  turnId: string;
  query: string;
  userId?: string;
};

export type StoredBatch = {
  recommendations: Recommendation[];
  mode: string;
  obscurityTarget?: string | null;
  eventId?: string;
  meta?: Record<string, unknown>;
};

export function titleFromQuestion(query: string): string {
  const title = query.trim().replace(/\s+/gu, " ");
  const chars = Array.from(title);
  if (chars.length <= 60) return title;
  const prefix = chars.slice(0, 59).join("");
  const wholeWords = /\s/u.test(chars[59]!) ? prefix : prefix.replace(/\s+\S*$/u, "");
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
      sql: `INSERT INTO chat_sessions (id, title, user_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`,
      args: [chatId, titleFromQuestion(query), userId, now, now],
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
    sql: `SELECT s.id, s.title, s.updated_at,
            (SELECT m.content FROM chat_messages m WHERE m.session_id = s.id AND m.role = 'user'
             ORDER BY m.created_at ASC, m.rowid ASC LIMIT 1) AS first_question
          FROM chat_sessions s
          WHERE s.user_id = ? AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = s.id)
          ORDER BY s.updated_at DESC, s.rowid DESC`,
    args: [userId],
  };
}

/** A chat still called "Untitled" is listed under its first question, named as a new chat would be. */
export function listedChat(row: Record<string, unknown>): ListedChat {
  const title = String(row.title ?? "");
  const firstQuestion = typeof row.first_question === "string" ? titleFromQuestion(row.first_question) : "";
  const untitled = title.trim() === "" || title === UNTITLED;
  return {
    id: String(row.id),
    title: untitled ? firstQuestion || UNTITLED : title,
    updatedAt: String(row.updated_at ?? row.updatedAt),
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

/** The account export and the chat endpoint expose the same stored message. */
export function storedMessage(row: Record<string, unknown>) {
  const batch: StoredBatch | null = typeof row.batch_json === "string" ? JSON.parse(row.batch_json) : null;
  return {
    id: String(row.id), role: String(row.role), content: String(row.content),
    createdAt: String(row.created_at ?? row.createdAt),
    ...(batch ?? {}),
  };
}
