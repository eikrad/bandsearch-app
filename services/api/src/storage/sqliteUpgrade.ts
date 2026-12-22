import type { Database } from "better-sqlite3";

/** Boot upgrades also count for CLI-managed files. Older servers may have
 * added a column without recording it. Never start a ledger on a legacy file. */
export function addSqliteColumn(db: Database, table: string, column: string, definition: string, migration?: string) {
  db.transaction(() => {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    if (!columns.some((c) => c.name === column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
    if (migration) recordSqliteMigration(db, migration);
  })();
}

export function recordSqliteMigration(db: Database, migration: string) {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) {
    db.prepare("INSERT OR IGNORE INTO schema_migrations (filename, applied_at) VALUES (?, ?)").run(migration, new Date().toISOString());
  }
}
