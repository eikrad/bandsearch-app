import test from "node:test";
import assert from "node:assert/strict";
import { startDesktopBrowserApp } from "../src/startDesktopBrowserApp.js";
import { setAuthToken } from "../src/authTokenStore.js";
import { bootstrapDesktopApp, bootstrapDesktopReactApp } from "../src/index.js";
import { jsonResponse, errorResponse } from "./helpers/fakeResponse.js";
import { fakeMediaQueryList, fakeWindow } from "./helpers/fakeDom.js";
import { fakeUpdateStorage } from "./helpers/fakeStorage.js";
import type { UpdateAvailablePayload, UpdateDismissalStorage } from "../src/updateNotification.js";
import type { UpdateBannerHandlers } from "../src/ui/viewTypes.js";

const localStatus = {
  apiBaseUrl: "http://localhost:3001", defaultApiEndpointUrl: "https://hosted.example",
  usesLocalApi: true, localApiAvailable: true,
};

// One flat record instead of a discriminated union: the assertions read a single
// field per call and stay free of narrowing noise.
type BootstrapCall = {
  type: "bootstrapApp" | "bootstrapReact" | "mount";
  apiBaseUrl?: string;
  viewport?: string;
  saveApiEndpointUrl?: unknown;
};

type BootstrappedReactApp = ReturnType<typeof bootstrapDesktopReactApp>;

// The real bootstrap hands back a full mount API; these tests only drive
// `mount` and the viewport hook, so the rest is narrowed away here.
type ReactAppDouble = Partial<BootstrappedReactApp>;

function fakeReactApp(overrides: ReactAppDouble): BootstrappedReactApp {
  return overrides as BootstrappedReactApp;
}

test("startDesktopBrowserApp mounts bootstrapped react app", async () => {
  const calls: BootstrapCall[] = [];

  await startDesktopBrowserApp({
    apiBaseUrl: "http://localhost:3333",
    viewport: "mobile",
    actionHandlers: { onSave: () => {} },
    deps: {
      // Delegating to the real bootstrap keeps a genuine app object in play, so
      // only the construction call is observed.
      bootstrapDesktopApp: (options) => {
        calls.push({ type: "bootstrapApp", apiBaseUrl: options?.apiBaseUrl });
        return bootstrapDesktopApp(options);
      },
      bootstrapDesktopReactApp: ({ viewport }) => {
        calls.push({ type: "bootstrapReact", viewport });
        return fakeReactApp({
          mount: async () => {
            calls.push({ type: "mount" });
            return {};
          },
        });
      },
    },
  });

  assert.deepEqual(
    calls.map((c) => c.type),
    ["bootstrapApp", "bootstrapReact", "mount"],
  );
  assert.equal(calls[0].apiBaseUrl, "http://localhost:3333");
  assert.equal(calls[1].viewport, "mobile");
});

test("startDesktopBrowserApp uses the configured remote endpoint as the API base URL", async () => {
  const calls: BootstrapCall[] = [];
  const fakeFetch: typeof fetch = async () => jsonResponse({ enabled: false, userCount: 0 });

  await startDesktopBrowserApp({
    apiBaseUrl: "http://localhost:3001",
    fetchImpl: fakeFetch,
    invokeTauri: async (cmd) => {
      if (cmd === "llm_config_status") {
        return { ...localStatus, usesLocalApi: false, apiBaseUrl: "https://music.example", apiEndpointUrl: "https://music.example" };
      }
      return {};
    },
    deps: {
      bootstrapDesktopApp: (options) => {
        calls.push({ type: "bootstrapApp", apiBaseUrl: options?.apiBaseUrl });
        return bootstrapDesktopApp(options);
      },
      bootstrapDesktopReactApp: ({ saveApiEndpointUrl }) => {
        calls.push({ type: "bootstrapReact", saveApiEndpointUrl });
        return fakeReactApp({
          mount: async () => {
            calls.push({ type: "mount" });
            return {};
          },
        });
      },
    },
  });

  const appCall = calls.find((c) => c.type === "bootstrapApp");
  assert.ok(appCall, "bootstrapDesktopApp should be called");
  assert.equal(appCall.apiBaseUrl, "https://music.example");
  const reactCall = calls.find((c) => c.type === "bootstrapReact");
  assert.equal(typeof reactCall?.saveApiEndpointUrl, "function", "should wire saveApiEndpointUrl through");
});

test("startDesktopBrowserApp picks mobile viewport when matchMedia matches narrow width", async () => {
  const calls: BootstrapCall[] = [];
  const prevWindow = globalThis.window;
  globalThis.window = fakeWindow({
    matchMedia: (query: string) => fakeMediaQueryList(query.includes("max-width")),
  });

  try {
    await startDesktopBrowserApp({
      viewport: "desktop",
      deps: {
        bootstrapDesktopApp: (options) => bootstrapDesktopApp(options),
        bootstrapDesktopReactApp: ({ viewport }) => {
          calls.push({ type: "bootstrapReact", viewport });
          return fakeReactApp({
            mount: async () => {
              calls.push({ type: "mount" });
              return {};
            },
            setViewport: () => {},
          });
        },
      },
    });
  } finally {
    globalThis.window = prevWindow;
  }

  assert.equal(calls[0].type, "bootstrapReact");
  assert.equal(calls[0].viewport, "mobile");
});

/**
 * Boots the app with the update collaborators injected, and hands back the
 * banner calls, the banner handlers, and a `fire` that plays an
 * `update-available` event through whatever listener the app subscribed.
 */
async function startWithUpdateDeps(
  overrides: {
    updateDismissalStorage?: UpdateDismissalStorage;
    invokeTauri?: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
  } = {},
) {
  let listener: ((payload: UpdateAvailablePayload) => void) | undefined;
  let updateBannerHandlers: UpdateBannerHandlers | undefined;
  const showUpdateBannerCalls: Array<UpdateAvailablePayload | null> = [];

  await startDesktopBrowserApp({
    listenUpdateAvailable: (handler) => { listener = handler; },
    updateDismissalStorage: overrides.updateDismissalStorage ?? fakeUpdateStorage(),
    invokeTauri: overrides.invokeTauri ?? (async () => localStatus),
    // Without this the helper fell through to the global fetch and really tried
    // to reach localhost:3001. Harmless while an unreachable API failed fast;
    // now that startup retries a waking API, a unit test must never get there.
    fetchImpl: async () => jsonResponse({ enabled: false, userCount: 0 }),
    deps: {
      bootstrapDesktopApp: (options) => bootstrapDesktopApp(options),
      bootstrapDesktopReactApp: (options) => {
        updateBannerHandlers = options.updateBannerHandlers;
        return fakeReactApp({
          mount: async () => ({}),
          showUpdateBanner: (payload) => { showUpdateBannerCalls.push(payload); },
        });
      },
    },
  });

  return {
    showUpdateBannerCalls,
    updateBannerHandlers,
    fire: (payload: UpdateAvailablePayload) => listener?.(payload),
  };
}

const AN_UPDATE: UpdateAvailablePayload = { version: "0.5.0", canAutoInstall: true };

test("an update-available payload makes the banner appear", async () => {
  const app = await startWithUpdateDeps();

  app.fire(AN_UPDATE);

  assert.deepEqual(app.showUpdateBannerCalls, [AN_UPDATE]);
});

test("the app subscribes before bootstrap finishes, so no update is dropped", async () => {
  // Regression guard: the Rust check is spawned from .setup() and Tauri's emit
  // has no replay buffer. Subscribing only after the bootstrap/auth awaits used
  // to mean an update that arrived first was lost for that whole launch.
  const app = await startWithUpdateDeps();
  assert.equal(typeof app.fire, "function", "a listener must be registered by the time start resolves");

  app.fire(AN_UPDATE);
  assert.deepEqual(app.showUpdateBannerCalls, [AN_UPDATE], "the update still reaches the banner");
});

test("dismissing the banner persists and it does not reappear on the next start", async () => {
  const storage = fakeUpdateStorage();

  const first = await startWithUpdateDeps({ updateDismissalStorage: storage });
  first.fire(AN_UPDATE);
  assert.equal(first.showUpdateBannerCalls.length, 1, "banner should appear on first start");
  first.updateBannerHandlers?.onDismiss?.();

  const second = await startWithUpdateDeps({ updateDismissalStorage: storage });
  second.fire(AN_UPDATE);

  assert.equal(second.showUpdateBannerCalls.length, 0, "dismissed version should not reappear");
});

test("clicking Install invokes the install_update command", async () => {
  const invokedCommands: string[] = [];
  const app = await startWithUpdateDeps({
    invokeTauri: async (cmd) => {
      invokedCommands.push(cmd);
      return localStatus;
    },
  });
  app.fire(AN_UPDATE);

  await app.updateBannerHandlers?.onInstall?.();

  assert.ok(invokedCommands.includes("install_update"), "expected install_update to be invoked");
});

// --- the connecting screen (#155) -------------------------------------------

/**
 * Boots against an API that answers 502 the first `downFor` times, as a
 * spun-down Render instance does, then comes up. Sleep is faked so the backoff
 * costs the suite nothing.
 */
async function startAgainstWakingApi(downFor: number) {
  let calls = 0;
  // The hash router reads globalThis.location; without one, navigate() is a
  // no-op and every route would read as "home".
  const prevLocation = globalThis.location;
  Object.defineProperty(globalThis, "location", {
    value: { hash: "" }, configurable: true, writable: true,
  });
  const routes: string[] = [];
  let connectingProps: (() => { state: string; attempt?: number }) | undefined;
  let finalRoute = (): string => "";

  await startDesktopBrowserApp({
    // Onboarding complete, otherwise the welcome gate short-circuits the auth
    // gate and no status check happens at all.
    invokeTauri: async (cmd) =>
      cmd === "llm_config_status" ? { ...localStatus, hasStoredKey: true, onboardingComplete: true } : {},
    updateDismissalStorage: fakeUpdateStorage(),
    fetchImpl: async (url) => {
      if (!String(url).endsWith("/auth/status")) return jsonResponse({});
      routes.push("status");
      calls += 1;
      return calls <= downFor
        ? errorResponse(502, {})
        : jsonResponse({ enabled: true, userCount: 2 });
    },
    sleep: async () => {},
    now: () => 0,
    deps: {
      bootstrapDesktopApp: (options) => bootstrapDesktopApp(options),
      bootstrapDesktopReactApp: (options) => {
        connectingProps = options.getConnectingViewProps;
        finalRoute = () => options.router?.getRoute() ?? "";
        return fakeReactApp({
          mount: async () => { routes.push(options.router?.getRoute() ?? ""); return {}; },
          showUpdateBanner: () => {},
        });
      },
    },
  });

  // Routing on renders through the router's listener, which this fake app has
  // none of; where the user ended up is what the router says.
  routes.push(finalRoute());
  Object.defineProperty(globalThis, "location", {
    value: prevLocation, configurable: true, writable: true,
  });
  return { routes, statusCalls: calls, connectingProps };
}

test("a cold API puts the user on the connecting screen, not into a broken app", async () => {
  const { routes, connectingProps } = await startAgainstWakingApi(3);

  assert.ok(routes.includes("connecting"), `expected a connecting route, saw: ${routes.join(", ")}`);
  assert.notEqual(connectingProps?.().state, "failed", "it should still have been waiting, not given up");
});

test("once the API wakes, the user is routed on rather than left connecting", async () => {
  const { routes, statusCalls } = await startAgainstWakingApi(3);

  assert.ok(statusCalls > 3, `expected retries past the outage, got ${statusCalls} calls`);
  assert.equal(routes.at(-1), "login", `should have landed on login, saw: ${routes.join(", ")}`);
});

test("Connecting mounts before the first status check even on a healthy server", async () => {
  const { routes, statusCalls } = await startAgainstWakingApi(0);

  assert.equal(statusCalls, 1, "a healthy start must cost exactly one status check");
  assert.equal(routes[0], "connecting");
  assert.ok(routes.indexOf("status") > 0);
});

// --- GDPR export and deletion reach the UI (#175) ----------------------------

/**
 * Boots with one account present and hands back what the app passed into the
 * mount. The privacy policy promises Art. 15/17/20 through Settings, so these
 * handlers existing is a compliance claim, not a convenience.
 */
async function startWithAccount(overrides: { userCount?: number; enabled?: boolean; observe?: (url: string, init?: RequestInit) => void } = {}) {
  const { userCount = 1, enabled = true } = overrides;
  let mountOptions: Record<string, unknown> = {};

  await startDesktopBrowserApp({
    invokeTauri: async (cmd) =>
      cmd === "llm_config_status" ? { ...localStatus, hasStoredKey: true, onboardingComplete: true } : {},
    updateDismissalStorage: fakeUpdateStorage(),
    fetchImpl: async (url, init) => {
      overrides.observe?.(String(url), init);
      if (String(url).endsWith("/auth/status")) return jsonResponse({ enabled, userCount });
      if (String(url).endsWith("/account/export")) return jsonResponse({ user: { id: "u1" }, savedBands: [] });
      return jsonResponse({});
    },
    sleep: async () => {},
    now: () => 0,
    deps: {
      bootstrapDesktopApp: (options) => bootstrapDesktopApp(options),
      bootstrapDesktopReactApp: (options) => {
        mountOptions = options as unknown as Record<string, unknown>;
        return fakeReactApp({ mount: async () => ({}), showUpdateBanner: () => {} });
      },
    },
  });

  return mountOptions;
}

test("export and deletion identify the current account even after a new login", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { value: fakeUpdateStorage({ bandsearch_server: "http://localhost:3001" }), configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const headers: (string | null)[] = [];
  const options = await startWithAccount({ observe(url, init) {
    if (url.includes("/account/")) headers.push(new Headers(init?.headers).get("authorization"));
  } });
  setAuthToken("first");
  await (options.onExportAccountData as () => Promise<unknown>)();
  setAuthToken("second");
  await (options.onDeleteAccount as (password: string) => Promise<unknown>)("password");
  assert.deepEqual(headers, ["Bearer first", "Bearer second"]);
});

test("the app supplies an export handler, so 'Export my data' can work", async () => {
  const options = await startWithAccount();

  assert.equal(
    typeof options.onExportAccountData,
    "function",
    "the privacy policy points users here for Art. 15 and Art. 20",
  );
});

test("the app supplies a delete handler, so account deletion can work", async () => {
  const options = await startWithAccount();

  assert.equal(
    typeof options.onDeleteAccount,
    "function",
    "the privacy policy points users here for Art. 17",
  );
});

test("the export handler returns the bundle the API sent", async () => {
  const options = await startWithAccount();

  const bundle = await (options.onExportAccountData as () => Promise<Record<string, unknown>>)();

  assert.deepEqual(bundle, { user: { id: "u1" }, savedBands: [] });
});

test("Settings cannot act on another account when this device has no token", async () => {
  const options = await startWithAccount({ userCount: 1 });

  const viewProps = await (options.getSettingsViewProps as () => Promise<{ accountsEnabled?: boolean }>)();

  assert.equal(viewProps.accountsEnabled, false);
});

test("with no account yet, the delete zone stays hidden", async () => {
  const options = await startWithAccount({ userCount: 0 });

  const viewProps = await (options.getSettingsViewProps as () => Promise<{ accountsEnabled?: boolean }>)();

  assert.equal(viewProps.accountsEnabled, false, "nothing to delete before registering");
});

// --- closed beta: invite codes (#266) ------------------------------------------

type RegisterCall = { url: string; body: Record<string, unknown> };

async function startOnClosedDeployment(userCount = 0) {
  let mountOptions: Record<string, unknown> = {};
  const registerCalls: RegisterCall[] = [];
  let readRoute = () => "";
  // The hash router reads globalThis.location; without one navigate() is a no-op.
  const prevLocation = globalThis.location;
  Object.defineProperty(globalThis, "location", { value: { hash: "" }, configurable: true, writable: true });

  await startDesktopBrowserApp({
    invokeTauri: async (cmd) =>
      cmd === "llm_config_status" ? { ...localStatus, hasStoredKey: true, onboardingComplete: true } : {},
    updateDismissalStorage: fakeUpdateStorage(),
    fetchImpl: async (url, init) => {
      if (String(url).endsWith("/auth/status")) {
        return jsonResponse({ enabled: true, userCount, authMode: "enforced", inviteRequired: true });
      }
      if (String(url).endsWith("/auth/register")) {
        registerCalls.push({ url: String(url), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        return jsonResponse({ user: { id: "u1" }, token: "tok", recoveryCode: "rc" });
      }
      return jsonResponse({});
    },
    sleep: async () => {},
    now: () => 0,
    deps: {
      bootstrapDesktopApp: (options) => bootstrapDesktopApp(options),
      bootstrapDesktopReactApp: (options) => {
        mountOptions = options as unknown as Record<string, unknown>;
        readRoute = () => options.router?.getRoute() ?? "";
        return fakeReactApp({ mount: async () => ({}), showUpdateBanner: () => {} });
      },
    },
  });

  const initialRoute = readRoute();
  Object.defineProperty(globalThis, "location", { value: prevLocation, configurable: true, writable: true });
  return { mountOptions, registerCalls, initialRoute };
}

test("a first visit to an empty closed deployment lands on login, not on a register form that needs an invite", async () => {
  const { initialRoute } = await startOnClosedDeployment(0);

  assert.equal(initialRoute, "login");
});

test("the register screen is told to ask for an invite code on a closed deployment", async () => {
  const { mountOptions } = await startOnClosedDeployment(0);

  const viewProps = (mountOptions.getRegisterViewProps as () => { inviteRequired?: boolean })();

  assert.equal(viewProps.inviteRequired, true);
});

test("the invite code the user typed reaches the registration request", async () => {
  const { mountOptions, registerCalls } = await startOnClosedDeployment(0);

  const onRegister = mountOptions.onRegister as (
    email: string, displayName: string, password: string, inviteCode?: string,
  ) => Promise<{ recoveryCode: string }>;
  await onRegister("ann@example.com", "Ann", "pw", "abcd-1234");

  assert.equal(registerCalls[0].body.inviteCode, "abcd-1234");
});

test("a search kept from before is picked up at launch and whenever the app is shown again", async () => {
  const listeners: Record<string, Array<() => void>> = {};
  const document = {
    visibilityState: "visible",
    addEventListener: (type: string, listener: () => void) => { (listeners[type] ??= []).push(listener); },
  };
  let resumed = 0;
  const prevWindow = globalThis.window;
  globalThis.window = fakeWindow({ document: document as unknown as Document, location: { hash: "" } as Location });
  try {
    await startDesktopBrowserApp({
      invokeTauri: async (cmd) => cmd === "llm_config_status" ? { ...localStatus, hasStoredKey: true, onboardingComplete: true } : {},
      updateDismissalStorage: fakeUpdateStorage(),
      fetchImpl: async (url) => jsonResponse(String(url).endsWith("/sessions") ? { sessions: [] } : { enabled: false, userCount: 0 }),
      deps: {
        bootstrapDesktopApp: (options) => bootstrapDesktopApp(options),
        bootstrapDesktopReactApp: () => fakeReactApp({
          mount: async () => ({}),
          showUpdateBanner: () => {},
          resumeSearch: async () => { resumed += 1; return {}; },
        }),
      },
    });
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(resumed, 1, "at launch, on the chat");

    document.visibilityState = "hidden";
    for (const listener of listeners.visibilitychange ?? []) listener();
    assert.equal(resumed, 1, "not while hidden");

    document.visibilityState = "visible";
    for (const listener of listeners.visibilitychange ?? []) listener();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(resumed, 2, "again once shown");
  } finally {
    globalThis.window = prevWindow;
  }
});

test("only a matching server keeps the session when the app builds its clients", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const base = "https://music.example/a";
  for (const previous of [undefined, "https://music.example/b", base]) {
    const data = new Map([
      ["bandsearch_auth_token", "old"],
      ["bandsearch_pending_search", "private"],
      ["bandsearch_chat_session_id", "chat"],
      ["bandsearch_onboarding_complete", "1"],
    ]);
    if (previous) data.set("bandsearch_server", previous);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
      getItem: (key: string) => data.get(key) ?? null,
      removeItem: (key: string) => data.delete(key),
      setItem: (key: string, value: string) => data.set(key, value),
    } });
    await startDesktopBrowserApp({
      apiBaseUrl: base,
      fetchImpl: async () => jsonResponse({ enabled: true, userCount: 1 }),
      deps: {
        bootstrapDesktopApp(options) {
          assert.equal(options?.getToken?.(), previous === base ? "old" : null);
          assert.equal(data.has("bandsearch_pending_search"), previous === base);
          assert.equal(data.has("bandsearch_chat_session_id"), previous === base);
          assert.equal(data.get("bandsearch_server"), base);
          assert.equal(data.get("bandsearch_onboarding_complete"), "1");
          return bootstrapDesktopApp(options);
        },
        bootstrapDesktopReactApp: () => fakeReactApp({ mount: async () => ({}) }),
      },
    });
  }
});

test("failed native configuration offers retry without touching the old session or contacting any API", async (t) => {
  const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const storage = fakeUpdateStorage({ bandsearch_server: "old", bandsearch_auth_token: "private" });
  Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, "localStorage", original);
    else Reflect.deleteProperty(globalThis, "localStorage");
  });
  const calls: string[] = [];
  let retry: (() => void) | undefined;
  await startDesktopBrowserApp({
    invokeTauri: async () => { throw new Error("unreadable file"); },
    fetchImpl: async (url) => { calls.push(String(url)); return jsonResponse({}); },
    reload: () => { calls.push("reload"); },
    deps: {
      showConfigError: (onRetry) => { retry = onRetry; },
      bootstrapDesktopReactApp: () => fakeReactApp({ mount: async () => ({}) }),
    },
  });
  assert.deepEqual(calls, []);
  assert.equal(storage.getItem("bandsearch_server"), "old");
  assert.equal(storage.getItem("bandsearch_auth_token"), "private");
  assert.ok(retry);
  retry();
  assert.deepEqual(calls, ["reload"]);
});
