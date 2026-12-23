import { realpathSync, statSync } from "node:fs";
import { resolve } from "node:path";
import Database from "better-sqlite3";
import { EvalPurgeRefusedError, purgeExpiredEvalEvents, retryWhileLocked } from "./evalPurge.js";
import { createNoOpEvalRepository, type EvalRepository } from "./evalRepository.js";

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
      throw new EvalPurgeRefusedError("EVAL_DATABASE_IS_REPLICA");
    }
    const db = new Database(databasePath, { fileMustExist: true });
    try {
      return purgeExpiredEvalEvents(db, cutoffIso);
    } finally {
      db.close();
    }
  };

  return {
    ...createNoOpEvalRepository(),
    purgeEventsOlderThan: (cutoffIso) =>
      retryWhileLocked(() => purgeOnce(cutoffIso), () => closeSignal.aborted),
  };
}

/** Compares what the paths lead to, so links are caught as well. */
function isSameFile(first: string, second: string): boolean {
  if (resolve(first) === resolve(second)) return true;
  const a = statSync(first, { bigint: true, throwIfNoEntry: false });
  const b = statSync(second, { bigint: true, throwIfNoEntry: false });
  if (!a || !b) return false;
  return (a.dev === b.dev && a.ino === b.ino) || realpathSync(first) === realpathSync(second);
}
