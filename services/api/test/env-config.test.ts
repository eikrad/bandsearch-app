import { test } from "node:test";
import assert from "node:assert/strict";

import { validateRuntimeEnv } from "../src/config/env.js";

const REQUIRED = { SCW_SECRET_KEY: "test-scw-key", BRAVE_API_KEY: "test-brave-key" };

test("validateRuntimeEnv requires SCW_SECRET_KEY: Scaleway is the default provider", () => {
  assert.throws(() => validateRuntimeEnv({ BRAVE_API_KEY: "key" }), /SCW_SECRET_KEY is required/);
});

test("LLM_PROVIDER=gemini no longer starts the API: the Gemini rollback was removed (#303)", () => {
  assert.throws(
    () => validateRuntimeEnv({ ...REQUIRED, LLM_PROVIDER: "gemini", GEMINI_API_KEY: "test-gemini-key" }),
    /LLM_PROVIDER must be one of scaleway \(got "gemini"\)/,
  );
});

test("validateRuntimeEnv requires BRAVE_API_KEY", () => {
  assert.throws(
    () => validateRuntimeEnv({ SCW_SECRET_KEY: "key" }),
    /BRAVE_API_KEY .*is required/,
  );
});

test("validateRuntimeEnv accepts BRAVE_SEARCH_API_KEY as an alias", () => {
  const config = validateRuntimeEnv({ SCW_SECRET_KEY: "key", BRAVE_SEARCH_API_KEY: "alias-brave-key" });
  assert.equal(config.braveApiKey, "alias-brave-key");
});

test("validateRuntimeEnv returns defaults for minimal env", () => {
  const config = validateRuntimeEnv({ ...REQUIRED });
  assert.equal(config.llm.scalewayApiKey, "test-scw-key");
  assert.equal(config.braveApiKey, "test-brave-key");
  assert.equal(config.lastFmApiKey, "");
  assert.equal(config.researchMaxInitialSearches, 6);
  assert.equal(config.researchMaxReflectionSearches, 4);
  assert.equal(config.researchTotalSearchBudget, 10);
  assert.equal(config.researchTimeoutMs, 180000);
  assert.equal(config.researchTargetVerifiedCandidates, 8);
  assert.equal(config.port, 3001);
  assert.equal(config.musicBrainzTimeoutMs, 5000);
  assert.equal(config.musicBrainzRetries, 1);
  assert.equal(config.corsOrigin, "*");
  assert.equal(config.evalDashboardEnabled, false);
  assert.equal(config.evalEnabled, false);
  // classic-only fields are gone
  assert.equal("recommendationPipeline" in config, false);
  assert.equal("recommendationTimeoutMs" in config, false);
});

test("quality records are kept for 90 days unless the operator sets another period", () => {
  assert.equal(validateRuntimeEnv(REQUIRED).evalRetentionDays, 90);
  assert.equal(validateRuntimeEnv({ ...REQUIRED, EVAL_RETENTION_DAYS: "" }).evalRetentionDays, 90);
  assert.equal(validateRuntimeEnv({ ...REQUIRED, EVAL_RETENTION_DAYS: "365" }).evalRetentionDays, 365);
});

test("an unusable eval retention period stops startup instead of deleting records too early", () => {
  for (const evalDashboard of ["true", "false"]) {
    const env = { ...REQUIRED, EVAL_DASHBOARD_ENABLED: evalDashboard };
    for (const [value, days] of [["1", 1], ["36500", 36500], [" 30 ", 30], ["  ", 90]] as const) {
      assert.equal(validateRuntimeEnv({ ...env, EVAL_RETENTION_DAYS: value }).evalRetentionDays, days, `"${value}"`);
    }
    for (const value of [
      "0", "-1", "+30", "36501", "1e3", "1e12", "1e999", "1e-100", "0x20", "0.5", "90.5", "1,000", "30 days", "Infinity", "NaN", "forever",
    ]) {
      assert.throws(
        () => validateRuntimeEnv({ ...env, EVAL_RETENTION_DAYS: value }),
        /EVAL_RETENTION_DAYS must be a whole number of days from 1 to 36500/,
        `${value} with EVAL_DASHBOARD_ENABLED=${evalDashboard}`,
      );
    }
  }
});

test("validateRuntimeEnv enables eval dashboard when EVAL_DASHBOARD_ENABLED=true", () => {
  const config = validateRuntimeEnv({ ...REQUIRED, EVAL_DASHBOARD_ENABLED: "true" });
  assert.equal(config.evalDashboardEnabled, true);
});

test("live evaluation is switched on by EVAL_ENABLED alone", () => {
  for (const [value, expected] of [["true", true], [" true ", true], ["false", false], ["", false], ["  ", false]] as const) {
    assert.equal(validateRuntimeEnv({ ...REQUIRED, EVAL_ENABLED: value }).evalEnabled, expected, `"${value}"`);
  }
  assert.equal(validateRuntimeEnv({ ...REQUIRED, EVAL_DASHBOARD_ENABLED: "true" }).evalEnabled, false);
});

test("a mistyped EVAL_ENABLED stops startup instead of quietly recording nothing", () => {
  for (const value of ["True", "1", "yes", "on"]) {
    assert.throws(() => validateRuntimeEnv({ ...REQUIRED, EVAL_ENABLED: value }), /EVAL_ENABLED must be "true" or "false"/, value);
  }
});

test("a dashboard set up before EVAL_ENABLED existed warns that recording has stopped", () => {
  const dashboard = { ...REQUIRED, EVAL_DASHBOARD_ENABLED: "true", EVAL_DASHBOARD_PASSWORD: "secret" };
  const [warning, ...others] = validateRuntimeEnv(dashboard).evalWarnings;
  assert.match(warning, /EVAL_ENABLED.*nothing new is recorded/);
  assert.deepEqual(others, []);
  for (const decided of ["true", "false"]) {
    assert.deepEqual(validateRuntimeEnv({ ...dashboard, EVAL_ENABLED: decided }).evalWarnings, [], "an explicit choice needs no reminder");
  }
});

test("tracing of prompts is warned about by the variable that is on, whatever the others say", () => {
  const key = { ...REQUIRED, LANGSMITH_API_KEY: "ls" };
  // LangChain starts tracing when any of these four is on, so one set to false protects nothing.
  for (const name of ["LANGSMITH_TRACING", "LANGSMITH_TRACING_V2", "LANGCHAIN_TRACING_V2", "LANGCHAIN_TRACING"]) {
    for (const EVAL_ENABLED of ["true", "false"]) {
      const { promptWarnings } = validateRuntimeEnv({ ...key, LANGSMITH_TRACING: "false", EVAL_ENABLED, [name]: "true" });
      assert.equal(promptWarnings.length, 1, name);
      assert.match(promptWarnings[0], new RegExp(`LangSmith.*search texts.*Unset ${name} `));
    }
  }
  const { promptWarnings } = validateRuntimeEnv({ ...key, LANGSMITH_TRACING: "true", LANGCHAIN_TRACING_V2: "true" });
  assert.match(promptWarnings.join(), /Unset LANGSMITH_TRACING, LANGCHAIN_TRACING_V2 /);
});

test("printing every prompt to the server log is warned about", () => {
  const [warning, ...others] = validateRuntimeEnv({ ...REQUIRED, LANGCHAIN_VERBOSE: "true" }).promptWarnings;
  assert.match(warning, /server log.*search texts.*Unset LANGCHAIN_VERBOSE /);
  assert.deepEqual(others, []);
});

test("without tracing or verbose output there is no warning about prompts", () => {
  assert.deepEqual(validateRuntimeEnv(REQUIRED).promptWarnings, []);
  assert.deepEqual(validateRuntimeEnv({ ...REQUIRED, LANGSMITH_TRACING: "false", LANGCHAIN_VERBOSE: "false" }).promptWarnings, []);
});

test("the eval dashboard warns at startup only when its routes have no usable password", () => {
  const enabled = { ...REQUIRED, EVAL_ENABLED: "false", EVAL_DASHBOARD_ENABLED: "true" };
  for (const value of [undefined, "", "   "]) {
    const config = validateRuntimeEnv({ ...enabled, EVAL_DASHBOARD_PASSWORD: value });
    assert.equal(config.evalDashboardEnabled, true);
    assert.match(config.evalWarnings.join(), /EVAL_DASHBOARD_PASSWORD.*401/);
  }
  assert.deepEqual(validateRuntimeEnv(REQUIRED).evalWarnings, []);
  const configured = validateRuntimeEnv({ ...enabled, EVAL_DASHBOARD_PASSWORD: " secret " });
  assert.equal(configured.evalDashboardPassword, "secret");
  assert.deepEqual(configured.evalWarnings, []);
});

test("validateRuntimeEnv pipelineReadyTimeoutMs defaults to 45000", () => {
  const config = validateRuntimeEnv({ ...REQUIRED });
  assert.equal(config.pipelineReadyTimeoutMs, 45000);
});

test("validateRuntimeEnv pipelineReadyTimeoutMs reads custom value", () => {
  const config = validateRuntimeEnv({
    ...REQUIRED,
    RECOMMENDATION_PIPELINE_READY_TIMEOUT_MS: "60000",
  });
  assert.equal(config.pipelineReadyTimeoutMs, 60000);
});

test("validateRuntimeEnv requires LangSmith API key when tracing enabled", () => {
  assert.throws(
    () => validateRuntimeEnv({ ...REQUIRED, LANGSMITH_TRACING: "true" }),
    /LANGSMITH_API_KEY is required/,
  );
});

// The Postgres adapter was removed. An existing deployment may still carry
// PREFERENCE_STORE=postgres, and silently serving it SQLite would swap its
// database without a word, so boot has to stop instead.
test("validateRuntimeEnv rejects the removed postgres store instead of falling back", () => {
  assert.throws(
    () => validateRuntimeEnv({ ...REQUIRED, PREFERENCE_STORE: "postgres" }),
    /PREFERENCE_STORE=postgres is no longer supported/,
  );
});

test("validateRuntimeEnv uses provided JWT_SECRET", () => {
  const config = validateRuntimeEnv({ ...REQUIRED, JWT_SECRET: "my-secret-key" });
  assert.equal(config.jwtSecret, "my-secret-key");
});

test("validateRuntimeEnv auto-generates jwtSecret when JWT_SECRET is absent", () => {
  const config = validateRuntimeEnv({ ...REQUIRED });
  assert.equal(typeof config.jwtSecret, "string");
  assert.ok(config.jwtSecret.length >= 32);
});

test("validateRuntimeEnv auto-generates a different jwtSecret each call when absent", () => {
  const a = validateRuntimeEnv({ ...REQUIRED });
  const b = validateRuntimeEnv({ ...REQUIRED });
  assert.notEqual(a.jwtSecret, b.jwtSecret);
});

// turso-sync is a separate store value rather than a flag on `turso`, so an
// existing PREFERENCE_STORE=turso deployment keeps talking to the cloud
// directly and nothing changes under it by accident.
test("validateRuntimeEnv accepts the turso-sync store", () => {
  const config = validateRuntimeEnv({
    ...REQUIRED,
    PREFERENCE_STORE: "turso-sync",
    TURSO_DATABASE_URL: "libsql://example.turso.io",
  });
  assert.equal(config.preferenceStore, "turso-sync");
  assert.equal(config.tursoSyncPath, "bandsearch-sync.db");
});

test("validateRuntimeEnv lets TURSO_SYNC_PATH override the replica location", () => {
  const config = validateRuntimeEnv({
    ...REQUIRED,
    PREFERENCE_STORE: "turso-sync",
    TURSO_DATABASE_URL: "libsql://example.turso.io",
    TURSO_SYNC_PATH: "/var/data/replica.db",
  });
  assert.equal(config.tursoSyncPath, "/var/data/replica.db");
});

test("validateRuntimeEnv requires a remote URL for turso-sync", () => {
  assert.throws(
    () => validateRuntimeEnv({ ...REQUIRED, PREFERENCE_STORE: "turso-sync" }),
    /TURSO_DATABASE_URL is required/,
  );
});

// ─── LLM roles (#237) ─────────────────────────────────────────────────────────

const BRAVE = { BRAVE_API_KEY: "test-brave-key" };

test("the research graph runs on Scaleway unless LLM_PROVIDER says otherwise", () => {
  const { llm } = validateRuntimeEnv({ ...REQUIRED });
  assert.deepEqual(llm.research, { provider: "scaleway", model: "deepseek-v4-flash-0731", reasoningEffort: "none" });
});

test("LLM_PROVIDER=scaleway runs the research graph on Scaleway", () => {
  const { llm } = validateRuntimeEnv({ ...BRAVE, LLM_PROVIDER: "scaleway", SCW_SECRET_KEY: "scw" });
  assert.equal(llm.research.provider, "scaleway");
  assert.equal(llm.research.model, "deepseek-v4-flash-0731");
});

test("SCW_MODEL chooses the Scaleway research model", () => {
  const { llm } = validateRuntimeEnv({
    ...BRAVE,
    LLM_PROVIDER: "scaleway",
    SCW_SECRET_KEY: "scw",
    SCW_MODEL: " qwen3.6-35b-a3b ",
  });
  assert.equal(llm.research.model, "qwen3.6-35b-a3b");
});

test("LLM_PROVIDER=scaleway requires SCW_SECRET_KEY", () => {
  assert.throws(() => validateRuntimeEnv({ ...BRAVE, LLM_PROVIDER: "scaleway" }), /SCW_SECRET_KEY is required/);
});

test("an unknown LLM_PROVIDER is rejected, not silently replaced", () => {
  assert.throws(() => validateRuntimeEnv({ ...REQUIRED, LLM_PROVIDER: "mistral" }), /LLM_PROVIDER must be one of scaleway \(got "mistral"\)/);
});

test("the judge runs on Scaleway whenever a Scaleway key is set", () => {
  const { llm } = validateRuntimeEnv({ ...REQUIRED, SCW_SECRET_KEY: "scw" });
  assert.deepEqual(llm.judge, { provider: "scaleway", model: "gemma-4-26b-a4b-it", reasoningEffort: "none" });
});

test("SCW_JUDGE_MODEL chooses the judge model", () => {
  const { llm } = validateRuntimeEnv({ ...REQUIRED, SCW_SECRET_KEY: "scw", SCW_JUDGE_MODEL: "gpt-oss-120b" });
  assert.equal(llm.judge?.model, "gpt-oss-120b");
});

test("a judge that is the research model itself is refused", () => {
  assert.throws(
    () =>
      validateRuntimeEnv({
        ...BRAVE,
        LLM_PROVIDER: "scaleway",
        SCW_SECRET_KEY: "scw",
        SCW_MODEL: "gpt-oss-120b",
        SCW_JUDGE_MODEL: "gpt-oss-120b",
      }),
    /judge .* must not be the research model/,
  );
});

test("a judge from the research model's family is allowed with a warning", () => {
  const { llm } = validateRuntimeEnv({ ...REQUIRED, SCW_MODEL: "gemma-3-27b-it", SCW_JUDGE_MODEL: "gemma-4-26b-a4b-it" });
  assert.equal(llm.judge?.model, "gemma-4-26b-a4b-it");
  assert.ok(
    llm.warnings.some((w) => /same model family \(google\)/.test(w)),
    `expected a family warning, got ${JSON.stringify(llm.warnings)}`,
  );
});

test("reasoning is off for both roles unless configured per role", () => {
  const { llm } = validateRuntimeEnv({
    ...BRAVE,
    LLM_PROVIDER: "scaleway",
    SCW_SECRET_KEY: "scw",
    SCW_JUDGE_MODEL: "gpt-oss-120b",
    SCW_JUDGE_REASONING_EFFORT: "low",
  });
  assert.equal(llm.research.reasoningEffort, "none");
  assert.equal(llm.judge?.reasoningEffort, "low");
});

test("EVAL_REPLAY_DIR turns on replay of external answers for eval runs", () => {
  assert.equal(validateRuntimeEnv({ ...REQUIRED }).evalReplayDir, "");
  assert.equal(validateRuntimeEnv({ ...REQUIRED, EVAL_REPLAY_DIR: " /tmp/replay " }).evalReplayDir, "/tmp/replay");
});

// --- AUTH_MODE (#266) ---

test("validateRuntimeEnv defaults to progressive auth", () => {
  assert.equal(validateRuntimeEnv(REQUIRED).authMode, "progressive");
});

test("validateRuntimeEnv accepts AUTH_MODE=enforced when a JWT_SECRET is configured", () => {
  const config = validateRuntimeEnv({ ...REQUIRED, AUTH_MODE: "enforced", JWT_SECRET: "a-real-secret" });
  assert.equal(config.authMode, "enforced");
});

test("validateRuntimeEnv refuses to start in enforced mode without JWT_SECRET", () => {
  assert.throws(() => validateRuntimeEnv({ ...REQUIRED, AUTH_MODE: "enforced" }), /JWT_SECRET is required/);
  assert.throws(() => validateRuntimeEnv({ ...REQUIRED, AUTH_MODE: "enforced", JWT_SECRET: "  " }), /JWT_SECRET is required/);
});

test("validateRuntimeEnv rejects an unknown AUTH_MODE rather than silently falling back to open", () => {
  assert.throws(() => validateRuntimeEnv({ ...REQUIRED, AUTH_MODE: "enforce" }), /AUTH_MODE/);
});

test("MUSICBRAINZ_EXTRACT_PATH names the local MusicBrainz extract; without it every lookup goes to the web service", () => {
  assert.equal(validateRuntimeEnv({ ...REQUIRED }).musicBrainzExtractPath, "");
  assert.equal(
    validateRuntimeEnv({ ...REQUIRED, MUSICBRAINZ_EXTRACT_PATH: " data/musicbrainz-artists.sqlite " }).musicBrainzExtractPath,
    "data/musicbrainz-artists.sqlite",
  );
});
