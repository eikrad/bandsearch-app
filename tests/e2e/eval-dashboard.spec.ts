import { createServer } from "node:http";
import { expect, test } from "@playwright/test";
import { createApp } from "../../services/api/src/app.js";
import { createInMemoryEvalRepository } from "../../services/api/src/eval/evalRepository.js";

test("the dashboard reuses the initial Basic login for both data requests", async ({ browser }) => {
  const password = "test-dashboard-password";
  const evalRepository = createInMemoryEvalRepository();
  await evalRepository.logEvent({
    query: "atmospheric black metal", mode: "fresh", pipelineVersion: "test", recommendationCount: 1,
    pipelineDiagnostics: {
      braveHitCount: 3, extractedCandidateCount: 2, verifiedCount: 1, reflectionTriggered: false, searchBudgetUsed: 1,
    },
  });
  const app = createApp({
    evalRepository,
    runtimeConfig: { preferenceStore: "memory", evalDashboardEnabled: true, evalDashboardPassword: password },
  });

  // Browser credentials can silently answer repeated challenges. Observe every
  // attempt at the server, including retries hidden from page response events.
  const attempts: { path: string; authorized: boolean; status: number }[] = [];
  const server = createServer((req, res) => {
    const path = req.url ?? "";
    const authorized = !!req.headers.authorization;
    if (path.startsWith("/eval/")) {
      res.on("finish", () => attempts.push({ path, authorized, status: res.statusCode }));
    }
    app(req, res);
  });
  server.listen(0, "127.0.0.1");
  try {
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test server address");
    const origin = `http://127.0.0.1:${address.port}`;
    const context = await browser.newContext({ httpCredentials: { origin, username: "eval", password } });
    try {
      const page = await context.newPage();
      await page.route("https://cdn.jsdelivr.net/**", route => route.fulfill({
        contentType: "application/javascript", body: "window.Chart = class {};",
      }));
      await page.goto(`${origin}/eval/dashboard`);
      await expect(page.getByRole("cell", { name: "atmospheric black metal" })).toBeVisible();
      expect(attempts.slice(0, 2)).toEqual([
        { path: "/eval/dashboard", authorized: false, status: 401 },
        { path: "/eval/dashboard", authorized: true, status: 200 },
      ]);
      expect(attempts.slice(2)).toHaveLength(2);
      expect(attempts.slice(2)).toEqual(expect.arrayContaining([
        { path: "/eval/metrics", authorized: true, status: 200 },
        { path: "/eval/events?limit=50", authorized: true, status: 200 },
      ]));
    } finally {
      await context.close();
    }
  } finally {
    server.close();
  }
});
