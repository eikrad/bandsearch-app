import { t } from "./i18n/i18n.js";
import { FIRST_RUN_ONBOARDING_STORAGE_KEY } from "./firstRunOnboarding.js";

export const API_ENDPOINT_STORAGE_KEY = "bandsearch_api_endpoint_url";

type StatusMessage = { type: "success" | "error"; text: string };
type ProbeResult = { ok: boolean; error?: string };

/** True for a non-empty http(s) URL. Empty is reserved for an explicit server choice. */
function isHttpUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

/** The text for an error the Rust side reports as a code. */
function knownErrorText(error: unknown, notSaved: string): string | undefined {
  switch (error) {
    // The key is stored even when the local API then fails to start.
    case "local_api_start_failed": return t("settings.status.savedButNotStarted");
    // Another program changed the settings file. Saving again starts from its version.
    case "config_changed_meanwhile": return notSaved;
    case "config_unreadable": return t("connecting.configBody");
    default: return undefined;
  }
}

function saveErrorText(error: unknown, fallback: string): string {
  const known = knownErrorText(error, fallback);
  if (known) return known;
  return String((error as { message?: string })?.message || error || fallback);
}

export interface DesktopSettingsControllerOptions {
  invokeTauri?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  browserBaseUrl?: string;
  reload?: () => void;
  probeTursoConnection?: (url: string, token: string) => Promise<ProbeResult>;
}

export function createDesktopSettingsController(options: DesktopSettingsControllerOptions = {}) {
  const { invokeTauri, probeTursoConnection } = options;
  let llmStatus: StatusMessage | null = null;
  let braveStatus: StatusMessage | null = null;
  let tursoStatus: StatusMessage | null = null;
  let apiEndpointStatus: StatusMessage | null = null;

  // Clients keep the launch destination until reload. A later config read must
  // never authorise sending a database token to an already-built remote client.
  let active: Awaited<ReturnType<typeof readStatus>> | undefined;

  async function readStatus() {
    if (!invokeTauri) {
      const storage = globalThis.localStorage;
      const apiEndpointUrl = storage?.getItem(API_ENDPOINT_STORAGE_KEY)?.trim() ?? "";
      const browserBase = options.browserBaseUrl ?? "http://localhost:3001";
      return {
        apiEndpointUrl,
        apiBaseUrl: apiEndpointUrl || browserBase,
        defaultApiEndpointUrl: "",
        usesLocalApi: !apiEndpointUrl && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(browserBase),
        localApiAvailable: true,
        localApiStartFailed: false,
        onboardingComplete: storage?.getItem(FIRST_RUN_ONBOARDING_STORAGE_KEY) === "1",
        hasStoredKey: Boolean(storage?.getItem("bandsearch_llm_api_key")?.trim()),
        hasBraveKey: Boolean(storage?.getItem("bandsearch_brave_api_key")?.trim()),
        hasTursoConfig: Boolean(storage?.getItem("bandsearch_turso_database_url")?.trim()),
        llmKeyFromEnv: false, braveKeyFromEnv: false, tursoFromEnv: false,
      };
    }
    const status = await invokeTauri("llm_config_status");
    if (!status || typeof status !== "object") throw new Error("Missing native config status");
    const r = status as Record<string, unknown>;
    return {
      apiEndpointUrl: String(r.apiEndpointUrl ?? "").trim(),
      apiBaseUrl: String(r.apiBaseUrl ?? "").trim(),
      defaultApiEndpointUrl: String(r.defaultApiEndpointUrl ?? "").trim(),
      usesLocalApi: r.usesLocalApi === true,
      localApiAvailable: r.localApiAvailable === true,
      localApiStartFailed: r.localApiStartFailed === true,
      hasStoredKey: Boolean(r.hasStoredKey),
      hasBraveKey: Boolean(r.hasBraveKey),
      hasTursoConfig: Boolean(r.hasTursoConfig),
      llmKeyFromEnv: Boolean(r.llmKeyFromEnv),
      braveKeyFromEnv: Boolean(r.braveKeyFromEnv),
      tursoFromEnv: Boolean(r.tursoFromEnv),
      onboardingComplete: Boolean(r.onboardingComplete),
    };
  }

  async function getBootstrapGate() {
    active = await readStatus();
    return active;
  }

  async function canProvision() {
    const current = active ?? await readStatus();
    return current.usesLocalApi && current.localApiAvailable;
  }

  async function completeOnboarding() {
    // The welcome screen is about keys for the local API. A hosted session has
    // none to skip, and the Android shell has no such command.
    if (active && !active.usesLocalApi) return;
    if (typeof invokeTauri === "function") {
      try {
        await invokeTauri("complete_onboarding");
      } catch {
        /* ignore */
      }
      return;
    }
    try {
      globalThis.localStorage?.setItem(FIRST_RUN_ONBOARDING_STORAGE_KEY, "1");
    } catch {
      /* ignore */
    }
  }

  function needsLocalSetup() {
    return active?.usesLocalApi && (!active.localApiAvailable || active.localApiStartFailed);
  }

  async function getSettingsViewProps() {
    const status = await readStatus();
    if (active?.usesLocalApi && status.usesLocalApi) active.localApiStartFailed = status.localApiStartFailed;
    return {
      ...status,
      ...(active && {
        usesLocalApi: active.usesLocalApi,
        localApiAvailable: active.localApiAvailable,
        apiBaseUrl: active.apiBaseUrl,
        apiEndpointUrl: active.apiEndpointUrl,
      }),
      statusMessage: llmStatus ?? braveStatus,
      llmStatusMessage: llmStatus,
      braveStatusMessage: braveStatus,
      tursoStatusMessage: tursoStatus,
      apiEndpointStatusMessage: apiEndpointStatus,
    };
  }

  async function saveLlmApiKey(apiKey: string) {
    if (!await canProvision()) return;
    const trimmed = String(apiKey || "").trim();
    if (!trimmed) {
      llmStatus = { type: "error", text: t("settings.status.keyEmpty") };
      return;
    }

    if (typeof invokeTauri === "function") {
      try {
        await invokeTauri("save_llm_api_key", { req: { apiKey: trimmed } });
        llmStatus = {
          type: "success",
          text: t("settings.status.keySaved"),
        };
      } catch (e) {
        llmStatus = { type: "error", text: saveErrorText(e, t("settings.status.keyFailed")) };
      }
      return;
    }

    try {
      globalThis.localStorage?.setItem("bandsearch_llm_api_key", trimmed);
      globalThis.localStorage?.setItem(FIRST_RUN_ONBOARDING_STORAGE_KEY, "1");
      llmStatus = {
        type: "success",
        text: t("settings.status.keyStoredInBrowser"),
      };
    } catch (e) {
      const err = e as { message?: string };
      llmStatus = { type: "error", text: String(err?.message || e || t("settings.status.keyFailed")) };
    }
  }

  async function saveBraveApiKey(apiKey: string) {
    if (!await canProvision()) return;
    const trimmed = String(apiKey || "").trim();
    if (!trimmed) {
      braveStatus = { type: "error", text: t("settings.status.braveKeyEmpty") };
      return;
    }

    if (typeof invokeTauri === "function") {
      try {
        await invokeTauri("save_brave_api_key", { req: { apiKey: trimmed } });
        braveStatus = {
          type: "success",
          text: t("settings.status.braveKeySaved"),
        };
      } catch (e) {
        braveStatus = { type: "error", text: saveErrorText(e, t("settings.status.keyFailed")) };
      }
      return;
    }

    try {
      globalThis.localStorage?.setItem("bandsearch_brave_api_key", trimmed);
      braveStatus = {
        type: "success",
        text: t("settings.status.keyStoredInBrowser"),
      };
    } catch (e) {
      const err = e as { message?: string };
      braveStatus = { type: "error", text: String(err?.message || e || t("settings.status.keyFailed")) };
    }
  }

  async function saveTursoConfig(databaseUrl: string, authToken: string) {
    if (!await canProvision()) return;
    const url = String(databaseUrl || "").trim();
    const token = String(authToken || "").trim();
    if (!url) {
      tursoStatus = { type: "error", text: t("settings.status.tursoUrlEmpty") };
      return;
    }

    if (needsLocalSetup()) {
      tursoStatus = { type: "error", text: t("settings.endpoint.startFailed") };
      return;
    }
    // No default: the token goes only where the app's own clients send it.
    const probeResult = probeTursoConnection
      ? await probeTursoConnection(url, token)
      : { ok: false, error: t("settings.status.tursoConnectionFailed") };
    if (!probeResult.ok) {
      tursoStatus = { type: "error", text: probeResult.error || t("settings.status.tursoConnectionFailed") };
      return;
    }

    if (typeof invokeTauri === "function") {
      try {
        await invokeTauri("save_turso_config", { req: { databaseUrl: url, authToken: token } });
        tursoStatus = { type: "success", text: t("settings.status.tursoSaved") };
      } catch (e) {
        tursoStatus = { type: "error", text: saveErrorText(e, t("settings.status.tursoFailed")) };
      }
      return;
    }

    try {
      globalThis.localStorage?.setItem("bandsearch_turso_database_url", url);
      globalThis.localStorage?.setItem("bandsearch_turso_auth_token", token);
      tursoStatus = { type: "success", text: t("settings.status.tursoStoredInBrowser") };
    } catch (e) {
      const err = e as { message?: string };
      tursoStatus = {
        type: "error",
        text: String(err?.message || e || t("settings.status.tursoFailed")),
      };
    }
  }

  let switching = false;
  async function saveApiEndpointUrl(endpointUrl: string, useLocalApi = false) {
    if (switching) return;
    const url = endpointUrl.trim();
    if (url && (useLocalApi || !isHttpUrl(url))) {
      apiEndpointStatus = { type: "error", text: t("settings.status.endpointInvalid") };
      return;
    }
    switching = true;
    try {
      if (invokeTauri) {
        await invokeTauri("save_api_endpoint_url", { req: { url, useLocalApi } });
      } else if (url) {
        globalThis.localStorage.setItem(API_ENDPOINT_STORAGE_KEY, url);
      } else {
        globalThis.localStorage.removeItem(API_ENDPOINT_STORAGE_KEY);
      }
    } catch (error) {
      // A failed launch after a successful save needs the new local Settings.
      if (error !== "local_api_start_failed") {
        switching = false;
        const notSaved = t("settings.status.endpointFailed");
        apiEndpointStatus = { type: "error", text: knownErrorText(error, notSaved) ?? notSaved };
        return;
      }
    }
    apiEndpointStatus = { type: "success", text: t("settings.status.endpointSaved") };
    options.reload?.();
  }

  async function clearTursoConfig() {
    if (!await canProvision()) return;
    if (typeof invokeTauri === "function") {
      try {
        await invokeTauri("clear_turso_config");
        tursoStatus = { type: "success", text: t("settings.status.tursoCleared") };
      } catch (e) {
        tursoStatus = { type: "error", text: saveErrorText(e, t("settings.status.tursoClearFailed")) };
      }
    }
  }

  return {
    getSettingsViewProps,
    needsLocalSetup,
    saveLlmApiKey,
    saveBraveApiKey,
    saveTursoConfig,
    clearTursoConfig,
    saveApiEndpointUrl,
    getBootstrapGate,
    completeOnboarding,
  };
}
