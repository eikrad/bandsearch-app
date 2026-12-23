import assert from "node:assert/strict";

/** Waits for something that happens in its own time, such as work after an answer. */
export async function eventually(condition: () => boolean) {
  for (let i = 0; i < 200 && !condition(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.ok(condition(), "did not happen within two seconds");
}
