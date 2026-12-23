import assert from "node:assert/strict";
import { test } from "node:test";

import { completeRecommendationTurn } from "../src/completeRecommendationTurn.js";
import type { EvalEventContext } from "../src/eval/evalWorker.js";

const context = {
  query: "more slowcore",
  mode: "fresh",
  sessionId: "session",
  userId: "owner",
  obscurityTarget: "underground",
  pipelineVersion: "test-version",
};
const recommendations = [{ artist: "Duster", why: "Sparse guitars", sourceSignals: [], evidenceUrls: [], listenerCount: null }];
const diagnostics = { braveHitCount: 6, extractedCandidateCount: 4, verifiedCount: 2, reflectionTriggered: true, searchBudgetUsed: 3 };

/** Evaluation starts in a later turn of the event loop than the answer. */
const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve));

for (const turn of ["search", "pick"]) {
  test(`a completed ${turn} shares its feedback id with eval and keeps diagnostics private`, async () => {
    const events: EvalEventContext[] = [];
    const { reply, startEvaluation } = completeRecommendationTurn({
      recommendations, assistantReply: "Try Duster.", meta: { turn, model: "test-model", pipelineDiagnostics: diagnostics },
    }, context, { evalWorker: { async processEvent(event) { events.push(event); } } });

    assert.ok(reply.meta.eventId);
    assert.deepEqual(events, [], "nothing is evaluated before the caller has saved the answer");
    startEvaluation();
    await nextTurn();
    assert.deepEqual(events, [{ ...context, eventId: reply.meta.eventId, recommendations, pipelineDiagnostics: diagnostics }]);
    assert.deepEqual(reply, {
      recommendations, assistantReply: "Try Duster.",
      meta: { turn, model: "test-model", eventId: reply.meta.eventId, aiGenerated: true, generatedAt: reply.meta.generatedAt, pipelineVersion: "test-version" },
    });
    assert.equal(new Date(reply.meta.generatedAt).toISOString(), reply.meta.generatedAt);
  });
}

test("an answer in words carries provenance and skips feedback and eval", async () => {
  const events: EvalEventContext[] = [];
  const { reply, startEvaluation } = completeRecommendationTurn({
    recommendations: [], assistantReply: "You're welcome.", meta: { turn: "answer", pipelineDiagnostics: null },
  }, context, { evalWorker: { async processEvent(event) { events.push(event); } } });

  startEvaluation();
  await nextTurn();
  assert.equal(reply.meta.aiGenerated, true);
  assert.equal(reply.assistantReply, "You're welcome.");
  assert.equal("eventId" in reply.meta, false);
  assert.equal("pipelineDiagnostics" in reply.meta, false);
  assert.deepEqual(events, []);
});

test("a batch gets a feedback id even with eval off and optional pipeline fields absent", () => {
  const { reply } = completeRecommendationTurn({ recommendations }, context, {});
  assert.equal(typeof reply.meta.eventId, "string");
  assert.equal(reply.assistantReply, "");
});

test("eval rejection logs only the batch id and leaves its reply available", async () => {
  const errors: Record<string, unknown>[] = [];
  const { reply, startEvaluation } = completeRecommendationTurn({ recommendations }, context, {
    evalWorker: { async processEvent() { throw new Error("private upstream error"); } },
    logError: (entry) => errors.push(entry),
  });

  startEvaluation();
  assert.deepEqual(reply.recommendations, recommendations);
  await nextTurn();
  assert.deepEqual(errors, [{ component: "recommendations", event: "recommendation_eval_failed", eventId: reply.meta.eventId }]);
});
