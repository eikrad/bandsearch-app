import { resolve } from "node:path";
import type { Database } from "better-sqlite3";
import { listMigrations } from "./migrationFiles.js";

export type MigrationTarget =
  | { kind: "turso"; url: string; authToken: string }
  | { kind: "sqlite"; path: string };

/**
 * Which database a migration run touches. The flag decides, never the mere
 * presence of a URL: the root .env holds production's Turso URL, so inferring
 * the backend from it would send a plain `npm run migrate` to production, and
 * a missing URL would quietly turn `migrate:turso` into a local run (#382).
 *
 * The SQLite path is the server's: DATABASE_PATH against the repo root, where
 * the server is started from.
 */
export function resolveMigrationTarget({
  argv,
  env,
  rootDir,
}: {
  argv: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  rootDir: string;
}): MigrationTarget {
  if (env.PREFERENCE_STORE === "postgres" || env.DATABASE_URL) {
    throw new Error(
      "Postgres migrations were removed along with the Postgres adapter. "
      + "Set TURSO_DATABASE_URL and run `npm run migrate:turso`, or run without it for SQLite.",
    );
  }
  if (argv.includes("--turso")) {
    if (!env.TURSO_DATABASE_URL) throw new Error("TURSO_DATABASE_URL is required to run Turso migrations");
    return { kind: "turso", url: env.TURSO_DATABASE_URL, authToken: env.TURSO_AUTH_TOKEN ?? "" };
  }
  return { kind: "sqlite", path: resolve(rootDir, env.DATABASE_PATH || "bandsearch.db") };
}

/**
 * Records which migrations have run, so each is applied exactly once.
 *
 * Without it, re-running the script re-executes every file. `002` is
 * `CREATE TABLE IF NOT EXISTS` and shrugs that off, but `003` rebuilds
 * `saved_bands` by copying every row — unconditionally, on every run, growing
 * with the data.
 */
const LEDGER_DDL = "CREATE TABLE IF NOT EXISTS schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT NOT NULL);";

/** Tables of our own schema; the engine's internal ones do not count. */
const USER_TABLES_SQL =
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'libsql_%'";

export type MigrationBackend = {
  label: string;
  executeMultiple: (sql: string) => Promise<void>;
  tableNames: () => Promise<string[]>;
  appliedFilenames: () => Promise<Set<string>>;
  recordApplied: (filename: string) => Promise<void>;
};

/** Applies the pending migrations and resolves the filenames it applied. */
export async function applyPending(
  backend: MigrationBackend,
  log: (line: string) => void = console.log,
): Promise<string[]> {
  // A database with a schema but no ledger was built some other way — by the
  // SQLite adapters at boot, or before the ledger existed. Its state is
  // unknown, and replaying from 002 is not harmless: 003 rebuilds saved_bands
  // without note_edited and drops every user-edited flag. Refuse rather than guess.
  const tables = await backend.tableNames();
  if (tables.length > 0 && !tables.includes("schema_migrations")) {
    throw new Error(
      `${backend.label} has tables but no migration ledger (schema_migrations), `
      + "so it cannot tell which migrations it already has. Nothing was changed. "
      + "A local SQLite database brings its schema up itself when the server starts.",
    );
  }

  await backend.executeMultiple(LEDGER_DDL);
  const applied = await backend.appliedFilenames();

  const ran: string[] = [];
  for (const { filename, sql } of listMigrations()) {
    if (applied.has(filename)) continue;
    await backend.executeMultiple(sql);
    await backend.recordApplied(filename);
    log(`Migration applied (${backend.label}): ${filename}`);
    ran.push(filename);
  }
  if (ran.length === 0) log(`No pending migrations (${backend.label}).`);
  return ran;
}

export function sqliteMigrationBackend(db: Database, label: string): MigrationBackend {
  return {
    label,
    executeMultiple: async (sql) => {
      db.exec(sql);
    },
    tableNames: async () => (db.prepare(USER_TABLES_SQL).all() as { name: string }[]).map((r) => r.name),
    appliedFilenames: async () =>
      new Set((db.prepare("SELECT filename FROM schema_migrations").all() as { filename: string }[]).map((r) => r.filename)),
    recordApplied: async (filename) => {
      db.prepare("INSERT INTO schema_migrations (filename, applied_at) VALUES (?, ?)").run(filename, new Date().toISOString());
    },
  };
}

type LibsqlClient = {
  executeMultiple: (sql: string) => Promise<void>;
  execute: (
    stmt: string | { sql: string; args: (string | number)[] },
  ) => Promise<{ rows: ArrayLike<Record<string, unknown>> }>;
};

export function tursoMigrationBackend(client: LibsqlClient, label: string): MigrationBackend {
  return {
    label,
    executeMultiple: (sql) => client.executeMultiple(sql),
    tableNames: async () => Array.from((await client.execute(USER_TABLES_SQL)).rows, (r) => String(r.name)),
    appliedFilenames: async () => {
      const result = await client.execute("SELECT filename FROM schema_migrations");
      return new Set(Array.from(result.rows, (r) => String(r.filename)));
    },
    recordApplied: async (filename) => {
      await client.execute({
        sql: "INSERT INTO schema_migrations (filename, applied_at) VALUES (?, ?)",
        args: [filename, new Date().toISOString()],
      });
    },
  };
}
