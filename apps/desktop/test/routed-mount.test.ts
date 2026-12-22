import test from "node:test";
import assert from "node:assert/strict";
import { isValidElement, type ReactElement } from "react";
import type { Root } from "react-dom/client";
import {
  createDesktopReactMount,
  type DesktopReactMountOptions,
} from "../src/ui/mountDesktopReactApp.js";
import { fakeContainer, fakeReactRoot, routedViewOf } from "./helpers/fakeDom.js";
import { createHashRouter, type Route } from "../src/createHashRouter.js";

type MountShell = DesktopReactMountOptions["shell"];
type MountRouter = NonNullable<DesktopReactMountOptions["router"]>;
type SavedArtistsShell = NonNullable<DesktopReactMountOptions["savedArtistsShell"]>;

function recordingRoot(renders: ReactElement[]): Root {
  return fakeReactRoot((element) => {
    assert.ok(isValidElement(element), "root should be handed a React element");
    renders.push(element);
  });
}

// The mount picks a view component per route; these tests assert on that choice.
function renderedComponentName(element: ReactElement): string | undefined {
  const view = routedViewOf(element);
  return typeof view.type === "function" ? view.type.name : undefined;
}

function makeShell(overrides: Partial<MountShell> = {}): MountShell {
  return {
    getViewProps: () => ({
      headerTitle: "Bandsearch",
      headerSubtitle: "Niche recommendations",
      viewport: "desktop",
      modeValue: "fresh",
      modeOptions: [{ value: "fresh", label: "Fresh" }],
      queryPlaceholder: "Describe bands...",
      queryDisabled: false,
      cards: [],
    }),
    updateMode: async () => {},
    submitQuery: async () => {},
    saveBand: async () => {},
    rateBand: async () => {},
    ...overrides,
  };
}

function makeRouter(initialRoute: Route = "home"): MountRouter {
  let route = initialRoute;
  const callbacks: Array<(route: Route) => void> = [];
  return {
    getRoute: () => route,
    navigate: (r: Route) => {
      route = r;
      callbacks.forEach((fn) => fn(r));
    },
    onRouteChange: (fn: () => void) => {
      callbacks.push(fn);
      return () => {};
    },
  };
}

function makeSavedArtistsShell(overrides: Partial<SavedArtistsShell> = {}): SavedArtistsShell {
  return {
    getViewProps: () => ({
      savedArtists: [],
      selectedIds: [],
      searchQuery: "",
      searchResults: [],
      isSearching: false,
    }),
    toggleArtistSelection: () => {},
    setSearchQuery: () => {},
    searchArtists: async () => {},
    addArtist: async () => {},
    ...overrides,
  };
}

test("routed mount requires a route change listener", () => {
  const routerWithoutListener = {
    getRoute: () => "home",
    navigate: () => {},
  } as unknown as MountRouter;

  assert.throws(
    () => createDesktopReactMount({
      shell: makeShell(),
      router: routerWithoutListener,
      createRootImpl: () => fakeReactRoot(),
      resolveContainer: () => fakeContainer(),
    }),
    /onRouteChange/,
  );
});

test("routed mount calls render with SavedArtistsView when route is saved", async () => {
  const renders: ReactElement[] = [];
  const shell = makeShell();
  const router = makeRouter("saved");
  const savedShell = makeSavedArtistsShell();

  const mount = createDesktopReactMount({
    shell,
    router,
    savedArtistsShell: savedShell,
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });

  await mount.mount();

  assert.equal(renders.length, 1);
  assert.equal(renderedComponentName(renders[0]), "SavedArtistsView");
});

test("the Saved button navigates to the saved route", async () => {
  const renders: ReactElement[] = [];
  const router = makeRouter("home");

  const mount = createDesktopReactMount({
    shell: makeShell(),
    router,
    savedArtistsShell: makeSavedArtistsShell(),
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });
  await mount.mount();

  await mount.handlers.onNavigateSaved();

  // The route is what decides which implementation serves the screen, so the
  // button has to move the router rather than a separate view flag.
  assert.equal(router.getRoute(), "saved");
  assert.equal(renderedComponentName(renders[renders.length - 1]), "SavedArtistsView");
});

test("routed mount calls render with ChatAppView when route is home", async () => {
  const renders: ReactElement[] = [];
  const shell = makeShell();
  const router = makeRouter("home");
  const savedShell = makeSavedArtistsShell();

  const mount = createDesktopReactMount({
    shell,
    router,
    savedArtistsShell: savedShell,
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });

  await mount.mount();

  assert.equal(renders.length, 1);
  assert.equal(renderedComponentName(renders[0]), "ChatAppView");
});

test("routed mount calls render with WelcomeView when route is welcome", async () => {
  const renders: ReactElement[] = [];
  const shell = makeShell();
  const router = makeRouter("welcome");
  const savedShell = makeSavedArtistsShell();

  const mount = createDesktopReactMount({
    shell,
    router,
    savedArtistsShell: savedShell,
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });

  await mount.mount();

  assert.equal(renders.length, 1);
  assert.equal(renderedComponentName(renders[0]), "WelcomeView");
});

test("routed mount calls render with SettingsView when route is settings", async () => {
  const renders: ReactElement[] = [];
  const shell = makeShell();
  const router = makeRouter("settings");
  const savedShell = makeSavedArtistsShell();

  const mount = createDesktopReactMount({
    shell,
    router,
    savedArtistsShell: savedShell,
    getSettingsViewProps: () => ({
      headerTitle: "Settings",
      hasStoredKey: false,
      statusMessage: null,
    }),
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });

  await mount.mount();

  assert.equal(renders.length, 1);
  assert.equal(renderedComponentName(renders[0]), "SettingsView");
});

test("routed mount settingsHandlers.onSaveTursoConfig calls provided saveTursoConfig", async () => {
  const calls: Array<{ url: string; token: string }> = [];
  const shell = makeShell();
  const router = makeRouter("settings");

  const mount = createDesktopReactMount({
    shell,
    router,
    getSettingsViewProps: () => ({ headerTitle: "Settings", hasStoredKey: false }),
    saveTursoConfig: async (url, token) => { calls.push({ url, token }); },
    createRootImpl: () => fakeReactRoot(),
    resolveContainer: () => fakeContainer(),
  });

  await mount.handlers.onSaveTursoConfig("libsql://test.turso.io", "mytoken");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "libsql://test.turso.io");
  assert.equal(calls[0].token, "mytoken");
});

test("routed mount calls render with PrivacyPolicyView when route is privacy", async () => {
  const renders: ReactElement[] = [];
  const mount = createDesktopReactMount({
    shell: makeShell(),
    router: makeRouter("privacy"),
    savedArtistsShell: makeSavedArtistsShell(),
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });

  await mount.mount();

  assert.equal(renders.length, 1);
  assert.equal(renderedComponentName(renders[0]), "PrivacyPolicyView");
});

test("a navigation renders the new screen once, even when the browser echoes it", async () => {
  // A real hash router in a browser: setting the hash fires `hashchange` later.
  let hash = "";
  const hashListeners: Array<() => void> = [];
  const router = createHashRouter({
    getHash: () => hash,
    setHash: (next) => { hash = next; },
    addListener: (fn) => hashListeners.push(fn),
    removeListener: () => {},
  });
  const renders: ReactElement[] = [];
  const mount = createDesktopReactMount({
    shell: makeShell(),
    router,
    getSettingsViewProps: () => ({ headerTitle: "Settings" }),
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });
  await mount.mount();
  renders.length = 0;

  await mount.handlers.onNavigateSettings();
  hashListeners.forEach((fn) => fn());
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(renders.map(renderedComponentName), ["SettingsView"]);
});

test("a config read failing on a visit to Settings offers retry instead of a blank screen", async () => {
  const renders: ReactElement[] = [];
  let failed = true;
  const app = createDesktopReactMount({
    shell: makeShell(), router: makeRouter("settings"),
    getSettingsViewProps: async () => {
      if (failed) throw new Error("unreadable");
      return {};
    },
    createRootImpl: () => recordingRoot(renders),
    resolveContainer: () => fakeContainer(),
  });
  await app.mount();
  assert.equal(renderedComponentName(renders[0]), "ConnectingView");
  failed = false;
  const { handlers } = routedViewOf(renders[0]).props as { handlers: { onRetry(): Promise<void> } };
  await handlers.onRetry();
  assert.equal(renderedComponentName(renders[1]), "SettingsView");
});
