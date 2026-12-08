import test from "node:test";
import assert from "node:assert/strict";

import { bootstrapDesktopApp } from "../src/bootstrapDesktopApp.js";
import { bootstrapDesktopReactShell } from "../src/index.js";
import { createPendingSearchStore, type PendingSearch, type PendingSearchStore } from "../src/pendingSearchStore.js";
import { jsonResponse } from "./helpers/fakeResponse.js";
import { frame, jobNotFound, liveSseResponse, sseResponse } from "./helpers/fakeSearchJobApi.js";

/**
 * A search survives the app being stopped (ADR 0006, #345): what the user sees
 * when they come back to a search that finished, still runs, or was lost, and
 * when the connection drops while they wait. Driven through the real app,
 * model and shell against a fake job API.
 */

const answer = (artist = "Fen") => ({
  type: "done",
  response: { recommendations: [{ artist, why: "Fits", sourceSignals: [] }], assistantReply: `Try ${artist}.`, meta: { turn: "search", eventId: "ev-1" } },
});

function memoryPendingSearch(initial: PendingSearch | null = null): PendingSearchStore & { current(): PendingSearch | null } {
  let raw: string | null = initial ? JSON.stringify([initial]) : null;
  const store = createPendingSearchStore(() => ({
    getItem: () => raw,
    setItem: (_key, value) => { raw = value; },
    removeItem: () => { raw = null; },
  }));
  return { ...store, current: () => store.all()[0] ?? null };
}

type Follow = (jobId: string, attempt: number, signal: AbortSignal | null | undefined, url: string) => Response | Promise<Response>;

function appWithJobServer({
  follow,
  pendingSearch = memoryPendingSearch(),
  sessionMessages = [],
  startJob,
  sleep = async () => {},
}: {
  follow: Follow;
  startJob?: (signal: AbortSignal | null | undefined) => Promise<Response>;
  sleep?: (ms: number) => Promise<void>;
  pendingSearch?: PendingSearchStore;
  sessionMessages?: Array<{ id?: string; role: string; content: string; recommendations?: { artist: string }[] }>;
}) {
  const started: Array<Record<string, unknown>> = [];
  const stopped: string[] = [];
  const feedback: Array<{ url: string; body: unknown }> = [];
  const follows: string[] = [];
  const attempts = new Map<string, number>();
  const fetchImpl = (async (url: string, init: RequestInit = {}) => {
    const address = String(url);
    const method = init.method ?? "GET";
    if (address.endsWith("/preferences")) return jsonResponse({ savedBands: [] });
    if (address.endsWith("/sessions") && method === "POST") return jsonResponse({ session: { id: "s-1", title: "Untitled" } });
    if (address.endsWith("/sessions/s-1") && method === "GET") {
      return jsonResponse({ session: { id: "s-1", title: "t" }, messages: sessionMessages.map((m, i) => ({ id: `m${i}`, ...m, createdAt: "" })) });
    }
    if (address.endsWith("/recommendations/jobs") && method === "POST") {
      started.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      if (startJob) return startJob(init.signal);
      return jsonResponse({ jobId: `job-${started.length}` }, { status: 202 });
    }
    if (address.endsWith("/feedback")) {
      feedback.push({ url: address, body: JSON.parse(String(init.body)) });
      return jsonResponse({});
    }
    const job = /\/recommendations\/jobs\/([^/?]+)/.exec(address)?.[1];
    if (job && method === "DELETE") {
      stopped.push(job);
      return new Response(null, { status: 204 });
    }
    if (job) {
      follows.push(address);
      const attempt = attempts.get(job) ?? 0;
      attempts.set(job, attempt + 1);
      return follow(job, attempt, init.signal, address);
    }
    return jsonResponse({});
  }) as unknown as typeof fetch;

  const app = bootstrapDesktopApp({ apiBaseUrl: "http://api.test", fetchImpl, pendingSearch, sleep });
  const shell = bootstrapDesktopReactShell({ app });
  return { app, shell, started, stopped, follows, feedback };
}

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const chatOf = (shell: ReturnType<typeof bootstrapDesktopReactShell>) =>
  (shell.getViewProps().messages ?? []).map((m) => `${m.role}: ${m.content}`);

test("while a search runs, its job is kept on the device; once the answer is shown it is forgotten", async () => {
  const pendingSearch = memoryPendingSearch();
  let live!: ReturnType<typeof liveSseResponse>;
  const { shell, started } = appWithJobServer({ pendingSearch, follow: (_job, _n, signal) => (live = liveSseResponse(signal)).response });
  await shell.updateObscurityTarget("obscure");

  const searching = shell.submitQuery("slowcore like Codeine");
  await settle();
  assert.deepEqual(pendingSearch.current(), { jobId: "job-1", chatId: started[0].chatId, turnId: started[0].turnId, query: "slowcore like Codeine", mode: "fresh", obscurityTarget: "obscure" });

  live.send(answer(), 1);
  await searching;
  assert.equal(pendingSearch.current(), null);
  assert.deepEqual(chatOf(shell), ["user: slowcore like Codeine", "assistant: Try Fen."]);
});

test("back in the app, a search that finished meanwhile is shown as the answer to its question", async () => {
  const pendingSearch = memoryPendingSearch({ jobId: "job-7", query: "slowcore like Codeine", mode: "fresh" });
  const { app, shell, started } = appWithJobServer({
    pendingSearch,
    // The question was saved to the chat before the app was stopped; the answer was not.
    sessionMessages: [{ role: "user", content: "slowcore like Codeine" }],
    follow: (job) => job === "job-7" ? sseResponse([frame({ type: "progress", progress: { stage: "thinking" } }, 1), frame(answer("Duster"), 2)]) : jobNotFound(),
  });
  await app.resumeSession("s-1");

  await shell.resumeSearch();

  assert.deepEqual(chatOf(shell), ["user: slowcore like Codeine", "assistant: Try Duster."], "the question once, then its answer");
  assert.equal(shell.getViewProps().cards[0]?.title, "Duster");
  assert.equal(shell.getViewProps().showFeedbackBar, true, "the batch can be judged like any other");
  assert.equal(started.length, 0, "nothing is asked again");
  assert.equal(pendingSearch.current(), null);
});

test("recovery follows the same saved job whose question it displays", async () => {
  const saved = memoryPendingSearch({ jobId: "job-7", query: "slowcore", mode: "fresh" });
  const { shell } = appWithJobServer({
    pendingSearch: {
      ...saved,
      all() {
        const jobs = saved.all();
        saved.clear(); // Another window clears the saved id after this read.
        return jobs;
      },
    },
    follow: (job) => job === "job-7" ? sseResponse([frame(answer(), 1)]) : jobNotFound(),
  });

  await shell.resumeSearch();
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("returning twice before the job id arrives leaves one search and one answer", async () => {
  let finish!: (response: Response) => void;
  const { shell, started, follows } = appWithJobServer({
    startJob: () => new Promise<Response>((resolve) => { finish = resolve; }),
    follow: () => sseResponse([frame(answer(), 1)]),
  });

  const searching = shell.submitQuery("slowcore");
  await Promise.all([shell.resumeSearch(), shell.resumeSearch()]);
  assert.equal(shell.getViewProps().isLoading, true);
  assert.equal(started.length, 1);
  assert.deepEqual(follows, []);

  finish(jsonResponse({ jobId: "job-1" }, { status: 202 }));
  await searching;
  assert.equal(follows.length, 1);
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("back in the app, a search still running is followed again with its progress on screen", async () => {
  let live!: ReturnType<typeof liveSseResponse>;
  const { shell } = appWithJobServer({
    pendingSearch: memoryPendingSearch({ jobId: "job-7", query: "slowcore", mode: "fresh" }),
    follow: (_job, _n, signal) => (live = liveSseResponse(signal)).response,
  });

  const resuming = shell.resumeSearch();
  await settle();
  live.send({ type: "progress", progress: { stage: "checking", found: 7 } }, 3);
  await settle();
  assert.equal(shell.getViewProps().isLoading, true);
  assert.equal(shell.getViewProps().progressLabel, "Found 7 bands, checking them…");
  assert.deepEqual(chatOf(shell), ["user: slowcore"]);

  live.send(answer(), 4);
  await resuming;
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("a search the server lost says so, offers Retry, and Retry asks the question again", async () => {
  const pendingSearch = memoryPendingSearch({ jobId: "job-7", query: "slowcore", mode: "fresh" });
  const { shell, started } = appWithJobServer({
    pendingSearch,
    follow: (job) => job === "job-7" ? jobNotFound() : sseResponse([frame(answer(), 1)]),
  });

  await assert.rejects(shell.resumeSearch());
  const status = shell.getViewProps().actionStatus;
  assert.equal(status?.type, "error");
  assert.match(status?.message ?? "", /lost/i);
  assert.equal(shell.getViewProps().searchFailed, true, "Retry stays in view");
  assert.equal(pendingSearch.current(), null, "it is not reported again on the next launch");
  assert.deepEqual(chatOf(shell), ["user: slowcore"]);

  await shell.updateMode("preference-aware");
  await shell.updateObscurityTarget("obscure");
  await shell.retryLastSearch();
  assert.equal(started[0]?.mode, "preference-aware");
  assert.equal(started[0]?.obscurityTarget, "obscure");
  assert.equal(started[0]?.query, "slowcore");
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
  assert.equal(shell.getViewProps().searchFailed, false);
});

test("Stop ends the search on the server too, forgets it, and shows no error", async () => {
  const pendingSearch = memoryPendingSearch();
  const { shell, stopped } = appWithJobServer({ pendingSearch, follow: (_job, _n, signal) => liveSseResponse(signal).response });

  const searching = shell.submitQuery("slowcore");
  await settle();
  shell.cancelSearch();
  await searching;

  assert.deepEqual(stopped, ["job-1"]);
  assert.equal(pendingSearch.current(), null);
  assert.equal(shell.getViewProps().actionStatus, null);
  assert.equal(shell.getViewProps().isLoading, false);
});

test("a connection that drops while waiting is not an error: the app attaches again and shows the answer", async () => {
  const { shell, follows } = appWithJobServer({
    follow: (_job, attempt) => attempt === 0
      ? sseResponse([frame({ type: "progress", progress: { stage: "thinking" } }, 1)])
      : sseResponse([frame(answer(), 2)]),
  });

  await shell.submitQuery("slowcore");

  assert.equal(follows.length, 2);
  assert.equal(shell.getViewProps().actionStatus, null);
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("when the connection does not come back, the app says so and keeps the search to pick up later", async () => {
  const pendingSearch = memoryPendingSearch();
  let online = false;
  const { shell, started } = appWithJobServer({
    pendingSearch,
    follow: () => {
      if (!online) throw new TypeError("network down");
      return sseResponse([frame(answer(), 1)]);
    },
  });

  await assert.rejects(shell.submitQuery("slowcore"));
  assert.match(shell.getViewProps().actionStatus?.message ?? "", /connection/i);
  assert.equal(pendingSearch.current()?.jobId, "job-1", "kept: the search runs on");

  online = true;
  await shell.resumeSearch();
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
  assert.equal(started.length, 1);
  assert.equal(pendingSearch.current(), null);
});

test("coming back while a search is followed attaches to it again rather than starting another", async () => {
  let live!: ReturnType<typeof liveSseResponse>;
  const { shell, started, follows } = appWithJobServer({
    follow: (_job, attempt, signal) => {
      live = liveSseResponse(signal);
      if (attempt === 0) live.send({ type: "progress", progress: { stage: "thinking" } }, 1);
      return live.response;
    },
  });

  const searching = shell.submitQuery("slowcore");
  await settle();
  await shell.resumeSearch();
  await settle();
  live.send(answer(), 2);
  await searching;

  assert.equal(started.length, 1);
  assert.equal(follows.length, 2);
  assert.match(follows[1]!, /\?after=1$/);
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("a search stopped by a newer one elsewhere says so rather than vanishing", async () => {
  const { shell } = appWithJobServer({ follow: () => sseResponse([frame({ type: "cancelled" }, 1)]) });
  await assert.rejects(shell.submitQuery("slowcore"));
  assert.match(shell.getViewProps().actionStatus?.message ?? "", /stopped/i);
});

test("with no stored search, coming back does nothing", async () => {
  const { shell, follows } = appWithJobServer({ follow: () => jobNotFound() });
  await shell.resumeSearch();
  assert.equal(follows.length, 0);
  assert.equal(shell.getViewProps().actionStatus, null);
});

test("a device that refuses local storage still searches", async () => {
  const refusing = {
    getItem: () => { throw new Error("denied"); },
    setItem: () => { throw new Error("denied"); },
    removeItem: () => { throw new Error("denied"); },
  };
  const { shell } = appWithJobServer({
    pendingSearch: createPendingSearchStore(() => refusing),
    follow: () => sseResponse([frame(answer(), 1)]),
  });
  await shell.submitQuery("slowcore");
  await shell.resumeSearch();
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("a stored search that is not one is ignored", () => {
  const values: Record<string, string> = { bandsearch_pending_search: "{\"jobId\":42}" };
  const store = createPendingSearchStore(() => ({
    getItem: (key) => values[key] ?? null,
    setItem: (key, value) => { values[key] = value; },
    removeItem: (key) => { delete values[key]; },
  }));
  assert.deepEqual(store.all(), []);
  store.add({ jobId: "job-1", query: "slowcore", mode: "fresh" });
  assert.deepEqual(store.all(), [{ jobId: "job-1", query: "slowcore", mode: "fresh" }]);
  store.clear();
  assert.deepEqual(store.all(), []);
});

for (const lateResponse of [false, true]) {
  test(`Stop during start leaves no answer or spinner (late response: ${lateResponse})`, async () => {
    let finish!: (response: Response) => void;
    const pendingSearch = memoryPendingSearch();
    const { shell, follows, stopped } = appWithJobServer({
      pendingSearch,
      startJob: (signal) => new Promise<Response>((resolve, reject) => {
        finish = resolve;
        if (!lateResponse) signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
      follow: () => sseResponse([frame(answer(), 1)]),
    });
    const searching = shell.submitQuery("slowcore");
    await settle();
    shell.cancelSearch();
    finish(jsonResponse({ jobId: "job-1" }, { status: 202 }));
    await searching;
    assert.equal(shell.getViewProps().isLoading, false);
    assert.equal(shell.getViewProps().actionStatus, null);
    assert.deepEqual(chatOf(shell), []);
    assert.deepEqual(follows, []);
    assert.deepEqual(stopped, lateResponse ? ["job-1"] : []);
    assert.equal(pendingSearch.current(), null);
  });
}

test("repeated resume during backoff produces one answer and one feedback context", async () => {
  let waiting!: () => void;
  let live!: ReturnType<typeof liveSseResponse>;
  const pendingSearch = memoryPendingSearch({ jobId: "job-7", query: "slowcore", mode: "preference-aware", obscurityTarget: "obscure" });
  const { shell, follows, feedback } = appWithJobServer({
    pendingSearch,
    sleep: () => new Promise<void>((resolve) => { waiting = resolve; }),
    follow: (_job, attempt, signal) => {
      if (attempt === 0) throw new TypeError("offline");
      live = liveSseResponse(signal);
      return live.response;
    },
  });
  const resuming = shell.resumeSearch();
  await settle();
  await Promise.all([shell.resumeSearch(), shell.resumeSearch(), shell.resumeSearch()]);
  await settle();
  waiting();
  live.send(answer(), 1);
  await resuming;
  await shell.resumeSearch();
  assert.equal(follows.length, 2);
  await shell.submitFeedback("too_mainstream");
  assert.deepEqual(feedback, [{
    url: "http://api.test/recommendations/ev-1/feedback",
    body: { feedbackType: "too_mainstream", query: "slowcore", mode: "preference-aware", obscurityTarget: "obscure", bandNames: ["Fen"] },
  }]);
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
  assert.equal(shell.getViewProps().cards.length, 1);
  assert.equal(shell.getViewProps().showFeedbackBar, false, "feedback dismisses the resumed batch bar");
  assert.equal(pendingSearch.current(), null);
});

for (const terminal of ["failed", "cancelled"] as const) {
  test(`resuming a ${terminal} search shows one error with Retry and forgets it`, async () => {
    const pendingSearch = memoryPendingSearch({ jobId: "job-7", query: "slowcore", mode: "fresh" });
    const { shell, follows } = appWithJobServer({
      pendingSearch,
      follow: () => sseResponse([frame(terminal === "cancelled" ? { type: "cancelled" } : {
        type: "error", status: 502, error: { code: "recommendation_unavailable", message: "down" },
      }, 1)]),
    });
    await assert.rejects(shell.resumeSearch());
    assert.equal(shell.getViewProps().isLoading, false);
    assert.equal(shell.getViewProps().searchFailed, true);
    assert.equal(shell.getViewProps().actionStatus?.type, "error");
    assert.equal(pendingSearch.current(), null);
    await shell.resumeSearch();
    assert.equal(follows.length, 1);
    assert.deepEqual(chatOf(shell), ["user: slowcore"]);
  });
}

test("a throwing localStorage getter does not break a search", async () => {
  const { shell } = appWithJobServer({
    pendingSearch: createPendingSearchStore(() => { throw new Error("access denied"); }),
    follow: () => sseResponse([frame(answer(), 1)]),
  });
  await shell.resumeSearch();
  await shell.submitQuery("slowcore");
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Fen."]);
});

test("New chat detaches from the original job and keeps its late answer out of the new thread", async () => {
  const { shell, stopped, started } = appWithJobServer({
    follow: (job, _n, signal) => job === "job-1" ? liveSseResponse(signal).response : sseResponse([frame(answer("Low"), 1)]),
  });
  const first = shell.submitQuery("slowcore");
  await settle();
  shell.newChat();
  await first;
  assert.deepEqual(stopped, []);
  assert.deepEqual(chatOf(shell), []);
  await shell.submitQuery("more like Low");
  assert.notEqual(started[0].chatId, started[1].chatId);
  assert.deepEqual(chatOf(shell), ["user: more like Low", "assistant: Try Low."]);
});

test("reopening after the job finished restores one saved answer even if the job is gone", async () => {
  const pendingSearch = memoryPendingSearch({ jobId: "gone", chatId: "s-1", turnId: "t-1", query: "slowcore", mode: "fresh" });
  const { app, shell, follows } = appWithJobServer({
    pendingSearch, follow: () => jobNotFound(),
    sessionMessages: [
      { id: "s-1:t-1:user", role: "user", content: "slowcore" },
      { id: "s-1:t-1:assistant", role: "assistant", content: "Try Low.", recommendations: [{ artist: "Low" }] },
    ],
  });
  await app.restoreLastChat();
  await shell.resumeSearch();
  assert.deepEqual(chatOf(shell), ["user: slowcore", "assistant: Try Low."]);
  assert.equal(shell.getViewProps().cards[0]?.title, "Low");
  assert.equal(app.getState().showRestoreBar, false);
  assert.deepEqual(follows, []);
  assert.equal(pendingSearch.current(), null);
});
