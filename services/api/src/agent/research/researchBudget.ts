/**
 * Time held back from research for final ranking, and the ranker's cap,
 * including its evidence retry; at most one third of a small budget. 20 s is
 * about twice the ranker's 90th percentile: at 12 s, 5% of rankings were cut
 * off and their search thrown away (#369).
 */
export const RANKING_RESERVE_MS = 20_000;

/**
 * How long each research node may take. The graph enforces it twice, in
 * `budget.run(cap, …)` and in the model call's own `timeoutMs`, so it is named
 * here once: a change to one node's cap is one edit. Ranking's cap is
 * RANKING_RESERVE_MS above.
 */
export const NODE_CAP_MS = {
  plan: 20_000,
  /** Extracting candidates from the first round of hits. */
  extract: 18_000,
  /** Extracting candidates from a later round's hits. */
  extractAgain: 12_000,
  /** The reflector deciding whether another round is needed. */
  assess: 6_000,
  /** One Brave search call. */
  search: 10_000,
} as const;

export type ResearchBudget = {
  allocate(cap: number): number;
  remaining(): number;
  run<T>(cap: number, work: (signal: AbortSignal) => Promise<T>): Promise<T>;
  /**
   * Child scope that ends `ms` before this budget does (at most one third of
   * what is left), so that time stays free for final ranking.
   */
  endingBefore(ms: number): ResearchBudget;
  close(): void;
};

export class ResearchTimeoutError extends Error {
  constructor() {
    super("research timeout");
    this.name = "ResearchTimeoutError";
  }
}

/** Owns the deadline, cancellation and cleanup for a run (including retries). */
export function createResearchBudget(totalMs: number): ResearchBudget {
  return deadlineBudget(Date.now() + Math.max(0, totalMs));
}

function deadlineBudget(deadline: number): ResearchBudget {
  const active = new Set<AbortController>();
  const children: ResearchBudget[] = [];
  let closed = false;
  const remaining = () => closed ? 0 : Math.max(0, deadline - Date.now());
  return {
    remaining,
    allocate: (cap) => Math.min(cap, remaining()),
    // Small configured budgets still need time to gather evidence.
    endingBefore(ms) {
      const child = deadlineBudget(Math.floor(deadline - Math.min(ms, remaining() / 3)));
      children.push(child);
      return child;
    },
    async run(cap, work) {
      const available = Math.min(cap, remaining());
      if (available <= 0) throw new ResearchTimeoutError();
      const controller = new AbortController();
      active.add(controller);
      let timer: ReturnType<typeof setTimeout>;
      const timeout = new Promise<never>((_, reject) => {
        controller.signal.addEventListener("abort", () => reject(controller.signal.reason), { once: true });
        timer = setTimeout(() => controller.abort(new ResearchTimeoutError()), available);
      });
      try {
        return await Promise.race([
          Promise.resolve().then(() => {
            controller.signal.throwIfAborted();
            return work(controller.signal);
          }),
          timeout,
        ]);
      } finally {
        clearTimeout(timer!);
        controller.abort();
        active.delete(controller);
      }
    },
    close() {
      closed = true;
      for (const child of children) child.close();
      for (const controller of active) controller.abort(new ResearchTimeoutError());
    },
  };
}
