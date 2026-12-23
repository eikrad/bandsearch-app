import { createServer } from "node:http";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { createApp } from "../../services/api/src/app.js";
import {
  createInMemoryEvalRepository,
  type EvalRepository,
  type RecommendationEventInput,
} from "../../services/api/src/eval/evalRepository.js";

const password = "test-dashboard-password";

type Attempt = { path: string; authorized: boolean; status: number };

function searchEvent(overrides: Partial<RecommendationEventInput> = {}): RecommendationEventInput {
  return {
    query: "atmospheric black metal", mode: "fresh", pipelineVersion: "test", recommendationCount: 1,
    pipelineDiagnostics: {
      braveHitCount: 3, extractedCandidateCount: 2, verifiedCount: 1, reflectionTriggered: false, searchBudgetUsed: 1,
    },
    ...overrides,
  };
}

type Violation = { directive: string; blocked: string };

/** Collects script-policy violations of the page and of every frame inside it. */
async function watchViolations(page: Page) {
  const violations: Violation[] = [];
  await page.exposeFunction("reportViolation", (violation: Violation) => { violations.push(violation); });
  await page.addInitScript(() => {
    const { reportViolation } = window as unknown as { reportViolation(violation: Violation): void };
    document.addEventListener("securitypolicyviolation", (event) => {
      reportViolation({ directive: event.effectiveDirective, blocked: event.blockedURI });
    });
  });
  return violations;
}

/** Runs the real API and gives `visit` a page whose browser knows the operator login. */
async function withDashboard(
  browser: Browser,
  evalRepository: EvalRepository,
  visit: (dashboard: { page: Page; origin: string; attempts: Attempt[] }) => Promise<void>,
) {
  const app = createApp({
    evalRepository,
    runtimeConfig: { preferenceStore: "memory", evalDashboardEnabled: true, evalDashboardPassword: password },
  });

  // Browser credentials can silently answer repeated challenges. Observe every
  // attempt at the server, including retries hidden from page response events.
  const attempts: Attempt[] = [];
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
      await visit({ page, origin, attempts });
    } finally {
      await context.close();
    }
  } finally {
    server.close();
  }
}

test("the dashboard reuses the initial Basic login for everything the page loads", async ({ browser }) => {
  const evalRepository = createInMemoryEvalRepository();
  await evalRepository.logEvent(searchEvent());
  await withDashboard(browser, evalRepository, async ({ page, origin, attempts }) => {
    await page.goto(`${origin}/eval/dashboard`);
    await expect(page.getByRole("cell", { name: "atmospheric black metal" })).toBeVisible();
    expect(attempts.slice(0, 2)).toEqual([
      { path: "/eval/dashboard", authorized: false, status: 401 },
      { path: "/eval/dashboard", authorized: true, status: 200 },
    ]);
    expect(attempts.slice(2)).toHaveLength(4);
    expect(attempts.slice(2)).toEqual(expect.arrayContaining([
      { path: "/eval/dashboard.js", authorized: true, status: 200 },
      { path: "/eval/chart.js", authorized: true, status: 200 },
      { path: "/eval/metrics", authorized: true, status: 200 },
      { path: "/eval/events?limit=50", authorized: true, status: 200 },
    ]));
  });
});

/** Real scores that would be easy to mistake for counts: 1 is a true 100%, 0 a true 0%. */
const bandScore = { relevance: 1, obscurityFit: 0.5, evidenceQuality: 0 };
const scoreTiles = { Relevance: "100.0%", "Obscurity fit": "50.0%", Evidence: "0.0%", Discovery: "—" };
const noScoreTiles = { Relevance: "—", "Obscurity fit": "—", Evidence: "—", Discovery: "—" };

for (const { stored, bandsPerEvent, tiles } of [
  { stored: "no event", bandsPerEvent: [], tiles: { Events: "0", "Bands scored": "0", ...noScoreTiles } },
  { stored: "one event with one band", bandsPerEvent: [["Low"]], tiles: { Events: "1", "Bands scored": "1", ...scoreTiles } },
  { stored: "one event with two bands", bandsPerEvent: [["Low", "Codeine"]], tiles: { Events: "1", "Bands scored": "2", ...scoreTiles } },
  { stored: "two events with one band each", bandsPerEvent: [["Low"], ["Codeine"]], tiles: { Events: "2", "Bands scored": "2", ...scoreTiles } },
]) {
  test(`with ${stored}, the tiles count in whole numbers and show scores as percentages`, async ({ browser }) => {
    const evalRepository = createInMemoryEvalRepository();
    for (const bands of bandsPerEvent) {
      await evalRepository.logEvent(searchEvent(), bands.map((bandName) => ({ bandName, ...bandScore })));
    }
    await withDashboard(browser, evalRepository, async ({ page, origin }) => {
      await page.goto(`${origin}/eval/dashboard`);
      for (const [label, value] of Object.entries(tiles)) {
        const tile = page.locator(".tile").filter({ has: page.getByText(label, { exact: true }) });
        await expect(tile.locator(".tile-value"), label).toHaveText(value);
      }
    });
  });
}

test("a stored search containing markup is shown as text and runs nothing", async ({ browser }) => {
  // Runs in an innerHTML sink, where a <script> element would not.
  const attack = (label: string) => "<img src=x onerror=\"fetch('/eval/baseline',{method:'POST',"
    + `headers:{'content-type':'application/json'},body:JSON.stringify({label:'${label}'})})">`;
  const evalRepository = createInMemoryEvalRepository();
  const texts = [attack("query"), attack("mode"), attack("target")];
  await evalRepository.logEvent(searchEvent({ query: texts[0], mode: texts[1], obscurityTarget: texts[2] }));
  // The store accepts any text, so a date is no safer than a query.
  const hostileDate = "<b>2026</b>";
  const repository: EvalRepository = {
    ...evalRepository,
    listEvents: async (limit) =>
      (await evalRepository.listEvents(limit)).map((event) => ({ ...event, createdAt: hostileDate })),
  };

  await withDashboard(browser, repository, async ({ page, origin }) => {
    await page.goto(`${origin}/eval/dashboard`);
    await expect(page.locator("#status")).toContainText("1 events");
    const row = page.locator("#events-tbody tr");
    await expect(row).toHaveCount(1);
    const cells = await row.locator("td").evaluateAll((tds) => tds.map((td) => td.textContent));
    expect(cells).toEqual([...texts, "0", "—", "—", "—", "—", hostileDate]);
    // Only the page's own cells and tags; nothing made from the stored texts.
    const elements = await row.locator("*").evaluateAll((all) => all.map((e) => e.tagName));
    expect(new Set(elements)).toEqual(new Set(["TD", "SPAN"]));
    // A broken image added now fails after any stored one would have, and this
    // read is answered after any write a stored one would have sent.
    const baselines = await page.evaluate(async () => {
      await new Promise((resolve) => {
        const control = new Image();
        control.addEventListener("error", resolve);
        control.src = "control";
      });
      return (await fetch("/eval/baselines")).json();
    });
    expect(baselines).toEqual({ baselines: [] });
  });
});

test("an unreadable answer containing markup is quoted as text in the error banner", async ({ browser }) => {
  await withDashboard(browser, createInMemoryEvalRepository(), async ({ page, origin }) => {
    // Short enough for the browser's JSON error to quote the whole element.
    await page.route("**/eval/metrics", (route) => route.fulfill({ contentType: "application/json", body: "<b>x</b>" }));
    await page.goto(`${origin}/eval/dashboard`);
    const banner = page.locator(".error-banner");
    // Chromium sometimes names the failed call before the quote.
    await expect(banner).toHaveText(
      /^Failed to load eval data: (Failed to execute 'json' on 'Response': )?Unexpected token '<', "<b>x<\/b>" is not valid JSON$/,
    );
    await expect(banner.locator("*")).toHaveCount(0);
  });
});

test("recent searches stay readable when the charts cannot be drawn", async ({ browser }) => {
  const evalRepository = createInMemoryEvalRepository();
  await evalRepository.logEvent(searchEvent());
  await withDashboard(browser, evalRepository, async ({ page, origin }) => {
    await page.route("**/eval/chart.js", (route) => route.abort());
    await page.goto(`${origin}/eval/dashboard`);
    await expect(page.locator(".error-banner")).toContainText("Chart is not defined");
    await expect(page.getByRole("cell", { name: "atmospheric black metal" })).toBeVisible();
  });
});

test("the dashboard draws its four charts within its policy and from its own origin", async ({ browser }) => {
  const evalRepository = createInMemoryEvalRepository();
  await evalRepository.logEvent(searchEvent());
  await withDashboard(browser, evalRepository, async ({ page, origin }) => {
    const violations = await watchViolations(page);
    const foreign: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).origin !== origin) foreign.push(request.url());
    });
    await page.goto(`${origin}/eval/dashboard`);
    await expect(page.locator("#status")).toContainText("1 events");
    const drawn = await page.evaluate(() => {
      const { Chart } = window as unknown as { Chart: { getChart(canvas: Element): { config: { type: string } } | undefined } };
      return Object.fromEntries([...document.querySelectorAll("canvas")].map((c) => [c.id, Chart.getChart(c)?.config.type]));
    });
    expect(drawn).toEqual({
      "chart-trends": "line", "chart-obscurity": "doughnut", "chart-funnel": "bar", "chart-target-fit": "bar",
    });
    expect(foreign).toEqual([]);
    expect(violations).toEqual([]);
  });
});

test("markup that reached the page anyway could not run a script", async ({ browser }) => {
  await withDashboard(browser, createInMemoryEvalRepository(), async ({ page, origin }) => {
    const violations = await watchViolations(page);
    const ran: string[] = [];
    await page.exposeFunction("reportRun", (script: string) => { ran.push(script); });
    const cdnScript = "https://cdn.jsdelivr.net/gh/attacker/script.js";
    await page.route(cdnScript, (route) => route.fulfill({
      contentType: "application/javascript", body: "top.reportRun('framed')",
    }));
    // The real response headers, with the markup already inside the document.
    await page.route("**/eval/dashboard", async (route) => {
      const response = await route.fetch();
      const markup = `<script>reportRun('inline')</script><img src="missing" onerror="reportRun('handler')">`
        + `<iframe srcdoc="<script src='${cdnScript}'></script>"></iframe>`;
      await route.fulfill({ response, body: (await response.text()).replace("</body>", `${markup}</body>`) });
    });
    await page.goto(`${origin}/eval/dashboard`);

    // Each attempt must be seen, blocked or run, before "nothing ran" means anything.
    const outcome = (script: string, directive: string, blocked: string) =>
      ran.includes(script) ? "ran"
        : violations.some((v) => v.directive === directive && v.blocked === blocked) ? "blocked" : "not tried";
    await expect.poll(() => ({
      inline: outcome("inline", "script-src-elem", "inline"),
      handler: outcome("handler", "script-src-attr", "inline"),
      framed: outcome("framed", "script-src-elem", cdnScript),
    })).toEqual({ inline: "blocked", handler: "blocked", framed: "blocked" });
    expect(ran).toEqual([]);
  });
});
