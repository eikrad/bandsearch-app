// The dashboard page's script. The server strips the types and serves it as
// /eval/dashboard.js. Stripping cannot compile syntax such as enums; the server
// then fails to start, which the route tests catch. Imports must be type-only,
// because the browser cannot load them; the browser spec catches that.
import type { Chart as ChartClass } from "chart.js";
import type { AggregatedMetrics, MetricsDelta } from "../evalAggregator.js";
import type { BandEvalScore, ScoredRecommendationEvent } from "../evalRepository.js";

/** Set by /eval/chart.js, which the page loads first. */
declare const Chart: typeof ChartClass;

type Tile = { label: string; value: string | Node; delta: number | null };

// Stored searches are anyone's text. Every value enters the page as a text
// node through this helper, never as HTML (#434).
function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

function byId<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing #${id}`);
  return node as T;
}

function canvas(id: string) { return byId<HTMLCanvasElement>(id); }

function noValue() { return el("span", "null-val", "—"); }

function fmt(val: number | null) {
  return val === null ? noValue() : val.toFixed(2);
}

/** For scores and rates from 0 to 1. A count looks the same as a number, so only the caller can tell (#440). */
function fmtPercent(val: number | null) {
  return val === null ? noValue() : `${(val * 100).toFixed(1)}%`;
}

function fmtDelta(val: number) {
  const sign = val > 0 ? "+" : "";
  const cls = val > 0.005 ? "delta-up" : val < -0.005 ? "delta-down" : "delta-neutral";
  return el("span", cls, sign + val.toFixed(3));
}

function makeTile({ label, value, delta }: Tile) {
  const tile = el("div", "tile", el("div", "tile-label", label), el("div", "tile-value", value));
  if (delta !== null) tile.append(el("div", "tile-delta", fmtDelta(delta)));
  return tile;
}

function renderTiles(current: AggregatedMetrics, d: MetricsDelta | null) {
  const tiles: Tile[] = [
    { label: "Events", value: String(current.eventCount), delta: null },
    { label: "Bands scored", value: String(current.bandCount), delta: null },
    { label: "Relevance", value: fmtPercent(current.meanRelevance), delta: d?.meanRelevance ?? null },
    { label: "Obscurity fit", value: fmtPercent(current.meanObscurityFit), delta: d?.meanObscurityFit ?? null },
    { label: "In target range", value: fmtPercent(current.obscurityInRangeRate), delta: d?.obscurityInRangeRate ?? null },
    { label: "Evidence", value: fmtPercent(current.meanEvidenceQuality), delta: d?.meanEvidenceQuality ?? null },
    { label: "Discovery", value: fmtPercent(current.meanDiscoveryValue), delta: d?.meanDiscoveryValue ?? null },
    { label: "Citation rate", value: fmtPercent(current.meanCitationSupportRate), delta: d?.meanCitationSupportRate ?? null },
    { label: "Generic-why %", value: fmtPercent(current.genericWhyRate), delta: d?.genericWhyRate ?? null },
  ];
  byId("tiles").replaceChildren(...tiles.map(makeTile));
}

function mean(values: (number | null | undefined)[]) {
  const scored = values.filter((v) => v !== null && v !== undefined);
  return scored.length ? scored.reduce((a, b) => a + b, 0) / scored.length : null;
}

function meanScores(scores: BandEvalScore[]) {
  return {
    relevance: mean(scores.map((s) => s.relevance)),
    obscurityFit: mean(scores.map((s) => s.obscurityFit)),
    evidenceQuality: mean(scores.map((s) => s.evidenceQuality)),
    discoveryValue: mean(scores.map((s) => s.discoveryValue)),
  };
}

function renderTrendChart(events: ScoredRecommendationEvent[]) {
  const byDay = new Map<string, BandEvalScore[]>();
  for (const ev of events) {
    const day = ev.createdAt.slice(0, 10);
    byDay.set(day, [...(byDay.get(day) ?? []), ...ev.bandScores]);
  }
  const days = [...byDay.keys()].sort();
  const daily = days.map((day) => meanScores(byDay.get(day) ?? []));
  const datasets = [
    { label: "Relevance", data: daily.map((d) => d.relevance), borderColor: "#60a5fa", tension: 0.3, fill: false },
    { label: "Obscurity fit", data: daily.map((d) => d.obscurityFit), borderColor: "#a78bfa", tension: 0.3, fill: false },
    { label: "Evidence", data: daily.map((d) => d.evidenceQuality), borderColor: "#34d399", tension: 0.3, fill: false },
    { label: "Discovery", data: daily.map((d) => d.discoveryValue), borderColor: "#fb923c", tension: 0.3, fill: false },
  ];
  new Chart(canvas("chart-trends"), {
    type: "line",
    data: { labels: days, datasets },
    options: {
      responsive: true,
      plugins: { legend: { labels: { color: "#94a3b8", font: { size: 11 } } }, title: { display: true, text: "Judge scores over time", color: "#94a3b8" } },
      scales: {
        x: { ticks: { color: "#64748b" }, grid: { color: "#1e2333" } },
        y: { min: 0, max: 1, ticks: { color: "#64748b" }, grid: { color: "#1e2333" } },
      },
    },
  });
}

function renderObscurityChart(dist: AggregatedMetrics["obscurityDistribution"]) {
  new Chart(canvas("chart-obscurity"), {
    type: "doughnut",
    data: {
      labels: ["Mainstream", "Cult", "Underground", "Obscure", "Unknown"],
      datasets: [{
        data: [dist.mainstream, dist.cult, dist.underground, dist.obscure, dist.unknown],
        backgroundColor: ["#b91c1c", "#1d4ed8", "#15803d", "#7c3aed", "#475569"],
      }],
    },
    options: {
      responsive: true,
      plugins: { legend: { labels: { color: "#94a3b8", font: { size: 11 } } }, title: { display: true, text: "Obscurity tiers", color: "#94a3b8" } },
    },
  });
}

// Where each band's listeners fall against the requested target's range, by the
// search filter's rule (#325). Colours validated for CVD separation on #1e2333.
function renderTargetFitChart(fit: AggregatedMetrics["obscurityTargetFit"]) {
  const targets = [["cult", "Cult Following"], ["underground", "Underground"], ["obscure", "Truly Obscure"]] as const;
  const series = [
    ["tooObscure", "Too obscure", "#3987e5"],
    ["inRange", "In range", "#199e70"],
    ["tooMainstream", "Too mainstream", "#d95926"],
  ] as const;
  new Chart(canvas("chart-target-fit"), {
    type: "bar",
    data: {
      labels: targets.map(([, label]) => label),
      datasets: series.map(([key, label, color]) => ({
        label,
        data: targets.map(([t]) => fit[t][key]),
        backgroundColor: color,
        borderColor: "#1e2333",
        borderWidth: 2,
        borderRadius: 4,
        borderSkipped: false,
      })),
    },
    options: {
      indexAxis: "y",
      responsive: true,
      scales: {
        x: { stacked: true, ticks: { color: "#94a3b8" }, grid: { color: "#2d3748" } },
        y: { stacked: true, ticks: { color: "#94a3b8" }, grid: { display: false } },
      },
      plugins: {
        legend: { labels: { color: "#94a3b8", font: { size: 11 } } },
        title: { display: true, text: "Bands per requested target, by listener range", color: "#94a3b8" },
      },
    },
  });
}

function renderFunnelChart(events: ScoredRecommendationEvent[]) {
  function med(arr: number[]) {
    if (!arr.length) return 0;
    const s = [...arr].sort((a, b) => a - b);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  }
  const hits = events.map(e => e.pipelineDiagnostics.braveHitCount);
  const extracted = events.map(e => e.pipelineDiagnostics.extractedCandidateCount);
  const verified = events.map(e => e.pipelineDiagnostics.verifiedCount);
  const recommended = events.map(e => e.recommendationCount);
  new Chart(canvas("chart-funnel"), {
    type: "bar",
    data: {
      labels: ["Brave hits", "Extracted", "Verified", "Recommended"],
      datasets: [{ label: "Median per event", data: [med(hits), med(extracted), med(verified), med(recommended)], backgroundColor: ["#1e40af", "#1e3a8a", "#1e2d6b", "#172554"] }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      plugins: { legend: { display: false }, title: { display: true, text: "Pipeline funnel (median)", color: "#94a3b8" } },
      scales: {
        x: { ticks: { color: "#64748b" }, grid: { color: "#1e2333" } },
        y: { ticks: { color: "#94a3b8" } },
      },
    },
  });
}

function targetTag(t: string | null | undefined) {
  if (!t) return noValue();
  const cls = t === "cult" ? "tag-cult" : t === "underground" ? "tag-underground" : "tag-obscure";
  return el("span", `tag ${cls}`, t);
}

function modeTag(m: string) {
  return el("span", `tag ${m === "fresh" ? "tag-fresh" : "tag-pref"}`, m);
}

function eventRow(ev: ScoredRecommendationEvent) {
  const sc = meanScores(ev.bandScores);
  const cells = [
    ev.query, modeTag(ev.mode), targetTag(ev.obscurityTarget), String(ev.bandScores.length),
    fmt(sc.relevance), fmt(sc.obscurityFit), fmt(sc.evidenceQuality), fmt(sc.discoveryValue),
  ].map(content => el("td", "", content));
  const date = ev.createdAt.slice(0, 16).replace("T", " ");
  return el("tr", "", ...cells, el("td", "event-date", date));
}

function renderEventLog(events: ScoredRecommendationEvent[]) {
  const tbody = byId("events-tbody");
  if (!events.length) {
    const empty = el("td", "null-val no-events", "No events yet");
    empty.colSpan = 9;
    tbody.replaceChildren(el("tr", "", empty));
    return;
  }
  tbody.replaceChildren(...events.map(eventRow));
}

async function main() {
  const statusEl = byId("status");
  const errContainer = byId("error-container");
  try {
    const [metricsRes, eventsRes] = await Promise.all([
      fetch("/eval/metrics"),
      fetch("/eval/events?limit=50"),
    ]);
    if (!metricsRes.ok || !eventsRes.ok) throw new Error("API error");
    const { current, delta }: { current: AggregatedMetrics; delta: MetricsDelta | null } = await metricsRes.json();
    const { events }: { events: ScoredRecommendationEvent[] } = await eventsRes.json();

    // The table first: a chart that cannot be drawn must not hide it.
    renderTiles(current, delta);
    renderEventLog(events);
    renderTrendChart(events);
    renderObscurityChart(current.obscurityDistribution);
    renderTargetFitChart(current.obscurityTargetFit);
    renderFunnelChart(events);

    statusEl.textContent = `${current.eventCount} events · ${current.bandCount} band scores · updated ${new Date().toLocaleTimeString()}`;
  } catch (err) {
    errContainer.replaceChildren(el("div", "error-banner", `Failed to load eval data: ${err instanceof Error ? err.message : String(err)}`));
    statusEl.textContent = "";
  }
}

void main();
