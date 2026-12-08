import { randomUUID } from "node:crypto";
import type { TursoClient } from "../turso/tursoClient.js";

import {
  deleteChatStatements, listChatsStatement, listedChat, renameChatStatement, renamedChatStatement, turnResult, turnStatements, UNTITLED, type ChatQuestion, type StoredBatch,
} from "./chatTurn.js";

const DEFAULT_USER = "anonymous";

export function createTursoChatSessionRepository({ client }: { client: TursoClient }) {
  return {
    async writeTurn(question: ChatQuestion, answer?: { content: string; batch: StoredBatch }) {
      const results = await client.batch(turnStatements(question, answer), "write");
      return turnResult(results[results.length - 1]!.rows[0]);
    },
    async createSession({ title = UNTITLED } = {}, userId = DEFAULT_USER) {
      const id = randomUUID();
      const now = new Date().toISOString();
      const result = await client.execute({
        sql: `INSERT INTO chat_sessions (id, title, user_id, created_at, updated_at)
              VALUES (?, ?, ?, ?, ?)
              RETURNING *`,
        args: [id, title, userId, now, now],
      });
      return result.rows[0];
    },

    async listSessions(userId = DEFAULT_USER) {
      const result = await client.execute(listChatsStatement(userId));
      return result.rows.map(listedChat);
    },

    async renameSession(id: string, title: string, userId = DEFAULT_USER) {
      const [renamed, read] = await client.batch([renameChatStatement(id, userId, title), renamedChatStatement(id, userId)], "write");
      const row = read!.rows[0];
      return renamed!.rowsAffected > 0 && row ? listedChat(row) : null;
    },

    async deleteSession(id: string, userId = DEFAULT_USER) {
      const results = await client.batch(deleteChatStatements(id, userId), "write");
      return results[results.length - 1]!.rowsAffected > 0;
    },

    async getSession(id: string, userId = DEFAULT_USER) {
      const result = await client.execute({
        sql: "SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?",
        args: [id, userId],
      });
      return result.rows[0] ?? null;
    },

    async addMessage(sessionId: string, { role, content }: { role: string; content: string }) {
      const id = randomUUID();
      const now = new Date().toISOString();
      const results = await client.batch([
        {
          sql: `INSERT INTO chat_messages (id, session_id, role, content, created_at)
                VALUES (?, ?, ?, ?, ?)
                RETURNING *`,
          args: [id, sessionId, role, String(content), now],
        },
        {
          sql: "UPDATE chat_sessions SET updated_at = ? WHERE id = ?",
          args: [now, sessionId],
        },
      ], "write");
      return results[0].rows[0];
    },

    async getMessages(sessionId: string) {
      const result = await client.execute({
        sql: "SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC, rowid ASC",
        args: [sessionId],
      });
      return result.rows;
    },
  };
}
