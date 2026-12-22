import test from "node:test";
import assert from "node:assert/strict";

import { createAuthApiClient } from "../src/authApiClient.js";
import { errorResponse, jsonResponse } from "./helpers/fakeResponse.js";

type FetchCall = {
  url: string;
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
};

/**
 * Records what the client asked for and replies with a scripted queue.
 *
 * One response per call, in order — every test here makes exactly one request,
 * so a queue keeps the setup shorter than a URL-matching double.
 */
function fakeFetch(responses: Response[]) {
  const calls: FetchCall[] = [];
  const queue = [...responses];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    calls.push({
      url: String(url),
      method: init?.method,
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      headers: init?.headers as Record<string, string> | undefined,
    });
    const next = queue.shift();
    if (!next) throw new Error(`unexpected fetch call to ${url}`);
    return next;
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

const user = { id: "u1", email: "a@b.c", displayName: "A", createdAt: "2026-01-01T00:00:00.000Z" };

// ------------------------------------------------------------- base URL

test("createAuthApiClient strips a trailing slash from the base URL", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ enabled: true, userCount: 2 })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001/", fetchImpl });

  await client.getAuthStatus();

  assert.equal(calls[0].url, "http://localhost:3001/auth/status");
});

// ----------------------------------------------------------- auth status

test("getAuthStatus returns the reported enabled flag and user count", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ enabled: true, userCount: 3 })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  assert.deepEqual(await client.getAuthStatus(), { reachable: true, enabled: true, userCount: 3, inviteRequired: false });
  assert.equal(calls[0].method, "GET");
});

test("getAuthStatus coerces a missing user count to zero", async () => {
  const { fetchImpl } = fakeFetch([jsonResponse({ enabled: true })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  assert.deepEqual(await client.getAuthStatus(), { reachable: true, enabled: true, userCount: 0, inviteRequired: false });
});

test("getAuthStatus reports that a closed deployment wants an invite code", async () => {
  const { fetchImpl } = fakeFetch([
    jsonResponse({ enabled: true, userCount: 0, authMode: "enforced", inviteRequired: true }),
  ]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const status = await client.getAuthStatus();

  assert.equal(status.reachable && status.inviteRequired, true);
});

test("an API that predates invites is treated as not requiring one", async () => {
  const { fetchImpl } = fakeFetch([jsonResponse({ enabled: true, userCount: 1 })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const status = await client.getAuthStatus();

  assert.equal(status.reachable && status.inviteRequired, false);
});

test("a 5xx means the API could not answer, not that auth is disabled", async () => {
  const { fetchImpl } = fakeFetch([errorResponse(500, { error: { message: "boom" } })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  // Render answers 5xx while a spun-down instance wakes. Reporting that as
  // "auth is disabled" put the user into pass-through mode during a cold start.
  const status = await client.getAuthStatus();

  assert.equal(status.reachable, false);
  assert.equal(status.reachable === false && status.reason, "http_500");
});

test("a failed request means the API could not answer, not that auth is disabled", async () => {
  const fetchImpl = (async () => {
    throw new Error("connection refused");
  }) as unknown as typeof fetch;
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const status = await client.getAuthStatus();

  assert.equal(status.reachable, false);
  assert.equal(status.reachable === false && status.reason, "network_error");
});

test("auth being genuinely disabled is reported as a reachable answer", async () => {
  // The single-user bypass: the server is up and says no auth is needed. This
  // must stay distinguishable from the two cases above, which is the whole point.
  const { fetchImpl } = fakeFetch([jsonResponse({ enabled: false, userCount: 0 })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  assert.deepEqual(await client.getAuthStatus(), { reachable: true, enabled: false, userCount: 0, inviteRequired: false });
});

// ------------------------------------------------------------ data export

test("exporting account data asks the export endpoint", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ savedBands: [], user: { id: "u1" } })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  await client.exportAccountData();

  assert.equal(calls[0].url, "http://localhost:3001/account/export");
  assert.equal(calls[0].method, "GET");
});

test("the export is authenticated", async () => {
  // The route answers for req.userId, so an unauthenticated call exports nothing.
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ savedBands: [] })]);
  const client = createAuthApiClient({
    apiBaseUrl: "http://localhost:3001",
    fetchImpl,
    getToken: () => "tok-123",
  });

  await client.exportAccountData();

  assert.equal(calls[0].headers?.authorization, "Bearer tok-123");
});

test("the exported bundle is handed back as-is", async () => {
  const bundle = { user: { id: "u1" }, savedBands: [{ id: "b1", name: "Codeine" }] };
  const { fetchImpl } = fakeFetch([jsonResponse(bundle)]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.exportAccountData();

  assert.deepEqual(result.ok === true && result.bundle, bundle);
});

test("a failed export says so rather than downloading an error body", async () => {
  // Without this the user gets a JSON file containing the error, named as if it
  // were their data.
  const { fetchImpl } = fakeFetch([errorResponse(503, { error: { message: "account export is not available" } })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.exportAccountData();

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "account export is not available");
});

// -------------------------------------------------------------- register

test("register posts the credentials and returns the token and recovery code", async () => {
  const { fetchImpl, calls } = fakeFetch([
    jsonResponse({ user, token: "tok-1", recoveryCode: "rec-1" }),
  ]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.register({ email: "a@b.c", displayName: "A", password: "pw" });

  assert.equal(calls[0].url, "http://localhost:3001/auth/register");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { email: "a@b.c", displayName: "A", password: "pw" });
  assert.equal(result.ok, true);
  assert.equal(result.ok === true && result.token, "tok-1");
  assert.equal(result.ok === true && result.recoveryCode, "rec-1");
  assert.deepEqual(result.ok === true && result.user, user);
});

test("register sends the invite code when the user entered one", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ user, token: "t", recoveryCode: "r" })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  await client.register({ email: "a@b.c", displayName: "A", password: "pw", inviteCode: "abcd-1234" });

  assert.deepEqual(calls[0].body, {
    email: "a@b.c",
    displayName: "A",
    password: "pw",
    inviteCode: "abcd-1234",
  });
});

test("register surfaces the API error message", async () => {
  const { fetchImpl } = fakeFetch([
    errorResponse(403, { error: { message: "registration is currently closed" } }),
  ]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.register({ email: "a@b.c", displayName: "A", password: "pw" });

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "registration is currently closed");
});

test("register falls back to a generic message when the API sends no message", async () => {
  const { fetchImpl } = fakeFetch([errorResponse(500, {})]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.register({ email: "a@b.c", displayName: "A", password: "pw" });

  assert.equal(result.ok === false && result.error, "registration failed");
});

// ----------------------------------------------------------------- login

test("login posts the credentials and returns the token", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ user, token: "tok-2" })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.login({ email: "a@b.c", password: "pw" });

  assert.equal(calls[0].url, "http://localhost:3001/auth/login");
  assert.deepEqual(calls[0].body, { email: "a@b.c", password: "pw" });
  assert.equal(result.ok === true && result.token, "tok-2");
});

test("login surfaces the API error message", async () => {
  const { fetchImpl } = fakeFetch([errorResponse(401, { error: { message: "invalid credentials" } })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.login({ email: "a@b.c", password: "wrong" });

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "invalid credentials");
});

test("login falls back to a generic message when the API sends no message", async () => {
  const { fetchImpl } = fakeFetch([errorResponse(401, {})]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.login({ email: "a@b.c", password: "pw" });

  assert.equal(result.ok === false && result.error, "login failed");
});

// -------------------------------------------------------- reset password

test("resetPassword posts the recovery code and returns the new one", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ newRecoveryCode: "rec-2" })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.resetPassword({
    email: "a@b.c",
    recoveryCode: "rec-1",
    newPassword: "pw2",
  });

  assert.equal(calls[0].url, "http://localhost:3001/auth/reset-password");
  assert.deepEqual(calls[0].body, { email: "a@b.c", recoveryCode: "rec-1", newPassword: "pw2" });
  assert.equal(result.ok === true && result.newRecoveryCode, "rec-2");
});

test("resetPassword surfaces the API error message", async () => {
  const { fetchImpl } = fakeFetch([errorResponse(400, { error: { message: "invalid recovery code" } })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.resetPassword({ email: "a@b.c", recoveryCode: "no", newPassword: "pw2" });

  assert.equal(result.ok === false && result.error, "invalid recovery code");
});

test("resetPassword falls back to a generic message when the API sends no message", async () => {
  const { fetchImpl } = fakeFetch([errorResponse(400, {})]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.resetPassword({ email: "a@b.c", recoveryCode: "no", newPassword: "pw2" });

  assert.equal(result.ok === false && result.error, "reset failed");
});

// ------------------------------------------------------------ delete account

test("deleting an account sends the password to the delete endpoint", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ ok: true, erased: { users: 1 } })]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.deleteAccount({ password: "hunter2" });

  assert.equal(result.ok, true);
  assert.match(calls[0].url, /\/account\/delete$/);
  assert.deepEqual(calls[0].body, { password: "hunter2" });
});

test("deleting an account is authenticated", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({ ok: true, erased: {} })]);
  const client = createAuthApiClient({
    apiBaseUrl: "http://localhost:3001",
    fetchImpl,
    getToken: () => "tok-123",
  });

  await client.deleteAccount({ password: "hunter2" });

  assert.equal(calls[0].headers?.authorization, "Bearer tok-123", "the caller is identified by their token");
});

test("a failed deletion surfaces the reason to the user", async () => {
  const { fetchImpl } = fakeFetch([
    errorResponse(401, { error: { message: "invalid credentials" } }),
  ]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl });

  const result = await client.deleteAccount({ password: "wrong" });

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.error, "invalid credentials");
});

test("public authentication requests never send a previous login token", async () => {
  const { fetchImpl, calls } = fakeFetch([jsonResponse({}), jsonResponse({}), jsonResponse({})]);
  const client = createAuthApiClient({ apiBaseUrl: "http://localhost:3001", fetchImpl, getToken: () => "old" });
  const credentials = { email: "a@b.c", password: "pw" };
  await client.login(credentials);
  await client.register({ ...credentials, displayName: "A" });
  await client.resetPassword({ email: credentials.email, recoveryCode: "rec", newPassword: "new" });
  for (const call of calls) assert.equal(call.headers?.authorization, undefined);
});

test("the quality check setting reads and writes the signed-in account on the configured server", async () => {
  const { fetchImpl, calls } = fakeFetch([
    jsonResponse({ allowed: true }), jsonResponse({ allowed: false }),
    jsonResponse({ allowed: "false" }), errorResponse(503, { allowed: true }),
  ]);
  const client = createAuthApiClient({ apiBaseUrl: "https://api.example/", fetchImpl, getToken: () => "current" });
  assert.equal(await client.evalTelemetry.load(), true);
  assert.equal(await client.evalTelemetry.save(false), false);
  assert.deepEqual(calls.map(call => call.method), ["GET", "PUT"]);
  assert.deepEqual(calls[1].body, { allowed: false });
  for (const call of calls) {
    assert.equal(call.url, "https://api.example/account/eval-telemetry");
    assert.equal(call.headers?.authorization, "Bearer current");
  }
  await assert.rejects(client.evalTelemetry.load());
  await assert.rejects(client.evalTelemetry.save(true));
});

test("a quality check read waits for a save still on its way", async () => {
  let respond!: () => void;
  const held = new Promise<void>(resolve => { respond = resolve; });
  const methods: string[] = [];
  let allowed = true;
  const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
    methods.push(init?.method ?? "GET");
    if (init?.method === "PUT") {
      await held;
      allowed = false;
    }
    return { ok: true, status: 200, json: async () => ({ allowed }) } as Response;
  }) as typeof fetch;
  const client = createAuthApiClient({ apiBaseUrl: "https://api.example", fetchImpl });
  const saved = client.evalTelemetry.save(false);
  const loaded = client.evalTelemetry.load();
  respond();
  assert.equal(await saved, false);
  assert.equal(await loaded, false);
  assert.deepEqual(methods, ["PUT", "GET"]);
});

test("a stalled status request has an abort signal and a malformed answer cannot admit a user", async () => {
  let signal: AbortSignal | null | undefined;
  const client = createAuthApiClient({
    apiBaseUrl: "https://music.example",
    fetchImpl: async (_, init) => { signal = init?.signal; return jsonResponse({}); },
  });
  const result = await client.getAuthStatus();
  assert.ok(signal instanceof AbortSignal);
  assert.equal(result.reachable, false);
});
