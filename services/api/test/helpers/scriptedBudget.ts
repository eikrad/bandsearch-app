import { ResearchTimeoutError, type ResearchBudget } from "../../src/agent/research/researchBudget.js";

/**
 * A budget driven by one `remaining()` function, for tests that need time to
 * run out at a chosen moment instead of racing the clock. Every method derives
 * from that function, so `run` and `endingBefore` see the script too; spreading
 * a real budget and overriding two methods left them reading the real deadline.
 * `run` honours the script only when it starts and does not time work out.
 */
export function scriptedBudget(remaining: () => number): ResearchBudget {
  const budget: ResearchBudget = {
    remaining: () => Math.max(0, remaining()),
    allocate: (cap) => Math.min(cap, budget.remaining()),
    endingBefore: (ms) => scriptedBudget(() => budget.remaining() - Math.min(ms, budget.remaining() / 3)),
    async run(cap, work) {
      if (Math.min(cap, budget.remaining()) <= 0) throw new ResearchTimeoutError();
      return work(new AbortController().signal);
    },
    close() {},
  };
  return budget;
}
