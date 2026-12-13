import test from "node:test";
import assert from "node:assert/strict";

import { conversationKey, createConversationMemory, shownFromStoredMessages } from "../../src/agent/conversation/conversationMemory.js";
import { createConversationService, type TurnRequest } from "../../src/agent/conversation/conversationService.js";
import {
  braveResults,
  extractedCandidates,
  fakeFetch,
  fakeModelClient,
  graphDeps,
  musicbrainzArtists,
  rankedRecommendations,
} from "../helpers/researchGraphHarness.js";

const BANDS = ["Fen", "Ghost Bath", "Olhava", "Sundrowned", "Adorn", "Heretoir", "Svalbard"];
const why = "Post-black, see https://blog.example/ffo";

function storedCards(...artists: string[]) {
  return { role: "assistant", batch_json: JSON.stringify({ recommendations: artists.map(artist => ({
    artist, musicbrainzArtistId: `mbid-${artist.replace(/^The /, "")}`, why: "stored-why-sentinel", sourceSignals: [],
    evidenceUrls: ["https://blog.example/ffo"], listenerCount: 20000,
  })) }) };
}

test("every readable card answer is recalled, in display order", () => {
  const batches = Array.from({ length: 21 }, (_, i) => storedCards(String(i), "Second"));
  const shown = shownFromStoredMessages([...batches, storedCards(), { role: "assistant" },
    { role: "assistant", batch_json: "{" }, { ...storedCards("Wrong role"), role: "user" },
    { role: "assistant", batch_json: JSON.stringify({ recommendations: [{ artist: "Partial", why: "A saved card", sourceSignals: [] }, null] }) },
  ]);
  assert.deepEqual(shown.map(answer => answer.map(card => card.name)),
    Array.from({ length: 21 }, (_, i) => [String(i), "Second"]));
  assert.deepEqual(shown[1]![0], {
    name: "1", mbid: "mbid-1", verified: true, evidenceUrls: ["https://blog.example/ffo"],
    listenerCount: 20000, evidenceSnippets: [], sourceQueries: [],
  });
});

/** The second message of a conversation, unless a test says otherwise. */
function request(query: string, overrides: Partial<TurnRequest> = {}): TurnRequest {
  return {
    query,
    mode: "fresh",
    preferenceContext: "",
    messages: [{ role: "user", content: "bands like Alcest" }, { role: "assistant", content: "Try Fen." }],
    obscurityTarget: "underground",
    conversationKey: "chat-1",
    ...overrides,
  };
}

/** A chat whose searches find BANDS; its ranker picks the first `perAnswer` of the bands it is given. */
function chat(
  responders: Parameters<typeof fakeModelClient>[0] = {},
  { perAnswer = 3, bands = BANDS }: { perAnswer?: number; bands?: string[] } = {},
) {
  const { client, calls } = fakeModelClient({
    extract: () => extractedCandidates(bands.map((name) => ({ name }))),
    rank: ({ user }) => {
      const offered = [...user.matchAll(/^artist: (.+)$/gm)].map((m) => m[1]!);
      return rankedRecommendations(offered.slice(0, perAnswer).map((artist) => ({ artist, why })));
    },
    ...responders,
  });
  const { fetchImpl, log } = fakeFetch({
    brave: () => braveResults([{ title: "FFO Alcest", url: "https://blog.example/ffo", description: bands.join(", ") }]),
    musicbrainz: () => musicbrainzArtists(bands.map((name) => ({ id: `mbid-${name}`, name }))),
    lastFm: (url) => (url.includes("getinfo") ? { artist: { stats: { listeners: "20000" } } } : {}),
  });
  const memory = createConversationMemory();
  const service = createConversationService({
    memory,
    model: "test-model",
    graphDeps: graphDeps({ modelClient: client, fetchImpl, lastFmApiKey: "lastfm" }),
  });
  const ask = (query: string, overrides: Partial<TurnRequest> = {}) => service.respond(request(query, overrides));
  const searches = () => log.filter((c) => c.url.includes("api.search.brave.com")).length;
  const routed = () => calls.filter((c) => c.system.startsWith("You decide how"));
  return { service, ask, searches, routed, calls, memory };
}

const artists = (result: { recommendations: unknown[] }) =>
  result.recommendations.map((r) => (r as { artist: string }).artist);

test("the first message of a conversation searches without asking how to answer", async () => {
  const { ask, searches, routed } = chat();
  const first = await ask("bands like Alcest", { messages: [] });
  assert.equal(first.turn, "search");
  assert.deepEqual(artists(first), ["Fen", "Ghost Bath", "Olhava"]);
  assert.equal(searches(), 1);
  assert.equal(routed().length, 0);
});

test("a request for more is picked from the bands already found, without another search", async () => {
  const { ask, searches } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { messages: [] });

  const more = await ask("more please");

  assert.equal(more.turn, "pick");
  assert.deepEqual(artists(more), ["Sundrowned", "Adorn", "Heretoir"], "bands already shown are not offered again");
  assert.equal(searches(), 1);
  assert.equal(more.model, "test-model");
});

test("picking goes on until too few unseen bands are left, then searches", async () => {
  const { ask, searches } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { messages: [] });
  await ask("more");
  const third = await ask("more");
  assert.equal(third.turn, "search", "one unseen band is not an answer");
  assert.equal(searches(), 2);
  assert.deepEqual(artists(third), ["Svalbard"], "a new search does not repeat shown bands either");
});

test("the router sees the picks in order and the unseen bands", async () => {
  const { ask, routed } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { messages: [] });
  await ask("more like the second one");
  const prompt = routed()[0]!.user;
  assert.match(prompt, /\[LATEST_PICKS\]\n1\. Fen.*\n2\. Ghost Bath.*\n3\. Olhava/);
  assert.match(prompt, /\[UNSEEN_CANDIDATES\]\nSundrowned \(20000 listeners\)/);
  assert.match(prompt, /more like the second one/);
});

test("a question about the shown bands is answered in words, from their evidence", async () => {
  const { ask, calls, searches } = chat({ route: () => ({ action: "answer" }), answer: () => "Fen are from England." });
  await ask("bands like Alcest", { messages: [] });

  const reply = await ask("where are Fen from?");

  assert.equal(reply.turn, "answer");
  assert.equal(reply.assistantReply, "Fen are from England.");
  assert.deepEqual(reply.recommendations, []);
  assert.equal(searches(), 1);
  const writer = calls.find((c) => c.system.startsWith("You are the conversational side"))!;
  assert.match(writer.user, /artist: Fen/);
  assert.match(writer.user, /\[LATEST_PICKS\]\n1\. Fen\n2\. Ghost Bath\n3\. Olhava/);
  assert.doesNotMatch(writer.user, /artist: Sundrowned/, "only bands the user has seen");
});

test("after a restart a request for more searches without offering the earlier band to the ranker", async () => {
  const { ask, calls, searches } = chat({ route: () => ({ action: "pick" }) });
  const recallShown = async () => shownFromStoredMessages([storedCards("The Fen")]);
  const more = await ask("more", { recallShown });
  assert.equal(more.turn, "search");
  assert.equal(searches(), 1);
  const rank = calls.find(call => call.user.includes("artist: Ghost Bath"));
  assert.ok(rank);
  assert.doesNotMatch(rank.user, /^artist: Fen$/m);
  assert.deepEqual(artists(more), ["Ghost Bath", "Olhava", "Sundrowned"]);
});

test("a band shown more than 20 answers ago is still never shown again", async () => {
  const { ask } = chat({ route: () => ({ action: "pick" }) });
  const answers = [storedCards("Fen"), ...Array.from({ length: 20 }, (_, i) => storedCards(`Earlier ${i}`))];
  const recallShown = async () => shownFromStoredMessages(answers);
  const searched = await ask("more", { recallShown });
  assert.equal(searched.turn, "search");
  assert.deepEqual(artists(searched), ["Ghost Bath", "Olhava", "Sundrowned"]);
  const picked = await ask("more");
  assert.equal(picked.turn, "pick");
  assert.deepEqual(artists(picked), ["Adorn", "Heretoir", "Svalbard"], "the search found Fen again, but it was shown long ago");
});

test("a follow-up sent without the chat's text can still be about the bands it showed", async () => {
  const { ask, calls, searches } = chat({ route: () => ({ action: "answer" }), answer: () => "Olhava are from Russia." });
  const recallShown = async () => shownFromStoredMessages([storedCards("Adorn", "Olhava")]);
  const reply = await ask("where is the second one from?", { messages: [], recallShown });
  assert.equal(reply.turn, "answer");
  assert.equal(searches(), 0);
  const writer = calls.find(call => call.system.startsWith("You are the conversational side"))!;
  assert.match(writer.user, /\[LATEST_PICKS\]\n1\. Adorn\n2\. Olhava/);
});

test("after a restart prose follow-ups retain the latest card order and omit stored explanations", async () => {
  const { ask, calls, searches } = chat({ route: () => ({ action: "answer" }), answer: () => "You're welcome." });
  const recallShown = async () => shownFromStoredMessages([storedCards("Fen"), storedCards("Adorn", "Olhava")]);
  assert.equal((await ask("thanks", { recallShown })).turn, "answer");
  const reply = await ask("tell me about the second one");
  assert.equal(reply.turn, "answer");
  assert.equal(reply.pipelineDiagnostics, null);
  const writer = calls.filter(call => call.system.startsWith("You are the conversational side")).at(-1);
  assert.match(writer!.user, /\[LATEST_PICKS\]\n1\. Adorn\n2\. Olhava/);
  assert.doesNotMatch(JSON.stringify(calls), /stored-why-sentinel/);
  assert.equal(searches(), 0);
});

test("a failed read falls back to prose and retries on the next cold turn; warm turns use memory", async () => {
  const { ask, calls } = chat({ route: () => ({ action: "answer" }), answer: () => "You're welcome." });
  const key = conversationKey("owner", "saved")!;
  let reads = 0;
  const options = { conversationKey: key, recallShown: async () => {
    if (++reads === 1) throw new Error("storage offline");
    return shownFromStoredMessages([storedCards("Olhava")]);
  } };
  assert.equal((await ask("thanks", options)).turn, "answer");
  assert.doesNotMatch(calls.at(-1)!.user, /Olhava/);
  assert.equal((await ask("which band?", options)).turn, "answer");
  assert.match(calls.at(-1)!.user, /Olhava/);
  await ask("thanks again", options);
  assert.equal(reads, 2);
});

test("deleting a chat's memory leaves the same chat id of another user alone", () => {
  const memory = createConversationMemory();
  const conversation = { candidates: [], shown: [], seen: [], obscurityTarget: undefined, diagnostics: null };
  for (const owner of ["ana", "bo", undefined]) memory.set(conversationKey(owner, "saved")!, conversation);
  memory.forgetChat("ana", "saved");
  memory.forgetChat(undefined, "saved");
  assert.equal(memory.get(conversationKey("ana", "saved")!), undefined);
  assert.equal(memory.get(conversationKey(undefined, "saved")!), undefined);
  assert.ok(memory.get(conversationKey("bo", "saved")!));
});

test("an older card without evidence fields is recalled with none", () => {
  const legacy = { role: "assistant", batch_json: JSON.stringify({ recommendations: [{ artist: "Legacy", why: "A saved card", sourceSignals: [] }] }) };
  assert.deepEqual(shownFromStoredMessages([legacy]), [[{
    name: "Legacy", mbid: undefined, verified: false, evidenceUrls: [], listenerCount: null, evidenceSnippets: [], sourceQueries: [],
  }]]);
});

test("cancelling while saved cards are being read leaves the owner's memory empty", async () => {
  const { service, memory } = chat();
  const controller = new AbortController();
  const key = conversationKey("owner", "saved")!;
  let finishRead!: (shown: ReturnType<typeof shownFromStoredMessages>) => void;
  const pending = new Promise<ReturnType<typeof shownFromStoredMessages>>(resolve => { finishRead = resolve; });
  const turn = service.respond(request("more", { conversationKey: key, recallShown: () => pending }), {
    signal: controller.signal,
  });
  controller.abort(new Error("cancelled"));
  memory.forgetUser("owner");
  finishRead(shownFromStoredMessages([storedCards("Olhava")]));
  await assert.rejects(turn, /cancelled/);
  assert.equal(memory.get(key), undefined);
});

test("a changed obscurity target searches again", async () => {
  const { ask, searches } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { messages: [] });
  assert.equal((await ask("more", { obscurityTarget: "cult" })).turn, "search");
  assert.equal(searches(), 2);
});

test("one conversation never sees the bands of another", async () => {
  const { ask } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { messages: [] });
  assert.equal((await ask("more", { conversationKey: "chat-2" })).turn, "search");
});

test("a one-off question always searches and leaves nothing behind", async () => {
  const { ask, searches, routed } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { conversationKey: null });
  await ask("more", { conversationKey: null });
  assert.equal(searches(), 2);
  assert.equal(routed().length, 0);
});

for (const [what, route] of [
  ["fails", () => { throw new Error("router down"); }],
  ["answers nonsense", () => ({ action: "dance" })],
] as const) {
  test(`when the router ${what} the message is searched`, async () => {
    const { ask } = chat({ route });
    await ask("bands like Alcest", { messages: [] });
    assert.equal((await ask("more")).turn, "search");
  });
}

test("a pick that finds no fitting band, or fails, falls back to a search", async () => {
  for (const second of [() => rankedRecommendations([]), () => ({ nonsense: true })]) {
    let ranked = 0;
    const { ask } = chat({
      route: () => ({ action: "pick" }),
      rank: () => {
        ranked += 1;
        return ranked === 2 ? second() : rankedRecommendations([{ artist: "Fen", why }]);
      },
    });
    await ask("bands like Alcest", { messages: [] });
    assert.equal((await ask("more")).turn, "search");
  }
});

test("a failed answer fails the request instead of searching for a thank-you", async () => {
  const { ask, searches } = chat({ route: () => ({ action: "answer" }), answer: () => "" });
  await assert.rejects(ask("thanks"), /no answer/);
  assert.equal(searches(), 0);
});

test("a search reports its stages in order, and the reply while it is written", async () => {
  const { service } = chat();
  const stages: string[] = [];
  const replies: string[] = [];
  const result = await service.respond(request("bands like Alcest", { messages: [] }), {
    onProgress: (p) => stages.push(p.stage),
    onReply: (text) => replies.push(text),
  });
  assert.deepEqual(stages, ["thinking", "searching", "checking", "choosing"]);
  assert.equal(replies.at(-1), result.assistantReply);
});

test("a follow-up reports that it is thinking, then choosing", async () => {
  const { service, ask } = chat({ route: () => ({ action: "pick" }) });
  await ask("bands like Alcest", { messages: [] });
  const stages: string[] = [];
  await service.respond(request("more"), { onProgress: (p) => stages.push(p.stage) });
  assert.deepEqual(stages, ["thinking", "choosing"]);
});

test("an answer in words is told while it is written", async () => {
  const { service } = chat({ route: () => ({ action: "answer" }), answer: () => "You're welcome." });
  const replies: string[] = [];
  await service.respond(request("thanks"), { onReply: (text) => replies.push(text) });
  assert.equal(replies.at(-1), "You're welcome.");
});

test("a cancelled message stops, and never falls back to a search", async () => {
  for (const action of ["pick", "answer", "search"]) {
    const controller = new AbortController();
    const { service, ask, searches } = chat({ route: () => { if (armed) controller.abort(new Error("gone")); return { action }; } });
    let armed = false;
    await ask("bands like Alcest", { messages: [] });
    armed = true;
    await assert.rejects(service.respond(request("more"), { signal: controller.signal }), /gone|timeout/);
    assert.equal(searches(), 1, action);
  }
});

test("a deleted account's conversations are forgotten, no one else's", () => {
  const memory = createConversationMemory();
  const conversation = { candidates: [], shown: [], seen: [], obscurityTarget: undefined, diagnostics: {
    braveHitCount: 0, extractedCandidateCount: 0, verifiedCount: 0, reflectionTriggered: false, searchBudgetUsed: 0,
  } };
  const keys = [conversationKey("user-a", "chat")!, conversationKey("user-b", "chat")!, conversationKey(undefined, "chat")!];
  for (const key of keys) memory.set(key, conversation);
  memory.forgetUser("user-a");
  assert.deepEqual(keys.map((key) => memory.get(key) !== undefined), [false, true, true]);
});

test("a conversation belongs to the authenticated user, whatever id the request names", () => {
  assert.notEqual(conversationKey("user-a", "chat"), conversationKey("user-b", "chat"));
  assert.notEqual(conversationKey(undefined, "chat"), conversationKey("user-a", "chat"));
  assert.notEqual(conversationKey("a", 'b","c'), conversationKey('a","b', "c"));
  assert.equal(conversationKey("user-a", undefined), null);
});

test("a band the ranker spells differently is still remembered as shown (#366)", async () => {
  const { ask } = chat({
    route: () => ({ action: "pick" }),
    rank: ({ user }) => {
      const offered = [...user.matchAll(/^artist: (.+)$/gm)].map((m) => m[1]!);
      return rankedRecommendations(offered.slice(0, 3).map((artist) => ({ artist: `The ${artist}`, why })));
    },
  });
  await ask("bands like Alcest", { messages: [] });

  const more = await ask("more please");

  assert.deepEqual(artists(more), ["The Sundrowned", "The Adorn", "The Heretoir"], "bands already shown are not offered again");
});
