import test from "node:test";
import assert from "node:assert/strict";
import { bootstrapDesktopApp } from "../src/index.js";
import type { ArtistSearchResult, RecommendationItem, SavedBand } from "../src/domain.js";
import { createChatAppModel } from "../src/chatAppModel.js";
import { jsonResponse } from "./helpers/fakeResponse.js";
import { withSearchJobs } from "./helpers/fakeSearchJobApi.js";

function createStubFetch({
  savedBands = [],
  artists = [],
  recommendations = [],
}: {
  savedBands?: SavedBand[];
  artists?: ArtistSearchResult[];
  recommendations?: RecommendationItem[];
} = {}): typeof fetch {
  return withSearchJobs(async (input, init) => {
    const url = String(input);
    if (url.includes("/preferences") && (!init || init.method === "GET")) {
      return jsonResponse({ savedBands });
    }
    if (url.includes("/artists/search")) {
      return jsonResponse({ artists });
    }
    if (url.includes("/recommendations")) {
      return jsonResponse({
          recommendations,
          meta: { modeUsed: "fresh", usedPreferenceContext: false },
        });
    }
    return jsonResponse({});
  });
}

test("app.listSavedBands fetches and returns saved bands", async () => {
  const app = bootstrapDesktopApp({
    fetchImpl: createStubFetch({
      savedBands: [{ id: "pref-1", name: "Fen", rating: 4 }],
    }),
  });

  const bands = await app.listSavedBands();
  assert.equal(bands.length, 1);
  assert.equal(/** @type {{ name: string }} */ (bands[0]).name, "Fen");
});

test("app.searchArtists returns MusicBrainz artist results", async () => {
  const app = bootstrapDesktopApp({
    fetchImpl: createStubFetch({
      artists: [{ id: "mb-1", name: "Fen", score: 100, disambiguation: "" }],
    }),
  });

  const artists = await app.searchArtists("fen");
  assert.equal(artists.length, 1);
  assert.equal(artists[0].name, "Fen");
});

test("app.toggleArtistSelection adds artist id to selectedArtistIds", () => {
  const app = bootstrapDesktopApp({ fetchImpl: createStubFetch() });
  assert.deepEqual(app.getState().selectedArtistIds, []);

  app.toggleArtistSelection("pref-1");
  assert.deepEqual(app.getState().selectedArtistIds, ["pref-1"]);
});

test("app.toggleArtistSelection removes already-selected artist id", () => {
  const app = bootstrapDesktopApp({ fetchImpl: createStubFetch() });

  app.toggleArtistSelection("pref-1");
  app.toggleArtistSelection("pref-1");
  assert.deepEqual(app.getState().selectedArtistIds, []);
});

test("only confirmed Saved selections affect a question", async () => {
  const requestBodies: unknown[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes("/recommendations")) {
      assert.ok(typeof init?.body === "string");
      requestBodies.push(JSON.parse(init.body));
      return jsonResponse({ recommendations: [], meta: { modeUsed: "fresh", usedPreferenceContext: false } });
    }
    return jsonResponse({});
  };

  const app = bootstrapDesktopApp({ fetchImpl: withSearchJobs(fetchImpl) });

  // Manually inject saved bands and select one
  app.getState().savedBands.push({ id: "pref-1", name: "Alcest", rating: 5 });
  app.toggleArtistSelection("pref-1");

  await app.requestRecommendations("I like atmospheric black metal", "fresh");

  assert.deepEqual((requestBodies[0] as Record<string, unknown>).selectedArtistIds, undefined);
  assert.deepEqual((requestBodies[0] as Record<string, unknown>).priorityContext, undefined);
  app.setPendingStyleRef(["pref-1"]);
  await app.requestRecommendations("again");
  await app.requestRecommendations("another");
  assert.deepEqual((requestBodies[1] as Record<string, unknown>).selectedArtistIds, ["pref-1"]);
  assert.deepEqual((requestBodies[2] as Record<string, unknown>).selectedArtistIds, undefined);
});

test("the first question claims the chat references and reopening restores them with a cold library", async () => {
  const calls: Record<string, unknown>[] = [];
  const bands = [{ id: "fen", name: "Fen", rating: 4 }];
  const app = bootstrapDesktopApp({ fetchImpl: withSearchJobs(async (url, init) => {
    if (String(url).endsWith("/preferences")) return jsonResponse({ savedBands: bands });
    if (String(url).endsWith("/sessions/restored")) return jsonResponse({
      session: { id: "restored", referenceArtistIds: ["fen"] }, messages: [],
    });
    calls.push(JSON.parse(String(init?.body)));
    return jsonResponse({ recommendations: [] });
  }) });
  app.setPendingStyleRef(["fen"]);
  assert.equal(app.getState().currentSessionId, null);
  await app.restoreLastChat();
  assert.equal(calls.length, 0);
  await app.requestRecommendations("a band");
  assert.deepEqual(calls[0]?.referenceArtistIds, ["fen"]);
  assert.equal(calls[0]?.mode, "preference-aware");
  app.setMode("fresh");
  await app.requestRecommendations("more");
  assert.equal(calls[1]?.mode, "fresh");
  assert.equal(calls[1]?.referenceArtistIds, undefined);
  app.setPendingStyleRef(["other"]);
  await app.requestRecommendations("one override");
  assert.equal(calls[2]?.mode, "preference-aware");
  assert.deepEqual(calls[2]?.selectedArtistIds, ["other"]);
  assert.equal(calls[2]?.resumeMode, "fresh");
  await app.requestRecommendations("back to fresh");
  assert.equal(calls[3]?.mode, "fresh");
  assert.equal(calls[3]?.selectedArtistIds, undefined);

  app.clearAccountState();
  assert.deepEqual(app.getState().savedBands, []);
  assert.equal(app.getState().referenceArtistIds, undefined);
  assert.equal(await app.openChat("restored"), "opened");
  assert.deepEqual(app.getState().savedBands, bands);
  assert.deepEqual(app.getState().referenceArtistIds, ["fen"]);
  assert.equal(app.getState().mode, "preference-aware");
  app.newChat();
  assert.equal(app.getState().mode, "fresh");
  assert.equal(app.getState().referenceArtistIds, undefined);
});

test("retry keeps the failed question's one-shot references", async () => {
  const calls: Record<string, unknown>[] = [];
  const app = bootstrapDesktopApp({ fetchImpl: withSearchJobs(async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return calls.length === 2 ? jsonResponse({ error: { code: "failed" } }, { status: 502 }) : jsonResponse({ recommendations: [] });
  }) });
  const chat = createChatAppModel({ app });
  await chat.submitQuery("first");
  app.setPendingStyleRef(["override"]);
  await assert.rejects(chat.submitQuery("second"));
  assert.equal(chat.getMode(), "preference-aware");
  await chat.retryLastSearch();
  assert.deepEqual(calls[2], calls[1]);
  assert.equal(chat.getMode(), "fresh");
  await chat.submitQuery("third");
  assert.equal(calls[3]?.selectedArtistIds, undefined);
  assert.equal(calls[3]?.mode, "fresh");
});

for (const { references, mode, resumeMode } of [
  { references: undefined, mode: "preference-aware" },
  { references: ["fen"], mode: "fresh" },
  { references: ["fen"], mode: "preference-aware", resumeMode: "fresh" },
]) {
  test(`reopening restores the underlying mode (${resumeMode ?? mode}, last search ${mode}) before a follow-up`, async () => {
    const app = bootstrapDesktopApp({ fetchImpl: async (url) => {
      if (String(url).endsWith("/preferences")) return jsonResponse({ savedBands: [] });
      return jsonResponse({
        session: { id: "past", referenceArtistIds: references },
        messages: [{ id: "answer", role: "assistant", content: "Try Fen", mode, resumeMode },
          { id: "unanswered", role: "user", content: "More?" }],
      });
    } });
    assert.equal(await app.openChat("past"), "opened");
    assert.equal(app.questionMode("more"), resumeMode ?? mode);
  });
}

test("switching to Fresh before the first question clears its draft references", async () => {
  const calls: Record<string, unknown>[] = [];
  const app = bootstrapDesktopApp({ fetchImpl: withSearchJobs(async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)));
    return jsonResponse({ recommendations: [] });
  }) });
  app.setPendingStyleRef(["fen"]);
  app.setMode("fresh");
  await app.requestRecommendations("a band");
  assert.equal(app.getState().referenceArtistIds, undefined);
  assert.equal(calls[0]?.referenceArtistIds, undefined);
  assert.equal(calls[0]?.mode, "fresh");
});

for (const afterFailure of [false, true]) {
  test(`Fresh cancels a one-question selection ${afterFailure ? "before retry" : "before submit"} and keeps the chat references`, async () => {
    const calls: Record<string, unknown>[] = [];
    const app = bootstrapDesktopApp({ fetchImpl: withSearchJobs(async (_url, init) => {
      calls.push(JSON.parse(String(init?.body)));
      if (afterFailure && calls.length === 2) return jsonResponse({ error: { code: "failed" } }, { status: 502 });
      return jsonResponse({ recommendations: [] });
    }) });
    const chat = createChatAppModel({ app });
    app.setPendingStyleRef(["fen"]);
    await chat.submitQuery("first");
    app.setPendingStyleRef(["other"]);
    if (afterFailure) await assert.rejects(chat.submitQuery("second"));
    chat.setMode("fresh");
    assert.equal(chat.getMode(), "fresh");
    if (afterFailure) await chat.retryLastSearch();
    else await chat.submitQuery("second");
    assert.equal(calls.at(-1)?.mode, "fresh");
    assert.equal(calls.at(-1)?.selectedArtistIds, undefined);
    assert.deepEqual(app.getState().referenceArtistIds, ["fen"]);
  });
}
