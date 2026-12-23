import test from "node:test";
import assert from "node:assert/strict";
import type { ChatModelClient } from "../../src/agent/modelUtils.js";
import { resolveLlmConfig } from "../../src/config/models.js";
import { buildJudgePrompt, createJudgeWorker, judgeModelFor } from "../../src/eval/judgeWorker.js";
import { createInMemoryEvalRepository, createNoOpEvalRepository } from "../../src/eval/evalRepository.js";
import type { BandEvalScoreInput } from "../../src/eval/evalRepository.js";
import { createApp } from "../../src/app.js";
import { createStorage } from "../../src/storage/createStorage.js";
import { eventually } from "../helpers/eventually.js";
import { answer, startScaleway } from "../helpers/scaleway.js";
import { assertArray, assertRecord } from "../helpers/typeAssertions.js";

type Prompt = Array<{ role: string; content: string }>;

/** A judge model that answers with `reply` (or throws it) and records each prompt. */
function fakeJudge(reply: string | Error, prompts: Prompt[] = []): ChatModelClient {
  return {
    async invoke(prompt) {
      prompts.push(prompt);
      if (reply instanceof Error) throw reply;
      return { content: reply };
    },
  };
}

const sampleBands = [
  {
    bandName: "Wolves in the Throne Room",
    query: "atmospheric black metal",
    obscurityTarget: "underground",
    why: "Atmospheric DSBM from the Pacific Northwest.",
    sourceSignals: ["web_search"],
    evidenceUrls: ["https://bandcamp.com/wittr"],
    listeners: 80000,
    citationSupportRate: 1.0,
    genericWhyFlag: false,
  },
  {
    bandName: "Deafheaven",
    query: "atmospheric black metal",
    obscurityTarget: "underground",
    why: "Known for their blackgaze sound.",
    sourceSignals: ["agent_reasoning"],
    evidenceUrls: [],
    listeners: 600000,
    citationSupportRate: 1.0,
    genericWhyFlag: true,
  },
];

const judgeReply = JSON.stringify({
        "Wolves in the Throne Room": {
          relevance: 0.9,
          obscurity_fit: 0.8,
          evidence_quality: 0.7,
          discovery_value: 0.85,
          reasoning: "Excellent atmospheric black metal, fits underground target.",
        },
        Deafheaven: {
          relevance: 0.8,
          obscurity_fit: 0.3,
          evidence_quality: 0.4,
          discovery_value: 0.6,
          reasoning: "Well-known band, generic why-text.",
        },
});

test("buildJudgePrompt: includes all bands in one user message", () => {
  const { system, user } = buildJudgePrompt(sampleBands);

  assert.ok(typeof system === "string" && system.length > 0, "system prompt should be non-empty");
  const parsed: unknown = JSON.parse(user);
  assertArray(parsed);
  assert.equal(parsed.length, 2);
  assert.ok(parsed.some((band) => {
    assertRecord(band);
    return band.band_name === "Wolves in the Throne Room";
  }));
  assert.ok(parsed.some((band) => {
    assertRecord(band);
    return band.band_name === "Deafheaven";
  }));
});

test("buildJudgePrompt: includes all required fields per band", () => {
  const { user } = buildJudgePrompt(sampleBands);
  const parsed: unknown = JSON.parse(user);
  assertArray(parsed);
  const wittr = parsed.find((band) => {
    assertRecord(band);
    return band.band_name === "Wolves in the Throne Room";
  });
  assertRecord(wittr);
  assert.ok("query" in wittr);
  assert.ok("obscurity_target" in wittr);
  assert.ok("why" in wittr);
  assert.ok("source_signals" in wittr);
  assert.ok("evidence_urls" in wittr);
  assert.ok("listeners" in wittr);
  assert.ok("citation_support_rate" in wittr);
  assert.ok("generic_why_flag" in wittr);
});

// ─── #325: obscurity fit is two-sided, against the target ranges ─────────────

test("the judge is told each target's listener range and that missing it downwards is a miss too", () => {
  const { system } = buildJudgePrompt(sampleBands);
  assert.ok(system.includes("cult = 20,000–500,000"), "cult range");
  assert.ok(system.includes("underground = 2,000–50,000"), "underground range");
  assert.ok(system.includes("obscure = 0–5,000"), "obscure range");
  assert.match(system, /more obscure than (the target|requested)/i);
  assert.doesNotMatch(system, /at or below the target/i, "the one-sided rule is gone");
});

test("each band tells the judge where its listeners fall against the requested range", () => {
  const bands = [
    { ...sampleBands[0], obscurityTarget: "cult", listeners: 3_000 },
    { ...sampleBands[0], bandName: "Fits", obscurityTarget: "underground", listeners: 30_000 },
    { ...sampleBands[0], bandName: "No count", obscurityTarget: "underground", listeners: null },
    { ...sampleBands[0], bandName: "No target", obscurityTarget: null, listeners: 3_000 },
  ];
  const parsed: unknown = JSON.parse(buildJudgePrompt(bands).user);
  assertArray(parsed);
  const fits = parsed.map((band) => {
    assertRecord(band);
    return band.target_range_fit;
  });
  // "No count" shares its target with a counted band, so it counts as obscure, as in the search filter.
  assert.deepEqual(fits, ["tooObscure", "inRange", "tooObscure", null]);
});

test("with no listener count for any band, the judge gets no fit and judges from the evidence", () => {
  const bands = [
    { ...sampleBands[0], obscurityTarget: "cult", listeners: null },
    { ...sampleBands[0], bandName: "Other", obscurityTarget: "cult", listeners: undefined },
  ];
  const parsed: unknown = JSON.parse(buildJudgePrompt(bands).user);
  assertArray(parsed);
  for (const band of parsed) {
    assertRecord(band);
    assert.equal(band.target_range_fit, null);
  }
});

test("the judge sends all bands in one call, system prompt first", async () => {
  const prompts: Prompt[] = [];
  const worker = createJudgeWorker({
    judgeModel: fakeJudge(judgeReply, prompts),
    modelId: "mistral-medium-3.5-128b",
    evalRepository: createInMemoryEvalRepository(),
  });

  await worker.judgeEvent("event-1", sampleBands);

  assert.equal(prompts.length, 1, "exactly one call for all bands");
  assert.deepEqual(prompts[0]!.map((m) => m.role), ["system", "user"]);
  assert.ok(prompts[0]![1]!.content.includes("Wolves in the Throne Room"));
  assert.ok(prompts[0]![1]!.content.includes("Deafheaven"));
});

test("the judge stores each band's scores with the model that produced them", async () => {
  const repo = createInMemoryEvalRepository();
  const eventId = await repo.logEvent({
    query: "atmospheric black metal",
    mode: "fresh",
    pipelineVersion: "1.0.0",
    pipelineDiagnostics: {
      braveHitCount: 0,
      extractedCandidateCount: 0,
      verifiedCount: 0,
      reflectionTriggered: false,
      searchBudgetUsed: 0,
    },
    recommendationCount: 2,
  });
  const worker = createJudgeWorker({
    judgeModel: fakeJudge(judgeReply),
    modelId: "mistral-medium-3.5-128b",
    evalRepository: repo,
  });

  await worker.judgeEvent(eventId, sampleBands);

  const scores = await repo.listBandEvalScores(eventId);
  const wittr = scores.find((s) => s.bandName === "Wolves in the Throne Room");
  assert.ok(wittr, "WITTR score should exist");
  assert.equal(wittr.relevance, 0.9);
  assert.equal(wittr.obscurityFit, 0.8);
  assert.equal(wittr.evidenceQuality, 0.7);
  assert.equal(wittr.discoveryValue, 0.85);
  assert.ok(typeof wittr.judgePromptHash === "string" && wittr.judgePromptHash.length > 0);
  // Provenance must name the model that was called. An earlier version recorded
  // a hard-coded model id that had never seen the input.
  assert.equal(wittr.modelId, "mistral-medium-3.5-128b");
  const deafheaven = scores.find((s) => s.bandName === "Deafheaven");
  assert.equal(deafheaven?.obscurityFit, 0.3);
});

test("the judge stores one score per band", async () => {
  const upsertCalls: BandEvalScoreInput[] = [];
  const worker = createJudgeWorker({
    judgeModel: fakeJudge(judgeReply),
    modelId: "m",
    evalRepository: { ...createNoOpEvalRepository(), upsertBandEvalScores: async (scores) => { upsertCalls.push(...scores); } },
  });

  await worker.judgeEvent("event-1", sampleBands);

  assert.deepEqual(upsertCalls.map((c) => c.bandName).sort(), ["Deafheaven", "Wolves in the Throne Room"]);
});

test("a judge answer wrapped in prose or a reasoning block is still read", async () => {
  const upsertCalls: BandEvalScoreInput[] = [];
  const worker = createJudgeWorker({
    judgeModel: fakeJudge(`<think>{"draft": true} weighing both bands</think>Here you go:\n${judgeReply}`),
    modelId: "m",
    evalRepository: { ...createNoOpEvalRepository(), upsertBandEvalScores: async (scores) => { upsertCalls.push(...scores); } },
  });

  await worker.judgeEvent("event-1", sampleBands);

  assert.equal(upsertCalls.length, 2);
});

for (const [what, reply] of [
  ["a timeout", new Error("judge timeout")],
  ["a provider error", new Error("429 Too Many Requests")],
  ["malformed JSON", "not valid json {{{"],
] as const) {
  test(`the judge never throws on ${what}: scoring is off the request path`, async () => {
    const worker = createJudgeWorker({
      judgeModel: fakeJudge(reply),
      modelId: "m",
      evalRepository: createInMemoryEvalRepository(),
    });
    await assert.doesNotReject(() => worker.judgeEvent("event-1", sampleBands));
  });
}

test("the judge makes no call when there is nothing to judge", async () => {
  const prompts: Prompt[] = [];
  const worker = createJudgeWorker({
    judgeModel: fakeJudge(judgeReply, prompts),
    modelId: "m",
    evalRepository: createInMemoryEvalRepository(),
  });

  await worker.judgeEvent("event-1", []);

  assert.equal(prompts.length, 0);
});

// ─── the configured judge, over HTTP ──────────────────────────────────────────

test("the configured judge asks Scaleway for JSON at temperature 0", async () => {
  const bodies: Array<{ url: string; auth: string | null; body: Record<string, unknown> }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    bodies.push({ url: request.url, auth: request.headers.get("authorization"), body: (await request.json()) as Record<string, unknown> });
    return new Response(
      JSON.stringify({
        id: "c",
        object: "chat.completion",
        created: 0,
        model: "gemma-4-26b-a4b-it",
        choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: judgeReply } }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;
  const llm = resolveLlmConfig({ SCW_SECRET_KEY: "scw" });

  const judgeModel = judgeModelFor(llm, fetchImpl);
  assert.ok(judgeModel, "a Scaleway key configures a judge");
  const worker = createJudgeWorker({ judgeModel, modelId: llm.judge!.model, evalRepository: createInMemoryEvalRepository() });
  await worker.judgeEvent("e1", sampleBands);

  assert.equal(bodies.length, 1);
  assert.equal(bodies[0]!.url, "https://api.scaleway.ai/v1/chat/completions");
  assert.equal(bodies[0]!.auth, "Bearer scw");
  assert.equal(bodies[0]!.body.model, "gemma-4-26b-a4b-it");
  assert.equal(bodies[0]!.body.temperature, 0);
  assert.deepEqual(bodies[0]!.body.response_format, { type: "json_object" });
});

test("a config without a judge gives no judge model", () => {
  assert.equal(judgeModelFor({ ...resolveLlmConfig({ SCW_SECRET_KEY: "scw" }), judge: null }), null);
});

function captureWarnings(t: test.TestContext) {
  const lines: string[] = [];
  t.mock.method(console, "warn", (line: unknown) => { lines.push(String(line)); });
  return lines;
}

test("a judge that takes too long is hung up on, and not asked again", { timeout: 10_000 }, async (t) => {
  const warnings = captureWarnings(t);
  const { llm, requests } = await startScaleway(t, () => {});
  const model = judgeModelFor(llm)!;
  let call: Promise<unknown> | undefined;
  const judgeModel: ChatModelClient = { invoke: (prompt, options) => (call = model.invoke(prompt, options)) as Promise<{ content: unknown }> };
  const worker = createJudgeWorker({ judgeModel, modelId: "m", evalRepository: createInMemoryEvalRepository(), timeoutMs: 200 });

  await worker.judgeEvent("event-1", sampleBands);
  await requests[0]!.hungUp;
  // Once the client itself has given up, no retry can follow.
  await assert.rejects(call!);

  assert.equal(requests.length, 1);
  assert.equal((JSON.parse(warnings[0]!) as Record<string, unknown>).reason, "timeout");
});

test("closing the storage ends a running judge call without storing or reporting anything", { timeout: 10_000 }, async (t) => {
  const warnings = captureWarnings(t);
  const { llm, requests } = await startScaleway(t, () => {});
  const closing = new AbortController();
  const stored: BandEvalScoreInput[] = [];
  const worker = createJudgeWorker({
    judgeModel: judgeModelFor(llm)!, modelId: "m", closeSignal: closing.signal,
    evalRepository: { ...createNoOpEvalRepository(), upsertBandEvalScores: async (scores) => { stored.push(...scores); } },
  });

  const judging = worker.judgeEvent("event-1", sampleBands);
  await eventually(() => requests.length === 1);
  closing.abort();
  await judging;
  await requests[0]!.hungUp;
  await worker.judgeEvent("event-2", sampleBands);

  assert.equal(requests.length, 1, "nothing is judged after closing");
  assert.deepEqual([stored, warnings], [[], []]);
});

test("closing the API's storage ends the judge call it is running", { timeout: 10_000 }, async (t) => {
  const { llm, requests } = await startScaleway(t, () => {});
  const storage = createStorage({ preferenceStore: "memory", evalDashboardEnabled: true });
  const app = createApp({
    storage, runtimeConfig: { llm, evalDashboardEnabled: true },
    recommendationPipeline: { recommend: async () => ({
      recommendations: [{ artist: "Fen", why: "Bleak.", sourceSignals: [], evidenceUrls: [], listenerCount: null }],
    }) },
  });
  const server = app.listen(0);
  t.after(() => { server.closeAllConnections(); server.close(); });
  await new Promise((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  await fetch(`http://127.0.0.1:${address.port}/recommendations`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query: "blackgaze" }),
  });
  await eventually(() => requests.length === 1);

  await storage.close();
  await requests[0]!.hungUp;
});

test("a judge client that throws at once is reported like any failed call", { timeout: 10_000 }, async (t) => {
  const warnings = captureWarnings(t);
  const worker = createJudgeWorker({
    judgeModel: { invoke() { throw new Error("no connection"); } }, modelId: "m",
    evalRepository: createInMemoryEvalRepository(), timeoutMs: 20,
  });

  await worker.judgeEvent("event-1", sampleBands);
  // An abort listener left behind would reject unhandled here, which fails the test.
  await new Promise((resolve) => setTimeout(resolve, 60));

  assert.equal((JSON.parse(warnings[0]!) as Record<string, unknown>).reason, "request_failed");
});

for (const [what, reason, respond] of [
  ["prose", "unreadable_answer", (r: Parameters<typeof answer>[0]) => answer(r, "[SECRET-ANSWER about atmospheric black metal]")],
  ["a refusal by the provider", "http_400", (r: Parameters<typeof answer>[0]) => {
    r.statusCode = 400;
    r.end(JSON.stringify({ error: { message: "SECRET-ANSWER atmospheric black metal" } }));
  }],
] as const) {
  test(`a judge that answers with ${what} is reported without its words or the search`, async (t) => {
    const warnings = captureWarnings(t);
    const { llm } = await startScaleway(t, respond);
    const worker = createJudgeWorker({ judgeModel: judgeModelFor(llm)!, modelId: "m", evalRepository: createInMemoryEvalRepository() });

    await worker.judgeEvent("event-1", sampleBands);

    assert.equal(warnings.length, 1);
    assert.equal((JSON.parse(warnings[0]!) as Record<string, unknown>).reason, reason);
    assert.doesNotMatch(warnings[0]!, /SECRET-ANSWER|atmospheric/);
  });
}
