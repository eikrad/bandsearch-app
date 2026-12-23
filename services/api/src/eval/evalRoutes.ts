import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import type { Express, RequestHandler } from "express";
import { sendError } from "../http/errors.js";
import type { EvalRepository, ScoredRecommendationEvent } from "./evalRepository.js";
import { aggregateMetrics, computeDelta } from "./evalAggregator.js";
import type { AggregatedMetrics, StoredMetrics } from "./evalAggregator.js";

export type EvalRouteContext = {
  evalRepository: EvalRepository;
  evalAuthLimiter: RequestHandler;
  evalDashboardEnabled: boolean;
  evalDashboardPassword?: string;
};

// The page shows texts that any user can store. It builds them as text nodes;
// this policy is the second layer. No inline script, no foreign host, and
// Trusted Types makes the browser refuse HTML strings such as innerHTML (#434).
const DASHBOARD_POLICY = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'unsafe-inline'",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "require-trusted-types-for 'script'",
  "trusted-types 'none'",
].join("; ");

function passwordDigest(password: string | Buffer) {
  return createHash("sha256").update(password).digest();
}

function matchesPassword(header: string | undefined, expected: Buffer): boolean {
  const match = /^Basic +([A-Za-z0-9+/]+={0,2})$/i.exec(header ?? "");
  if (!match) return false;
  const pair = Buffer.from(match[1], "base64");
  // Buffer's decoder tolerates malformed input. Require canonical Basic credentials.
  if (pair.toString("base64") !== match[1]) return false;
  const separator = pair.indexOf(":");
  return separator >= 0 && timingSafeEqual(passwordDigest(pair.subarray(separator + 1)), expected);
}

/** How many events to send: 50 unless asked, at most 200. Null unless the request is a whole number of at least 1. */
function eventLimit(raw: unknown): number | null {
  if (raw === undefined) return 50;
  // Digits only: SQLite reads a negative LIMIT as "no limit" and fails on fractions (#435).
  if (typeof raw !== "string" || !/^\d+$/.test(raw)) return null;
  const limit = Number(raw);
  return limit >= 1 ? Math.min(limit, 200) : null;
}

export function registerEvalRoutes(app: Express, ctx: EvalRouteContext) {
  if (!ctx.evalDashboardEnabled) {
    app.use("/eval", (_req, res) => sendError(res, 404, "not_found", "route not found"));
    return;
  }

  const { evalRepository } = ctx;
  const dashboardHtml = readFileSync(join(__dirname, "dashboard", "index.html"), "utf8");
  const dashboardScript = stripTypeScriptTypes(readFileSync(join(__dirname, "dashboard", "client.ts"), "utf8"));
  // Chart.js builds this file for script tags but does not export it by name.
  const chartScript = readFileSync(join(dirname(require.resolve("chart.js")), "chart.umd.min.js"), "utf8");
  const password = ctx.evalDashboardPassword?.trim();
  const expected = password ? passwordDigest(password) : null;

  const noStore: RequestHandler = (_req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    next();
  };

  const authenticate: RequestHandler = (req, res, next) => {
    if (expected && matchesPassword(req.headers.authorization, expected)) return next();
    res.setHeader("WWW-Authenticate", 'Basic realm="eval"');
    return sendError(res, 401, "unauthorized", "authentication required");
  };

  // With no configured secret there is nothing to guess. Always answer 401.
  const guard = expected ? [noStore, ctx.evalAuthLimiter, authenticate] : [noStore, authenticate];

  // Only live routes challenge. Removed routes such as /eval/feedback stay 404.
  function route(method: "get" | "post", path: string, handler: RequestHandler) {
    app[method](`/eval/${path}`, ...guard, handler);
  }

  route("get", "events", async (req, res) => {
    const limit = eventLimit(req.query.limit);
    if (limit === null) return sendError(res, 400, "validation_error", "limit must be a whole number of at least 1");
    const events = await evalRepository.listEvents(limit);
    const allScores = await evalRepository.listBandEvalScoresByEventIds(events.map((e) => e.id));
    const scoresByEventId = new Map<string, typeof allScores>();
    for (const score of allScores) {
      const arr = scoresByEventId.get(score.eventId) ?? [];
      arr.push(score);
      scoresByEventId.set(score.eventId, arr);
    }
    const eventsWithScores: ScoredRecommendationEvent[] =
      events.map((event) => ({ ...event, bandScores: scoresByEventId.get(event.id) ?? [] }));
    return res.status(200).json({ events: eventsWithScores });
  });

  route("get", "metrics", async (_req, res) => {
    const [events, latestBaseline] = await Promise.all([
      evalRepository.listEvents(200),
      evalRepository.getLatestBaseline(),
    ]);
    const allScores = await evalRepository.listBandEvalScoresByEventIds(events.map((e) => e.id));

    const current: AggregatedMetrics = aggregateMetrics(events, allScores);

    if (!latestBaseline) {
      return res.status(200).json({ current, baseline: null, delta: null });
    }

    const baselineMetrics: StoredMetrics = JSON.parse(latestBaseline.metricsJson);
    const delta = computeDelta(current, baselineMetrics);

    return res.status(200).json({
      current,
      baseline: { id: latestBaseline.id, label: latestBaseline.label, createdAt: latestBaseline.createdAt, metrics: baselineMetrics },
      delta,
    });
  });

  route("post", "baseline", async (req, res) => {
    const { label } = req.body ?? {};
    if (!label || typeof label !== "string" || label.trim().length === 0) {
      return sendError(res, 400, "validation_error", "label is required");
    }
    const events = await evalRepository.listEvents(200);
    const allScores = await evalRepository.listBandEvalScoresByEventIds(events.map((e) => e.id));
    const metrics = aggregateMetrics(events, allScores);
    const baseline = await evalRepository.createBaseline(label.trim(), metrics);
    return res.status(201).json({ id: baseline.id, label: baseline.label, createdAt: baseline.createdAt });
  });

  route("get", "baselines", async (_req, res) => {
    const baselines = await evalRepository.listBaselines();
    return res.status(200).json({
      baselines: baselines.map((b) => ({ id: b.id, label: b.label, createdAt: b.createdAt })),
    });
  });

  route("get", "dashboard", (_req, res) => {
    res.setHeader("Content-Security-Policy", DASHBOARD_POLICY);
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    return res.status(200).send(dashboardHtml);
  });

  for (const [path, script] of [["dashboard.js", dashboardScript], ["chart.js", chartScript]]) {
    route("get", path, (_req, res) => {
      res.setHeader("Content-Type", "text/javascript; charset=utf-8");
      return res.status(200).send(script);
    });
  }
}
