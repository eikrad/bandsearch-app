import { addSqliteColumn } from "../storage/sqliteUpgrade.js";
import { ensureInviteSchema } from "./inviteRepository.js";
import { randomUUID } from "crypto";
import { SET_EVAL_OPT_OUT, normalizeEmail, publicUser, rowToUser } from "./userModel.js";

export type User = {
  id: string;
  email: string;
  displayName: string;
  passwordHash: string;
  recoveryCodeHash: string;
  createdAt: string;
  /** ISO time an operator switched the account off; null while it is active. */
  disabledAt: string | null;
  /** null: automatic quality checks are allowed. undefined: the database lacks migration 010, so unknown. */
  evalOptedOutAt: string | null | undefined;
};

export type PublicUser = Pick<User, "id" | "email" | "displayName" | "createdAt">;

export type CreateUserInput = {
  email: string;
  displayName: string;
  passwordHash: string;
  recoveryCodeHash: string;
};

export type UpdatePasswordInput = {
  passwordHash: string;
  recoveryCodeHash: string;
};

export type UserRepository = {
  countUsers(): Promise<number>;
  create(input: CreateUserInput): Promise<PublicUser>;
  findByEmail(email: string): Promise<User | null>;
  findById(id: string): Promise<User | null>;
  updatePassword(id: string, input: UpdatePasswordInput): Promise<{ ok: true } | { ok: false; error: string }>;
  getFirstUser(): Promise<User | null>;
  /** These updates return false if the account no longer exists. */
  setEvalOptOut(id: string, optedOut: boolean): Promise<boolean>;
  setDisabled(id: string, disabled: boolean): Promise<boolean>;
};

export function logSharedInstanceNotice(userCount: number): void {
  if (userCount === 2) {
    console.info(
      "This instance now has two accounts. If you host it for others outside purely personal or household use, " +
      "you are the data controller. Explain your lawful basis, publish your privacy contact, " +
      "respond to rights requests and report qualifying data breaches. " +
      "Read the privacy policy in Settings → Privacy & data (#/privacy): " +
      "https://github.com/eikrad/bandsearch-app/blob/main/apps/desktop/src/ui/privacyPolicyText.ts",
    );
  }
}

export function createInMemoryUserRepository(): UserRepository {
  const users = new Map<string, User>();

  return {
    async countUsers() {
      return users.size;
    },

    async create({ email, displayName, passwordHash, recoveryCodeHash }) {
      const key = normalizeEmail(email);
      if (users.has(key)) throw new Error("email already registered");
      const user: User = {
        id: randomUUID(),
        email: key,
        displayName,
        passwordHash,
        recoveryCodeHash,
        createdAt: new Date().toISOString(),
        disabledAt: null,
        evalOptedOutAt: null,
      };
      users.set(key, user);
      logSharedInstanceNotice(users.size);
      return publicUser(user);
    },

    async findByEmail(email) {
      const user = users.get(normalizeEmail(email));
      return user ? { ...user } : null;
    },

    async findById(id) {
      for (const user of users.values()) {
        if (user.id === id) return { ...user };
      }
      return null;
    },

    async updatePassword(id, { passwordHash, recoveryCodeHash }) {
      for (const [key, user] of users.entries()) {
        if (user.id === id) {
          users.set(key, { ...user, passwordHash, recoveryCodeHash });
          return { ok: true };
        }
      }
      return { ok: false, error: "user not found" };
    },

    async getFirstUser() {
      const first = users.values().next().value;
      return first ? { ...first } : null;
    },

    async setEvalOptOut(id, optedOut) {
      for (const user of users.values()) {
        if (user.id === id) {
          user.evalOptedOutAt = optedOut ? user.evalOptedOutAt ?? new Date().toISOString() : null;
          return true;
        }
      }
      return false;
    },

    async setDisabled(id, disabled) {
      for (const [key, user] of users.entries()) {
        if (user.id === id) {
          users.set(key, { ...user, disabledAt: disabled ? new Date().toISOString() : null });
          return true;
        }
      }
      return false;
    },
  };
}

export function createSqliteUserRepository({ db }: { db: import("better-sqlite3").Database }): UserRepository {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      display_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      recovery_code_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      disabled_at TEXT
    );
  `);
  // Migration 005 also creates the invite table and its index.
  ensureInviteSchema(db);
  addSqliteColumn(db, "users", "disabled_at", "TEXT", "005_closed_beta_invites.sql");
  addSqliteColumn(db, "users", "eval_opted_out_at", "TEXT", "010_eval_opt_out.sql");

  return {
    countUsers() {
      return Promise.resolve((db.prepare("SELECT COUNT(*) as n FROM users").get() as { n: number }).n);
    },

    create({ email, displayName, passwordHash, recoveryCodeHash }) {
      const id = randomUUID();
      const normalizedEmail = normalizeEmail(email);
      const createdAt = new Date().toISOString();
      try {
        const count = db.transaction(() => {
          db.prepare(
            "INSERT INTO users (id, email, display_name, password_hash, recovery_code_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
          ).run(id, normalizedEmail, displayName, passwordHash, recoveryCodeHash, createdAt);
          return db.prepare("SELECT COUNT(*) FROM users").pluck().get() as number;
        })();
        logSharedInstanceNotice(count);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("UNIQUE constraint failed")) return Promise.reject(new Error("email already registered"));
        return Promise.reject(err);
      }
      return Promise.resolve({ id, email: normalizedEmail, displayName, createdAt });
    },

    findByEmail(email) {
      const row = db.prepare("SELECT * FROM users WHERE email = ?").get(normalizeEmail(email)) as
        | Record<string, unknown>
        | undefined;
      return Promise.resolve(row ? rowToUser(row) : null);
    },

    findById(id) {
      const row = db.prepare("SELECT * FROM users WHERE id = ?").get(id) as Record<string, unknown> | undefined;
      return Promise.resolve(row ? rowToUser(row) : null);
    },

    updatePassword(id, { passwordHash, recoveryCodeHash }) {
      const result = db
        .prepare("UPDATE users SET password_hash = ?, recovery_code_hash = ? WHERE id = ?")
        .run(passwordHash, recoveryCodeHash, id);
      if (result.changes === 0) return Promise.resolve({ ok: false, error: "user not found" });
      return Promise.resolve({ ok: true });
    },

    getFirstUser() {
      const row = db.prepare("SELECT * FROM users LIMIT 1").get() as Record<string, unknown> | undefined;
      return Promise.resolve(row ? rowToUser(row) : null);
    },

    setEvalOptOut(id, optedOut) {
      const result = db.prepare(SET_EVAL_OPT_OUT).run(Number(optedOut), new Date().toISOString(), id);
      return Promise.resolve(result.changes > 0);
    },

    setDisabled(id, disabled) {
      const result = db
        .prepare("UPDATE users SET disabled_at = ? WHERE id = ?")
        .run(disabled ? new Date().toISOString() : null, id);
      return Promise.resolve(result.changes > 0);
    },
  };
}
