import { randomUUID } from "node:crypto";
import type { Database } from "better-sqlite3";

import {
  chatMessagesStatement, deleteChatStatements, listChatsStatement, listedChat, messageId, renameChatStatement, renamedChatStatement, titleFromQuestion,
  turnResult, turnStatements, UNTITLED,
  type ChatQuestion, type ListedChat, type StoredBatch,
} from "./chatTurn.js";

const DEFAULT_USER = "anonymous";

export type ChatSessionRepository = {
  writeTurn(question: ChatQuestion, answer?: { content: string; batch: StoredBatch }): Promise<ReturnType<typeof turnResult>>;
  createSession(input: { title: string }, userId?: string): Promise<Record<string, unknown>>;
  /** The user's chats someone wrote in, newest first (#373). */
  listSessions(userId?: string): Promise<ListedChat[]>;
  /**
   * Gives the user's chat the name they chose (#374), checked by
   * `parseChatTitle`. Null when it is not theirs or does not exist.
   */
  renameSession(id: string, title: string, userId?: string): Promise<ListedChat | null>;
  /** Deletes the user's chat and its messages for good; false when it is not theirs or does not exist. */
  deleteSession(id: string, userId?: string): Promise<boolean>;
  getSession(id: string, userId?: string): Promise<Record<string, unknown> | null>;
  getMessages(id: string, userId?: string): Promise<Record<string, unknown>[]>;
  addMessage(id: string, message: { role: string; content: string }): Promise<Record<string, unknown>>;
};

type Session = { id: string; userId: string; title: string; createdAt: string; updatedAt: string; renamedAt?: string; reference_ids?: string };
type Message = { batch_json?: string; id: string; sessionId: string; role: string; content: string; createdAt: string };

function withoutUserId({ userId: _uid, ...rest }: Session) {
  void _uid;
  return rest;
}

export function createInMemoryChatSessionRepository() {
  const sessions: Session[] = [];
  const messages: Message[] = [];

  return {
    async writeTurn(question: ChatQuestion, answer?: { content: string; batch: StoredBatch }) {
      const { chatId, query, userId = DEFAULT_USER } = question;
      const now = new Date().toISOString();
      let session = sessions.find((s) => s.id === chatId);
      if (!session && !answer) {
        session = {
          id: chatId, userId, title: titleFromQuestion(query), createdAt: now, updatedAt: now,
          ...(question.referenceArtistIds && { reference_ids: JSON.stringify(question.referenceArtistIds) }),
        };
        sessions.push(session);
      }
      if (!session || session.userId !== userId) return false;
      const role = answer ? "assistant" : "user";
      const id = messageId(question, role);
      const content = answer?.content ?? query;
      const existing = messages.find((m) => m.id === id);
      if (existing) {
        if (!answer && existing.content !== content) return false;
        return turnResult(messages.find((m) => m.id === messageId(question, "assistant")) ?? existing);
      }
      messages.push({ id, sessionId: chatId, role, content, createdAt: now, ...(answer && { batch_json: JSON.stringify(answer.batch) }) });
      session.updatedAt = now;
      return true;
    },
    async createSession({ title = UNTITLED } = {}, userId = DEFAULT_USER) {
      const now = new Date().toISOString();
      const session: Session = { id: randomUUID(), userId, title, createdAt: now, updatedAt: now };
      sessions.push(session);
      return withoutUserId(session);
    },
    async listSessions(userId = DEFAULT_USER) {
      return sessions
        .filter((s) => s.userId === userId && messages.some((m) => m.sessionId === s.id)).reverse()
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((s) => listedChat({
          ...withoutUserId(s),
          first_question: messages.find((m) => m.sessionId === s.id && m.role === "user")?.content,
        }));
    },
    async renameSession(id: string, title: string, userId = DEFAULT_USER) {
      const session = sessions.find((s) => s.id === id && s.userId === userId);
      if (!session) return null;
      session.title = title;
      session.renamedAt = new Date().toISOString();
      return listedChat(withoutUserId(session));
    },
    async deleteSession(id: string, userId = DEFAULT_USER) {
      const index = sessions.findIndex((s) => s.id === id && s.userId === userId);
      if (index === -1) return false;
      sessions.splice(index, 1);
      for (let i = messages.length - 1; i >= 0; i--) if (messages[i]!.sessionId === id) messages.splice(i, 1);
      return true;
    },
    async getSession(id: string, userId = DEFAULT_USER) {
      const s = sessions.find((s) => s.id === id && s.userId === userId);
      return s ? withoutUserId(s) : null;
    },
    async addMessage(sessionId: string, { role, content }: { role: string; content: string }) {
      const now = new Date().toISOString();
      const message: Message = { id: randomUUID(), sessionId, role, content, createdAt: now };
      messages.push(message);
      const session = sessions.find((s) => s.id === sessionId);
      if (session) session.updatedAt = now;
      return message;
    },
    async getMessages(sessionId: string, userId = DEFAULT_USER) {
      if (!sessions.some(session => session.id === sessionId && session.userId === userId)) return [];
      return messages
        .filter((m) => m.sessionId === sessionId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    },
  };
}

type PragmaTableRow = { name: string };

function addColumnIfMissing(db: Database, table: string, column: string, definition: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as PragmaTableRow[];
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }
  return false;
}

type SessionRow = {
  id: string;
  user_id: string;
  title: string;
  created_at: string;
  updated_at: string;
};

type MessageRow = {
  id: string;
  session_id: string;
  role: string;
  content: string;
  created_at: string;
};

export function createSqliteChatSessionRepository({ db }: { db: Database }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL DEFAULT 'anonymous',
      title TEXT NOT NULL DEFAULT 'Untitled',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS chat_messages (
      id TEXT PRIMARY KEY,
      session_id TEXT NOT NULL REFERENCES chat_sessions(id),
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_chat_messages_session_id ON chat_messages (session_id);
  `);
  addColumnIfMissing(db, "chat_sessions", "user_id", "TEXT NOT NULL DEFAULT 'anonymous'");

  // A server-created file upgrades itself. A file created by the CLI also
  // tracks the upgrade so its next migrate command can safely continue.
  const upgrade = db.transaction((table: string, column: string, definition: string, migration: string) => {
    if (!addColumnIfMissing(db, table, column, definition)) return;
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) {
      db.prepare("INSERT INTO schema_migrations (filename, applied_at) VALUES (?, ?)").run(migration, new Date().toISOString());
    }
  });
  upgrade("chat_messages", "batch_json", "TEXT", "007_chat_cards.sql");
  upgrade("chat_sessions", "renamed_at", "TEXT", "008_chat_renamed_at.sql");
  upgrade("chat_sessions", "reference_ids", "TEXT", "009_chat_references.sql");
  const writeTurn = db.transaction((question: ChatQuestion, answer?: { content: string; batch: StoredBatch }) => {
    const statements = turnStatements(question, answer);
    const check = statements.pop()!;
    for (const statement of statements) db.prepare(statement.sql).run(...statement.args);
    return turnResult(db.prepare(check.sql).get(...check.args) as Record<string, unknown> | undefined);
  });
  const renameChat = db.transaction((id: string, title: string, userId: string) => {
    const rename = renameChatStatement(id, userId, title);
    if (db.prepare(rename.sql).run(...rename.args).changes === 0) return null;
    const read = renamedChatStatement(id, userId);
    return listedChat(db.prepare(read.sql).get(...read.args) as Record<string, unknown>);
  });
  const deleteChat = db.transaction((id: string, userId: string) => {
    let changes = 0;
    for (const statement of deleteChatStatements(id, userId)) changes = db.prepare(statement.sql).run(...statement.args).changes;
    return changes > 0;
  });

  return {
    async writeTurn(question: ChatQuestion, answer?: { content: string; batch: StoredBatch }) {
      return writeTurn(question, answer);
    },
    async createSession({ title = UNTITLED } = {}, userId = DEFAULT_USER) {
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`,
      ).run(id, userId, title, now, now);
      return db.prepare(`SELECT * FROM chat_sessions WHERE id = ?`).get(id) as SessionRow;
    },
    async listSessions(userId = DEFAULT_USER) {
      const { sql, args } = listChatsStatement(userId);
      return (db.prepare(sql).all(...args) as Record<string, unknown>[]).map(listedChat);
    },
    async renameSession(id: string, title: string, userId = DEFAULT_USER) {
      return renameChat(id, title, userId);
    },
    async deleteSession(id: string, userId = DEFAULT_USER) {
      return deleteChat(id, userId);
    },
    async getSession(id: string, userId = DEFAULT_USER) {
      return (db.prepare(`SELECT * FROM chat_sessions WHERE id = ? AND user_id = ?`).get(id, userId) as SessionRow | undefined) ?? null;
    },
    async addMessage(sessionId: string, { role, content }: { role: string; content: string }) {
      const id = randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO chat_messages (id, session_id, role, content, created_at) VALUES (?, ?, ?, ?, ?)`,
      ).run(id, sessionId, role, String(content), now);
      db.prepare(`UPDATE chat_sessions SET updated_at = ? WHERE id = ?`).run(now, sessionId);
      return db.prepare(`SELECT * FROM chat_messages WHERE id = ?`).get(id) as MessageRow;
    },
    async getMessages(sessionId: string, userId = DEFAULT_USER) {
      const { sql, args } = chatMessagesStatement(sessionId, userId);
      return db.prepare(sql).all(...args) as MessageRow[];
    },
  };
}
