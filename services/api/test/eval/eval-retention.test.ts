import test from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../../src/app.js";
import { createInMemoryEvalRepository } from "../../src/eval/evalRepository.js";

type LogEntry = Record<string, unknown>;

/** Lets a purge that was started but not awaited finish. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

function captureErrors() {
  const entries: LogEntry[] = [];
  return { entries, logger: { warn() {}, error: (entry: LogEntry) => { entries.push(entry); } } };
}

test("a failed purge is reported without the stored search text or the file path", async () => {
  const { entries, logger } = captureErrors();
  const failure = Object.assign(new Error("cannot delete 'slowcore for a sad week' in /home/user/eval.db"), { code: "SQLITE_IOERR" });

  createApp({
    logger,
    runtimeConfig: { evalDashboardEnabled: true },
    evalRepository: { ...createInMemoryEvalRepository(), purgeEventsOlderThan: () => Promise.reject(failure) },
  });
  await settle();

  assert.equal(entries.length, 1);
  assert.equal(entries[0].component, "eval_retention");
  assert.equal(entries[0].code, "SQLITE_IOERR");
  assert.doesNotMatch(JSON.stringify(entries), /slowcore|eval\.db/);
});

test("a failed purge reaches the server log when no logger is configured", async (t) => {
  const lines: string[] = [];
  t.mock.method(console, "error", (line: string) => { lines.push(line); });

  createApp({
    runtimeConfig: { evalDashboardEnabled: true },
    evalRepository: { ...createInMemoryEvalRepository(), purgeEventsOlderThan: () => Promise.reject(new Error("broken")) },
  });
  await settle();

  assert.equal(lines.length, 1);
  assert.equal((JSON.parse(lines[0]) as LogEntry).component, "eval_retention");
});

test("a retention period that yields no valid date is reported and does not stop the API", async () => {
  const { entries, logger } = captureErrors();

  createApp({ logger, runtimeConfig: { evalDashboardEnabled: true, evalRetentionDays: 1e12 } });
  await settle();

  assert.deepEqual(entries.map((entry) => entry.component), ["eval_retention"]);
});
