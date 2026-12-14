import test from "node:test";
import assert from "node:assert/strict";
import { createResearchBudget, ResearchTimeoutError } from "../../src/agent/research/researchBudget.js";
import { scriptedBudget } from "../helpers/scriptedBudget.js";

test("endingBefore leaves the given time out of the scope it returns", () => {
  const scope = createResearchBudget(120_000).endingBefore(20_000);

  const remaining = scope.remaining();

  assert.ok(remaining <= 100_000 && remaining > 99_000, `expected about 100 s, got ${remaining}`);
});

test("endingBefore withholds at most a third of a small budget", () => {
  const scope = createResearchBudget(30_000).endingBefore(20_000);

  const remaining = scope.remaining();

  assert.ok(remaining <= 20_000 && remaining > 19_000, `expected about 20 s, got ${remaining}`);
});

test("a scripted budget's run honours the scripted remaining time", async () => {
  let left = 10_000;
  const budget = scriptedBudget(() => left);

  assert.equal(await budget.run(5_000, async () => "ran"), "ran");
  left = 0;
  await assert.rejects(() => budget.run(5_000, async () => "ran"), ResearchTimeoutError);
});

test("a scripted budget's endingBefore follows the script too, and allocate caps at what is left", () => {
  let left = 90_000;
  const budget = scriptedBudget(() => left);
  const scope = budget.endingBefore(20_000);

  assert.equal(scope.remaining(), 70_000);
  left = 30_000;
  assert.equal(scope.remaining(), 20_000, "a third of 30 s is held back at most");
  assert.equal(budget.allocate(40_000), 30_000);
});
