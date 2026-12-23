import { setTimeout as sleep } from "node:timers/promises";
import SqliteDatabase, { type Database } from "better-sqlite3";

// better-sqlite3 blocks the event loop while it waits for a lock, so each wait
// is short and requests get their turn between the attempts.
const LOCK_WAIT_MS = 1000;
const LOCK_ATTEMPTS = 3;
const LOCK_PAUSE_MS = 250;

/** What an operator reads about a refused purge, by error code. */
export const EVAL_PURGE_REFUSALS = {
  EVAL_DATABASE_IS_REPLICA:
    "expired eval records were not deleted: DATABASE_PATH and TURSO_SYNC_PATH lead to the same file; give each its own",
  EVAL_DATABASE_NOT_RECOGNISED:
    "expired eval records were not deleted: the tables at DATABASE_PATH are not the ones the eval store creates",
  EVAL_DATES_INVALID:
    "expired eval records were not deleted: at least one record at DATABASE_PATH has a date in an unknown format",
} as const;

/** A purge that must not happen. Reports take the text from its code. */
export class EvalPurgeRefusedError extends Error {
  override name = "EvalPurgeRefusedError";
  constructor(readonly code: keyof typeof EVAL_PURGE_REFUSALS) {
    super(EVAL_PURGE_REFUSALS[code]);
  }
}

// Every table shape that eval stores and migrations have created: names,
// declared types, NOT NULL and primary keys. Foreign keys, other tables that
// refer to these and triggers are checked below. Indexes, unique constraints and
// defaults are not. Anything else is refused, because the purge deletes for
// good: whoever changes one of these tables must add its new shape here.
const EVENTS = [
  "id TEXT PRIMARY KEY", "session_id TEXT", "query TEXT NOT NULL", "mode TEXT NOT NULL", "obscurity_target TEXT",
  "pipeline_version TEXT NOT NULL", "brave_hit_count INTEGER NOT NULL", "extracted_count INTEGER NOT NULL",
  "verified_count INTEGER NOT NULL", "reflection_triggered INTEGER NOT NULL", "search_budget_used INTEGER NOT NULL",
  "recommendation_count INTEGER NOT NULL", "created_at TEXT NOT NULL",
];
// A score goes with its event, whatever its own created_at says.
const SCORES = [
  "id TEXT PRIMARY KEY", "event_id TEXT NOT NULL", "band_name TEXT NOT NULL", "listeners INTEGER", "obscurity_tier TEXT",
  "source_quality TEXT", "citation_support_rate REAL", "generic_why_flag INTEGER", "relevance REAL", "obscurity_fit REAL",
  "evidence_quality REAL", "discovery_value REAL", "judge_reasoning TEXT", "judge_prompt_hash TEXT", "model_id TEXT",
  "created_at TEXT NOT NULL",
];
// Until #307 feedback was eval data. It goes with its event, or by its own date
// if an earlier version deleted only the event.
const LEGACY_FEEDBACK = [
  "id TEXT PRIMARY KEY", "event_id TEXT NOT NULL", "user_id TEXT NOT NULL", "feedback_type TEXT NOT NULL",
  "created_at TEXT NOT NULL",
];
// Today's feedback is account data with its own retention and stays.
const ACCOUNT_FEEDBACK = [
  "id TEXT PRIMARY KEY", "event_id TEXT NOT NULL", "user_id TEXT", "feedback_type TEXT NOT NULL", "query TEXT NOT NULL",
  "mode TEXT NOT NULL", "obscurity_target TEXT", "band_names TEXT NOT NULL", "created_at TEXT NOT NULL",
];
const SCORES_REFERENCE = "band_eval_scores.event_id -> recommendation_events.id NO ACTION NO ACTION";
/** The first eval store created feedback without it. */
const LEGACY_FEEDBACK_REFERENCE = "recommendation_feedback.event_id -> recommendation_events.id NO ACTION NO ACTION";
const TABLES = "('recommendation_events', 'band_eval_scores', 'recommendation_feedback')";

const sameSet = (actual: string[], expected: string[]) =>
  actual.length === expected.length && expected.every((entry) => actual.includes(entry));

function columnsOf(db: Database, table: string): string[] {
  const columns = db.prepare(`PRAGMA table_xinfo(${table})`).all() as
    { name: string; type: string; notnull: number; pk: number }[];
  return columns.map(({ name, type, notnull, pk }) =>
    `${name} ${type}${notnull ? " NOT NULL" : ""}${pk ? " PRIMARY KEY" : ""}`);
}

/** All foreign keys from or to our tables, one entry per column. */
function referencesAround(db: Database): string[] {
  return db.prepare(`
    SELECT child.name || '.' || fk."from" || ' -> ' || fk."table" || '.' || ifnull(fk."to", '?')
      || ' ' || fk.on_delete || ' ' || fk.on_update
    FROM sqlite_master AS child JOIN pragma_foreign_key_list(child.name) AS fk
    WHERE child.type = 'table' AND (lower(child.name) IN ${TABLES} OR lower(fk."table") IN ${TABLES})
  `).pluck().all() as string[];
}

function hasTriggers(db: Database): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'trigger' AND lower(tbl_name) IN ${TABLES}`).get();
}

/** Old feedback whose event an earlier version already deleted. */
const ORPHANED = "NOT EXISTS (SELECT 1 FROM recommendation_events WHERE id = event_id COLLATE BINARY)";

/** The cutoff is compared as text, which only works for dates as toISOString() writes them. */
function hasOnlyIsoDates(db: Database, table: string, where = "TRUE"): boolean {
  return !db.prepare(`
    SELECT 1 FROM ${table} WHERE ${where}
    AND (created_at IS NULL OR created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', created_at)) LIMIT 1
  `).get();
}

/** Refuses a database that eval did not create or whose dates cannot be compared. */
function recogniseEvalTables(db: Database): { hasLegacyFeedback: boolean } {
  const feedback = columnsOf(db, "recommendation_feedback");
  const legacy = sameSet(feedback, LEGACY_FEEDBACK);
  const references = referencesAround(db);
  const recognised = sameSet(columnsOf(db, "recommendation_events"), EVENTS)
    && sameSet(columnsOf(db, "band_eval_scores"), SCORES)
    && (legacy || feedback.length === 0 || sameSet(feedback, ACCOUNT_FEEDBACK))
    && (sameSet(references, [SCORES_REFERENCE])
      || (legacy && sameSet(references, [SCORES_REFERENCE, LEGACY_FEEDBACK_REFERENCE])))
    && !hasTriggers(db);
  if (!recognised) throw new EvalPurgeRefusedError("EVAL_DATABASE_NOT_RECOGNISED");
  const comparable = hasOnlyIsoDates(db, "recommendation_events")
    && (!legacy || hasOnlyIsoDates(db, "recommendation_feedback", ORPHANED));
  if (!comparable) throw new EvalPurgeRefusedError("EVAL_DATES_INVALID");
  return { hasLegacyFeedback: legacy };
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
    const { hasLegacyFeedback } = recogniseEvalTables(db);
    // Orphans have only their own date to go by.
    if (hasLegacyFeedback) {
      db.prepare(`DELETE FROM recommendation_feedback WHERE created_at < ? AND ${ORPHANED}`).run(cutoffIso);
    }
    // Children first: better-sqlite3 enforces foreign keys by default and the
    // references do not cascade, so one leftover child row would undo the purge.
    for (const table of hasLegacyFeedback ? ["band_eval_scores", "recommendation_feedback"] : ["band_eval_scores"]) {
      db.prepare(
        // BINARY, because a column's own collation could match other events too.
        `DELETE FROM ${table} WHERE event_id COLLATE BINARY IN (SELECT id FROM recommendation_events WHERE created_at < ?)`,
      ).run(cutoffIso);
    }
    return db.prepare("DELETE FROM recommendation_events WHERE created_at < ?").run(cutoffIso).changes;
  }).immediate();
}
