import { test } from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import Database from "better-sqlite3";

import { applyPending, resolveMigrationTarget, sqliteMigrationBackend } from "../scripts/migrationRunner.js";
import { createSqliteUserRepository } from "../src/auth/userRepository.js";
import { createSqliteFeedbackRepository } from "../src/feedback/feedbackRepository.js";
import { createSqliteChatSessionRepository } from "../src/sessions/chatSessionRepository.js";
import { listMigrations } from "../scripts/migrationFiles.js";

const ROOT = "/repo";
const quiet = () => {};

// --- choosing the database ---

test("migrate without --turso targets the local SQLite file even when a Turso URL is configured", () => {
  const target = resolveMigrationTarget({
    argv: [],
    env: { TURSO_DATABASE_URL: "libsql://prod.example", TURSO_AUTH_TOKEN: "t" },
    rootDir: ROOT,
  });
  assert.deepEqual(target, { kind: "sqlite", path: resolve(ROOT, "bandsearch.db") });
});

test("migrate uses the server's DATABASE_PATH, resolved against the repo root", () => {
  const target = resolveMigrationTarget({ argv: [], env: { DATABASE_PATH: "data/local.db" }, rootDir: ROOT });
  assert.deepEqual(target, { kind: "sqlite", path: resolve(ROOT, "data/local.db") });
});

test("migrate --turso targets the configured Turso database", () => {
  const target = resolveMigrationTarget({
    argv: ["--turso"],
    env: { TURSO_DATABASE_URL: "libsql://prod.example", TURSO_AUTH_TOKEN: "t" },
    rootDir: ROOT,
  });
  assert.deepEqual(target, { kind: "turso", url: "libsql://prod.example", authToken: "t" });
});

test("migrate --turso without a Turso URL refuses instead of migrating SQLite", () => {
  assert.throws(
    () => resolveMigrationTarget({ argv: ["--turso"], env: {}, rootDir: ROOT }),
    /TURSO_DATABASE_URL/,
  );
});

test("migrate still refuses a Postgres configuration", () => {
  assert.throws(
    () => resolveMigrationTarget({ argv: [], env: { DATABASE_URL: "postgres://x" }, rootDir: ROOT }),
    /Postgres/,
  );
});

// --- running the migrations ---

function ledger(db: Database.Database): string[] {
  return (db.prepare("SELECT filename FROM schema_migrations ORDER BY filename").all() as { filename: string }[]).map(
    (r) => r.filename,
  );
}

test("a fresh database receives every migration once, and a second run applies nothing", async () => {
  const db = new Database(":memory:");
  const all = listMigrations().map((m) => m.filename);

  assert.deepEqual(await applyPending(sqliteMigrationBackend(db, "test"), quiet), all);
  assert.deepEqual(ledger(db), all);
  assert.deepEqual(await applyPending(sqliteMigrationBackend(db, "test"), quiet), []);
});

test("an existing database without a migration ledger is refused and left untouched", async () => {
  // The shape the SQLite adapters leave behind: schema brought up at boot,
  // no ledger. Replaying 003 here would rebuild saved_bands without note_edited.
  const db = new Database(":memory:");
  db.exec(`
    CREATE TABLE saved_bands (id TEXT PRIMARY KEY, note TEXT NOT NULL DEFAULT '', note_edited INTEGER NOT NULL DEFAULT 0);
    INSERT INTO saved_bands (id, note, note_edited) VALUES ('b1', 'my words', 1);
  `);

  await assert.rejects(applyPending(sqliteMigrationBackend(db, "test"), quiet), /no migration ledger/);

  const row = db.prepare("SELECT note_edited FROM saved_bands WHERE id = 'b1'").get() as { note_edited: number };
  assert.equal(row.note_edited, 1);
  const ledgerTable = db.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").get();
  assert.equal(ledgerTable, undefined);
});

test("opening a ledger-managed SQLite database also records the chat card upgrade", async () => {
  const db = new Database(":memory:");
  const backend = sqliteMigrationBackend(db, "test");
  const upgrade = "007_chat_cards.sql";
  db.exec("CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const migration of listMigrations().filter((m) => m.filename < upgrade)) {
    db.exec(migration.sql);
    await backend.recordApplied(migration.filename);
  }
  createSqliteChatSessionRepository({ db });
  assert.ok(ledger(db).includes(upgrade));
  await applyPending(backend, quiet);
  db.close();
});

test("opening a ledger-managed SQLite database also records the chat rename upgrade", async () => {
  const db = new Database(":memory:");
  const backend = sqliteMigrationBackend(db, "test");
  const upgrade = "008_chat_renamed_at.sql";
  assert.ok(listMigrations().some((m) => m.filename === upgrade), "the migration Turso runs exists");
  db.exec("CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const migration of listMigrations().filter((m) => m.filename < upgrade)) {
    db.exec(migration.sql);
    await backend.recordApplied(migration.filename);
  }
  createSqliteChatSessionRepository({ db });
  assert.ok(ledger(db).includes(upgrade));
  const columns = db.prepare("PRAGMA table_info(chat_sessions)").all() as Array<{ name: string }>;
  assert.ok(columns.some((c) => c.name === "renamed_at"));
  assert.deepEqual(await applyPending(backend, quiet), ["010_eval_opt_out.sql"]);
  assert.deepEqual(await applyPending(backend, quiet), []);
  db.close();
});

test("migrate after account startup preserves users and skips completed column upgrades", async () => {
  for (const alreadyBooted of [false, true]) {
    const db = new Database(":memory:");
    const backend = sqliteMigrationBackend(db, "test");
    db.exec("CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
    for (const migration of listMigrations().filter((m) => m.filename < "005")) {
      db.exec(migration.sql);
      await backend.recordApplied(migration.filename);
    }
    if (alreadyBooted) db.exec("ALTER TABLE users ADD COLUMN disabled_at TEXT");
    const users = createSqliteUserRepository({ db });
    const { id } = await users.create({ email: "one@x.com", displayName: "One", passwordHash: "h", recoveryCodeHash: "r" });
    await users.setDisabled(id, true);
    await users.setEvalOptOut(id, true);
    assert.ok(ledger(db).includes("010_eval_opt_out.sql"));
    await applyPending(backend, quiet);
    assert.ok((await users.findById(id))?.disabledAt);
    assert.ok((await createSqliteUserRepository({ db }).findById(id))?.evalOptedOutAt);
    assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'idx_invites_email'").get());
    assert.deepEqual(await applyPending(backend, quiet), []);
    db.close();
  }
});

test("feedback stored after startup survives a later migrate", async () => {
  const db = new Database(":memory:");
  const backend = sqliteMigrationBackend(db, "test");
  db.exec("CREATE TABLE schema_migrations (filename TEXT PRIMARY KEY, applied_at TEXT NOT NULL)");
  for (const migration of listMigrations().filter((m) => m.filename < "005")) {
    db.exec(migration.sql);
    await backend.recordApplied(migration.filename);
  }
  createSqliteUserRepository({ db });
  const feedback = createSqliteFeedbackRepository({ db });
  await feedback.upsert({
    id: "f1", eventId: "e1", userId: "u1", feedbackType: "good", query: "doom",
    mode: "fresh", obscurityTarget: null, bandNames: ["Alcest"], createdAt: "2026-12-01T00:00:00.000Z",
  });
  await applyPending(backend, quiet);
  assert.equal((await feedback.listSince("2000-01-01")).length, 1);
  db.close();
});
