import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import type { TestContext } from "node:test";

/**
 * Runs a test in a child process with a directory of its own. Pass the test's
 * context instead of its name when `run` may skip: the skip then shows here too.
 */
export async function withStorageDirectory(
  test: string | TestContext,
  testFile: string,
  run: (directory: string) => Promise<void>,
  env: Record<string, string> = {},
) {
  const childDirectory = process.env.BANDSEARCH_STORAGE_TEST_DIRECTORY;
  if (childDirectory) return run(childDirectory);

  const directory = await mkdtemp(path.join(tmpdir(), "storage-consistency-"));
  try {
    // The local libSQL driver can retain native file handles until GC even after
    // client.close(). Windows cannot unlink them. Keep the real adapter tests,
    // but let process exit release every handle before the parent removes files.
    const name = typeof test === "string" ? test : test.name;
    const pattern = `^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`;
    const output = await new Promise<string>((resolve, reject) => {
      execFile(process.execPath, ["--import", "tsx", "--test", "--test-reporter", "tap", "--test-name-pattern", pattern, testFile], {
        env: { ...process.env, ...env, NODE_TEST_CONTEXT: undefined, BANDSEARCH_STORAGE_TEST_DIRECTORY: directory },
      }, (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}\n${stdout}\n${stderr}`, { cause: error }));
        else resolve(stdout);
      });
    });
    const skipped = /^\s*ok \d+ - .*# SKIP ?(.*)$/m.exec(output);
    if (skipped && typeof test !== "string") test.skip(skipped[1]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
