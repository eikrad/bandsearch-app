# Design: Eval Architecture — Quality Measurement & Observability

**Date:** 2026-05-29  
**Status:** Draft — approved for implementation (see Roadmap Phase 8)

> **Implementation note (2026-11-24):** Recommendations now carry
> `evidenceUrls` and nullable search-time `listenerCount` across the API/eval
> seam; `sourceSignals` are provenance labels. Production and golden eval use
> those fields without a second listener lookup (metrics version 7).

---

## Goal

Build a three-layer evaluation system that answers one central question: **are our band recommendations actually good?** "Good" means three things simultaneously:

1. **Relevant** — the bands match the sonic direction the user described
2. **Obscure enough** — the bands hit the niche level the user targeted, not the mainstream fallback
3. **Pipeline-earned** — the quality came from the research pipeline working well, not from lucky guessing

The system must be observable in a developer dashboard, comparable across code changes via a baseline mechanism, and progressively enriched by human feedback without burdening the user.

---

## Scope

**In scope:**
- Automatic obscurity scoring (Layer 1)
- Pipeline funnel metrics and retriever/generator diagnostics (Layer 1)
- Deterministic evidence checks — citation support, generic-why flag (Layer 1.5)
- LLM-as-judge scoring, async (Layer 2)
- Judge calibration / meta-evaluation (Step 5b)
- Minimal user feedback signal (Layer 3)
- Developer dashboard with baseline comparison, funnel panel, human–LLM alignment
- Golden dataset for regression testing (antiBandRate, nuggetCoverage against MB tags)
- Obscurity target setting in the UI
- Pipeline versioning on recommendation events

**Out of scope (deferred — see Deferred section):**
- Automatic prompt tuning based on eval scores
- Public-facing quality indicators
- Per-band thumbs-up/down UI (too much friction for first version)
- Fine-tuned domain judge (ARES-style)
- Full AutoNuggetizer pipeline
- Pairwise/listwise batch judging

---

## Three Eval Layers

```
Layer 1: Automatic (always, no user needed)
  - Obscurity score via Last.fm listeners
  - Save-rate per session
  - Search source quality (URL heuristics)
  - Pipeline funnel metrics (per LangGraph stage)
  - Pipeline efficiency (verified count, reflection triggered, budget used)

Layer 1.5: Deterministic evidence checks (always, no LLM)
  - Citation support rate (why URLs vs sourceSignals)
  - Generic-why heuristic flag

Layer 2: LLM-as-Judge (async, fire-and-forget after each response)
  - Relevance score per band
  - Obscurity fit (target tier vs. actual tier)
  - Evidence quality (is the why-text genuinely grounded?)
  - Discovery value (would a real music nerd want this?)

Layer 3: Human Feedback (optional, one tap per batch)
  - Implicit: band saved = strong positive signal
  - Explicit: single batch-level reaction after recommendations appear
```

Layers are independent — the system works with only Layer 1. Layers 2 and 3 enrich the data progressively.

---

## Obscurity Tiers

Measured via Last.fm `artist.getInfo` → `stats.listeners` (unique listeners).

| Tier | Last.fm Listeners | Planner instruction |
|------|-------------------|---------------------|
| `mainstream` | > 500 000 | — (no instruction) |
| `cult` | 20 000 – 500 000 | "well-known within dedicated communities" |
| `underground` | 2 000 – 20 000 | "obscure, rarely on algorithmic playlists" |
| `obscure` | 0 – 2 000 | "truly underground, minimal online presence" |

**Edge cases:**
- Artist not found on Last.fm → stored as `unknown_obscurity`, treated as potentially positive signal (genuinely underground)
- Last.fm request failure → obscurity fields left null, rest of pipeline unaffected
- Score is computed async after ranking, never on the critical response path

**Why Last.fm, not Spotify:** Spotify removed the `popularity` and `followers` fields from its public API in February 2026. Last.fm's `artist.getInfo` endpoint remains free, rate-limited at 5 req/s, and has historically meaningful listener data for niche/underground artists — the demographic that Last.fm's user base over-indexes on.

---

## Obscurity Target Setting

Three buttons in the UI, default `underground`. No slider for the first version.

```
[ Cult Following ]  [ Underground ]  [ Truly Obscure ]
```

The selected tier is passed as `obscurityTarget` in `POST /recommendations` and stored with the `recommendation_event`. It feeds a constraint into the web search planner prompt. This makes the setting retroactively auditable: we can compare whether `obscure` queries actually produce more obscure results than `cult` queries.

---

## Retriever vs Generator Diagnostics

Inspired by RAGChecker's split between retriever and generator diagnostics, adapted to the LangGraph research pipeline (`plan` → `brave_initial` → `extract` → `verify` → `reflect_if_needed` → `rank`).

When recommendation quality drops, the dashboard must show **where** in the pipeline the failure occurred — not just that the final output was poor.

| Stage | LangGraph node | Metric | Diagnostic question |
|-------|----------------|--------|---------------------|
| Retriever | `brave_initial` | `brave_hit_count` | Did search return anything? |
| Retriever | `brave_initial` | `search_source_quality` | Did results come from discovery sources? |
| Retriever | `extract` | `extracted_candidate_count` | Did Gemini find band names in snippets? |
| Retriever | `verify` | `verified_count`, `verified_rate` | Did MusicBrainz confirm them? |
| Retriever | `extract` + `verify` | `discovery_source_band_rate` | Of verified bands, how many trace to discovery URLs? |
| Generator | `reflect_if_needed` | `reflection_triggered` | Did the pipeline need a second search round? |
| Generator | `rank` | LLM judge scores | Did ranking produce relevant, grounded recommendations? |

**Retriever failure** → fix search queries, Brave budget, or extraction prompt.  
**Generator failure** → fix ranker prompt, reflection logic, or evidence grounding.

These metrics are stored in `pipeline_diagnostics_json` on each `recommendation_event` (see schema below). The developer dashboard includes a **pipeline funnel panel** showing median counts/rates at each stage, filterable by `pipeline_version` and date range.

---

## Database Schema

Four new tables, all backed by the active store (SQLite default).

```sql
-- Every recommendation request is logged here
CREATE TABLE recommendation_events (
  id                     TEXT PRIMARY KEY,
  session_id             TEXT,
  user_id                TEXT DEFAULT 'anonymous',
  query                  TEXT NOT NULL,
  obscurity_target       TEXT,            -- 'cult' | 'underground' | 'obscure' | null
  recommendations_json   TEXT NOT NULL,  -- full ranked array as JSON
  verified_count         INTEGER,
  reflection_triggered   INTEGER DEFAULT 0,
  search_budget_used     INTEGER,
  pipeline_version       TEXT,           -- git SHA or app semver
  planner_prompt_hash    TEXT,           -- short hash of embedded planner prompt
  ranker_prompt_hash     TEXT,           -- short hash of embedded ranker prompt
  gemini_model           TEXT,
  brave_budget_config    TEXT,           -- JSON snapshot of search budget settings
  pipeline_diagnostics_json TEXT,        -- funnel metrics (see Retriever vs Generator Diagnostics)
  created_at             TEXT NOT NULL
);

-- LLM judge scores, one row per band per event
CREATE TABLE llm_eval_scores (
  id                     TEXT PRIMARY KEY,
  event_id               TEXT NOT NULL REFERENCES recommendation_events(id),
  band_name              TEXT NOT NULL,
  musicbrainz_artist_id  TEXT,
  lastfm_listeners       INTEGER,
  obscurity_tier         TEXT,
  relevance              REAL,   -- 0.0–1.0
  obscurity_fit          REAL,   -- 0.0–1.0
  evidence_quality       REAL,   -- 0.0–1.0 (LLM)
  discovery_value        REAL,   -- 0.0–1.0
  search_source_quality  REAL,   -- 0.0–1.0 (URL heuristic, event-level, duplicated per band for joins)
  citation_support_rate  REAL,   -- 0.0–1.0 (deterministic: why URLs in evidenceUrls)
  generic_why_flag       INTEGER DEFAULT 0,  -- 1 if template-phrase heuristic matched
  reasoning              TEXT,
  judge_model            TEXT NOT NULL,
  judge_prompt_hash      TEXT,
  created_at             TEXT NOT NULL
);

-- User feedback, one row per event (batch-level)
CREATE TABLE recommendation_feedback (
  id            TEXT PRIMARY KEY,
  event_id      TEXT NOT NULL REFERENCES recommendation_events(id),
  feedback_type TEXT NOT NULL,  -- 'good' | 'too_mainstream' | 'wrong_genre'
  band_mbid     TEXT,           -- populated when feedback is a save action
  created_at    TEXT NOT NULL
);

-- Named baseline snapshots, created manually before experiments
CREATE TABLE eval_baselines (
  id           TEXT PRIMARY KEY,
  label        TEXT NOT NULL,   -- e.g. "before ranker prompt rewrite"
  created_at   TEXT NOT NULL,
  metrics_json TEXT NOT NULL    -- aggregated averages snapshot as JSON
);
```

---

## LLM-as-Judge

**Model (changed 2026-10-05, #237):** Scaleway Generative APIs, model `SCW_JUDGE_MODEL` (default `gemma-4-26b-a4b-it` since 2026-11-23, when Scaleway stopped serving `glm-5.2`, the judge calibration chose on 2026-10-05; see [ADR 0004](../adr/0004-llm-models-per-role-on-scaleway.md)), temperature 0, JSON mode, built from the judge role in `config/models.ts`. Active when `SCW_SECRET_KEY` is set; otherwise Layer 2 is silently skipped — it is never on the critical path. The judge must not be the research model (startup error) and should be from another family (startup warning) — MT-Bench self-enhancement. Before 2026-10-05 the judge called Mistral's own API with the moving alias `mistral-large-latest`.

**Timing:** Fire-and-forget worker launched after the HTTP response is sent. Timeout 60 s (a judge may be a reasoning model), one retry inside the client, failures logged and never thrown. Eval data loss is acceptable; a missing judge score is not a system error.

**Judging mode:** *As built*, listwise in one batch — all bands of a response in one call (`judgeBands` in `judgeWorker.ts`), which calibration uses too. The pointwise design below was never built; GroUSE (Muller et al. 2024) found weaker judges much better with separate calls, so the model comparison (#237 step 3) measures batch vs. per-band calls before this is settled.

**Bias mitigations:**

| Bias | Mitigation |
|------|------------|
| Position bias | Designed: one band per call. **Not built** — bands share one batch; the model comparison shuffles band order to measure it |
| Verbosity bias | Judge prompt instructs: score quality, not length of `why` text |
| Self-enhancement | Judge never the research model, preferably another family (enforced at startup) |
| Inconsistency | Optional: 2 judge runs on 10% sample; report score variance in dashboard |

**Deterministic evidence checks (Layer 1.5, before LLM):**

Run on every band before/alongside the LLM judge call:

- `citation_support_rate` = URLs cited in `why` that appear in `evidenceUrls` / total URLs in `why`
- `generic_why_flag` = heuristic match for template phrases ("similar sound", "you might enjoy", "fans of X will love")

These feed the LLM judge as context and are stored alongside LLM scores. Large disagreement (e.g. high LLM `evidence_quality` but `citation_support_rate` = 0) flags cases for manual review.

**Criteria scored per band (not per batch):**

| Field | Description |
|-------|-------------|
| `relevance` | Does the band match the sonic direction of the query? |
| `obscurity_fit` | Does the band hit the obscurity target tier? |
| `evidence_quality` | Is the `why` text grounded in cited evidence, or generic? |
| `discovery_value` | Would a dedicated music nerd genuinely want to discover this? |

**Judge prompt structure:**

```
System: You are an independent music curator. Evaluate band recommendations
        strictly. Do not soften assessments to be encouraging. Score quality,
        not length of the why text.

User:   Query: "{query}"
        Obscurity target: "{obscurityTarget}"

        Band: {bandName}
        Why text: "{why}"
        Source signals: {sourceSignals}
        Genres (MusicBrainz): {genres}
        Last.fm listeners: {listeners} ({obscurityTier})
        Citation support rate (deterministic): {citationSupportRate}
        Generic-why flag: {genericWhyFlag}

        Return JSON only:
        {
          "relevance": 0.0–1.0,
          "obscurity_fit": 0.0–1.0,
          "evidence_quality": 0.0–1.0,
          "discovery_value": 0.0–1.0,
          "reasoning": "one sentence per score below 0.7"
        }
```

### Judge calibration (meta-evaluation)

Layer 2 scores are not trusted for production decisions until the judge is calibrated against human labels (MT-Bench agreement-rate methodology; GroUSE calibration ≠ correlation insight).

**Calibration dataset:**
- ~20–30 hand-labeled band recommendations (query + band + human scores on relevance, obscurity fit, evidence quality)
- ~15–20 Bandsearch-specific unit tests adapted from GroUSE patterns (not the QA dataset):
  - Fabricated evidence URL in `why` not in `evidenceUrls`
  - Generic why-text with no sourceSignals
  - Mainstream band when `obscurityTarget` is `obscure`
  - Correct niche match with grounded evidence

**Calibration metrics:**
- Judge–human agreement rate on the labeled set (target: ≥80%, MT-Bench inter-human baseline)
- GroUSE-style unit test pass rate (target: ≥90%)

**Logging:** `judge_model` and `judge_prompt_hash` on every `llm_eval_scores` row. Re-run calibration when either changes.

**As built (2026-10-05, #237):** `npm run calibrate -w services/eval` scores the 25 labelled examples and the 16 directional cases through `judgeBands`, the same call the live judge makes, so the result describes the production judge. `--judge <model>` (repeatable) compares candidates. Every run appends to `services/eval/history/judge-runs.jsonl` with the judge model, a hash of the judge prompt, hashes of both datasets, agreement per dimension and the failed directional checks. First run, `mistral-medium-3.5-128b`: 97.3% agreement, 89.5% of the directional checks. The model comparison (#237 step 3) added `--votes N` (median per dimension), a shuffled band order per vote and `--mode per-band`, calibrated four judges from families none of the research candidates uses, and chose `glm-5.2` (98.7%, all directional checks); see ADR 0004. Golden runs take `--judge model[:reasoning]` and record the judge's four dimensions per query; the Setups section compares their mean (judge quality) between setups. Until 2026-10-05 the script called Anthropic with a hard-coded model and never ran (#204).

---

## Search Source Quality and Evidence Checks (Automatic, No LLM)

### Search source quality

After `brave_initial`, a URL heuristic scores how many results came from known discovery sources:

```typescript
const DISCOVERY_SOURCES = [
  'bandcamp.com', 'rateyourmusic.com', 'reddit.com/r/',
  'metal-archives.com', 'sputnikmusic.com', 'last.fm',
];
// search_source_quality = discoverySourceHits / totalResults
```

Stored in `pipeline_diagnostics_json` on the event and duplicated on `llm_eval_scores` for convenient joins. Enables a key diagnostic: when recommendations are poor, did the searches find the wrong sources, or did everything work but the ranking was wrong?

### Deterministic evidence checks (Layer 1.5)

Per band, before the LLM judge:

```typescript
// citation_support_rate = supportedUrls / totalUrlsInWhy
// generic_why_flag = matchesGenericTemplate(whyText)
```

Stored on `llm_eval_scores` (`citation_support_rate`, `generic_why_flag`). Dashboard shows deterministic vs LLM `evidence_quality` side by side.

**Future LangGraph integration (deferred):** Once data shows that low `search_source_quality` correlates with poor recommendations, a `search_quality_check` node can be added to the LangGraph loop between `brave_initial` and `extract`. The planner would then receive feedback about poor source distribution and generate refined queries before extraction. This is explicitly not built now — we collect data first.

---

## User Feedback UI

**Implicit (zero friction, always active):**
- Band saved → `recommendation_feedback` row with `feedback_type = 'good'` and `band_mbid` populated

**Explicit (one tap, optional):**
A feedback bar appears once after recommendations render, disappears after 12 seconds or when the user types their next message. One choice per batch, not per band.

```
How were these suggestions?
[ Spot on ]  [ Too mainstream ]  [ Wrong direction ]
```

No persistent footer, no required action, no modal.

---

## Golden Dataset

File: `services/eval/golden-set.json`

```json
[
  {
    "id": "blackgaze-underground",
    "query": "atmospheric black metal with shoegaze elements, dreamy and ethereal",
    "obscurityTarget": "underground",
    "nuggets": ["blackgaze", "shoegaze", "post-black metal"],
    "minNuggetCoverage": 0.5,
    "antiBands": ["Coldplay", "Radiohead", "Sigur Rós", "Deafheaven"],
    "notes": "Deafheaven is mainstream enough to be an anti-band at underground target"
  }
]
```

**`antiBands`** — explicitly too well-known (or plainly off-genre) bands that reveal when the pipeline takes an easy path instead of searching. Hard negatives: a hit here is an unambiguous failure for the obscurity/genre target. Defensible because "this stadium act must not appear" is a claim we can stand behind; "these specific bands must appear" is not.

**`nuggets`** — atomic sonic properties (genre, era, trait) inspired by nugget evaluation (NuggetRecall / TREC methodology). Hand-written from the query's sonic intent, using vocabulary that can match real MusicBrainz tags/genres. This is the primary positive quality gate: it tests whether the pipeline covered the *right sonic space*, not whether it named specific bands. Manual curation for v1; full AutoNuggetizer pipeline deferred.

**No `expectedBands`.** Earlier drafts carried a reference band list for calibration. That field was never a pass/fail gate, never fed `judge-calibration.json` (a separate dataset with no query overlap), and is indefensible over an open-ended search of all recorded music — many equally valid answers exist for any query. Dropped rather than kept as dead weight.

**How `nuggetCoverage@8` is scored:** for each top-8 recommendation with a `musicbrainzArtistId`, the runner looks up that artist's MB tags+genres (memoized; spacing is enforced by `createMusicBrainzClient`'s process-wide ~1.1s gate). Golden entries run **sequentially**, and the runner waits ~1.2s after `/recommendations` returns before tag lookups so the API and eval don't stack on the same MusicBrainz IP. A nugget counts as covered when some tag *contains* it on whole-word boundaries after normalizing case/hyphens/punctuation — deliberately one-directional, so a "post-black metal" tag covers the nugget "black metal", but not the reverse. If no top-8 band yields any tags, the coverage gate is skipped (availability failure, not a quality failure) and the run history records the coverage as unknown (`null`), outside the coverage mean — counting it as 0 would let MusicBrainz tag availability pose as recommendation quality.

**Metrics for `run-golden.ts`:**

| Metric | Description | CI gate |
|--------|-------------|---------|
| `antiBandRate@8` | Fraction of top-8 that hit `antiBands` | **Fail if > 0.5**; `--strict` fails if > 0 |
| `nuggetCoverage@8` | Fraction of `nuggets` covered by recommended bands' MB genres/tags | **Fail if below `minNuggetCoverage`** (default 0.5) |
| ~~`precision@8`~~ | ~~Exact-name recall against a band list, misnamed as precision~~ | **Removed 2026-09-16 — see below** |

**Removed 2026-09-16 (`precision@8`).** The metric never worked as specified. An `expectedBands` field was never added to `GoldenEntry`, so `computePrecisionAtK` was called with `nuggets` — which at the time also held band names. It divided hits by the size of that set rather than by `k`, computing recall@k under a precision name and returning the exact same number as `nuggetCoverage@8`. Two names, one metric. Dividing by `k` would not have salvaged it, and exact-match band recall is the wrong shape for open-ended retrieval anyway. Removed.

**Corrected 2026-09-16 (`nuggetCoverage@8`).** After removing `precision@8`, the surviving metric was still wrong: `golden-set.json` still stored band names in `nuggets`, and the runner still matched them against `result.artist`. That is exact-name recall — precisely the metric the design argued against. Rewired: `nuggets` are sonic properties; coverage is scored against MusicBrainz tags/genres fetched by the runner from each recommendation's `musicbrainzArtistId`.

**Usage:** CI-runnable script (`services/eval/run-golden.ts`) that calls the recommendation API with each golden query, resolves MB tags for the top-8, and computes both metrics. Run manually before/after significant prompt changes.

**Run history and dashboard (Step 9b, added 2026-10-05, #209).** Every run appends one record to `services/eval/history/golden-runs.jsonl` (committed): run id, label, git commit/branch/dirty, two golden-set hashes (`questionsHash` over ids and queries groups comparable runs; `contentHash` also covers nuggets, anti-bands and thresholds, so a regrading is visible), the model and pipeline version as reported by the API in `meta.model` / `meta.pipelineVersion` (never assumed by the runner), and per query the status, both metrics, `/recommendations` latency, top 8 and warnings. A query the API did not answer is recorded as `error` with no metrics: it counts in an error rate, stays out of the quality means, and is never a regression. Runs on uncommitted tracked files are refused unless `--allow-dirty`.

`services/eval/dashboard.ts` turns the history into a self-contained `services/eval/reports/dashboard.html` (gitignored). Each run is compared with the latest run labelled `baseline` and with the previous run: pass/fail flips with an exact two-sided sign test (with 10 queries, single flips are hints, not findings), per-query **top-8 overlap** with the compared run, and a **noise floor** — the overlap between repeat runs of an identical setup. Answers move far more often than means do (Chen et al. 2023, second-brain *Production Drift Monitoring*), so an overlap near the noise floor says a change did little even when the pass rate moved. Runs graded against different targets (`contentHash`) or scoring (`GOLDEN_METRICS_VERSION`) get no regression verdict. Layout and comparison rules are ported from the Radiationsafety eval dashboard.

**Stable measurement (added 2026-10-05, #250).** The first Gemini baseline showed that single runs cannot separate models: two identical runs shared 39% of their top bands and differed by 18 points in pass rate, and coverage was unknown for 4–6 of 10 queries. Three changes:

- *Replay* (`EVAL_REPLAY_DIR`, `integrations/replayFetch.ts`): the API and the runner record Brave, MusicBrainz and Last.fm answers on first use and replay them afterwards. Setups compared on the golden set then see identical search and verification data, and repeat runs skip MusicBrainz's rate limit. Only 2xx and 404 are recorded; credentials in query strings are stripped. LLM calls are never replayed. The API reports `meta.evalReplay`, which the run records.
- *Last.fm tags* for coverage where MusicBrainz has none (`createTagLookup`): listener tags weighted ≥ 10 of 100; each result records its tag sources. This changed the metric (`GOLDEN_METRICS_VERSION` 2).
- *Setups and paired statistics*: `--repeat N`; the dashboard groups runs into setups and compares each with the baseline's setup per query — values averaged over repeats, then a paired bootstrap over queries (95%, seeded). Only intervals that exclude zero count as a difference.

**Constraint queries (added 2026-10-05, #253).** Open-ended queries have no right answer, so their quality rests on tags or a judge. A second kind of golden query states hard facts that MusicBrainz records, and `services/eval/constraints.ts` checks every top band against them with plain code:

| Constraint | Field | MusicBrainz source |
|---|---|---|
| `country` | ISO 3166-1 code | `country`, else the country part of the city area's ISO 3166-2 code |
| `formedFrom` / `formedUntil` | year, inclusive | `life-span.begin` |
| `ended` | split up or active | `life-span.ended` |
| `sharesMemberWith` | `{ mbid, name }` | `member of band` relations (`inc=artist-rels`, a separate request so the pipeline's lookup URL and replay recordings stay unchanged) |

A band is *met* when every constraint holds, *missed* when any fails, *unknown* when MusicBrainz lacks a needed fact or the band has no MusicBrainz id. `constraintRate@8` is met ÷ (met + missed); below `minConstraintRate` (default 0.75) the query fails, recorded as the failed gate `constraint`. The reference band of `sharesMemberWith` is a miss for itself. Six constraint queries were added; the owner reviews what each constraint should mean before their first baseline. An external evaluation service was considered and rejected: its terms reserve the right to use all submitted data.

**Product decision (2026-10-05):** varied answers to the same query are wanted, so re-asking can surface new bands. Top-8 overlap is therefore reported as a stability signal, never as quality; quality is judged per band (coverage, anti-bands, and from #237 step 3 the calibrated judge).

---

## Developer Dashboard

**Access:** `GET /eval/dashboard` — served as a static HTML page by Express.

**Guard:** Only active when `EVAL_DASHBOARD_ENABLED=true`. It shows records; since #248 `EVAL_ENABLED` alone decides whether searches are recorded and scored. The page and all four JSON routes require HTTP Basic auth with `EVAL_DASHBOARD_PASSWORD`. A missing password locks them with 401.

**No new service, no new port, no build pipeline.** The page fetches metrics and events with the browser’s same-origin credentials. Operators can also list and create baselines through the API.

```
GET /eval/metrics          — aggregated scores + delta vs. active baseline
GET /eval/events?limit=50  — recent recommendation_events with scores, filterable
GET /eval/baselines        — list saved snapshots
POST /eval/baseline        — create a named snapshot of current aggregated metrics
```

**Dashboard panels:**

**Overview — current vs. baseline delta:**
```
┌──────────────────┬──────────────────┬───────────────────┬─────────────────┐
│ Relevance        │ Obscurity Fit    │ Evidence Quality  │ Discovery Value │
│ 0.74  ↑ +0.06   │ 0.68  ↓ −0.03  │ 0.81  ↑ +0.02   │ 0.71  → +0.00  │
├──────────────────┼──────────────────┼───────────────────┼─────────────────┤
│ Save Rate        │ "Too Mainstream" │ Search Src Quality│ Golden Nugget@8 │
│ 23%   ↑ +4%     │ 18%             │ 0.64  ↓ −0.05   │ 5/10  →        │
└──────────────────┴──────────────────┴───────────────────┴─────────────────┘
```

**Trend charts (daily aggregated, rolling 7-day average):**
- LLM judge scores over time (all four dimensions as line chart)
- Save rate trend
- Obscurity tier distribution (stacked bar: what % of recommended bands land in each tier?)
- Human vs. LLM alignment (see below)
- Pipeline funnel (median counts/rates per LangGraph stage)

**Pipeline funnel panel:**

Shows median `brave_hit_count` → `extracted_candidate_count` → `verified_count` → final recommendation count, plus `search_source_quality` and `discovery_source_band_rate`. Filterable by `pipeline_version`, obscurity target, and date range. When quality drops, pinpoints retriever vs generator failure.

**Human vs. LLM alignment:**

Batch feedback (`good` / `too_mainstream` / `wrong_genre`) is event-level; judge scores are per-band. Aggregation:

1. For each event with explicit feedback, compute **batch-mean judge scores** (avg relevance, obscurity_fit, evidence_quality, discovery_value across all bands).
2. Map feedback → expected direction:
   - `good` → high on all dimensions
   - `too_mainstream` → low obscurity_fit
   - `wrong_genre` → low relevance
3. Report **directional agreement %** (does judge direction match feedback?) and **Spearman correlation** on rolling 7-day window.
4. Implicit saves: band-level positive label; correlate **save rate vs judge discovery_value** per event.

**Baseline workflow:**
1. Before making a significant change (prompt edit, model swap, new search strategy), create a baseline snapshot with a descriptive label **and note `pipeline_version`**
2. After accumulating ~50 new events at the same `pipeline_version`, check the dashboard
3. Delta cells turn green (improvement) or red (regression) relative to the snapshot
4. Filter events by `pipeline_version` / prompt hashes for apples-to-apples comparison

**Event log:** last N events with query text, obscurity target, pipeline funnel summary, judge scores, feedback, and a link to the full `recommendations_json`. Filterable by obscurity target, `pipeline_version`, and date range.

---

## File Layout

```
services/api/src/eval/
  evalRepository.ts        — SQL queries for all four eval tables
  evalAggregator.ts        — metric aggregation, delta calculation, baseline snapshots
  evalWorker.ts            — async fire-and-forget: Last.fm fetch + LLM judge dispatch
  evalRoutes.ts            — GET /eval/dashboard, GET /eval/metrics, GET /eval/events, GET /eval/baselines, POST /eval/baseline
  searchSourceScorer.ts    — URL heuristic for discovery source quality
  evidenceChecker.ts       — deterministic citation_support_rate + generic_why_flag
  judgeCalibration.ts      — human-label agreement + GroUSE-style unit tests
  dashboard/
    index.html             — standalone dashboard page
    dashboard.js           — Chart.js (CDN) + fetch calls, no build step

services/eval/
  golden-set.json          — curated query → sonic nuggets + antiBands dataset
  run-golden.ts            — regression script (antiBandRate, nuggetCoverage vs MB tags)
  history.ts               — golden-run records, appended to history/golden-runs.jsonl
  dashboard.ts             — run comparison + self-contained HTML dashboard
  judge-calibration.json   — hand-labeled set for meta-evaluation
  judge-unit-tests.json    — GroUSE-style edge cases for judge validation
```

---

## New Environment Variables

| Variable | Required | Default | Description |
|----------|----------|---------|-------------|
| `SCW_SECRET_KEY` | No | — | Enables LLM-as-judge (Layer 2) on Scaleway. Without it, only automatic scoring runs. (Was `ANTHROPIC_API_KEY` in this design, then `MISTRAL_API_KEY`; see ADR 0004.) |
| `SCW_JUDGE_MODEL` | No | `gemma-4-26b-a4b-it` | Judge model, chosen by calibration (ADR 0004, update 2026-11-23). |
| `EVAL_ENABLED` | No | `false` | Records live searches and scores them (#248). |
| `EVAL_DASHBOARD_ENABLED` | No | `false` | Activates `/eval/dashboard` and eval API routes. |
| `EVAL_DASHBOARD_PASSWORD` | For HTTP access | — | Operator password you generate, required for all `/eval/*` routes. Any username works. |

`LASTFM_API_KEY` is already present in the codebase — no change needed there.

---

## Implementation Order

Each step is independently deployable and builds on the previous one.

| Step | What | Notes |
|------|------|-------|
| 1 | `recommendation_events` logging | Fundament for everything. Include `pipeline_diagnostics_json`, `pipeline_version`, prompt hashes. |
| 2 | Last.fm obscurity score (async) | Enriches events after the response. Requires `LASTFM_API_KEY`. |
| 3 | Obscurity target in UI + API | Three-button UI, new `obscurityTarget` field in request body and event table. |
| 4 | Search source quality + evidence checks | URL heuristic + deterministic `citation_support_rate` / `generic_why_flag`. No external call. |
| 5 | LLM judge worker | Fire-and-forget after each event. Built on Mistral, moved to Scaleway (`SCW_SECRET_KEY`) on 2026-10-05. |
| 5b | Judge calibration | ~20–30 human labels + ~15–20 GroUSE-style unit tests. Agreement rate before trusting Layer 2. |
| 6 | `eval_baselines` + snapshot endpoint | Small addition once judge scores exist to compare against. Filter by `pipeline_version`. |
| 7 | Developer dashboard | HTML + Chart.js: overview, funnel panel, human–LLM alignment, trend charts. |
| 8 | User feedback button | Minimal UI change. Enriches data but not required for earlier steps. |
| 9 | Golden dataset (10–15 queries) | Manual curation. `run-golden.ts` with antiBandRate@8 and nuggetCoverage@8 (MB tags) gates. |

---

## Deferred (post-Phase 8)

Valuable ideas from eval research, explicitly out of scope for Phase 8:

| Idea | Source | Why defer |
|------|--------|-----------|
| Fine-tuned domain judge (ARES-style) | ARES (Saad-Falcon 2023) | Needs ~150 human labels + training; overkill before golden set exists |
| Full AutoNuggetizer pipeline | NuggetRecall (Pradeep 2025) | Manual `nuggets` in golden set is enough for v1 |
| Pairwise/listwise batch judging | LLMJudge survey (Gu 2025) | Pointwise + batch human reaction is simpler |
| Automatic prompt tuning from eval | — | Correct to defer; collect data first |
| `search_quality_check` LangGraph node | — | Build only once dashboard data confirms correlation |

---

## Open Questions (resolved)

- **Turso backing for eval tables?** Yes — eval tables follow the same store as preferences (`PREFERENCE_STORE=turso`) so data stays together across devices.
- **First baseline seed size?** Wait for 30–50 events at a stable `pipeline_version` before the first snapshot is meaningful.
- **Golden set in CI?** Start manual with binary pass/fail gates (`antiBandRate@8` ≤ 0.5 by default / `= 0` under `--strict`, `nuggetCoverage@8` ≥ `minNuggetCoverage`). Move to CI once the API is stable in a test environment.
- **Pipeline versioning?** Yes — log `pipeline_version`, prompt hashes, and model IDs on every event. Baseline labels should include version for apples-to-apples comparison.
