import { test } from "node:test";
import assert from "node:assert/strict";

import { createApp } from "../src/app.js";
import { resolveLlmConfig } from "../src/config/models.js";
import { createRecommendationPipeline } from "../src/recommendationPipeline.js";
import {
  braveResults, extractedCandidates, fakeFetch, fakeModelClient, musicbrainzArtists, rankedRecommendations,
} from "./helpers/researchGraphHarness.js";
import { createStorage } from "../src/storage/createStorage.js";
import { createInMemoryChatSessionRepository } from "../src/sessions/chatSessionRepository.js";
import type { TurnListener } from "../src/agent/conversation/conversationService.js";
import type { EvalEventContext } from "../src/eval/evalWorker.js";
import { assertRecord } from "./helpers/typeAssertions.js";

type Pipeline = NonNullable<Parameters<typeof createApp>[0]>["recommendationPipeline"];
type PipelineResult = Awaited<ReturnType<NonNullable<Pipeline>["recommend"]>>;
type Sent = { status: number; data: Record<string, unknown>; headers: Headers };
type StreamedEvent = { id: number | null; event: Record<string, unknown> };

const quiet = { warn: () => {}, error: () => {} };

/** A pipeline the test drives: it reports what the test says and answers when told. */
function heldPipeline(honourAbort = true) {
  const calls: Array<{ request: Record<string, unknown>; listener: TurnListener }> = [];
  const answers: Array<(value: PipelineResult) => void> = [];
  const failures: Array<(error: unknown) => void> = [];
  const pipeline: NonNullable<Pipeline> = {
    recommend: (request, listener) => new Promise((resolve, reject) => {
      calls.push({ request, listener: listener ?? {} });
      answers.push(resolve);
      failures.push(reject);
      if (honourAbort) listener?.signal?.addEventListener("abort", () => reject(listener.signal!.reason as Error));
    }),
  };
  return {
    pipeline,
    calls,
    listener: (i = calls.length - 1) => calls[i]!.listener,
    answer: (reply = "Try Fen.", i = answers.length - 1) =>
      answers[i]!({ recommendations: [{ artist: "Fen", why: "A specific recommendation.", sourceSignals: [], evidenceUrls: [], listenerCount: null }], assistantReply: reply, meta: { turn: "search", model: "m" } }),
    fail: (error: unknown, i = failures.length - 1) => failures[i]!(error),
  };
}

async function withServer(app: ReturnType<typeof createApp>, run: (base: string) => Promise<void>) {
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

function client(base: string, token?: string) {
  const auth: Record<string, string> = token ? { authorization: `Bearer ${token}` } : {};
  async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Sent> {
    const response = await fetch(`${base}${path}`, {
      method,
      headers: { "content-type": "application/json", ...auth, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    const data: unknown = text ? JSON.parse(text) : {};
    assertRecord(data);
    return { status: response.status, data, headers: response.headers };
  }
  return {
    send,
    async start(body: unknown = { query: "blackgaze" }) {
      const sent = await send("POST", "/recommendations/jobs", body);
      assert.equal(sent.status, 202, JSON.stringify(sent.data));
      return String(sent.data.jobId);
    },
    /** Opens the job's event stream; `take` reads until `until` says stop, then hangs up. */
    async follow(jobId: string, { after, lastEventId, until }: { after?: number; lastEventId?: number; until?: (events: StreamedEvent[]) => boolean } = {}) {
      const controller = new AbortController();
      const response = await fetch(`${base}/recommendations/jobs/${jobId}${after === undefined ? "" : `?after=${after}`}`, {
        headers: { accept: "text/event-stream", ...auth, ...(lastEventId === undefined ? {} : { "last-event-id": String(lastEventId) }) },
        signal: controller.signal,
      });
      const events: StreamedEvent[] = [];
      if (!response.body || !response.headers.get("content-type")?.includes("text/event-stream")) {
        return { status: response.status, events, body: await response.text() };
      }
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let unread = "";
      try {
        for (;;) {
          if (until?.(events)) break;
          const { done, value } = await reader.read();
          if (done) break;
          unread += value;
          for (let end = unread.indexOf("\n\n"); end !== -1; end = unread.indexOf("\n\n")) {
            const lines = unread.slice(0, end).split("\n");
            unread = unread.slice(end + 2);
            const data = lines.find((l) => l.startsWith("data: "));
            if (!data) continue;
            const id = lines.find((l) => l.startsWith("id: "));
            events.push({ id: id ? Number(id.slice(4)) : null, event: JSON.parse(data.slice(6)) as Record<string, unknown> });
          }
        }
      } finally {
        controller.abort();
      }
      return { status: response.status, events, body: "" };
    },
  };
}

const types = (events: StreamedEvent[]) => events.map((e) => e.event.type);
const until = (n: number) => (events: StreamedEvent[]) => events.length >= n;
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a search starts as a job: its id comes back at once, and following it ends in the answer", async () => {
  const held = heldPipeline();
  const processed: EvalEventContext[] = [];
  const app = createApp({ recommendationPipeline: held.pipeline, evalWorker: { processEvent: async (c) => { processed.push(c); } } });
  await withServer(app, async (base) => {
    const api = client(base);
    const started = await api.send("POST", "/recommendations/jobs", { query: "blackgaze", obscurityTarget: "underground" });
    assert.equal(started.status, 202);
    const jobId = String(started.data.jobId);
    assert.equal(started.headers.get("location"), `/recommendations/jobs/${jobId}`);
    assert.equal(held.calls[0]!.request.obscurityTarget, "underground");

    held.listener().onProgress?.({ stage: "thinking" });
    const following = api.follow(jobId);
    await tick();
    held.answer();
    const { events } = await following;

    assert.deepEqual(types(events), ["progress", "done"]);
    assert.ok(events.every((e) => typeof e.id === "number"), "every event carries an id to resume after");
    const response = events.at(-1)!.event.response as { assistantReply: string; meta: Record<string, unknown> };
    assert.equal(response.assistantReply, "Try Fen.");
    assert.equal(response.meta.aiGenerated, true);
    assert.equal(response.meta.model, "m");
    await tick();
    assert.equal(processed.length, 1, "eval scores the finished batch once");
    assert.equal(processed[0]!.eventId, response.meta.eventId);
    assert.equal(processed[0]!.obscurityTarget, "underground");
  });
});

test("a dropped stream does not cancel the search, and coming back replays what was missed", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const jobId = await api.start();
    held.listener().onProgress?.({ stage: "thinking" });

    const first = await api.follow(jobId, { until: until(1) });
    assert.deepEqual(types(first.events), ["progress"]);
    await tick();
    assert.equal(held.listener().signal?.aborted, false, "hanging up is not stopping");

    held.listener().onProgress?.({ stage: "searching", anchorArtists: ["Alcest"] });
    held.answer();
    await tick();

    const byHeader = await api.follow(jobId, { lastEventId: first.events[0]!.id! });
    assert.deepEqual(types(byHeader.events), ["progress", "done"]);
    assert.deepEqual(byHeader.events[0]!.event.progress, { stage: "searching", anchorArtists: ["Alcest"] });
    const byQuery = await api.follow(jobId, { after: first.events[0]!.id! });
    assert.deepEqual(types(byQuery.events), ["progress", "done"]);
    assert.deepEqual(types((await api.follow(jobId)).events), ["progress", "progress", "done"], "from the start, it all");
  });
});

test("a client that cannot stream polls the job's state", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const jobId = await api.start();
    held.listener().onProgress?.({ stage: "choosing", candidates: 6 });
    held.listener().onReply?.("Try");

    const running = await api.send("GET", `/recommendations/jobs/${jobId}`);
    assert.equal(running.status, 200);
    assert.deepEqual(running.data, { jobId, status: "running", progress: { stage: "choosing", candidates: 6 }, reply: "Try" });

    held.answer();
    await tick();
    const done = await api.send("GET", `/recommendations/jobs/${jobId}`);
    assert.equal(done.data.status, "done");
    assertRecord(done.data.response);
    assert.equal(done.data.response.assistantReply, "Try Fen.");
  });
});

test("Stop cancels the search; whoever follows it hears that it was stopped", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const jobId = await api.start();
    const following = api.follow(jobId);
    await tick();

    const stopped = await api.send("DELETE", `/recommendations/jobs/${jobId}`);
    assert.equal(stopped.status, 204);
    assert.equal(held.listener().signal?.aborted, true);
    assert.deepEqual(types((await following).events), ["cancelled"]);
    assert.equal((await api.send("GET", `/recommendations/jobs/${jobId}`)).data.status, "cancelled");
  });
});

test("a new search stops the user's previous one", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const first = await api.start({ query: "blackgaze" });
    const second = await api.start({ query: "slowcore" });

    assert.equal(held.listener(0).signal?.aborted, true);
    assert.equal(held.listener(1).signal?.aborted, false);
    assert.equal((await api.send("GET", `/recommendations/jobs/${first}`)).data.status, "cancelled");
    assert.equal((await api.send("GET", `/recommendations/jobs/${second}`)).data.status, "running");
  });
});

test("a job the server does not know, as after a restart, is a 404 the app reads as a lost search", async () => {
  await withServer(createApp({ recommendationPipeline: heldPipeline().pipeline }), async (base) => {
    const api = client(base);
    const unknown = "AAAAAAAAAAAAAAAAAAAAAA";
    for (const method of ["GET", "DELETE"]) {
      const sent = await api.send(method, `/recommendations/jobs/${unknown}`);
      assert.equal(sent.status, 404);
      assert.deepEqual(sent.data, { error: { code: "search_job_not_found", message: "search job not found" } });
    }
    const streamed = await api.follow(unknown);
    assert.equal(streamed.status, 404);
    assert.match(streamed.body, /search_job_not_found/);
  });
});

test("someone else's job answers exactly like a missing one", async () => {
  const held = heldPipeline();
  const storage = createStorage();
  try {
    const app = createApp({ storage, recommendationPipeline: held.pipeline, runtimeConfig: { jwtSecret: "search-jobs-route-test-secret" } });
    await withServer(app, async (base) => {
      const anon = client(base);
      const one = await anon.send("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
      const two = await anon.send("POST", "/auth/register", { email: "two@example.com", displayName: "Two", password: "pw" });
      const owner = client(base, String(one.data.token));
      const stranger = client(base, String(two.data.token));
      const jobId = await owner.start();

      const missing = await stranger.send("GET", "/recommendations/jobs/AAAAAAAAAAAAAAAAAAAAAA");
      for (const method of ["GET", "DELETE"]) {
        const sent = await stranger.send(method, `/recommendations/jobs/${jobId}`);
        assert.equal(sent.status, missing.status);
        assert.deepEqual(sent.data, missing.data);
      }
      assert.equal((await stranger.follow(jobId)).status, 404);
      assert.equal(held.listener().signal?.aborted, false, "the stranger could not stop it");

      // Their own search does not stop someone else's either.
      await stranger.start();
      assert.equal(held.listener(0).signal?.aborted, false);
      assert.equal((await owner.send("GET", `/recommendations/jobs/${jobId}`)).data.status, "running");
    });
  } finally {
    await storage.close();
  }
});

test("deleting the account stops its running search", async () => {
  const held = heldPipeline();
  const storage = createStorage();
  try {
    const app = createApp({ storage, recommendationPipeline: held.pipeline, runtimeConfig: { jwtSecret: "search-jobs-route-test-secret" } });
    await withServer(app, async (base) => {
      const registered = await client(base).send("POST", "/auth/register", { email: "one@example.com", displayName: "One", password: "pw" });
      const api = client(base, String(registered.data.token));
      await api.start();
      assert.equal((await api.send("POST", "/account/delete", { password: "pw" })).status, 200);
      assert.equal(held.listener().signal?.aborted, true);
    });
  } finally {
    await storage.close();
  }
});

test("a failed search ends with the same public error a held request gets, and its cause is logged", async () => {
  const held = heldPipeline();
  const errors: Array<Record<string, unknown>> = [];
  const app = createApp({ recommendationPipeline: held.pipeline, logger: { warn: () => {}, error: (o) => errors.push(o) } });
  await withServer(app, async (base) => {
    const api = client(base);
    const jobId = await api.start();
    held.fail(new Error("secret upstream detail"));
    await tick();

    const { events } = await api.follow(jobId);
    assert.deepEqual(events.at(-1)!.event, {
      type: "error", status: 502, error: { code: "recommendation_unavailable", message: "recommendation service unavailable" },
    });
    const polled = await api.send("GET", `/recommendations/jobs/${jobId}`);
    assert.deepEqual(polled.data.error, { status: 502, code: "recommendation_unavailable", message: "recommendation service unavailable" });
    assert.doesNotMatch(JSON.stringify(polled.data), /secret/);
    assert.equal(errors.length, 1);
    assert.equal(errors[0]!.event, "recommendation_failed");
    assert.match(String(errors[0]!.error), /secret upstream detail/);
  });
});

test("an invalid question is refused before any job starts", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const refused = await client(base).send("POST", "/recommendations/jobs", { query: "" });
    assert.equal(refused.status, 400);
    assert.equal((refused.data.error as Record<string, unknown>).code, "validation_error");
    assert.equal(held.calls.length, 0);
  });
});

test("the rate limit counts searches started, not following or polling them", async () => {
  await withServer(createApp({ recommendationPipeline: heldPipeline().pipeline, logger: quiet }), async (base) => {
    const api = client(base);
    const jobId = await api.start();
    for (let i = 0; i < 40; i++) assert.equal((await api.send("GET", `/recommendations/jobs/${jobId}`)).status, 200);
    let last = 0;
    for (let i = 0; i < 30; i++) last = (await api.send("POST", "/recommendations/jobs", { query: "blackgaze" })).status;
    assert.equal(last, 429);
  });
});

test("a finished job can be collected for an hour, then it is gone", async () => {
  let time = Date.parse("2026-11-23T12:00:00.000Z");
  const held = heldPipeline();
  const app = createApp({ recommendationPipeline: held.pipeline, searchJobs: { now: () => time } });
  await withServer(app, async (base) => {
    const api = client(base);
    const jobId = await api.start();
    held.answer();
    await tick();

    time += 59 * 60 * 1000;
    assert.equal((await api.send("GET", `/recommendations/jobs/${jobId}`)).data.status, "done");
    time += 2 * 60 * 1000;
    assert.equal((await api.send("GET", `/recommendations/jobs/${jobId}`)).status, 404);
  });
});

test("the request log never carries a whole job id", async () => {
  const logged: string[] = [];
  const original = console.log;
  console.log = (line: unknown) => { logged.push(String(line)); };
  try {
    await withServer(createApp({ recommendationPipeline: heldPipeline().pipeline }), async (base) => {
      const api = client(base);
      const jobId = await api.start();
      await api.send("GET", `/recommendations/jobs/${jobId}`);
      const encodedId = [...jobId].map((char) => `%${char.charCodeAt(0).toString(16)}`).join("");
      await api.send("GET", `/recommendations/jobs/${encodedId}`);
      assert.equal((await api.send("GET", `/RECOMMENDATIONS/JOBS/${jobId}`)).status, 200);
      await api.send("DELETE", `/recommendations/jobs/${jobId}`);
      await tick();
      assert.ok(logged.every((line) => !line.includes(encodedId)), "encoded ids must also be redacted");
      assert.ok(logged.some((line) => line.includes("/recommendations/jobs/")), "the requests are logged");
      assert.ok(logged.every((line) => !line.includes(jobId)), "but not the id they name");
    });
  } finally {
    console.log = original;
  }
});


test("both start routes refuse a full store with a retryable public error", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline, searchJobs: { maxJobs: 0 } }), async (base) => {
    for (const path of ["/recommendations/jobs", "/recommendations"]) {
      const response = await fetch(`${base}${path}`, {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ query: "blackgaze" }), signal: AbortSignal.timeout(1000),
      });
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: {
        code: "search_capacity_exceeded", message: "Search capacity is full. Please try again in a moment.",
      } });
    }
    assert.equal(held.calls.length, 0);
  });
});


test("resuming at or beyond a finished job's final event closes the stream", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const jobId = await api.start();
    held.answer();
    await tick();
    const complete = await api.follow(jobId);
    const lastId = complete.events.at(-1)!.id!;
    for (const cursor of [lastId, lastId + 100]) {
      for (const header of [false, true]) {
        const response = await fetch(`${base}/recommendations/jobs/${jobId}${header ? "" : `?after=${cursor}`}`, {
          headers: { accept: "text/event-stream", ...(header ? { "last-event-id": String(cursor) } : {}) },
          signal: AbortSignal.timeout(1000),
        });
        assert.equal(response.status, 200);
        assert.equal(await response.text(), "");
      }
    }
  });
});

for (const ending of ["delete", "replacement", "deadline", "failure"] as const) {
  test(`eval ignores a search ended by ${ending}, including late pipeline results`, async () => {
    const held = heldPipeline(false);
    const processed: EvalEventContext[] = [];
    let expire = () => {};
    const app = createApp({
      recommendationPipeline: held.pipeline,
      evalWorker: { processEvent: async (event) => { processed.push(event); } },
      logger: quiet,
      searchJobs: { schedule: (run) => { expire = run; return () => {}; } },
    });
    await withServer(app, async (base) => {
      const api = client(base);
      const id = await api.start();
      if (ending === "delete") await api.send("DELETE", `/recommendations/jobs/${id}`);
      else if (ending === "replacement") await api.start();
      else if (ending === "deadline") expire();
      else held.fail(new Error("pipeline failed"), 0);
      held.answer("Late answer", 0);
      await tick();
      assert.equal((await api.send("GET", `/recommendations/jobs/${id}`)).data.status,
        ending === "deadline" || ending === "failure" ? "failed" : "cancelled");
      assert.equal(processed.length, 0, "only a finished batch is evaluated");
    });
  });
}

test("eval rejection is safely logged while the finished answer remains replayable", async () => {
  const held = heldPipeline();
  const errors: Array<Record<string, unknown>> = [];
  const processed: EvalEventContext[] = [];
  const app = createApp({
    recommendationPipeline: held.pipeline,
    logger: { warn: () => {}, error: (entry) => { errors.push(entry); } },
    evalWorker: { processEvent: async (event) => {
      processed.push(event);
      throw new Error("secret upstream detail");
    } },
  });
  await withServer(app, async (base) => {
    const api = client(base);
    const id = await api.start();
    held.answer();
    await tick(); // node:test also fails this test on any unhandled rejection.
    const state = await api.send("GET", `/recommendations/jobs/${id}`);
    assert.equal(state.data.status, "done");
    assertRecord(state.data.response);
    assert.equal(state.data.response.assistantReply, "Try Fen.");
    assert.deepEqual(types((await api.follow(id)).events), ["done"]);
    assert.deepEqual(types((await api.follow(id)).events), ["done"]);
    assert.equal(processed.length, 1);
    assert.deepEqual(errors, [{
      component: "recommendations", event: "recommendation_eval_failed", eventId: processed[0]!.eventId,
    }]);
  });
});

test("the compatibility route evaluates its finished batch exactly once", async () => {
  const processed: EvalEventContext[] = [];
  const app = createApp({
    recommendationPipeline: { recommend: async () => ({
      recommendations: [{ artist: "Fen", why: "A specific recommendation.", sourceSignals: [], evidenceUrls: [], listenerCount: null }], assistantReply: "Try Fen.", meta: { turn: "search" },
    }) },
    evalWorker: { processEvent: async (event) => { processed.push(event); } },
  });
  await withServer(app, async (base) => {
    const result = await client(base).send("POST", "/recommendations", { query: "blackgaze" });
    assert.equal(result.status, 200);
    assertRecord(result.data.meta);
    await tick();
    assert.equal(processed.length, 1);
    assert.equal(processed[0]!.eventId, result.data.meta.eventId);
  });
});

/** A held chat search on a memory install, with every evaluation it starts recorded. */
function evaluatedChat() {
  const held = heldPipeline(false);
  const storage = createStorage({ preferenceStore: "memory" });
  const processed: EvalEventContext[] = [];
  const app = createApp({
    storage, recommendationPipeline: held.pipeline, logger: quiet,
    evalWorker: { processEvent: async (event) => { processed.push(event); } },
  });
  return { held, storage, processed, app };
}

test("a chat deleted while its answer is being saved is not evaluated", async () => {
  const { held, storage, processed, app } = evaluatedChat();
  const { writeTurn } = storage.chatSessionRepository;
  storage.chatSessionRepository.writeTurn = async (question, answer) => {
    // The deletion lands between the finished search and the save.
    if (answer) await storage.chatSessionRepository.deleteSession(question.chatId, question.userId);
    return writeTurn(question, answer);
  };
  await withServer(app, async (base) => {
    const api = client(base);
    const id = await api.start({ query: "blackgaze", chatId: "gone", turnId: "t1" });
    await tick();
    held.answer();
    await tick();
    assert.equal((await api.send("GET", `/recommendations/jobs/${id}`)).data.status, "failed");
    assert.deepEqual(processed, []);
  });
});

test("a repeated chat turn answers from the saved chat and is evaluated once", async () => {
  const { held, processed, app } = evaluatedChat();
  await withServer(app, async (base) => {
    const api = client(base);
    const turn = { query: "blackgaze", chatId: "c1", turnId: "t1" };
    await api.start(turn);
    await tick();
    held.answer("First answer");
    await tick();
    const repeated = await api.start(turn);
    await tick();
    const { data } = await api.send("GET", `/recommendations/jobs/${repeated}`);
    assert.equal(data.status, "done");
    assert.equal(held.calls.length, 1);
    assert.equal(processed.length, 1);
  });
});

test("of two searches answering the same chat turn, only the saved answer is evaluated", async () => {
  const { held, storage, processed, app } = evaluatedChat();
  const { writeTurn } = storage.chatSessionRepository;
  await withServer(app, async (base) => {
    const api = client(base);
    const id = await api.start({ query: "blackgaze", chatId: "c1", turnId: "t1" });
    await tick();
    // Another process saved its answer to this turn first.
    await writeTurn({ chatId: "c1", turnId: "t1", query: "blackgaze" }, {
      content: "Saved elsewhere", batch: { recommendations: [], mode: "fresh" },
    });
    held.answer("Too late");
    await tick();
    const { data } = await api.send("GET", `/recommendations/jobs/${id}`);
    assertRecord(data.response);
    assert.equal(data.response.assistantReply, "Saved elsewhere");
    assert.deepEqual(processed, []);
  });
});

test("the answer has left before its evaluation starts", async () => {
  // Storing a record blocks the process for as long as SQLite waits for a lock.
  let response: { writableEnded: boolean } | undefined;
  let answeredFirst: boolean | undefined;
  const app = createApp({
    recommendationPipeline: { recommend: async () => ({ recommendations: [], assistantReply: "Try Fen.", meta: { turn: "search" } }) },
    evalWorker: { processEvent: async () => { answeredFirst = response?.writableEnded; } },
  });
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    server.on("request", (_request, outgoing) => { response = outgoing; });
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const sent = await client(`http://127.0.0.1:${address.port}`).send("POST", "/recommendations", { query: "blackgaze" });
    assert.equal(sent.status, 200);
    await tick();
    assert.equal(answeredFirst, true);
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("an evaluation that never ends does not hold up the answer", async () => {
  const held = heldPipeline();
  const app = createApp({ recommendationPipeline: held.pipeline, evalWorker: { processEvent: () => new Promise(() => {}) } });
  await withServer(app, async (base) => {
    const api = client(base);
    const id = await api.start({ query: "blackgaze", chatId: "c1", turnId: "t1" });
    await tick();
    held.answer();
    await tick();
    assert.equal((await api.send("GET", `/recommendations/jobs/${id}`)).data.status, "done");
  });
});

test("DELETE before consuming the start response is idempotent, including after completion", async () => {
  const held = heldPipeline(false);
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const starting = await fetch(`${base}/recommendations/jobs`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "blackgaze" }),
    });
    const location = starting.headers.get("location");
    assert.ok(location);
    assert.equal((await api.send("DELETE", location)).status, 204);
    assert.equal((await api.send("DELETE", location)).status, 204);
    await starting.text();
    held.answer("late answer");
    await tick();
    assert.equal((await api.send("GET", location)).data.status, "cancelled");
    const next = await api.start();
    held.answer("finished answer");
    await tick();
    assert.equal((await api.send("DELETE", `/recommendations/jobs/${next}`)).status, 204);
    const state = await api.send("GET", `/recommendations/jobs/${next}`);
    assert.equal(state.data.status, "done");
    assertRecord(state.data.response);
    assert.equal(state.data.response.assistantReply, "finished answer");
  });
});

for (const failure of [
  { cause: Object.assign(new Error("initializing"), { code: "recommendation_initializing" }), status: 503, code: "recommendation_initializing" },
  { cause: Object.assign(new Error("context"), { code: "recommendation_context_unavailable" }), status: 502, code: "recommendation_context_unavailable" },
  { cause: new Error("pipeline failure"), status: 502, code: "recommendation_unavailable" },
  { cause: new DOMException("timed out", "TimeoutError"), status: 502, code: "recommendation_unavailable" },
]) {
  test(`legacy and job routes preserve staging error mapping for ${failure.cause.message}`, async () => {
    await withServer(createApp({ recommendationPipeline: { recommend: async () => { throw failure.cause; } }, logger: quiet }), async (base) => {
      const api = client(base);
      const legacy = await api.send("POST", "/recommendations", { query: "blackgaze" });
      assert.equal(legacy.status, failure.status);
      assertRecord(legacy.data.error);
      assert.equal(legacy.data.error.code, failure.code);
      const id = await api.start();
      const result = await api.follow(id);
      assert.deepEqual(result.events.map((entry) => entry.event), [{ type: "error", status: failure.status, error: legacy.data.error }]);
    });
  });
}

test("legacy validation errors retain the staging status and public code", async () => {
  await withServer(createApp({ recommendationPipeline: heldPipeline().pipeline }), async (base) => {
    const api = client(base);
    const old = await api.send("POST", "/recommendations", { query: "" });
    const job = await api.send("POST", "/recommendations/jobs", { query: "" });
    assert.equal(old.status, 400);
    assertRecord(old.data.error);
    assert.equal(old.data.error.code, "validation_error");
    assert.deepEqual(job.data, old.data);
  });
});

test("a fresh pipeline over the same store skips the bands already shown in the owner's chat", async t => {
  const bands = ["Fen", "Olhava"];
  const { client: model } = fakeModelClient({
    extract: () => extractedCandidates(bands.map(name => ({ name }))),
    rank: ({ user }) => {
      const first = /^artist: (.+)$/m.exec(user)![1]!;
      return rankedRecommendations([{ artist: first, why: "Atmospheric guitars. https://blog.example/ffo" }]);
    },
  });
  const { fetchImpl: lookups } = fakeFetch({
    brave: () => braveResults([{ title: "FFO Alcest", url: "https://blog.example/ffo", description: bands.join(", ") }]),
    musicbrainz: () => musicbrainzArtists(bands.map(name => ({ id: `mbid-${name}`, name }))),
  });
  const http = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1") return http(input, init);
    if (url.hostname !== "model.example") return lookups(input, init);
    const body = await new Request(input, init).json();
    assertRecord(body);
    assert.ok(Array.isArray(body.messages));
    const { content } = await model.invoke(body.messages);
    const message = { role: "assistant", content };
    if (body.stream) {
      const chunk = { choices: [{ index: 0, delta: message, finish_reason: "stop" }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
    }
    return Response.json({ choices: [{ index: 0, message, finish_reason: "stop" }] });
  });

  const storage = createStorage();
  let token: string | undefined;
  try {
    for (const expected of bands) {
      const recommendationPipeline = createRecommendationPipeline({
        runtimeConfig: {
          llm: resolveLlmConfig({ SCW_SECRET_KEY: "test", SCW_BASE_URL: "https://model.example/v1" }),
          braveApiKey: "test", researchMaxReflectionSearches: 0,
        },
        preferenceRepository: storage.preferenceRepository,
      });
      const app = createApp({ storage, recommendationPipeline, runtimeConfig: { jwtSecret: "saved-chat-test-secret" } });
      await withServer(app, async base => {
        if (!token) {
          const account = await client(base).send("POST", "/auth/register", {
            email: "listener@example.com", displayName: "Listener", password: "pw",
          });
          assert.equal(account.status, 201);
          token = String(account.data.token);
        }
        const api = client(base, token);
        const messages = expected === "Fen" ? [] : [{ role: "user", content: "bands like Alcest" }];
        const id = await api.start({ chatId: "saved-chat", query: messages.length ? "more" : "bands like Alcest", messages });
        const { events } = await api.follow(id);
        const done = events.at(-1)!.event;
        assert.equal(done.type, "done", JSON.stringify(done));
        assertRecord(done.response);
        assert.ok(Array.isArray(done.response.recommendations));
        assert.deepEqual(done.response.recommendations.map(card => card.artist), [expected]);
      });
    }
  } finally {
    await storage.close();
  }
});

test("the job keeps its question and cards in its chat before reporting done", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const chatId = "my-first-chat";
    const query = "Recommend atmospheric bands with long, sparse guitar arrangements like these";
    const id = await api.start({ chatId, query });
    assert.equal(held.calls[0]?.request.conversationId, chatId);
    held.answer();
    assert.deepEqual(types((await api.follow(id)).events), ["done"]);
    const stored = await api.send("GET", "/sessions/" + chatId);
    assert.equal(stored.status, 200);
    assertRecord(stored.data.session);
    assert.equal(stored.data.session.title, "Recommend atmospheric bands with long, sparse guitar…");
    const messages = stored.data.messages;
    assert.ok(Array.isArray(messages));
    assert.deepEqual(messages.map((m) => m.content), [query, "Try Fen."]);
    assert.equal(messages[1].recommendations[0].artist, "Fen");
  });
});

test("deleting a chat stops its running search and forgets its finished one", async () => {
  const held = heldPipeline();
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    const finished = await api.start({ chatId: "old-chat", query: "slowcore" });
    held.answer();
    assert.deepEqual(types((await api.follow(finished)).events), ["done"]);
    const running = await api.start({ chatId: "old-chat", query: "more slowcore" });

    assert.equal((await api.send("DELETE", "/sessions/old-chat")).status, 204);

    assert.equal(held.listener().signal?.aborted, true);
    assert.equal((await api.send("GET", `/recommendations/jobs/${running}`)).status, 404);
    assert.equal((await api.send("GET", `/recommendations/jobs/${finished}`)).status, 404, "the held answer is gone too");
    assert.equal((await api.send("GET", "/sessions/old-chat")).status, 404);
  });
});

test("deleting a chat that is already gone still stops the search the user runs in it", async () => {
  const held = heldPipeline();
  const chats = createInMemoryChatSessionRepository();
  await withServer(createApp({ recommendationPipeline: held.pipeline, chatSessionRepository: chats }), async (base) => {
    const api = client(base);
    const running = await api.start({ chatId: "raced-chat", query: "slowcore" });
    await chats.deleteSession("raced-chat");

    assert.equal((await api.send("DELETE", "/sessions/raced-chat")).status, 404);

    assert.equal(held.listener().signal?.aborted, true);
    assert.equal((await api.send("GET", `/recommendations/jobs/${running}`)).status, 404);
  });
});

test("a search that finishes after its chat was deleted does not bring the chat back", async () => {
  const held = heldPipeline(false);
  await withServer(createApp({ recommendationPipeline: held.pipeline }), async (base) => {
    const api = client(base);
    await api.start({ chatId: "gone-chat", query: "slowcore" });
    assert.equal((await api.send("DELETE", "/sessions/gone-chat")).status, 204);

    held.answer();
    await tick();

    assert.equal((await api.send("GET", "/sessions/gone-chat")).status, 404);
    assert.deepEqual((await api.send("GET", "/sessions")).data.sessions, []);
  });
});

test("deleting a chat forgets the bands it showed, for its owner only", async () => {
  const forgotten: Array<[string | undefined, string]> = [];
  const recommendationPipeline = {
    recommend: async () => ({ recommendations: [], assistantReply: "Fine.", meta: { turn: "answer" } }),
    forgetChat: (userId: string | undefined, chatId: string) => { forgotten.push([userId, chatId]); },
  };
  await withServer(createApp({ recommendationPipeline }), async (base) => {
    const api = client(base);
    await api.follow(await api.start({ chatId: "anonymous-chat", query: "slowcore" }));
    assert.equal((await api.send("DELETE", "/sessions/anonymous-chat")).status, 204);
    assert.deepEqual(forgotten, [[undefined, "anonymous-chat"]]);
  });
  forgotten.length = 0;
  const storage = createStorage();
  try {
    const app = createApp({ storage, recommendationPipeline, runtimeConfig: { jwtSecret: "search-jobs-route-test-secret" } });
    await withServer(app, async (base) => {
      const account = await client(base).send("POST", "/auth/register", { email: "ana@example.com", displayName: "Ana", password: "pw" });
      const ana = client(base, String(account.data.token));
      await ana.follow(await ana.start({ chatId: "ana-chat", query: "slowcore" }));
      assert.equal((await ana.send("DELETE", "/sessions/ana-chat")).status, 204);
      assert.equal(forgotten.length, 1);
      assert.equal(forgotten[0]![1], "ana-chat");
      assert.ok(forgotten[0]![0], "the signed-in owner's id, as the conversation key uses it");
    });
  } finally {
    await storage.close();
  }
});

test("deleting a chat leaves other chats' and other users' searches running", async () => {
  const held = heldPipeline();
  const storage = createStorage();
  try {
    const app = createApp({ storage, recommendationPipeline: held.pipeline, runtimeConfig: { jwtSecret: "search-jobs-route-test-secret" } });
    await withServer(app, async (base) => {
      const register = async (email: string) =>
        client(base, String((await client(base).send("POST", "/auth/register", { email, displayName: email, password: "pw" })).data.token));
      const ana = await register("ana@example.com");
      const bo = await register("bo@example.com");
      const anasOld = await ana.start({ chatId: "ana-old", query: "slowcore" });
      held.answer();
      await ana.follow(anasOld);
      const anasJob = await ana.start({ chatId: "ana-current", query: "sadcore" });
      await tick();
      const anasSignal = held.listener().signal;
      const bosJob = await bo.start({ chatId: "bo-chat", query: "shoegaze" });
      await tick();
      const bosSignal = held.listener().signal;

      assert.equal((await bo.send("DELETE", "/sessions/ana-current")).status, 404, "someone else's chat does not exist");
      assert.equal(anasSignal?.aborted, false);
      assert.equal((await ana.send("DELETE", "/sessions/ana-old")).status, 204);

      assert.equal(anasSignal?.aborted, false);
      assert.equal(bosSignal?.aborted, false);
      assert.equal((await ana.send("GET", `/recommendations/jobs/${anasJob}`)).data.status, "running");
      assert.equal((await bo.send("GET", `/recommendations/jobs/${bosJob}`)).data.status, "running");
      assert.equal((await ana.send("GET", "/sessions/ana-current")).status, 200);
    });
  } finally {
    await storage.close();
  }
});

test("restarting a delivered turn replays its saved answer and legacy jobs leave chats alone", async () => {
  let calls = 0;
  await withServer(createApp({ recommendationPipeline: { recommend: async () => ({
    recommendations: [], assistantReply: "Answer " + ++calls, meta: { turn: "answer" },
  }) } }), async (base) => {
    const api = client(base);
    await api.follow(await api.start({ query: "legacy", conversationId: "old-client" }));
    assert.deepEqual((await api.send("GET", "/sessions")).data.sessions, []);
    const question = { query: "next", chatId: "saved-chat", turnId: "stable-turn" };
    const first = await api.follow(await api.start(question));
    const retry = await api.follow(await api.start(question));
    assert.deepEqual(retry.events.map((e) => e.event), first.events.map((e) => e.event));
    assert.equal(calls, 2);
  });
});
