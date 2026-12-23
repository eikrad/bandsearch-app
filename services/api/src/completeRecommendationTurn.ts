import { randomUUID } from "node:crypto";

import type { Recommendation } from "../../../shared/schemas/src/contracts.js";
import type { PipelineDiagnostics } from "./eval/evalRepository.js";
import type { EvalEventContext, EvalWorker } from "./eval/evalWorker.js";
import { writeStructuredLog } from "./http/structuredLog.js";

export type RecommendationPipelineResult = {
  recommendations: Recommendation[];
  assistantReply?: string;
  meta?: Record<string, unknown> & { pipelineDiagnostics?: PipelineDiagnostics | null };
};

type CompletionContext = Pick<EvalEventContext, "query" | "mode" | "sessionId" | "userId" | "obscurityTarget" | "pipelineVersion">;

/**
 * Finish a conversation turn once, before the search job publishes its
 * replayable answer. The caller starts the evaluation itself, once the answer
 * is saved: a search whose chat is gone must leave no quality record (#248).
 */
export function completeRecommendationTurn(
  result: RecommendationPipelineResult,
  context: CompletionContext,
  { evalWorker, logError = (entry) => writeStructuredLog("error", entry) }: {
    evalWorker?: EvalWorker;
    logError?: (entry: Record<string, unknown>) => void;
  },
) {
  const { pipelineDiagnostics, ...publicMeta } = result.meta ?? {};
  const eventId = publicMeta.turn === "answer" ? undefined : randomUUID();

  /**
   * Waits for the next turn of the event loop, so the answer is on its way
   * first: a local eval store is synchronous, and while another process holds
   * its lock it blocks everything here, other requests included (#248). Never
   * waited for; a failure only reaches the log.
   */
  function startEvaluation() {
    if (!eventId || !evalWorker) return;
    const event = {
      ...context,
      obscurityTarget: context.obscurityTarget ?? null,
      eventId,
      recommendations: result.recommendations,
      pipelineDiagnostics: pipelineDiagnostics ?? {
        braveHitCount: 0,
        extractedCandidateCount: 0,
        verifiedCount: 0,
        reflectionTriggered: false,
        searchBudgetUsed: 0,
      },
    };
    setImmediate(() => {
      void evalWorker.processEvent(event).catch(() => {
        logError({ component: "recommendations", event: "recommendation_eval_failed", eventId });
      });
    });
  }

  const reply = {
    recommendations: result.recommendations,
    assistantReply: result.assistantReply ?? "",
    meta: {
      ...publicMeta,
      aiGenerated: true,
      generatedAt: new Date().toISOString(),
      pipelineVersion: context.pipelineVersion,
      ...(eventId ? { eventId } : {}),
    },
  };
  return { reply, startEvaluation };
}
