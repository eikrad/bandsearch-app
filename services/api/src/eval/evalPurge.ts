import { setTimeout as sleep } from "node:timers/promises";
import SqliteDatabase, { type Database } from "better-sqlite3";

// better-sqlite3 blocks the event loop while it waits for a lock, so each wait
// is short and requests get their turn between the attempts.
const LOCK_WAIT_MS = 1000;
const LOCK_ATTEMPTS = 3;
const LOCK_PAUSE_MS = 250;

const REFUSALS = {
  EVAL_DATABASE_IS_REPLICA:
    "expired eval records were not deleted: DATABASE_PATH and TURSO_SYNC_PATH lead to the same file; give each its own",
  EVAL_DATABASE_NOT_RECOGNISED:
    "expired eval records were not deleted: the tables at DATABASE_PATH are not the ones the eval store creates",
} as const;

/** A purge that must not happen. Codes and messages are fixed, so safe to log. */
export class EvalPurgeRefusedError extends Error {
  override name = "EvalPurgeRefusedError";
  constructor(readonly code: keyof typeof REFUSALS) {
    super(REFUSALS[code]);
  }
}

// What every eval store and migration so far has created. Further columns are
// fine; a missing or differently typed one means the table is not ours.
const EVENT_COLUMNS = {
  id: "TEXT", session_id: "TEXT", query: "TEXT", mode: "TEXT", obscurity_target: "TEXT", pipeline_version: "TEXT",
  brave_hit_count: "INTEGER", extracted_count: "INTEGER", verified_count: "INTEGER", reflection_triggered: "INTEGER",
  search_budget_used: "INTEGER", recommendation_count: "INTEGER", created_at: "TEXT",
};
const SCORE_COLUMNS = {
  id: "TEXT", event_id: "TEXT", band_name: "TEXT", listeners: "INTEGER", obscurity_tier: "TEXT", source_quality: "TEXT",
  citation_support_rate: "REAL", generic_why_flag: "INTEGER", relevance: "REAL", obscurity_fit: "REAL",
  evidence_quality: "REAL", discovery_value: "REAL", judge_reasoning: "TEXT", judge_prompt_hash: "TEXT",
  model_id: "TEXT", created_at: "TEXT",
};

function hasColumns(db: Database, table: string, expected: Record<string, string>): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string; type: string }[];
  const types = new Map(columns.map((column) => [column.name, column.type.toUpperCase()]));
  return Object.entries(expected).every(([name, type]) => types.get(name) === type);
}

function refersToEvents(db: Database, table: string): boolean {
  const references = db.prepare(`PRAGMA foreign_key_list(${table})`).all() as { table: string; from: string; to: string }[];
  return references.some(({ table: parent, from, to }) =>
    parent === "recommendation_events" && from === "event_id" && to === "id");
}

/** The cutoff is compared as text, which only works for dates as toISOString() writes them. */
function hasOnlyIsoDates(db: Database): boolean {
  return !db.prepare(
    "SELECT 1 FROM recommendation_events WHERE created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', created_at) LIMIT 1",
  ).get();
}

/**
 * Overwrites deleted search texts, which otherwise stay readable in the file.
 * Set it before writing, not just before deleting: SQLite also leaves copies
 * behind when it moves rows between pages.
 */
export function eraseDeletedContent(db: Database) {
  db.pragma("secure_delete = ON");
}

/**
 * Runs a purge, again after a pause if another connection holds a lock. Gives
 * up with the lock's error, or with 0 once `isClosed` says the store is gone.
 */
export async function retryWhileLocked(purge: () => number, isClosed: () => boolean): Promise<number> {
  for (let attempt = 1; !isClosed(); attempt += 1) {
    try {
      return purge();
    } catch (error) {
      if (!isLocked(error) || attempt === LOCK_ATTEMPTS) throw error;
    }
    await sleep(LOCK_PAUSE_MS, undefined, { ref: false });
  }
  return 0;
}

function isLocked(error: unknown): boolean {
  return error instanceof SqliteDatabase.SqliteError && error.code.startsWith("SQLITE_BUSY");
}

/**
 * Deletes events created before `cutoffIso` with everything that refers to
 * them, and returns how many events went. Refuses a database whose tables only
 * share their names with ours: deleting cannot be undone.
 */
export function purgeExpiredEvalEvents(db: Database, cutoffIso: string): number {
  // The connection may also serve the eval store's writes, which keep their
  // own timeout. All of this is synchronous, so none can run in between.
  const usualWait = Number(db.pragma("busy_timeout", { simple: true }));
  db.pragma(`busy_timeout = ${LOCK_WAIT_MS}`);
  try {
    return deleteExpiredEvents(db, cutoffIso);
  } finally {
    db.pragma(`busy_timeout = ${usualWait}`);
  }
}

function deleteExpiredEvents(db: Database, cutoffIso: string): number {
  // An account database that never recorded eval data has no eval tables.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'recommendation_events'").get()) return 0;
  eraseDeletedContent(db);
  return db.transaction(() => {
    const recognised = hasColumns(db, "recommendation_events", EVENT_COLUMNS)
      && hasColumns(db, "band_eval_scores", SCORE_COLUMNS)
      && refersToEvents(db, "band_eval_scores")
      && hasOnlyIsoDates(db);
    if (!recognised) throw new EvalPurgeRefusedError("EVAL_DATABASE_NOT_RECOGNISED");

    // Until #307 the eval store kept feedback itself, tied to its events by a
    // foreign key. Today's table of the same name is account data without one.
    const children = refersToEvents(db, "recommendation_feedback")
      ? ["band_eval_scores", "recommendation_feedback"]
      : ["band_eval_scores"];
    // Children first: better-sqlite3 enforces foreign keys by default and the
    // references do not cascade, so one leftover child row would undo the purge.
    for (const table of children) {
      db.prepare(
        `DELETE FROM ${table} WHERE event_id IN (SELECT id FROM recommendation_events WHERE created_at < ?)`,
      ).run(cutoffIso);
    }
    return db.prepare("DELETE FROM recommendation_events WHERE created_at < ?").run(cutoffIso).changes;
  }).immediate();
}
