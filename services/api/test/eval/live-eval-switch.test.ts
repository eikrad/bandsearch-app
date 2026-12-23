import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { createApp } from "../../src/app.js";
import { validateRuntimeEnv } from "../../src/config/env.js";
import { openAdminStorage, openStorage } from "../../src/storage/createStorage.js";
import { eventually } from "../helpers/eventually.js";
import { stored } from "../helpers/evalRetention.js";
import { answer, startScaleway } from "../helpers/scaleway.js";
import { withStorageDirectory } from "../helpers/storageDirectory.js";

const password = "operator-password";

/** Starts the API the way server.ts does, runs one search, waits until `evaluated` and reads the dashboard's events. */
async function searchOnce(env: Record<string, string>, query: string, evaluated: () => boolean) {
  const runtimeConfig = validateRuntimeEnv({ BRAVE_API_KEY: "brave", EVAL_DASHBOARD_PASSWORD: password, ...env });
  const storage = await openStorage(runtimeConfig);
  const app = createApp({
    storage, runtimeConfig,
    recommendationPipeline: { recommend: async () => ({
      recommendations: [{ artist: "Codeine", why: "Slow.", sourceSignals: [], evidenceUrls: [], listenerCount: 90_000 }],
    }) },
  });
  const server = app.listen(0);
  try {
    await new Promise((resolve) => server.once("listening", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const base = `http://127.0.0.1:${address.port}`;
    const search = await fetch(`${base}/recommendations`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ query }),
    });
    assert.equal(search.status, 200);
    await search.text();
    await eventually(evaluated);
    const events = await fetch(`${base}/eval/events`, {
      headers: { authorization: `Basic ${Buffer.from(`eval:${password}`).toString("base64")}` },
    });
    const body = await events.json() as { events?: { query: string; bandScores: { relevance?: number }[] }[] };
    return { status: events.status, events: body.events };
  } finally {
    server.closeAllConnections();
    server.close();
    await storage.close();
  }
}

for (const [evaluation, dashboard] of [[false, false], [false, true], [true, false], [true, true]]) {
  test(`with EVAL_ENABLED=${evaluation} and EVAL_DASHBOARD_ENABLED=${dashboard}, only the first decides what is recorded and judged and only the second opens the routes`, async (t) =>
    withStorageDirectory(t.name, __filename, async (directory) => {
      const { requests, baseUrl } = await startScaleway(t, (response) => answer(response, '{"Codeine":{"relevance":0.9}}'));
      const databasePath = path.join(directory, "local.db");
      const env = { SCW_SECRET_KEY: "scw", SCW_BASE_URL: baseUrl, DATABASE_PATH: databasePath };
      const judged = () => stored(databasePath, "band_eval_scores", "relevance").filter((score) => score !== null).length;
      await searchOnce({ ...env, EVAL_ENABLED: "true" }, "recorded earlier", () => judged() === 1);
      assert.equal(requests.length, 1);

      const recorded = evaluation ? ["recorded earlier", "slowcore"] : ["recorded earlier"];
      const result = await searchOnce({
        ...env, EVAL_ENABLED: String(evaluation), EVAL_DASHBOARD_ENABLED: String(dashboard),
      }, "slowcore", () => judged() === recorded.length);

      assert.deepEqual(stored(databasePath, "recommendation_events", "query"), recorded);
      assert.deepEqual(stored(databasePath, "band_eval_scores", "relevance"), recorded.map(() => 0.9));
      assert.equal(requests.length, recorded.length);
      assert.equal(result.status, dashboard ? 200 : 404);
      if (dashboard) assert.deepEqual(result.events?.map((event) => event.query).sort(), recorded);
    }));
}

test("admin commands never open the eval store, whatever the server's switches say", async (t) =>
  withStorageDirectory(t.name, __filename, async (directory) => {
    const databasePath = path.join(directory, "eval.db");
    const storage = openAdminStorage({
      preferenceStore: "turso", tursoDatabaseUrl: `file:${path.join(directory, "turso.db")}`,
      databasePath, evalEnabled: true, evalDashboardEnabled: true,
    });
    await storage.close();
    assert.equal(existsSync(databasePath), false);
  }));
