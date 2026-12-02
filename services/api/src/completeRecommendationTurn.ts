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

/** Finish a conversation turn once, before the search job publishes its replayable answer. */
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

  if (eventId && evalWorker) {
    void evalWorker.processEvent({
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
    }).catch(() => {
      logError({ component: "recommendations", event: "recommendation_eval_failed", eventId });
    });
  }

  return {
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
}
