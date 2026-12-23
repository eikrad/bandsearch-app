import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import Database from "better-sqlite3";
import {
  createNoOpEvalRepository,
  purgeExpiredEvalEvents,
  type EvalRepository,
} from "./evalRepository.js";

// better-sqlite3 blocks the event loop while it waits for a lock, so each wait
// is short and requests get their turn between the attempts.
const LOCK_WAIT_MS = 1000;
const LOCK_ATTEMPTS = 3;
const LOCK_PAUSE_MS = 250;

/** A purge that must not happen. The message is safe to log. */
export class EvalPurgeRefusedError extends Error {
  override name = "EvalPurgeRefusedError";
  readonly code = "EVAL_DATABASE_IS_REPLICA";
}

export type RetiredEvalRepositoryOptions = {
  /** Exactly as better-sqlite3 opens it: without surrounding spaces. */
  databasePath: string;
  /** The turso-sync replica. Opening it with better-sqlite3 loses its data. */
  replicaPath?: string;
  /** Aborted when the storage closes; no file is opened after that. */
  closeSignal: AbortSignal;
};

/**
 * The eval store while eval is off. It records and returns nothing, but the
 * retention promise still holds for what an earlier run stored (#429): purging
 * works on the database file if there is one, and never creates it.
 */
export function createRetiredEvalRepository(
  { databasePath, replicaPath, closeSignal }: RetiredEvalRepositoryOptions,
): EvalRepository {
  const purgeOnce = (cutoffIso: string) => {
    // Unlike existsSync, this throws when the file cannot be examined.
    if (!statSync(databasePath, { throwIfNoEntry: false })) return 0;
    if (replicaPath && isSameFile(databasePath, replicaPath)) {
      throw new EvalPurgeRefusedError(
        "expired eval records were not deleted: DATABASE_PATH and TURSO_SYNC_PATH lead to the same file; give each its own",
      );
    }
    const db = new Database(databasePath, { fileMustExist: true, timeout: LOCK_WAIT_MS });
    try {
      return purgeExpiredEvalEvents(db, cutoffIso);
    } finally {
      db.close();
    }
  };

  return {
    ...createNoOpEvalRepository(),
    async purgeEventsOlderThan(cutoffIso) {
      for (let attempt = 1; !closeSignal.aborted; attempt += 1) {
        try {
          return purgeOnce(cutoffIso);
        } catch (error) {
          if (!isLocked(error) || attempt === LOCK_ATTEMPTS) throw error;
        }
        await sleep(LOCK_PAUSE_MS, undefined, { ref: false });
      }
      return 0;
    },
  };
}

function isLocked(error: unknown): boolean {
  return error instanceof Database.SqliteError && error.code.startsWith("SQLITE_BUSY");
}

/** Compares what the paths lead to, so links are caught as well. */
function isSameFile(first: string, second: string): boolean {
  if (resolve(first) === resolve(second)) return true;
  const a = statSync(first, { bigint: true, throwIfNoEntry: false });
  const b = statSync(second, { bigint: true, throwIfNoEntry: false });
  if (!a || !b) return false;
  return (a.dev === b.dev && a.ino === b.ino) || realpathSync(first) === realpathSync(second);
}
