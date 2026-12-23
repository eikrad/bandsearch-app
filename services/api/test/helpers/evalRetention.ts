import path from "node:path";
import Database from "better-sqlite3";
import type { StorageConfig } from "../../src/storage/createStorage.js";

export type LogEntry = Record<string, unknown>;

/** Lets a purge that was started but not awaited finish. */
export const settle = () => new Promise((resolve) => setImmediate(resolve));

export function captureErrors() {
  const entries: LogEntry[] = [];
  return { entries, logger: { warn() {}, error: (entry: LogEntry) => { entries.push(entry); } } };
}

export const configFor = (preferenceStore: string, directory: string): StorageConfig => ({
  preferenceStore,
  databasePath: path.join(directory, "local.db"),
  tursoDatabaseUrl: preferenceStore === "turso" ? `file:${path.join(directory, "turso.db")}` : undefined,
  tursoSyncPath: path.join(directory, "replica.db"),
});

/** Reads one column over a connection of its own, past the code under test. */
export function stored(databasePath: string | undefined, table: string, column = "id"): unknown[] {
  const db = new Database(databasePath, { readonly: true });
  try {
    return db.prepare(`SELECT ${column} FROM ${table} ORDER BY ${column}`).pluck().all();
  } finally {
    db.close();
  }
}
