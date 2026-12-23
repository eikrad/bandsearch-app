import { writeStructuredLog } from "../http/structuredLog.js";
import { EvalPurgeRefusedError } from "./evalPurge.js";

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

function describeFailure(error: unknown): LogEntry {
  const report = (code: string, message = "expired eval records could not be deleted; the next daily run tries again") =>
    ({ component: "eval_retention", message, code });
  try {
    if (error instanceof EvalPurgeRefusedError) return report(error.code, error.message);
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (typeof code !== "string") return report("unknown");
    return report(KNOWN_CODES.find((known) => code === known || code.startsWith(`${known}_`)) ?? "unknown");
  } catch {
    return report("unknown");
  }
}

/** Reports a failed purge. Never throws, whatever the error or the logger does. */
export async function reportEvalPurgeFailure(error: unknown, logger?: ErrorLogger): Promise<void> {
  const entry = describeFailure(error);
  try {
    if (logger?.error) {
      await logger.error(entry);
      return;
    }
  } catch {
    // The server log below takes over from a logger that failed.
  }
  writeStructuredLog("error", entry);
}
