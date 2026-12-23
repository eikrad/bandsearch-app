import { writeStructuredLog } from "../http/structuredLog.js";
import { EVAL_PURGE_REFUSALS } from "./evalPurge.js";

type LogEntry = Record<string, unknown>;
type ErrorLogger = { error?: (entry: LogEntry) => unknown };

// Error objects can carry stored text or paths in any field, so only values
// from this list reach the log. Extended SQLite codes are cut to their base.
const KNOWN_CODES = [
  "SQLITE_BUSY", "SQLITE_LOCKED", "SQLITE_READONLY", "SQLITE_IOERR", "SQLITE_CORRUPT", "SQLITE_NOTADB",
  "SQLITE_CANTOPEN", "SQLITE_FULL", "SQLITE_PERM", "SQLITE_AUTH", "SQLITE_CONSTRAINT", "SQLITE_SCHEMA",
  "SQLITE_PROTOCOL", "SQLITE_NOMEM", "SQLITE_ERROR",
  "EACCES", "EPERM", "EROFS", "EIO", "ELOOP", "ENAMETOOLONG", "EMFILE", "ENFILE", "EBUSY",
];

const FAILED = "expired eval records could not be deleted; the next daily run tries again";

/** Only text and codes written in this repository, whatever the error holds. */
function describeFailure(error: unknown): { message: string; code: string } {
  try {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (typeof code !== "string") return { message: FAILED, code: "unknown" };
    const refusal = Object.entries(EVAL_PURGE_REFUSALS).find(([known]) => code === known);
    if (refusal) return { message: refusal[1], code: refusal[0] };
    return { message: FAILED, code: KNOWN_CODES.find((known) => code === known || code.startsWith(`${known}_`)) ?? "unknown" };
  } catch {
    return { message: FAILED, code: "unknown" };
  }
}

/** Reports a failed purge. Never throws, whatever the error or the logs do. */
export async function reportEvalPurgeFailure(error: unknown, logger?: ErrorLogger): Promise<void> {
  const entry = { component: "eval_retention", ...describeFailure(error) };
  try {
    if (logger?.error) {
      // A copy: the logger may alter it, and the server log may still need ours.
      await logger.error({ ...entry });
      return;
    }
  } catch {
    // The server log below takes over from a logger that failed.
  }
  try {
    writeStructuredLog("error", entry);
  } catch {
    // Nowhere left to report to, and the API must keep running.
  }
}
