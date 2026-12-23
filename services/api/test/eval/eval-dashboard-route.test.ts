import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createApp } from "../../src/app.js";
import { assertRecord } from "../helpers/typeAssertions.js";

const password = "dashboard-secret";
function basic(secret: string, username = "eval") {
  return `Basic ${Buffer.from(`${username}:${secret}`).toString("base64")}`;
}

async function startDashboard(t: TestContext, config: {
  evalDashboardPassword?: string;
  evalDashboardEnabled?: boolean;
  authMode?: "progressive" | "enforced";
} = {}) {
  const app = createApp({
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

const routes = ["events?limit=50", "metrics", "baselines", "baseline", "dashboard"];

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
  assert.doesNotMatch(await response.text(), /dashboard-secret|<!DOCTYPE html>/i);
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
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  for (const route of routes) {
    await expectChallenge(await request(baseUrl, route));
    await expectChallenge(await request(baseUrl, route, basic("wrong")));
  }
  const events = await request(baseUrl, "events", basic(password));
  assert.deepEqual(await events.json(), { events: [] });
  const list = await request(baseUrl, "baselines", basic(password));
  assert.deepEqual(await list.json(), { baselines: [] });
});

test("without a configured password even empty Basic credentials cannot open live eval", async (t) => {
  const baseUrl = await startDashboard(t);
  for (const route of routes) await expectChallenge(await request(baseUrl, route, basic("")));
  const blank = await startDashboard(t, { evalDashboardPassword: "   " });
  await expectChallenge(await request(blank, "dashboard", basic("   ")));
});

test("the dashboard serves protected HTML with its script policy intact", async (t) => {
  const baseUrl = await startDashboard(t, { evalDashboardPassword: password });
  const response = await request(baseUrl, "dashboard", basic(password));
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") ?? "", /text\/html/);
  assert.match(response.headers.get("content-security-policy") ?? "", /connect-src 'self'/);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const html = await response.text();
  assert.match(html, /<!DOCTYPE html>/i);
  assert.ok(!html.includes(password));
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
