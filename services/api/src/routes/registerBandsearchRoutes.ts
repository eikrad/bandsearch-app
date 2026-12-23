import type { UserRepository } from "../auth/userRepository.js";
import { chatReferences, storedMessage, UNTITLED } from "../sessions/chatTurn.js";
import { CHAT_TITLE_MAX_LENGTH, parseChatTitle } from "../../../../shared/schemas/src/chatTitle.js";
import express, { type Express, type RequestHandler } from "express";
import { createClient as createLibsqlClient } from "@libsql/client";
import type { RecommendationPipelineResult } from "../completeRecommendationTurn.js";

import { buildSavedBandContext } from "../savedBandContext.js";
import type { TurnListener } from "../agent/conversation/conversationService.js";
import type { RecommendationPipelineInput } from "../recommendationPipeline.js";
import { sendError } from "../http/errors.js";
import { handleArtistSearch } from "../http/artistSearchHandler.js";
import { registerEvalRoutes } from "../eval/evalRoutes.js";
import { createNoOpEvalRepository } from "../eval/evalRepository.js";
import type { RecommendationFeedback } from "../feedback/recommendationFeedback.js";
import type { EvalWorker } from "../eval/evalWorker.js";
import type { EvalRepository } from "../eval/evalRepository.js";
import { inferAndApplyGroupAssignments } from "../preferences/bandGroupInference.js";
import type { SavedBand } from "../preferences/preferenceRepository.js";
import type { UserDataStore } from "../privacy/userDataStore.js";
import type { InviteService } from "../auth/inviteService.js";
import type { ChatSessionRepository } from "../sessions/chatSessionRepository.js";
import type { Invite } from "../auth/inviteRepository.js";
import { createSearchJobs, type SearchJobsOptions } from "../searchJobs/searchJobs.js";
import { describeRecommendationFailure, ownerOf, registerRecommendationRoutes } from "./recommendationRoutes.js";

// Augment Express Request to carry the authenticated user id set by authMiddleware.
// eslint-disable-next-line @typescript-eslint/no-namespace
declare global { namespace Express { interface Request { userId?: string; } } }

type Group = { id: string; name: string; memberIds: string[] };
type TursoClient = { execute: (sql: string) => Promise<unknown> };

export const IMPORT_LIMIT_MIB = 5;

export type BandsearchRouteContext = {
  appVersion: string;
  recommendationsLimiter: RequestHandler;
  /** Following and polling a search job; starting one counts against recommendationsLimiter. */
  searchJobLimiter: RequestHandler;
  /** Clock, timer and limits of the search job store; tests inject a clock. */
  searchJobOptions?: Omit<SearchJobsOptions, "describeFailure">;
  /** Throttles the credential-taking /auth routes (not /auth/status). */
  authLimiter: RequestHandler;
  evalAuthLimiter: RequestHandler;
  resolvedBandRepository: {
    addSavedBand: (body: unknown, userId?: string) => Promise<{ ok: boolean; error?: string; savedBand?: unknown; status?: number }>;
    listSavedBands: (userId?: string) => Promise<SavedBand[]>;
    updateSavedBand: (
      id: string,
      body: Record<string, unknown>,
      userId?: string,
    ) => Promise<{ ok: boolean; error?: string; savedBand?: unknown; status?: number }>;
    deleteSavedBand: (id: string, userId?: string) => Promise<{ ok: boolean; error?: string; deletedId?: string; status?: number }>;
  };
  resolvedBandGroupRepository: {
    importSavedBands: (bands: unknown[], userId?: string) => Promise<{ imported: number; skipped: number; failed: number }>;
    listGroups: (userId?: string) => Promise<Group[]>;
    createGroup: (name: string, userId?: string) => Promise<{ ok: boolean; error?: string; status?: number; group?: Group }>;
    renameGroup: (id: string, name: string, userId?: string) => Promise<{ ok: boolean; error?: string; status?: number; group?: Group }>;
    deleteGroup: (id: string, userId?: string) => Promise<{ ok: boolean; error?: string; status?: number; deletedId?: string }>;
    addArtistToGroup: (groupId: string, savedBandId: string, userId?: string) => Promise<{ ok: boolean; error?: string; status?: number }>;
    removeArtistFromGroup: (groupId: string, savedBandId: string, userId?: string) => Promise<{ ok: boolean; error?: string; status?: number }>;
  };
  resolvedMusicBrainzClient: {
    searchArtists: (q: string) => Promise<unknown[]>;
    lookupArtist?: (mbid: string) => Promise<{ id: string; name: string; genres: string[]; tags: string[] }>;
  };
  resolvedArtistImageClient: { getArtistImageUrl: (name: string) => Promise<string | null> };
  resolvedChatSessionRepository: ChatSessionRepository;
  resolvedRecommendationPipeline?: {
    recommend: (req: RecommendationPipelineInput, listener?: TurnListener) => Promise<RecommendationPipelineResult>;
    forgetUser?: (userId: string) => void;
    forgetChat?: (userId: string | undefined, chatId: string) => void;
  };
  getRecommendationReadiness?: (() => Record<string, unknown>) | null;
  logger?: {
    warn: (obj: Record<string, unknown>) => void;
    error?: (obj: Record<string, unknown>) => void;
  };
  createTursoClient?: (config: { url: string; authToken?: string }) => TursoClient;
  evalWorker?: EvalWorker;
  evalRepository?: EvalRepository;
  recommendationFeedback: RecommendationFeedback;
  evalDashboardEnabled?: boolean;
  evalDashboardPassword?: string;
  resolvedAuthService?: {
    register: (input: { email: string; displayName: string; password: string }) => Promise<{ ok: boolean; user?: Record<string, unknown>; token?: string; recoveryCode?: string; error?: string }>;
    login: (input: { email: string; password: string }) => Promise<{ ok: boolean; user?: Record<string, unknown>; token?: string; error?: string }>;
    resetPassword: (input: { email: string; recoveryCode: string; newPassword: string }) => Promise<{ ok: boolean; newRecoveryCode?: string; error?: string }>;
    deleteAccount: (input: { userId: string; password: string }) => Promise<{ ok: boolean; erased?: Record<string, number>; error?: string; reason?: string }>;
    verifyToken: (token: string) => { ok: boolean; userId?: string; error?: string };
    getStatus: () => Promise<{ userCount: number }>;
  };
  authMiddleware?: RequestHandler;
  authMode?: "progressive" | "enforced";
  resolvedInviteService?: InviteService;
  resolvedUserRepository: Pick<UserRepository, "findById" | "setEvalOptOut">;
  resolvedUserDataStore?: UserDataStore | null;
};

export function registerBandsearchRoutes(app: Express, ctx: BandsearchRouteContext) {
  const {
    appVersion,
    recommendationsLimiter,
    searchJobLimiter,
    searchJobOptions,
    authLimiter,
    resolvedBandRepository,
    resolvedBandGroupRepository,
    resolvedMusicBrainzClient,
    resolvedArtistImageClient,
    resolvedChatSessionRepository,
    resolvedRecommendationPipeline,
    getRecommendationReadiness,
    logger,
    createTursoClient,
    evalWorker,
    evalRepository,
    recommendationFeedback,
    evalDashboardEnabled = false,
    evalDashboardPassword,
    resolvedAuthService,
    authMiddleware,
    authMode = "progressive",
    resolvedInviteService,
    resolvedUserRepository,
    resolvedUserDataStore,
  } = ctx;

  // Searches run as jobs that outlive the request that started them (ADR 0006).
  const searchJobs = createSearchJobs({ ...searchJobOptions, describeFailure: describeRecommendationFailure(logger) });

  // A closed deployment only lets invited addresses register.
  const inviteRequired = authMode === "enforced";

  // Always available: client needs this before any auth interaction
  app.get("/auth/status", async (_req, res) => {
    if (resolvedAuthService) {
      const { userCount } = await resolvedAuthService.getStatus();
      return res.json({ enabled: true, userCount, authMode, inviteRequired });
    }
    return res.json({ enabled: false, userCount: 0, authMode, inviteRequired: false });
  });

  // Auth routes (public)
  if (resolvedAuthService) {
    app.post("/auth/register", authLimiter, async (req, res) => {
      if (process.env.REGISTRATION_OPEN === "false") {
        return sendError(res, 403, "registration_closed", "registration is currently closed");
      }
      const { email, displayName, password, inviteCode } = req.body ?? {};

      // Invite first, one generic answer for every way it can be unusable.
      // Order: look up (read only) -> create the user -> mark the invite used.
      // No transaction spans the two repositories, and none is needed: the
      // invite is bound to one address and users.email is UNIQUE, so two
      // concurrent attempts with the same code both reach create() for the same
      // address and exactly one succeeds. A crash between create and markUsed
      // leaves a used-up invite for an address that already has its account,
      // which is harmless. A failed create (weak input, duplicate address)
      // never reaches markUsed, so it does not burn the invite.
      let invite: Invite | null = null;
      if (inviteRequired) {
        invite =
          typeof inviteCode === "string" && resolvedInviteService
            ? await resolvedInviteService.findRedeemable({ code: inviteCode, email: String(email ?? "") })
            : null;
        if (!invite) return sendError(res, 403, "invite_invalid", "invite code is invalid or expired");
      }

      const result = await resolvedAuthService.register({ email: String(email ?? ""), displayName: String(displayName ?? ""), password: String(password ?? "") });
      if (!result.ok) return sendError(res, 400, "auth_error", result.error ?? "registration failed");
      if (invite && resolvedInviteService) await resolvedInviteService.redeem(invite.id);
      return res.status(201).json({ user: result.user, token: result.token, recoveryCode: result.recoveryCode });
    });

    app.post("/auth/login", authLimiter, async (req, res) => {
      const { email, password } = req.body ?? {};
      const result = await resolvedAuthService.login({ email: String(email ?? ""), password: String(password ?? "") });
      if (!result.ok) return sendError(res, 401, "auth_error", result.error ?? "login failed");
      return res.status(200).json({ user: result.user, token: result.token });
    });

    app.post("/auth/reset-password", authLimiter, async (req, res) => {
      const { email, recoveryCode, newPassword } = req.body ?? {};
      const result = await resolvedAuthService.resetPassword({ email: String(email ?? ""), recoveryCode: String(recoveryCode ?? ""), newPassword: String(newPassword ?? "") });
      if (!result.ok) return sendError(res, 400, "auth_error", result.error ?? "reset failed");
      return res.status(200).json({ ok: true, newRecoveryCode: result.newRecoveryCode });
    });
  }

  // Apply auth middleware to protected route groups
  if (authMiddleware) {
    app.use("/preferences", authMiddleware);
    app.use("/sessions", authMiddleware);
    app.use("/recommendations", authMiddleware);
    app.use("/account", authMiddleware);
    // Artist lookups spend the operator's MusicBrainz/Wikidata/Last.fm quota,
    // so a closed deployment gates them too. Progressive installs keep them open.
    if (authMode === "enforced") app.use("/artists", authMiddleware);
  }

  app.get("/account/eval-telemetry", async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const user = req.userId ? await resolvedUserRepository.findById(req.userId) : null;
    if (!user) return sendError(res, 400, "eval_telemetry_unavailable", "there is no account");
    return res.json({ allowed: user.evalOptedOutAt === null });
  });

  app.put("/account/eval-telemetry", async (req, res) => {
    const allowed: unknown = req.body?.allowed;
    if (typeof allowed !== "boolean" || Object.keys(req.body).length !== 1) {
      return sendError(res, 400, "validation_error", "expected only a boolean allowed field");
    }
    if (!req.userId || !await resolvedUserRepository.setEvalOptOut(req.userId, !allowed)) {
      return sendError(res, 400, "eval_telemetry_unavailable", "there is no account");
    }
    return res.json({ allowed });
  });

  // GDPR Art. 17 (erasure) and Art. 15/20 (access and portability).
  // Only mounted where accounts exist at all — a no-auth install has no
  // account to erase, and per-record DELETE /preferences/:id already works.
  if (resolvedAuthService && authMiddleware) {
    app.post("/account/delete", async (req, res) => {
      const password = typeof req.body?.password === "string" ? req.body.password : "";
      if (!password) {
        return sendError(res, 400, "validation_error", "password is required");
      }
      if (!req.userId) {
        return sendError(res, 400, "account_deletion_unavailable", "there is no account to delete");
      }
      const result = await resolvedAuthService.deleteAccount({ userId: req.userId, password });
      if (!result.ok) {
        if (result.reason === "unavailable") {
          return sendError(res, 503, "account_deletion_unavailable", result.error ?? "account deletion is not available");
        }
        return sendError(res, 401, "auth_error", result.error ?? "invalid credentials");
      }
      resolvedRecommendationPipeline?.forgetUser?.(req.userId);
      searchJobs.forgetOwner(req.userId);
      return res.status(200).json({ ok: true, erased: result.erased });
    });

    app.get("/account/export", async (req, res) => {
      if (!resolvedUserDataStore) {
        return sendError(res, 503, "account_export_unavailable", "account export is not available");
      }
      if (!req.userId) {
        return sendError(res, 400, "account_export_unavailable", "there is no account to export");
      }
      const bundle = await resolvedUserDataStore.exportUserData(req.userId);
      res.setHeader("Content-Disposition", 'attachment; filename="bandsearch-account-data.json"');
      return res.status(200).json(bundle);
    });
  }

  app.get("/health", (_req, res) => {
    const body: Record<string, unknown> = { status: "ok" };
    if (typeof getRecommendationReadiness === "function") {
      body.recommendations = getRecommendationReadiness();
    }
    return res.status(200).json(body);
  });

  app.get("/version", (_req, res) => {
    return res.status(200).json({ version: appVersion });
  });

  app.get("/artists/search", async (req, res) => {
    return handleArtistSearch(res, req.query.query, resolvedMusicBrainzClient);
  });

  app.get("/artists/image", async (req, res) => {
    const name = typeof req.query.name === "string" ? req.query.name.trim() : "";
    if (!name) {
      return sendError(res, 400, "validation_error", "name parameter is required");
    }
    const imageUrl = await resolvedArtistImageClient.getArtistImageUrl(name);
    return res.status(200).json({ imageUrl: imageUrl || null });
  });

  app.post("/sessions", async (req, res) => {
    // A given name obeys the rename's rule (#374); a blank one is no name.
    const parsed = parseChatTitle(req.body?.title);
    if (!parsed.ok && parsed.reason === "too_long") {
      return sendError(res, 400, "validation_error", `title must have at most ${CHAT_TITLE_MAX_LENGTH} characters`);
    }
    const title = parsed.ok ? parsed.title : UNTITLED;
    const session = await resolvedChatSessionRepository.createSession({ title }, req.userId);
    return res.status(201).json({
      session: {
        id: session.id,
        title: session.title,
        createdAt: session.created_at || session.createdAt,
      },
    });
  });

  // The user's past chats (#373): only chats someone wrote in, newest first.
  app.get("/sessions", async (req, res) => {
    const sessions = await resolvedChatSessionRepository.listSessions(req.userId);
    return res.status(200).json({ sessions });
  });

  // Names the chat as the user chose (#374). The name is the user's text: it
  // is checked and kept on one line, and the server keeps it on every device.
  // Only the owner's chat is found; a rename never creates one, and it does
  // not count as a change to the chat (`updatedAt` stays).
  app.patch("/sessions/:id", async (req, res) => {
    const parsed = parseChatTitle(req.body?.title);
    if (!parsed.ok) {
      const message = parsed.reason === "too_long"
        ? `title must be at most ${CHAT_TITLE_MAX_LENGTH} characters`
        : "title must be non-empty text";
      return sendError(res, 400, "validation_error", message);
    }
    const session = await resolvedChatSessionRepository.renameSession(req.params.id, parsed.title, req.userId);
    if (!session) return sendError(res, 404, "not_found", "session not found");
    return res.status(200).json({ session });
  });

  // Deletes the chat and its messages for good, and stops its search: a
  // running one, and a finished one still held for collection, which holds
  // its answer. A search that ends later finds no chat to write into.
  app.delete("/sessions/:id", async (req, res) => {
    const deleted = await resolvedChatSessionRepository.deleteSession(req.params.id, req.userId);
    // Also without a chat to delete: it may be gone already while a search of
    // the caller's still runs in it. Only the caller's own jobs can match.
    searchJobs.forgetChat(ownerOf(req), req.params.id);
    resolvedRecommendationPipeline?.forgetChat?.(req.userId, req.params.id);
    if (!deleted) return sendError(res, 404, "not_found", "session not found");
    return res.status(204).end();
  });

  app.get("/sessions/:id", async (req, res) => {
    const session = await resolvedChatSessionRepository.getSession(req.params.id, req.userId);
    if (!session) return sendError(res, 404, "not_found", "session not found");
    const references = chatReferences(session, session.reference_ids ? await resolvedBandRepository.listSavedBands(req.userId) : undefined);
    const messages = (await resolvedChatSessionRepository.getMessages(req.params.id, req.userId)).map(storedMessage);
    const latest = [...messages].reverse().find((message) => message.recommendations?.length);
    const feedbackEventId = latest?.eventId && await recommendationFeedback.hasRecord(latest.eventId, req.userId ?? null)
      ? latest.eventId : undefined;
    return res.status(200).json({
      session: { ...references, id: session.id, title: session.title, createdAt: session.created_at || session.createdAt },
      messages, feedbackEventId,
    });
  });

  app.post("/sessions/:id/messages", async (req, res) => {
    const session = await resolvedChatSessionRepository.getSession(req.params.id, req.userId);
    if (!session) return sendError(res, 404, "not_found", "session not found");
    const role = typeof req.body?.role === "string" ? req.body.role : "user";
    const content = typeof req.body?.content === "string" ? req.body.content : "";
    const message = await resolvedChatSessionRepository.addMessage(req.params.id, { role, content });
    return res.status(201).json({
      message: {
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.created_at || message.createdAt,
      },
    });
  });

  // Recommendation feedback (#307): product data, so it sits behind the
  // same auth and rate limit as the recommendations it judges, and does not
  // depend on the eval dashboard. The owner comes from the token, never from
  // the body; an install without accounts stores it without one.
  app.post("/recommendations/:eventId/feedback", recommendationsLimiter, async (req, res) => {
    const result = await recommendationFeedback.submit(req.params.eventId, req.body, req.userId ?? null);
    if (!result.ok) return sendError(res, 400, "validation_error", result.error);
    return res.status(200).json({ ok: true });
  });

  registerRecommendationRoutes(app, {
    appVersion,
    recommendationsLimiter,
    searchJobLimiter,
    searchJobs,
    sessions: resolvedChatSessionRepository,
    bands: resolvedBandRepository,
    pipeline: resolvedRecommendationPipeline,
    evalWorker,
    logger,
  });

  app.post("/preferences", async (req, res) => {
    const result = await resolvedBandRepository.addSavedBand(req.body, req.userId);
    if (!result.ok) {
      return sendError(res, 400, "validation_error", result.error ?? "validation failed");
    }
    return res.status(201).json({ savedBand: result.savedBand });
  });

  app.get("/preferences", async (req, res) => {
    const savedBands = await resolvedBandRepository.listSavedBands(req.userId);
    return res.status(200).json({ savedBands });
  });

  app.patch("/preferences/:id", async (req, res) => {
    const result = await resolvedBandRepository.updateSavedBand(req.params.id, req.body || {}, req.userId);
    if (!result.ok) {
      const status = result.status ?? 400;
      return sendError(res, status, "preference_update_failed", result.error ?? "update failed");
    }
    return res.status(200).json({ savedBand: result.savedBand });
  });

  app.delete("/preferences/:id", async (req, res) => {
    const result = await resolvedBandRepository.deleteSavedBand(req.params.id, req.userId);
    if (!result.ok) {
      const status = result.status ?? 404;
      return sendError(res, status, "preference_delete_failed", result.error ?? "delete failed");
    }
    return res.status(200).json({ deletedId: result.deletedId });
  });

  app.get("/preferences/context", async (req, res) => {
    const context = await buildSavedBandContext(resolvedBandRepository, { userId: req.userId });
    return res.status(200).json({ context });
  });

  app.get("/preferences/export", async (req, res) => {
    const savedBands = await resolvedBandRepository.listSavedBands(req.userId);
    res.setHeader("Content-Disposition", 'attachment; filename="bandsearch-artists.json"');
    return res.status(200).json(savedBands);
  });

  // Parsed here, behind the /preferences auth middleware (see app.ts).
  app.post("/preferences/import", express.json({ limit: IMPORT_LIMIT_MIB * 1024 * 1024 }), async (req, res) => {
    if (!Array.isArray(req.body)) {
      return sendError(res, 400, "validation_error", "body must be an array of saved bands");
    }
    const result = await resolvedBandGroupRepository.importSavedBands(req.body, req.userId);
    return res.status(200).json(result);
  });

  app.get("/preferences/groups", async (req, res) => {
    const groups = await resolvedBandGroupRepository.listGroups(req.userId);
    return res.status(200).json({ groups });
  });

  app.post("/preferences/groups/auto", async (req, res) => {
    const savedBands = await resolvedBandRepository.listSavedBands(req.userId);
    const existingGroups = await resolvedBandGroupRepository.listGroups(req.userId);
    await inferAndApplyGroupAssignments(
      savedBands,
      existingGroups,
      {
        lookupArtist: (mbid) => resolvedMusicBrainzClient.lookupArtist!(mbid),
        createGroup: (name, uid) => resolvedBandGroupRepository.createGroup(name, uid),
        addArtistToGroup: (gid, bid, uid) => resolvedBandGroupRepository.addArtistToGroup(gid, bid, uid),
      },
      req.userId,
    );
    const groups = await resolvedBandGroupRepository.listGroups(req.userId);
    return res.status(200).json({ groups });
  });

  app.post("/preferences/groups", async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name : "";
    const result = await resolvedBandGroupRepository.createGroup(name, req.userId);
    if (!result.ok) {
      return sendError(res, result.status ?? 400, result.status === 409 ? "group_name_conflict" : "validation_error", result.error ?? "failed");
    }
    return res.status(201).json({ group: result.group });
  });

  app.patch("/preferences/groups/:id", async (req, res) => {
    const name = typeof req.body?.name === "string" ? req.body.name : "";
    const result = await resolvedBandGroupRepository.renameGroup(req.params.id, name, req.userId);
    if (!result.ok) {
      return sendError(res, result.status ?? 400, "group_update_failed", result.error ?? "failed");
    }
    return res.status(200).json({ group: result.group });
  });

  app.delete("/preferences/groups/:id", async (req, res) => {
    const result = await resolvedBandGroupRepository.deleteGroup(req.params.id, req.userId);
    if (!result.ok) {
      return sendError(res, result.status ?? 404, "group_delete_failed", result.error ?? "failed");
    }
    return res.status(200).json({ deletedId: result.deletedId });
  });

  app.post("/preferences/groups/:id/artists", async (req, res) => {
    const savedBandId = typeof req.body?.savedBandId === "string" ? req.body.savedBandId : "";
    if (!savedBandId) return sendError(res, 400, "validation_error", "savedBandId is required");
    const result = await resolvedBandGroupRepository.addArtistToGroup(req.params.id, savedBandId, req.userId);
    if (!result.ok) {
      return sendError(res, result.status ?? 400, "group_member_add_failed", result.error ?? "failed");
    }
    return res.status(200).json({ ok: true });
  });

  app.delete("/preferences/groups/:id/artists/:savedBandId", async (req, res) => {
    const result = await resolvedBandGroupRepository.removeArtistFromGroup(req.params.id, req.params.savedBandId, req.userId);
    if (!result.ok) {
      return sendError(res, result.status ?? 404, "group_member_remove_failed", result.error ?? "failed");
    }
    return res.status(200).json({ ok: true });
  });

  app.post("/preferences/turso/test", async (req, res) => {
    const databaseUrl = typeof req.body?.databaseUrl === "string" ? req.body.databaseUrl.trim() : "";
    const authToken = typeof req.body?.authToken === "string" ? req.body.authToken.trim() : undefined;
    if (!databaseUrl) return sendError(res, 400, "validation_error", "databaseUrl is required");
    const factory = createTursoClient ?? ((cfg) => createLibsqlClient(cfg));
    try {
      const client = factory({ url: databaseUrl, authToken: authToken || undefined });
      await client.execute("SELECT 1");
      return res.status(200).json({ ok: true });
    } catch (err) {
      const message = err instanceof Error ? err.message : "connection failed";
      return res.status(200).json({ ok: false, error: message });
    }
  });

  registerEvalRoutes(app, {
    evalAuthLimiter: ctx.evalAuthLimiter,
    evalRepository: evalRepository ?? createNoOpEvalRepository(),
    evalDashboardEnabled,
    evalDashboardPassword,
  });
}
