import type { EvalRepository, PipelineDiagnostics } from "./evalRepository.js";
import type { UserRepository } from "../auth/userRepository.js";
import type { Recommendation } from "../../../../shared/schemas/src/contracts.js";
import type { JudgeWorker, JudgeInput } from "./judgeWorker.js";
import { classifyObscurityTier } from "./obscurityScorer.js";
import { scoreSearchSources, ratioToSourceQuality } from "./searchSourceScorer.js";
import { checkEvidence } from "./evidenceChecker.js";

export type EvalEventContext = {
  eventId?: string;
  query: string;
  mode: string;
  sessionId?: string | null;
  userId?: string;
  obscurityTarget?: string | null;
  pipelineVersion: string;
  pipelineDiagnostics: PipelineDiagnostics;
  recommendations: Recommendation[];
};

export type EvalWorker = {
  processEvent(ctx: EvalEventContext): Promise<void>;
};

export function createNoOpEvalWorker(): EvalWorker {
  return {
    async processEvent() {},
  };
}

/** Check the account at turn completion, before recording or judging anything.
 * Only a readable "allowed" (null) passes: no account or no stored choice skips.
 * A failed lookup rejects into the completion handler's sanitized error log. */
export function withEvalPreference(worker: EvalWorker, users: Pick<UserRepository, "findById">): EvalWorker {
  return {
    async processEvent(ctx) {
      if (ctx.userId !== undefined) {
        const user = await users.findById(ctx.userId);
        if (!user || user.evalOptedOutAt !== null) return;
      }
      return worker.processEvent(ctx);
    },
  };
}

export function createEvalWorker({
  evalRepository,
  judgeWorker,
}: {
  evalRepository: EvalRepository;
  judgeWorker?: JudgeWorker;
}): EvalWorker {
  return {
    async processEvent(ctx) {
      const checked = ctx.recommendations.map((rec) => ({ ...rec, evidence: checkEvidence(rec.why, rec.evidenceUrls) }));

      const eventId = await evalRepository.logEvent({
        id: ctx.eventId,
        query: ctx.query,
        mode: ctx.mode,
        sessionId: ctx.sessionId ?? null,
        obscurityTarget: ctx.obscurityTarget ?? null,
        pipelineVersion: ctx.pipelineVersion,
        pipelineDiagnostics: ctx.pipelineDiagnostics,
        recommendationCount: ctx.recommendations.length,
      }, checked.map(({ artist, evidenceUrls, listenerCount, evidence }) => ({
        bandName: artist,
        listeners: listenerCount,
        obscurityTier: classifyObscurityTier(listenerCount),
        sourceQuality: ratioToSourceQuality(scoreSearchSources(evidenceUrls)),
        ...evidence,
      })));

      if (!judgeWorker || checked.length === 0) return;
      await judgeWorker.judgeEvent(eventId, checked.map((rec): JudgeInput => ({
        bandName: rec.artist,
        query: ctx.query,
        obscurityTarget: ctx.obscurityTarget,
        why: rec.why,
        sourceSignals: rec.sourceSignals,
        evidenceUrls: rec.evidenceUrls,
        listeners: rec.listenerCount,
        ...rec.evidence,
      })));
    },
  };
}
