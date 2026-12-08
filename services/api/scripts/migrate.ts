// Applies pending schema migrations.
//   npm run migrate        --workspace @bandsearch/api   local SQLite (DATABASE_PATH)
//   npm run migrate:turso  --workspace @bandsearch/api   Turso (TURSO_DATABASE_URL)
//
// Reads the repo-root .env, the same file as the server and the admin CLI.

import { config as dotenvConfig } from "dotenv";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import { createClient } from "@libsql/client";
import {
  applyPending,
  resolveMigrationTarget,
  sqliteMigrationBackend,
  tursoMigrationBackend,
} from "./migrationRunner.js";

const rootDir = resolve(__dirname, "../../..");
dotenvConfig({ path: resolve(rootDir, ".env") });

/**
 * SQLite needs migrations too, despite creating its tables at boot.
 *
 * `createPreferenceRepository` uses `CREATE TABLE IF NOT EXISTS`, which is a
 * no-op against a database that already exists — so a schema change that alters
 * an existing column (like making `rating` nullable) never reaches it. That is
 * how #164 would have shipped working only on fresh databases.
 */
async function runMigrations(): Promise<void> {
  const target = resolveMigrationTarget({ argv: process.argv.slice(2), env: process.env, rootDir });

  if (target.kind === "turso") {
    const client = createClient({ url: target.url, authToken: target.authToken });
    try {
      await applyPending(tursoMigrationBackend(client, "turso"));
    } finally {
      client.close();
    }
    return;
  }

  const db = new Database(target.path);
  try {
    await applyPending(sqliteMigrationBackend(db, `sqlite:${target.path}`));
  } finally {
    db.close();
  }
}

runMigrations().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
