import { invoke, isTauri } from "@tauri-apps/api/core";
import { showConfigError } from "./ui/ConnectingView.js";
import { onLanguageChange } from "./i18n/i18n.js";
import { bootstrapDesktopApp, bootstrapDesktopReactApp } from "./index.js";
import { keepApiAwake } from "./keepApiAwake.js";
import { createHashRouter } from "./createHashRouter.js";
import { createSavedArtistsShell } from "./createSavedArtistsShell.js";
import { createChatsShell } from "./createChatsShell.js";
import { createDesktopSettingsController } from "./desktopSettings.js";
import { shouldOfferWelcomeScreen } from "./firstRunOnboarding.js";
import { bindSessionToServer, getAuthToken, setAuthToken, clearAuthToken } from "./authTokenStore.js";
import { createAuthApiClient } from "./authApiClient.js";
import { createAppSession } from "./appSession.js";
import { createAuthAwareFetch } from "./authAwareFetch.js";
import {
  createUpdateNotificationController,
  type UpdateAvailablePayload,
  type UpdateDismissalStorage,
} from "./updateNotification.js";

const VIEWPORT_BREAKPOINT_MAX_PX = 767;

type ViewportController = { setViewport: (viewport: string) => void };

function browserWindow(): Window | undefined {
  return (globalThis as unknown as { window?: Window }).window;
}

function resolveInitialViewport(fallbackViewport: string): string {
  const w = browserWindow();
  if (!w || typeof w.matchMedia !== "function") return fallbackViewport;
  return w.matchMedia(`(max-width: ${VIEWPORT_BREAKPOINT_MAX_PX}px)`).matches ? "mobile" : "desktop";
}

type LegacyMQL = MediaQueryList & { addListener?: (cb: () => void) => void };

function subscribeViewportChanges(target: ViewportController, rerender: () => void): void {
  const w = browserWindow();
  if (!w || typeof w.matchMedia !== "function") return;
  const mql = w.matchMedia(`(max-width: ${VIEWPORT_BREAKPOINT_MAX_PX}px)`) as LegacyMQL;
  const onViewportChange = () => {
    target.setViewport(mql.matches ? "mobile" : "desktop");
    rerender();
  };
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onViewportChange);
  } else if (typeof mql.addListener === "function") {
    mql.addListener(onViewportChange);
  }
}

/** Production default: subscribe to the shell's `update-available` event. Absent (returns
 * undefined) outside a Tauri host, including browser development. */
function createDefaultUpdateListener(): ((handler: (payload: UpdateAvailablePayload) => void) => void) | undefined {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { listen } = require("@tauri-apps/api/event") as {
      listen: (event: string, handler: (event: { payload: UpdateAvailablePayload }) => void) => Promise<unknown>;
    };
    return (handler: (payload: UpdateAvailablePayload) => void) => {
      // No Tauri host answering (browser dev, tests) rejects asynchronously;
      // there is nothing to subscribe to, so the rejection is not surfaced.
      listen("update-available", (event) => handler(event.payload)).catch(() => {});
    };
  } catch {
    return undefined;
  }
}

function createDefaultUpdateDismissalStorage(): UpdateDismissalStorage {
  return {
    getItem: (key: string) => {
      try {
        return globalThis.localStorage?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem: (key: string, value: string) => {
      try {
        globalThis.localStorage?.setItem(key, value);
      } catch {
        /* ignore */
      }
    },
  };
}

export type ActionHandlers = {
  onSave?: (artistName: string) => void;
  onRate?: (artistName: string, rating: number | null) => void;
};

/**
 * Bootstrapping collaborators. Production callers omit these and get the
 * implementations from `./index.js`; tests inject doubles instead of patching
 * the module loader.
 */
export type StartDesktopBrowserAppDeps = {
  showConfigError?: typeof showConfigError;
  bootstrapDesktopApp?: typeof bootstrapDesktopApp;
  bootstrapDesktopReactApp?: typeof bootstrapDesktopReactApp;
};

export type StartDesktopBrowserAppOptions = {
  reload?: () => void;
  apiBaseUrl?: string;
  fetchImpl?: typeof fetch;
  viewport?: string;
  actionHandlers?: ActionHandlers;
  invokeTauri?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  listenUpdateAvailable?: (handler: (payload: UpdateAvailablePayload) => void) => void;
  updateDismissalStorage?: UpdateDismissalStorage;
  /** Injected by tests so the API wait is driven rather than waited out. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  deps?: StartDesktopBrowserAppDeps;
};

export async function startDesktopBrowserApp({
  apiBaseUrl = "http://localhost:3001",
  fetchImpl,
  viewport = "desktop",
  actionHandlers = {},
  reload = () => globalThis.location.reload(),
  invokeTauri,
  listenUpdateAvailable,
  updateDismissalStorage,
  sleep,
  now,
  deps = {},
}: StartDesktopBrowserAppOptions = {}): Promise<ReturnType<typeof bootstrapDesktopReactApp> | undefined> {
  const {
    bootstrapDesktopApp: bootstrapApp = bootstrapDesktopApp,
    bootstrapDesktopReactApp: bootstrapReactApp = bootstrapDesktopReactApp,
  } = deps;
  const resolvedInvoke = invokeTauri ?? (isTauri() ? invoke : undefined);
  const resolvedListenUpdateAvailable = listenUpdateAvailable ?? createDefaultUpdateListener();
  const updateStorage = updateDismissalStorage ?? createDefaultUpdateDismissalStorage();
  const resolvedFetch = fetchImpl ?? fetch;
  const resolvedSleep = sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const resolvedNow = now ?? (() => Date.now());

  // Subscribed before any await below. The backend check is spawned from Rust's
  // .setup() and Tauri's emit has no replay buffer, so subscribing after the
  // bootstrap/auth round trips would silently drop an update that arrived
  // first. The controller buffers until the UI attaches after mount.
  const updateNotifications = createUpdateNotificationController({
    storage: updateStorage,
    installUpdate: async () => { await resolvedInvoke?.("install_update"); },
    onInstallError: (error) => {
      console.error("[bandsearch] update install failed", error);
    },
  });
  resolvedListenUpdateAvailable?.((payload) => updateNotifications.updateAvailable(payload));
  const router = createHashRouter();
  // A 401 can only arrive after the session below exists: nothing is fetched before it.
  const authAwareFetch = createAuthAwareFetch(resolvedFetch, () => session.unauthorized());

  const normalizeBase = (url: string): string => (url.endsWith("/") ? url.slice(0, -1) : url);
  // Resolved later from the stored config; the Turso probe reads it lazily so it
  // always targets the same API the rest of the app talks to.
  let resolvedBaseUrl: string;

  const settings = createDesktopSettingsController({
    invokeTauri: resolvedInvoke,
    browserBaseUrl: apiBaseUrl,
    reload: () => {
      globalThis.history?.replaceState(null, "", "#/");
      reload();
    },
    probeTursoConnection: async (url: string, token: string) => {
      try {
        const response = await authAwareFetch(`${resolvedBaseUrl}/preferences/turso/test`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ databaseUrl: url, authToken: token }),
        });
        return response.json() as Promise<{ ok: boolean; error?: string }>;
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : "probe failed" };
      }
    },
  });

  // Read the persisted config before building API clients so a configured remote
  // endpoint becomes the base URL for every caller (chat, auth, preferences).
  let gate;
  try {
    gate = await settings.getBootstrapGate();
    if (!gate.apiBaseUrl) throw new Error("Missing API destination");
    resolvedBaseUrl = normalizeBase(gate.apiBaseUrl);
    bindSessionToServer(resolvedBaseUrl);
  } catch {
    (deps.showConfigError ?? showConfigError)(reload);
    return;
  }

  const authClient = createAuthApiClient({ apiBaseUrl: resolvedBaseUrl, fetchImpl: authAwareFetch, getToken: getAuthToken });
  let resetChatForAccount = () => {};
  const session = createAppSession({
    auth: authClient,
    token: {
      get: getAuthToken,
      set(token) { resetChatForAccount(); setAuthToken(token); },
      clear() { resetChatForAccount(); clearAuthToken(); },
    },
    router,
    sleep: resolvedSleep,
    now: resolvedNow,
  });
  const app = bootstrapApp({
    apiBaseUrl: resolvedBaseUrl,
    fetchImpl: authAwareFetch,
    getToken: () => getAuthToken(),
  });
  const savedArtistsShell = createSavedArtistsShell({ app });
  const chatsShell = createChatsShell({ app });
  const initialViewport = resolveInitialViewport(viewport);

  const w = browserWindow();
  const initialHash = w && typeof w.location?.hash === "string" ? w.location.hash : "";

  if (settings.needsLocalSetup() || (router.getRoute() === "settings" && !getAuthToken())) router.navigate("settings");
  else session.start({
    offerWelcome: gate.usesLocalApi && shouldOfferWelcomeScreen({
      hasStoredKey: gate.hasStoredKey,
      onboardingComplete: gate.onboardingComplete,
      locationHash: initialHash,
    }),
  });

  const reactApp = bootstrapReactApp({
    app,
    viewport: initialViewport,
    actionHandlers,
    router,
    savedArtistsShell,
    chatsShell,
    usesLocalApi: gate.usesLocalApi,
    loginViewProps: { apiBaseUrl: resolvedBaseUrl, localApiAvailable: gate.localApiAvailable && !gate.usesLocalApi },
    getSettingsViewProps: async () => ({
      ...(await settings.getSettingsViewProps()),
      accountsEnabled: Boolean(getAuthToken()) && session.accountsEnabled(),
    }),
    evalTelemetry: authClient.evalTelemetry,
    onExportAccountData: async () => {
      const result = await authClient.exportAccountData();
      if (result.ok === false) throw new Error(result.error);
      return result.bundle;
    },
    onDeleteAccount: (password: string) => session.deleteAccount(password),
    saveLlmApiKey: (key: string) => settings.saveLlmApiKey(key),
    saveBraveApiKey: (key: string) => settings.saveBraveApiKey(key),
    saveTursoConfig: (url: string, token: string) => settings.saveTursoConfig(url, token),
    clearTursoConfig: () => settings.clearTursoConfig(),
    saveApiEndpointUrl: settings.saveApiEndpointUrl,
    completeOnboarding: () => settings.completeOnboarding(),
    enterApp: async () => {
      if (settings.needsLocalSetup()) return router.navigate("settings");
      await session.enterApp();
    },
    onLogin: (email: string, password: string) => session.login(email, password),
    onRegister: (email: string, displayName: string, password: string, inviteCode?: string) =>
      session.register(email, displayName, password, inviteCode),
    getRegisterViewProps: () => ({ inviteRequired: session.inviteRequired() }),
    onResetPassword: (email: string, recoveryCode: string, newPassword: string) =>
      session.resetPassword(email, recoveryCode, newPassword),
    updateBannerHandlers: updateNotifications.handlers,
    getConnectingViewProps: () => session.connectingViewProps(),
    connectingHandlers: { onRetry: () => { void session.retry(); } },
  });
  await reactApp.mount();
  subscribeViewportChanges(reactApp, () => void reactApp.mount());
  keepApiAwake({ apiBaseUrl: resolvedBaseUrl, fetchImpl: resolvedFetch, document: w?.document });

  // The UI can paint now; flushes an update that was reported during bootstrap.
  updateNotifications.attach((viewProps) => reactApp.showUpdateBanner(viewProps));

  // Connecting progress changes the screen without a navigation.
  session.subscribe(() => void reactApp.mount());
  // Views read their text while they render, so a new language is a new render (#329).
  onLanguageChange(() => void reactApp.mount());

  // A search the system stopped the app in the middle of (ADR 0006): picked up
  // at launch, whenever the app is shown again, and when the user enters the
  // chat (after Connecting or Login). Only on the chat, where its answer shows.
  let restoration: Promise<void> | undefined;
  resetChatForAccount = () => {
    restoration = undefined;
    // Kept searches and chat deletions still in their undo window belong to
    // the account that is leaving; none of them may reach the next one.
    app.clearAccountState?.();
    chatsShell.reset();
    savedArtistsShell.reset();
    void reactApp.handlers?.onNewChat?.();
  };
  const resumeSearch = async () => {
    if (router.getRoute() !== "home") return;
    const token = getAuthToken();
    restoration ??= (app.restoreLastChat?.() ?? Promise.resolve()).catch(() => {
      // A transient failure can retry when the app returns to the foreground.
      if (token === getAuthToken()) restoration = undefined;
    });
    await restoration;
    if (router.getRoute() === "home" && token === getAuthToken()) await reactApp.resumeSearch?.();
  };
  router.onRouteChange(resumeSearch);
  w?.document?.addEventListener("visibilitychange", () => {
    if (w.document.visibilityState === "visible") resumeSearch();
  });
  void resumeSearch();
  // Even the first request can wait for a cold server.
  await session.connectIfWaiting();

  return reactApp;
}
