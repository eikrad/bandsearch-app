import { randomBytes } from "node:crypto";
import { POSTGRES_REMOVED_MESSAGE } from "../preferences/preferenceRepository.js";
import { resolveLlmConfig } from "./models.js";
import { EVAL_RETENTION_DAYS_DEFAULT, EVAL_RETENTION_DAYS_MAX } from "../../../../shared/schemas/src/contracts.js";

function parseNumber(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  if (Number.isFinite(parsed) && parsed > 0) {
    return parsed;
  }
  return fallback;
}

/** Never falls back on a value it cannot use: the default could then delete
 * records the operator meant to keep, and the purge cannot be undone. */
function parseEvalRetentionDays(value: string | undefined): number {
  const text = value?.trim();
  if (!text) return EVAL_RETENTION_DAYS_DEFAULT;
  const days = /^\d+$/.test(text) ? Number(text) : 0;
  if (days >= 1 && days <= EVAL_RETENTION_DAYS_MAX) return days;
  throw new Error(`EVAL_RETENTION_DAYS must be a whole number of days from 1 to ${EVAL_RETENTION_DAYS_MAX} (got "${value}")`);
}

function normalizeBoolean(value: string | undefined, fallback = false): boolean {
  if (value === undefined) {
    return fallback;
  }
  return value === "true";
}

/** The variables LangChain itself reads; any of them set to "true" traces every model call. */
const TRACING_SWITCHES = ["LANGSMITH_TRACING", "LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING"];

/** Records people's searches and spends money, so a typo must not decide it. Null: not set. */
function parseEvalEnabled(value: string | undefined): boolean | null {
  const text = value?.trim();
  if (!text) return null;
  if (text === "true" || text === "false") return text === "true";
  throw new Error(`EVAL_ENABLED must be "true" or "false" (got "${value}")`);
}

function generateSecret(): string {
  return randomBytes(32).toString("hex");
}

export function validateRuntimeEnv(env: NodeJS.ProcessEnv = process.env) {
  const llm = resolveLlmConfig(env);

  const port = parseNumber(env.PORT, 3001);
  const musicBrainzTimeoutMs = parseNumber(env.MUSICBRAINZ_TIMEOUT_MS, 5000);
  const musicBrainzRetries = parseNumber(env.MUSICBRAINZ_RETRIES, 1);

  const langsmithTracing = normalizeBoolean(env.LANGSMITH_TRACING, false);
  if (langsmithTracing && !env.LANGSMITH_API_KEY) {
    throw new Error("LANGSMITH_API_KEY is required when LANGSMITH_TRACING=true");
  }

  if (env.PREFERENCE_STORE === "postgres") {
    throw new Error(POSTGRES_REMOVED_MESSAGE);
  }
  const preferenceStore =
    env.PREFERENCE_STORE === "turso"
      ? "turso"
      : env.PREFERENCE_STORE === "turso-sync"
        ? "turso-sync"
        : env.PREFERENCE_STORE === "memory"
          ? "memory"
          : "sqlite";

  const databasePath = env.DATABASE_PATH || "bandsearch.db";
  const tursoDatabaseUrl = env.TURSO_DATABASE_URL || "";
  // Local replica for turso-sync. Sibling files (-wal, -info) sit next to it.
  const tursoSyncPath = env.TURSO_SYNC_PATH || "bandsearch-sync.db";
  const tursoAuthToken = env.TURSO_AUTH_TOKEN || "";

  if ((preferenceStore === "turso" || preferenceStore === "turso-sync") && !tursoDatabaseUrl) {
    throw new Error("TURSO_DATABASE_URL is required when PREFERENCE_STORE=turso");
  }

  const braveApiKey = String(env.BRAVE_API_KEY ?? env.BRAVE_SEARCH_API_KEY ?? "").trim();
  if (!braveApiKey) {
    throw new Error("BRAVE_API_KEY (or BRAVE_SEARCH_API_KEY) is required");
  }

  // progressive (default): open on a fresh install, forgiving with one user.
  // enforced: every protected request needs a valid token for an active user.
  // An unknown value is an error, not a fallback — a typo must not quietly
  // leave a server meant to be closed wide open.
  const authModeRaw = String(env.AUTH_MODE ?? "").trim() || "progressive";
  if (authModeRaw !== "progressive" && authModeRaw !== "enforced") {
    throw new Error(`AUTH_MODE must be "progressive" or "enforced" (got "${authModeRaw}")`);
  }
  const authMode: "progressive" | "enforced" = authModeRaw;

  const configuredJwtSecret = String(env.JWT_SECRET ?? "").trim();
  // A random per-boot secret invalidates every token on restart. Tolerable for
  // a progressive dev install, not for a deployment that is supposed to be closed.
  if (authMode === "enforced" && !configuredJwtSecret) {
    throw new Error("JWT_SECRET is required when AUTH_MODE=enforced");
  }
  const jwtSecret = configuredJwtSecret || generateSecret();

  const evalDashboardEnabled = normalizeBoolean(env.EVAL_DASHBOARD_ENABLED, false);
  const evalDashboardPassword = String(env.EVAL_DASHBOARD_PASSWORD ?? "").trim();
  const evalChoice = parseEvalEnabled(env.EVAL_ENABLED);
  const evalEnabled = evalChoice ?? false;
  const promptWarnings: string[] = [];
  const tracing = TRACING_SWITCHES.filter((name) => env[name] === "true");
  if (tracing.length > 0) {
    promptWarnings.push("LangSmith tracing is on: it receives every model prompt, with people's search texts. "
      + `Unset ${tracing.join(", ")} on a server with users.`);
  }
  if (env.LANGCHAIN_VERBOSE === "true") {
    promptWarnings.push("LangChain prints every model prompt to the server log, with people's search texts. "
      + "Unset LANGCHAIN_VERBOSE on a server with users.");
  }
  const evalWarnings: string[] = [];
  if (evalDashboardEnabled && !evalDashboardPassword) {
    evalWarnings.push("EVAL_DASHBOARD_PASSWORD is missing. The eval dashboard is enabled, but all eval routes return 401.");
  }
  if (evalDashboardEnabled && evalChoice === null) {
    evalWarnings.push("EVAL_ENABLED is not set, so nothing new is recorded or scored: EVAL_DASHBOARD_ENABLED only opens "
      + "the eval routes. Set EVAL_ENABLED=true to evaluate live searches, or false to silence this.");
  }

  const pipelineReadyTimeoutMs = parseNumber(env.RECOMMENDATION_PIPELINE_READY_TIMEOUT_MS, 45000);

  const researchMaxInitialSearches = parseNumber(env.RESEARCH_MAX_INITIAL_SEARCHES, 6);
  const researchMaxReflectionSearches = parseNumber(env.RESEARCH_MAX_REFLECTION_SEARCHES, 4);
  const researchTotalSearchBudget = parseNumber(env.RESEARCH_TOTAL_SEARCH_BUDGET, 10);
  // A safety net, far above a usual run (docs/ROADMAP.md, search speed).
  const researchTimeoutMs = parseNumber(env.RESEARCH_TIMEOUT_MS, 180000);
  const researchTargetVerifiedCandidates = parseNumber(env.RESEARCH_TARGET_VERIFIED_CANDIDATES, 8);

  return {
    llm,
    lastFmApiKey: String(env.LASTFM_API_KEY ?? "").trim(),
    braveApiKey,
    // Eval only: record and replay Brave/MusicBrainz/Last.fm answers (#250).
    evalReplayDir: String(env.EVAL_REPLAY_DIR ?? "").trim(),
    // The local MusicBrainz extract (scripts/build-musicbrainz-extract.ts); empty: web service only.
    musicBrainzExtractPath: String(env.MUSICBRAINZ_EXTRACT_PATH ?? "").trim(),
    pipelineReadyTimeoutMs,
    researchMaxInitialSearches,
    researchMaxReflectionSearches,
    researchTotalSearchBudget,
    researchTimeoutMs,
    researchTargetVerifiedCandidates,
    port,
    musicBrainzTimeoutMs,
    musicBrainzRetries,
    corsOrigin: env.CORS_ORIGIN || "*",
    preferenceStore,
    databasePath,
    tursoDatabaseUrl,
    tursoSyncPath,
    tursoAuthToken,
    jwtSecret,
    authMode,
    evalEnabled,
    evalDashboardEnabled,
    evalDashboardPassword,
    /** Eval settings that run but deserve a look, logged at startup. */
    evalWarnings,
    promptWarnings,
    // GDPR Art. 5(1)(e): telemetry needs a stated period, and "forever" is not one.
    evalRetentionDays: parseEvalRetentionDays(env.EVAL_RETENTION_DAYS),
  };
}
