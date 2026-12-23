import express from "express";
import type { Request, Response, NextFunction } from "express";
import helmetLib from "helmet";
import cors from "cors";
import { rateLimit } from "express-rate-limit";
import { createNoOpEvalRepository, type EvalRepository } from "./eval/evalRepository.js";
import { createNoOpEvalWorker, createEvalWorker, withEvalPreference } from "./eval/evalWorker.js";
import type { EvalWorker } from "./eval/evalWorker.js";
import { EvalPurgeRefusedError } from "./eval/retiredEvalRepository.js";
import { createRecommendationFeedback } from "./feedback/recommendationFeedback.js";
import { createJudgeWorker, createNoOpJudgeWorker, judgeModelFor } from "./eval/judgeWorker.js";

// ESM/CJS interop — helmet may wrap its export in a .default in some build environments
const helmet = ((helmetLib as unknown as { default?: typeof helmetLib }).default) ?? helmetLib;

// Read package.json version (CJS-compatible)
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { version: appVersion } = require("../../../package.json") as { version: string };

import { createMusicBrainzClient } from "./integrations/musicbrainz.js";
import { withMusicBrainzExtract, type MusicBrainzExtract } from "./integrations/musicbrainzExtract.js";
import { createWikidataImageClient } from "./integrations/wikidataImageClient.js";
import { splitPreferenceRepository } from "./preferences/preferenceRepository.js";
import { createInviteService } from "./auth/inviteService.js";
import { createAuthService } from "./auth/authService.js";
import { createAuthMiddleware } from "./auth/authMiddleware.js";
import { sendError } from "./http/errors.js";
import { writeStructuredLog } from "./http/structuredLog.js";
import { registerBandsearchRoutes, IMPORT_LIMIT_MIB } from "./routes/registerBandsearchRoutes.js";
import { redactSearchJobIds } from "./searchJobs/searchJobs.js";
import type { BandsearchRouteContext } from "./routes/registerBandsearchRoutes.js";
import type { LlmConfig } from "./config/models.js";
import { createStorage, type StorageConfig } from "./storage/createStorage.js";
import type { StorageRepositories } from "./storage/storageRepositories.js";
import { EVAL_RETENTION_DAYS_DEFAULT } from "../../../shared/schemas/src/contracts.js";

type AppRuntimeConfig = StorageConfig & {
  corsOrigin?: string;
  musicBrainzTimeoutMs?: number;
  musicBrainzRetries?: number;
  wikidataTimeoutMs?: number;
  lastFmApiKey?: string;
  /** Provider and model per role (config/models.ts); without it no judge runs. */
  llm?: LlmConfig;
  evalDashboardPassword?: string;
  jwtSecret?: string;
  /** "progressive" (default) or "enforced" — see ADR 0005. */
  authMode?: "progressive" | "enforced";
  evalDashboardEnabled?: boolean;
  evalRetentionDays?: number;
};

type CreateAppOptions = Partial<StorageRepositories> & {
  /** The opened stores; an eval store is optional for callers that predate it. */
  storage?: StorageRepositories & { evalRepository?: EvalRepository; closeSignal?: AbortSignal };
  recommendationPipeline?: BandsearchRouteContext["resolvedRecommendationPipeline"] & {
    whenReady?: () => Promise<void>;
    getReadinessSnapshot?: () => Record<string, unknown>;
  };
  musicBrainzClient?: BandsearchRouteContext["resolvedMusicBrainzClient"];
  /** The local MusicBrainz extract; artist lookups by id ask it before the web service. */
  musicBrainzExtract?: MusicBrainzExtract;
  artistImageClient?: BandsearchRouteContext["resolvedArtistImageClient"];
  evalRepository?: EvalRepository;
  evalWorker?: EvalWorker;
  runtimeConfig?: AppRuntimeConfig;
  logger?: BandsearchRouteContext["logger"];
  createTursoClient?: BandsearchRouteContext["createTursoClient"];
  /** Clock, timer and limits of the search job store (ADR 0006); tests inject a clock. */
  searchJobs?: BandsearchRouteContext["searchJobOptions"];
};

/** The code or type of an error. Its message may quote stored data or paths. */
function describeErrorCode(error: unknown): string {
  if (!(error instanceof Error)) return "unknown";
  return "code" in error && typeof error.code === "string" ? error.code : error.name;
}

export function createApp({
  storage,
  recommendationPipeline,
  preferenceRepository,
  userRepository,
  inviteRepository,
  userDataStore,
  musicBrainzClient,
  musicBrainzExtract,
  artistImageClient,
  chatSessionRepository,
  evalRepository,
  evalWorker,
  runtimeConfig = {},
  logger,
  createTursoClient,
  searchJobs,
}: CreateAppOptions = {}) {
  const app = express();
  // The API runs behind exactly one reverse proxy (Render). Trusting one hop
  // makes req.ip the client address from X-Forwarded-For instead of the
  // proxy's, so per-IP rate limits throttle the abuser, not every user at once.
  // Direct clients can supply that header themselves. Restrict network access.
  app.set("trust proxy", 1);
  app.use(helmet());
  // The operator dashboard reads only its own origin. Never approve a foreign
  // page's preflight for Authorization or forwarded IP headers on eval routes.
  const allowCrossOrigin = cors({ origin: runtimeConfig.corsOrigin || "*" });
  app.use((req, res, next) =>
    /^\/eval(?:\/|$)/i.test(req.path) ? next() : allowCrossOrigin(req, res, next));
  // Saved libraries are larger than the default limit. Their route parses them
  // itself, after authentication, so an anonymous caller cannot make us read
  // megabytes. The pattern matches paths the way Express does.
  const parseJson = express.json({ limit: "32kb" });
  app.use((req: Request, res: Response, next: NextFunction) =>
    req.method === "POST" && /^\/preferences\/import\/?$/i.test(req.path) ? next() : parseJson(req, res, next));
  app.use((req: Request, res: Response, next: NextFunction) => {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    res.locals.requestId = requestId;
    const startMs = Date.now();
    res.on("finish", () => {
      writeStructuredLog("info", {
        component: "http_request",
        requestId,
        method: req.method,
        // A search job id is its owner's handle on the job: never logged whole.
        path: redactSearchJobIds(req.path),
        status: res.statusCode,
        durationMs: Date.now() - startMs,
      });
    });
    next();
  });

  const recommendationsLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: "rate_limit_exceeded",
        message: "too many recommendation requests",
      },
    },
  });

  // Following and polling a search job: cheap, and only ever the caller's own
  // job, so generous. Starting one counts against recommendationsLimiter.
  const searchJobLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 300,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: "rate_limit_exceeded",
        message: "too many requests for search jobs",
      },
    },
  });

  // Account password and invite-code guesses share the /auth/* allowance.
  // 128-bit codes cannot be guessed, but passwords can, and register/reset
  // would otherwise be a free oracle for which addresses have accounts.
  const authenticationLimits = {
    windowMs: 15 * 60 * 1000,
    max: 20,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: "rate_limit_exceeded",
        message: "too many authentication attempts",
      },
    },
  };
  const authLimiter = rateLimit(authenticationLimits);
  // One independent budget across live eval routes. A browser's initial
  // challenge and its successful data requests are not password guesses.
  const evalAuthLimiter = rateLimit({
    ...authenticationLimits,
    skip: (req) => !req.headers.authorization,
    skipSuccessfulRequests: true,
    requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  });

  const resolvedStorage = storage ?? createStorage(runtimeConfig, {
    preferenceRepository, userRepository, inviteRepository, chatSessionRepository, userDataStore, evalRepository,
  });
  const {
    userRepository: resolvedUserRepository,
    inviteRepository: resolvedInviteRepository,
    chatSessionRepository: resolvedChatSessionRepository,
    userDataStore: resolvedUserDataStore,
  } = resolvedStorage;
  // An injected eval store wins over the storage's own, so tests can watch it.
  const resolvedEvalRepository: EvalRepository =
    evalRepository ?? resolvedStorage.evalRepository ?? createNoOpEvalRepository();
  const resolvedInviteService = createInviteService({ inviteRepository: resolvedInviteRepository });

  // One backend, handed on as two narrow views: the routes take the half they
  // touch, and the recommendation pipeline sees only the band side.
  const { bands: resolvedBandRepository, groups: resolvedBandGroupRepository } =
    splitPreferenceRepository(resolvedStorage.preferenceRepository);

  const webMusicBrainzClient = createMusicBrainzClient({
    timeoutMs: runtimeConfig.musicBrainzTimeoutMs,
    retries: runtimeConfig.musicBrainzRetries,
  });
  const resolvedMusicBrainzClient = musicBrainzClient ||
    (musicBrainzExtract ? withMusicBrainzExtract(webMusicBrainzClient, musicBrainzExtract) : webMusicBrainzClient);

  const resolvedArtistImageClient =
    artistImageClient ||
    createWikidataImageClient({
      timeoutMs: runtimeConfig.wikidataTimeoutMs || 8000,
      lastFmApiKey: runtimeConfig.lastFmApiKey ?? "",
    });

  // Recommendation feedback lives with the account data (#307). Its
  // retention runs whatever the eval dashboard does: at startup, then daily.
  // .unref() keeps the timer from holding the process open in tests and CLIs.
  const recommendationFeedback = createRecommendationFeedback({
    repository: resolvedStorage.recommendationFeedbackRepository,
  });
  const purgeExpiredFeedback = () => {
    void recommendationFeedback.purgeExpired().catch(() => {
      // A failed purge must never take the API down; the next tick retries.
    });
  };
  purgeExpiredFeedback();
  setInterval(purgeExpiredFeedback, 24 * 60 * 60 * 1000).unref();

  const jwtSecret = runtimeConfig.jwtSecret;
  const authMode = runtimeConfig.authMode ?? "progressive";
  // Fail closed: without a secret no middleware exists, which in enforced mode
  // would mean an open server that believes itself closed.
  if (authMode === "enforced" && !jwtSecret) {
    throw new Error("JWT_SECRET is required when AUTH_MODE=enforced");
  }
  const resolvedAuthService = jwtSecret
    ? createAuthService({
        userRepository: resolvedUserRepository,
        jwtSecret,
        userDataStore: resolvedUserDataStore,
      })
    : null;
  const authMiddleware = resolvedAuthService
    ? createAuthMiddleware(resolvedAuthService, resolvedUserRepository, { mode: authMode })
    : null;

  // Eval records leave after their retention period even when eval has been
  // switched off since (#429): at startup, then daily until the storage closes.
  // .unref() keeps the timer from holding the process open in tests and CLIs.
  const retentionDays = runtimeConfig.evalRetentionDays ?? EVAL_RETENTION_DAYS_DEFAULT;
  const logError = logger?.error ?? ((entry) => writeStructuredLog("error", entry));
  const purgeExpiredEvents = async () => {
    try {
      const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
      await resolvedEvalRepository.purgeEventsOlderThan(cutoff);
    } catch (error) {
      // A failed purge must never take the API down; the next tick retries.
      logError({
        component: "eval_retention",
        message: error instanceof EvalPurgeRefusedError
          ? error.message
          : "expired eval records could not be deleted; the next daily run tries again",
        code: describeErrorCode(error),
      });
    }
  };
  void purgeExpiredEvents();
  const evalPurgeTimer = setInterval(() => void purgeExpiredEvents(), 24 * 60 * 60 * 1000);
  evalPurgeTimer.unref();
  resolvedStorage.closeSignal?.addEventListener("abort", () => clearInterval(evalPurgeTimer), { once: true });

  const judgeModel = runtimeConfig.llm ? judgeModelFor(runtimeConfig.llm) : null;
  const resolvedJudgeWorker =
    judgeModel && runtimeConfig.llm?.judge
      ? createJudgeWorker({
          judgeModel,
          modelId: runtimeConfig.llm.judge.model,
          evalRepository: resolvedEvalRepository,
        })
      : createNoOpJudgeWorker();

  const liveWorker = evalWorker ?? (runtimeConfig.evalDashboardEnabled
    ? createEvalWorker({ evalRepository: resolvedEvalRepository, judgeWorker: resolvedJudgeWorker })
    : null);

  registerBandsearchRoutes(app, {
    appVersion,
    recommendationsLimiter,
    searchJobLimiter,
    searchJobOptions: searchJobs,
    authLimiter,
    evalAuthLimiter,
    resolvedBandRepository,
    resolvedBandGroupRepository,
    resolvedMusicBrainzClient,
    resolvedArtistImageClient,
    resolvedChatSessionRepository,
    resolvedRecommendationPipeline: recommendationPipeline,
    createTursoClient,
    logger,
    resolvedAuthService: resolvedAuthService ?? undefined,
    authMiddleware: authMiddleware ?? undefined,
    authMode,
    resolvedInviteService,
    resolvedUserRepository,
    resolvedUserDataStore,
    getRecommendationReadiness:
      typeof recommendationPipeline?.getReadinessSnapshot === "function"
        ? () => recommendationPipeline.getReadinessSnapshot!()
        : null,
    evalWorker: liveWorker ? withEvalPreference(liveWorker, resolvedUserRepository) : createNoOpEvalWorker(),
    evalRepository: resolvedEvalRepository,
    recommendationFeedback,
    evalDashboardEnabled: runtimeConfig.evalDashboardEnabled ?? false,
    evalDashboardPassword: runtimeConfig.evalDashboardPassword,
  });

  app.use((req: Request, res: Response) => sendError(res, 404, "not_found", `route not found: ${req.path}`));
  app.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
    void next;
    if (error instanceof Error && "type" in error && error.type === "entity.too.large") {
      return sendError(res, 413, "payload_too_large",
        "limit" in error && error.limit === IMPORT_LIMIT_MIB * 1024 * 1024
          ? `saved artist import exceeds ${IMPORT_LIMIT_MIB} MiB`
          : "request exceeds 32 KiB");
    }
    // Strict JSON parsing rejects primitive bodies before route validation.
    // Its error message may contain the request body.
    if (error instanceof SyntaxError && "type" in error && error.type === "entity.parse.failed") {
      return sendError(res, 400, "validation_error", "expected a JSON object or array");
    }
    writeStructuredLog("error", {
      component: "http_error",
      requestId: res.locals.requestId as string,
      message: error instanceof Error ? error.message : "unexpected error",
    });
    return sendError(res, 500, "internal_error", "unexpected server error");
  });

  return app;
}
