import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import Database from "better-sqlite3";
import { createApp } from "../../src/app.js";
import { createInMemoryEvalRepository, createSqliteEvalRepository, type EvalRepository } from "../../src/eval/evalRepository.js";
import { assertArray, assertRecord } from "../helpers/typeAssertions.js";

const password = "dashboard-secret";
const privateQuery = "private search for midnight shoegaze 430";
const storedSearch = {
  query: privateQuery, mode: "fresh", pipelineVersion: "test", recommendationCount: 1,
  pipelineDiagnostics: {
    braveHitCount: 3, extractedCandidateCount: 2, verifiedCount: 1, reflectionTriggered: false, searchBudgetUsed: 1,
  },
};

function basic(secret: string, username = "eval") {
  return `Basic ${Buffer.from(`${username}:${secret}`).toString("base64")}`;
}

async function startDashboard(t: TestContext, { evalRepository, ...config }: {
  evalRepository?: EvalRepository;
  evalDashboardPassword?: string;
  evalDashboardEnabled?: boolean;
  authMode?: "progressive" | "enforced";
} = {}) {
  const app = createApp({
    evalRepository,
    runtimeConfig: {
      preferenceStore: "memory", evalDashboardEnabled: true, jwtSecret: "test-secret-for-account-tokens", ...config,
    },
  });
  const server = app.listen(0, "127.0.0.1");
  t.after(() => { server.close(); });
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return `http://127.0.0.1:${address.port}`;
}

const routes = ["events?limit=50", "metrics", "baselines", "baseline", "dashboard", "dashboard.js", "chart.js"];

function request(baseUrl: string, route: string, authorization?: string) {
  const write = route === "baseline";
  return fetch(`${baseUrl}/eval/${route}`, {
    method: write ? "POST" : "GET",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: write ? JSON.stringify({ label: "v1" }) : undefined,
  });
}

async function expectChallenge(response: Response) {
  assert.equal(response.status, 401, response.url);
  assert.equal(response.headers.get("www-authenticate"), 'Basic realm="eval"');
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = await response.text();
  assert.doesNotMatch(body, /dashboard-secret|<!DOCTYPE html>/i);
  assert.ok(!body.includes(privateQuery), response.url);
}

test("disabled eval returns 404 without a challenge even with the correct password", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardEnabled: false, evalDashboardPassword: password });
  for (const route of routes) {
    for (const credential of [undefined, basic(password)]) {
      const response = await request(baseUrl, route, credential);
      assert.equal(response.status, 404, route);
      assert.equal(response.headers.get("www-authenticate"), null);
    }
  }
});

test("all live eval routes challenge missing and wrong credentials before reading or writing", async (t) => {
  const repo = createInMemoryEvalRepository();
  await repo.logEvent(storedSearch);
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password, evalRepository: repo });
  for (const route of routes) {
    await expectChallenge(await request(baseUrl, route));
    await expectChallenge(await request(baseUrl, route, basic("wrong")));
  }
  const events = await request(baseUrl, "events", basic(password));
  assert.equal(events.status, 200);
  const data: unknown = await events.json();
  assertRecord(data);
  assertArray(data.events);
  assertRecord(data.events[0]);
  assert.equal(data.events[0].query, privateQuery);
  const list = await request(baseUrl, "baselines", basic(password));
  assert.deepEqual(await list.json(), { baselines: [] });
});

test("without a configured password even empty Basic credentials cannot open live eval", async (t) => {
  const baseUrl = await startDashboard(t);
  for (const route of routes) await expectChallenge(await request(baseUrl, route, basic("")));
  const blank = await startDashboard(t, { evalDashboardPassword: "   " });
  await expectChallenge(await request(blank, "dashboard", basic("   ")));
});

test("the dashboard page allows scripts from its own origin only and contains none itself", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  const response = await request(baseUrl, "dashboard", basic(password));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const policy = (response.headers.get("content-security-policy") ?? "").split(";").map((d) => d.trim());
  assert.deepEqual(policy, [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'unsafe-inline'",
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
    "require-trusted-types-for 'script'",
    "trusted-types 'none'",
  ]);
  const html = await response.text();
  assert.match(html, /<!DOCTYPE html>/i);
  assert.ok(!html.includes(password));
  assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/i);
  assert.doesNotMatch(html, /\son\w+\s*=/i);
});

test("the dashboard's scripts come from the API as uncached JavaScript", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  for (const [path, content] of [["dashboard.js", /\/eval\/metrics/], ["chart.js", /Chart\.js v4\./]] as const) {
    const response = await request(baseUrl, path, basic(password));
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get("content-type") ?? "", /^text\/javascript/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.match(await response.text(), content);
  }
});

test("Basic requires a valid user-password pair and preserves colons in the password", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: "a:b" });
  await expectChallenge(await request(baseUrl, "events", basic("a:b") + "!"));
  await expectChallenge(await request(baseUrl, "events", basic("b")));
  assert.equal((await request(baseUrl, "events", basic("a:b", "operator"))).status, 200);

  const plain = await startDashboard(t, { evalDashboardPassword: password });
  await expectChallenge(await request(plain, "events", `Basic ${Buffer.from(password).toString("base64")}`));
});

test("an account token cannot replace the operator password in either auth mode", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  const registration = await fetch(`${baseUrl}/auth/register`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "listener@example.com", displayName: "Listener", password: "test" }),
  });
  assert.equal(registration.status, 201);
  const account: unknown = await registration.json();
  assertRecord(account);
  assert.equal(typeof account.token, "string");
  const enforced = await startDashboard(t, { evalDashboardPassword: password, authMode: "enforced" });
  for (const url of [baseUrl, enforced]) {
    await expectChallenge(await request(url, "events", `Bearer ${account.token}`));
    assert.equal((await request(url, "events", basic(password))).status, 200);
  }
});

test("eval denies cross-origin preflight even when the API allows other origins", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  const origin = "https://foreign.example";
  const preflight = await fetch(`${baseUrl}/eval/events`, {
    method: "OPTIONS",
    headers: {
      origin, "access-control-request-method": "GET",
      "access-control-request-headers": "authorization, x-forwarded-for",
    },
  });
  assert.equal(preflight.headers.get("access-control-allow-origin"), null);
  const health = await fetch(`${baseUrl}/health`, { headers: { origin } });
  assert.equal(health.status, 200);
  assert.equal(health.headers.get("access-control-allow-origin"), "*");
});

test("eval GETs omit CORS headers on both challenges and authorized responses", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  const headers = { origin: "https://foreign.example" };
  const challenge = await fetch(`${baseUrl}/eval/events`, { headers });
  assert.equal(challenge.status, 401);
  assert.equal(challenge.headers.get("access-control-allow-origin"), null);
  const events = await fetch(`${baseUrl}/EVAL/events`, { headers: { ...headers, authorization: basic(password) } });
  assert.equal(events.status, 200);
  assert.equal(events.headers.get("access-control-allow-origin"), null);
});

test("an authenticated browser cannot create a baseline with a simple cross-origin submission", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  const url = `${baseUrl}/eval/baseline`;
  const origin = "https://foreign.example";
  const preflight = await fetch(url, {
    method: "OPTIONS",
    headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type" },
  });
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
  const form = new FormData();
  form.set("label", "v1");
  for (const body of [form, new URLSearchParams({ label: "v1" }), JSON.stringify({ label: "v1" })]) {
    const response = await fetch(url, { method: "POST", headers: { origin, authorization: basic(password) }, body });
    assert.equal(response.status, 400);
  }
  assert.deepEqual(await (await request(baseUrl, "baselines", basic(password))).json(), { baselines: [] });
});

test("twenty failed logins across eval routes block further guesses from that IP only", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  for (let i = 0; i < 20; i++) {
    await expectChallenge(await request(baseUrl, routes[i % routes.length], basic("wrong")));
  }
  const blocked = await request(baseUrl, "dashboard", basic("wrong"));
  assert.equal(blocked.status, 429);
  assert.equal(blocked.headers.get("cache-control"), "no-store");
  assert.deepEqual(await blocked.json(), {
    error: { code: "rate_limit_exceeded", message: "too many authentication attempts" },
  });
  assert.equal((await request(baseUrl, "events", basic(password))).status, 429);
  const otherIp = await fetch(`${baseUrl}/eval/events`, {
    headers: { authorization: basic(password), "x-forwarded-for": "203.0.113.2" },
  });
  assert.equal(otherIp.status, 200);
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "listener@example.com", password: "wrong" }),
  });
  assert.equal(login.status, 401);
});

test("browser challenges and authenticated data requests do not spend the failed-login allowance", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  for (let i = 0; i < 21; i++) {
    await expectChallenge(await request(baseUrl, "dashboard"));
    assert.equal((await request(baseUrl, "metrics", basic(password))).status, 200);
  }
  await expectChallenge(await request(baseUrl, "events", basic("wrong")));
});

/** On SQLite, because only its LIMIT reads a negative number as "no limit". */
async function startWithStoredEvents(t: TestContext, count: number) {
  const db = new Database(":memory:");
  t.after(() => { db.close(); });
  const evalRepository = createSqliteEvalRepository({ db });
  for (let i = 0; i < count; i++) await evalRepository.logEvent(storedSearch);
  return startDashboard(t, { evalRepository, evalDashboardPassword: password });
}

test("the events route refuses a limit that is not a whole number of at least one", async (t) => {
  const baseUrl = await startWithStoredEvents(t, 201);
  const refused = [
    "limit=-1", "limit=0", "limit=1.5", "limit=abc", "limit=", "limit=%20", "limit=NaN", "limit=Infinity",
    "limit=-Infinity", "limit=1e2", "limit=0x10", "limit=%2B5", "limit=1&limit=2",
  ];
  for (const query of refused) {
    const response = await request(baseUrl, `events?${query}`, basic(password));
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), {
      error: { code: "validation_error", message: "limit must be a whole number of at least 1" },
    }, query);
  }
  await expectChallenge(await request(baseUrl, "events?limit=-1"));
});

test("the events route returns 50 events unless asked and never more than 200", async (t) => {
  const baseUrl = await startWithStoredEvents(t, 201);
  const expected: [query: string, events: number][] = [
    ["", 50], ["limit=1", 1], ["limit=007", 7], ["limit=200", 200], ["limit=201", 200],
    ["limit=99999999999999999999", 200], ["limit[]=5", 50], ["limit[a]=5", 50],
  ];
  for (const [query, count] of expected) {
    const response = await request(baseUrl, `events?${query}`, basic(password));
    assert.equal(response.status, 200, query);
    const body: unknown = await response.json();
    assertRecord(body);
    assertArray(body.events);
    assert.equal(body.events.length, count, query);
  }
});
