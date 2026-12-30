# Bandsearch Architecture

## Overview

Bandsearch is an AI-powered music recommendation system that discovers niche and lesser-known artists based on user taste. It is a monorepo containing a TypeScript/Express API backend, a Tauri+React client (desktop, plus an Android build that is not released yet), and shared validation contracts.

---

## System overview

```mermaid
graph LR
    USER([User]) --> DESK[Tauri Desktop\nReact UI]
    USER --> BROWSER[Browser UI]
    DESK -->|Hosted by default| API[Express API\nNode.js]
    BROWSER --> API
    API --> GRAPH[LangGraph\nResearch Pipeline]
    GRAPH --> LLM[Scaleway LLM\nplan · extract · reflect · rank]
    GRAPH --> BRAVE[Brave Search API\nniche artist discovery]
    GRAPH --> MB[MusicBrainz\nartist verification]
    API --> DB[(SQLite / Turso)]
```

---

## Monorepo structure

```
bandsearch-app/
├── apps/
│   └── desktop/         — Tauri + React app for desktop and Android (Rust + TypeScript)
├── services/
│   └── api/             — Express.js API server (TypeScript, Node.js 26+)
│   └── eval/            — Golden dataset and eval runner
├── shared/
│   └── schemas/         — Shared TypeScript validation contracts
├── docs/                — Architecture docs, ADRs, design specs, roadmap
├── scripts/             — Build and lint utilities
└── tests/               — End-to-end tests (Playwright)
```

Root `main.py` / `pyproject.toml` / `uv.lock` are an unused placeholder scaffold, kept only so `npm run lint:py` (ruff + black) has something to check — they're not part of the running application.

---

## System topology

How the pieces connect at runtime. Dashed arrows show optional connections.

```mermaid
graph TD
    USER([User]) --> DESKTOP

    subgraph DESKTOP["Desktop App (apps/desktop)"]
        direction LR
        UI[React UI]
        SHELL[Tauri Shell / Rust]
    end

    UI -->|selected server| API
    SHELL -.->|Local only, spawns Node.js| API

    subgraph BACKEND["API Server (services/api)"]
        API[Express API]
        PIPELINE[LangGraph Pipeline]
        API --> PIPELINE
    end

    PIPELINE --> LLM[Scaleway LLM\nplan · extract · rank]
    PIPELINE --> BRAVE[Brave Search API\ndiscovery queries]
    PIPELINE --> MB[MusicBrainz\nartist verification]

    API --> DB[("SQLite / Turso\npreferences · sessions · auth")]

    PIPELINE -.->|optional| LASTFM[Last.fm\nsimilar artists · listener counts]
    API -.->|optional| LASTFM
    PIPELINE -.->|optional tracing| LANGSMITH[LangSmith]
    API -.->|optional async eval| JUDGE[Scaleway\nLLM-as-Judge]
```

---

## API Server (`services/api`)

The API is an Express.js application structured as follows:

| Module | Responsibility |
|--------|---------------|
| `server.ts` | Entry point — validates env, initializes pipeline, starts HTTP listener |
| `app.ts` | Express app factory — middleware (helmet, CORS, rate-limit, JSON logging) and route registration |
| `routes/registerBandsearchRoutes.ts` | Mounts all route handlers (auth, recommendations, preferences, sessions, artist search) |
| `routes/recommendationRoutes.ts` | Recommendation and search-job routes; hands each search to the job store and the eval hook |
| `searchJobs/searchJobs.ts` | In-memory search jobs that outlive the request ([Search jobs](#search-jobs)) |
| `recommendationPipeline.ts` | Lifecycle manager for the research graph — exposes `recommend()` and `whenReady()` |
| `agent/conversation/conversationService.ts` | Decides how a chat message is answered ([Conversation turns](#conversation-turns)) and calls `invokeResearchGraph()` for a search |
| `agent/research/researchGraph.ts` | The LangGraph research pipeline ([LangGraph pipeline](#langgraph-pipeline)) |
| `storage/createStorage.ts` | Opens the database chosen by `PREFERENCE_STORE` ([Storage](#storage)) |

### REST routes

Registered by `routes/registerBandsearchRoutes.ts` (auth, recommendations, sessions, preferences, artist search) and `eval/evalRoutes.ts` (eval dashboard and data).

| Group | Routes |
|-------|--------|
| Health / version | `GET /health`, `GET /version` |
| Auth | `GET /auth/status`, `POST /auth/register`, `POST /auth/login`, `POST /auth/reset-password` |
| Recommendations | `POST /recommendations/jobs` starts a search job (rate-limited to 30 starts/minute, shared with the older route), `GET /recommendations/jobs/:id` follows it as events or returns its state, `DELETE /recommendations/jobs/:id` stops it (both 300 requests/minute) — see [Search jobs](#search-jobs); `POST /recommendations` (the older held request over the same job: JSON, or events with `Accept: text/event-stream`); every response with bands carries `meta.eventId`; `meta.turn` says how the message was answered; `POST /recommendations/:eventId/feedback` (same auth and limit) |
| Sessions | `POST /sessions`, `GET /sessions` (the user's past chats: `{ sessions: [{ id, title, updatedAt }] }`, newest first, only chats with messages; a chat still titled "Untitled" and never renamed is listed under its first question, shortened as a new chat's name is), `PATCH /sessions/:id` (`{ title }` → 200 `{ session: { id, title, updatedAt } }`; the user names the chat, #374: whitespace and line breaks become one space, control and text-direction characters are dropped, then 1–60 characters counted as code points, else 400 `validation_error`; `updatedAt` is unchanged, so a rename neither reorders the list nor changes the chat restored at launch; later messages never change the name; 404 when the chat is not the caller's or does not exist, and no chat is created), `GET /sessions/:id`, `DELETE /sessions/:id` (204; deletes the chat and its messages for good and stops its search job, running or finished; 404 when the chat is not the caller's or does not exist), `POST /sessions/:id/messages` |
| Artists | `GET /artists/search`, `GET /artists/image` |
| Preferences | `GET/POST /preferences`, `PATCH/DELETE /preferences/:id`, `GET /preferences/context`, `GET /preferences/export`, `POST /preferences/import`, `POST /preferences/turso/test` |
| Preference groups | `GET/POST /preferences/groups`, `POST /preferences/groups/auto`, `PATCH/DELETE /preferences/groups/:id`, `POST /preferences/groups/:id/artists`, `DELETE /preferences/groups/:id/artists/:savedBandId` |
| Account (GDPR) | `GET` and `PUT /account/eval-telemetry` (Art. 21, `{"allowed":boolean}`), `GET /account/export` (Art. 15/20 data export), `POST /account/delete` (Art. 17 erasure, password-confirmed) — see [deployment.md § Privacy and transparency](../deployment.md#privacy-and-transparency) |
| Eval (404 unless `EVAL_DASHBOARD_ENABLED=true`, HTTP Basic auth on every route) | `GET /eval/events` (newest first; `?limit=` takes a whole number from 1 in plain digits, 50 when absent, capped at 200; anything else, or a repeated `limit`, answers 400 `validation_error`), `GET /eval/metrics`, `POST /eval/baseline`, `GET /eval/baselines`, `GET /eval/dashboard` and its scripts `GET /eval/dashboard.js` (from `eval/dashboard/client.ts`, types stripped at startup) and `GET /eval/chart.js` (Chart.js from npm) |

---

## Conversation turns

Not every message needs a search. `agent/conversation/conversationService.ts`
decides how a message is answered (`TurnKind`, reported as `meta.turn`):

| Turn | When | What runs | Typical time |
|---|---|---|---|
| `search` | first message, new taste or reference artists, hard facts, changed obscurity target, too few unseen bands | the whole research graph below | 10–13 s |
| `pick` | the user wants more or different bands and the latest search still holds at least three unseen ones | the ranker, over the unseen bands after the obscurity filter | 2 s |
| `answer` | a question about shown bands or music, thanks, small talk | one model call, grounded in the shown bands' evidence | 1 s |

`turnRouter.ts` asks the research model (about 0.3 s) with the latest picks in
order and the unseen bands with their tags. Anything doubtful, a failed router
or a pick without result becomes a search. Picks and searches exclude every band
the chat has shown (`seen`, identity only); the router and the answer writer
see the bands of the latest 20 answers with cards. A follow-up is routed when
the client sends the chat's text or the chat has shown bands.

`conversationMemory.ts` caches each user's search candidates and shown bands
per chat for two hours. Continuing a saved chat after expiry or restart reads
the owner's saved cards in display order. They supply artist identity, source
URLs and observed listener counts. Unseen candidates and research snippets
are available only in the live cache. The first follow-up after restoration
can answer in words or search. A new search makes picking possible again.
Deleting a chat or account clears its entries. A legacy `conversationId` alone
uses the live cache. A one-off question (including a golden run) always searches.

An `answer` carries no `meta.eventId`: it is no batch to rate or score.

**Chat references (#375).** The first message of a chat may carry
`referenceArtistIds`, the saved bands chosen in the empty composer. The route
keeps only ids from the user's own saved bands and stores them with the new
chat (`chat_sessions.reference_ids`). Each later search in that chat, also
after reopening it, reads them back (`chatReferences()` in
`sessions/chatTurn.ts`) and uses them as the style references unless the
request names its own `selectedArtistIds`. An empty list still restricts the
search: it means "none of my saved bands", not "all of them". Chats created
before this feature (migration `009`) have no references and search as before.

### Search jobs

A message is answered by a search job (ADR 0006): `routes/recommendationRoutes.ts`
validates it and hands one function — pipeline call, eval hook, provenance — to
the job store, `searchJobs/searchJobs.ts`, which runs it whether or not anyone
listens. The store is in memory: ids of 128 random bits, owner-checked on every
call (someone else's job is a 404), one running job per user, finished jobs kept
an hour, bounded in jobs and events. At 200 jobs, a search from another user is
refused with `503 search_capacity_exceeded`; replacing one's own running search
stays possible. A restart loses them.

`AnswerEvent`s (shared contracts): `progress` per stage, `reply` with the text
so far, then `done` with the response, `error` (the same public error a JSON
request gets, mapped once by `recommendationFailure`) or `cancelled`. Only the
end is final; a reply shown before it may still be discarded. A job keeps a
reply as its latest text only.

- `POST /recommendations/jobs` → `202 { jobId }` with `Location`.
- `GET /recommendations/jobs/:id`, `Accept: text/event-stream`: the events after
  `Last-Event-ID` (or `?after=`), then live ones until the end, each with its
  `id:`; a comment every 15 s keeps proxies and the app from taking a quiet
  search for a dead connection. Without that header: `SearchJobState` as JSON.
- `DELETE /recommendations/jobs/:id` → 204: Stop. Closing a connection only
  stops following.
- `DELETE /sessions/:id` also stops the chat's job and drops its finished ones,
  which hold the answer (#373). A job that ends later finds no chat to write
  into: its answer is only ever written into an existing chat.
- `POST /recommendations`: starts the same job and follows it over the request,
  in JSON or as events (a request that fails or finishes before its first event
  gets plain JSON with its status). Hanging up does not stop it.

The app (`chatClient.followSearch`) re-attaches after the last event it saw when
a connection fails, ends early or is quiet for 45 s, and keeps the job id on the
device to pick the search up after the system stopped the app.

The ranker still answers in JSON; its reply is the first field and is read out
of the unfinished text (`replySoFar`), so prompts and eval are the same either
way.

---

## LangGraph pipeline

The core recommendation logic is a LangGraph state machine defined in `agent/research/researchGraph.ts`.

### Graph state (`ResearchGraphState`)

| Field | Type | Description |
|-------|------|-------------|
| `userQuery` | `string` | Raw user input |
| `preferenceContext` | `string` | Formatted saved-band context |
| `messages` | `ChatMessage[]` | Conversation history |
| `mode` | `RecommendationMode` | `fresh` or `preference-aware` |
| `obscurityTarget` | `string` (optional) | User-selected obscurity target (`Cult Following` / `Underground` / `Truly Obscure`); filters candidates before ranking |
| `exclude` | `ArtistRef[]` (optional) | Bands already shown in the conversation; never ranked again, under any spelling |
| `searchPlan` | `SearchPlan` | Planner output (anchor artists, style signals, queries) |
| `enoughFromLastFm` | `boolean` | Last.fm alone found enough bands of the requested size; no web search |
| `braveHits` | `SearchHitInput[]` | Raw web search results |
| `newHits` | `SearchHitInput[]` | Hits of the latest reflection search, not yet extracted |
| `extractedCandidates` | `ExtractedCandidate[]` | Band names extracted from snippets |
| `verifiedCandidates` | `VerifiedCandidate[]` | MusicBrainz-verified candidates with metadata |
| `searchCallsUsed` | `number` | Brave API call counter |
| `reflectionUsed` | `boolean` | Whether reflection ran |
| `roundsCompleted` | `number` | Reflection rounds done |
| `nextExtraQueries` | `string[]` | Queries the reflector asked for |
| `recommendations` | `Recommendation[]` | Final ranked output (`shared/schemas/src/contracts.ts`) |
| `assistantReply` | `string` | Optional conversational prose |

### Main graph

```mermaid
flowchart TD
    START(["START"]) --> plan["plan\nLLM — builds Brave queries\nfrom user taste"]
    plan --> lastfm_first["lastfm_first\nLast.fm similar artists\n+ MusicBrainz"]
    lastfm_first -->|"enough of the requested size"| rank
    lastfm_first -->|"too few"| brave_initial["brave_initial\nBrave Search API\nup to RESEARCH_MAX_INITIAL_SEARCHES"]
    brave_initial --> candidate_round["candidate_round\nLLM + MusicBrainz — extracts,\ndeduplicates and verifies"]
    candidate_round --> reflect_if_needed["reflect_if_needed\nReflection Subgraph\n(continues below the verified target)"]
    reflect_if_needed --> enrich_lastfm["enrich_lastfm\nLast.fm (optional) — similar-artist\nmatches + listener counts"]
    enrich_lastfm --> rank["rank\nLLM — final ranked list\nwith evidence-grounded why text"]
    rank --> END(["END"])
    plan -. research cutoff .-> rank
    brave_initial -. research cutoff .-> rank
    candidate_round -. research cutoff .-> rank
    reflect_if_needed -. research cutoff .-> rank
```

| Node | Model / Service | Description |
|------|----------------|-------------|
| `plan` | LLM | Generates up to `RESEARCH_MAX_INITIAL_SEARCHES` targeted Brave queries from user taste (FFO/Bandcamp-style) |
| `lastfm_first` | Last.fm (optional), MusicBrainz | Takes the 40 bands closest to the anchors from Last.fm's similar-artist lists, verifies and enriches them. With 8 verified ones inside the target's range (12 without a target) the run goes straight to `rank` without a web search (`lastFmFirst.ts`); otherwise up to 12 in range join the web search's candidates. Skipped for Truly Obscure, which those lists hardly know, and for demands they cannot show (vocals, lyrics, instruments, labels) |
| `brave_initial` | Brave Search API | Executes up to `RESEARCH_MAX_INITIAL_SEARCHES` planned queries (12 hits each), subject to the total call budget and research deadline. All Brave calls of the process share one rate gate (Free plan: 1 request/s) |
| `candidate_round` | LLM, MusicBrainz | Runs the candidate pool round (`candidatePoolRound.ts`), shared by the first search and reflection rounds. Extracts names from the round's new hits, merges evidence by artist identity and verifies new candidates. MusicBrainz searches names in batches (50 each), then retries missed names with aliases; with `MUSICBRAINZ_EXTRACT_PATH` set, the first search goes to the local [MusicBrainz extract](#musicbrainz-extract-musicbrainzextractts) and only the missed names go to the web service; it adds `mbid`, tags, country and life span. A candidate verifies only by a name or alias that is certainly the same artist by artist identity (`artistNames.ts`, `shared/schemas/src/artistIdentity.ts`) |
| `reflect_if_needed` | Reflection Subgraph | Skips assessment when the verified pool has reached the configured target (8 by default); otherwise asks for more queries and runs bounded rounds. The code-enforced target takes precedence over the model's `sufficient` answer |
| `enrich_lastfm` | Last.fm (optional) | Adds similar-artist matches (vs. anchor artists), listener counts, listener tags and the start of the biography (evidence with the artist's page as source) to verified candidates; no-op if `LASTFM_API_KEY` unset. The lookups start when a name is known (`plan`, `extract`) and run alongside the other stages; this node waits at most 5 s for the rest and keeps every answer that arrived (`lastFmEnrichment.ts`) |
| `rank` | LLM | Produces final ranked list with evidence-grounded `why` text and optional prose reply |

### Reflection subgraph (`reflectionSubgraph.ts`)

Embedded as a compiled LangGraph subgraph within `reflect_if_needed`. It skips the reflector once the code-owned target of verified candidates is met. Below target, the reflector supplies queries and each additional search goes through the same candidate pool round (`candidatePoolRound.ts`) as the first search. It can run up to `maxRounds` (default 2) additional rounds while the total call budget remains and at least 25 s of research time remain.

```mermaid
flowchart TD
    subSTART(["START"]) --> assess["assess\nLLM — evaluates results,\ngenerates extraQueries if gaps found"]
    assess -->|"target reached, no queries or budget gone"| subEND(["END"])
    assess -->|"needs more data"| search["search\nBrave Search API\nexecutes extra queries"]
    search --> candidate_round["candidate_round\nshared extraction, identity\ndeduplication and verification"]
    candidate_round -->|"maxRounds or budget gone"| subEND
    candidate_round -->|"rounds remaining"| assess
```

| Node | Model / Service | Description |
|------|----------------|-------------|
| `assess` | LLM | Evaluates current results and generates `extraQueries`. Its `sufficient` flag cannot override the target; code stops when the verified count reaches the target, no queries come back, or the search-call budget is spent |
| `search` | Brave Search API | Executes extra queries against remaining budget; stores new hits in `newHits` separately from the accumulated `braveHits` |
| `candidate_round` | LLM, MusicBrainz | Calls the shared `candidatePoolRound.ts` implementation on `newHits`; it applies the same extraction, identity deduplication, evidence merge and verification rules as the first search |

### Artist cache (`researchCache.ts`)

MusicBrainz matches, Last.fm listener counts and similar artists are remembered
in memory for a day, per process and by artist name. Failed lookups are not
remembered. The cache holds public artist data only.

### MusicBrainz extract (`musicbrainzExtract.ts`)

A local, read-only SQLite copy of the MusicBrainz artist facts the search reads
(names, aliases, country, life span, tags, genres, members), built from the
monthly JSON dump by `services/api/scripts/build-musicbrainz-extract.ts` and
published as a release asset by the `MusicBrainz extract` workflow. With
`MUSICBRAINZ_EXTRACT_PATH` set, verification and lookups by id ask it first;
the web service only sees the names it misses, which may be newer than the dump.
A configured path whose file is missing stops the server at startup.

```mermaid
graph LR
    NAMES[Extracted names] --> EXTRACT[(Local extract\nmilliseconds)]
    EXTRACT -->|found| VERIFIED[Verified candidates]
    EXTRACT -->|missed| WEB[MusicBrainz web service\naliases included, 1 req/s]
    WEB -->|found| VERIFIED
    WEB -->|missed| DROP[Not verified]
```

Artist search (`/artists/search`) and the eval's tag and member lookups stay on
the web service. Build, refresh and deploy steps are in
[deployment.md](../deployment.md#musicbrainz-artist-extract).

### Budget management (`researchBudget.ts`)

`ResearchBudget` owns the complete graph deadline (`RESEARCH_TIMEOUT_MS`, default
180 s), operation caps, abort signals and timer cleanup. Its `run(cap, work)`
limits the whole operation, including retries, even if a transport ignores
cancellation. The graph closes every scope on success or failure. The cap of each
research step (plan, extract, extract again, assess, one Brave call) is set once
in `NODE_CAP_MS`; the step's `run()` and its model call's timeout both read it.

A child research scope ends up to 20 s (`RANKING_RESERVE_MS`) early, reserving at most one third of a
small configured budget for final ranking. Main-graph conditional edges bypass
remaining research stages and enter `rank` at that cutoff. Last.fm lookups still under way are cancelled there. Verification keeps
completed candidates and stops between batches; optional reflection and
Last.fm enrichment cannot consume the reserve. Model calls and HTTP requests
receive abort signals; retries and Brave/MusicBrainz rate-limit waits stop when
cancelled. Graph-level JSON repair retries stay inside the shared cap. Brave diagnostics count attempted queries, including cancelled ones.

Ranking, including its evidence-repair retry, shares one 20 s cap and must finish
before the total deadline. A follow-up pick asks the same ranker and gets the same
20 s. `research_ranked` logs how long ranking took and how many answers it needed;
`research_rank_failed` logs the same when it fails (#369). A failed or timed-out ranker fails the request with the route's generic
`502 recommendation_unavailable`; it does not fabricate recommendations from
partial research. A successful ranker can still return an
empty discovery result.

---

## External Integrations

| Integration | Used in | Purpose |
|-------------|---------|--------|
| **Brave Search API** | `brave_initial`, `search` | Web discovery for niche and underground artists |
| **Scaleway Generative APIs** (`@langchain/openai`, OpenAI-compatible) | `plan`, `candidate_round`, `assess`, `rank`, the turn router and answer writer (since 2026-10-05; the only provider since #303); the LLM judge | Research model `SCW_MODEL`, judge `SCW_JUDGE_MODEL` — see [ADR 0004](../adr/0004-llm-models-per-role-on-scaleway.md) |
| **MusicBrainz** | `lastfm_first`, `candidate_round` | Artist verification (mbid, tags, country, life span). One request a second per IP; a `503` (servers busy) is retried in its own slot. The [local extract](#musicbrainz-extract-musicbrainzextractts) answers first when configured |
| **Wikidata + Last.fm** | `/artists/image` endpoint, `lastfm_first` and `enrich_lastfm` nodes | Artist image resolution with Last.fm fallback; similar artists as candidates; similar-artist matches, listener counts, tags and biographies feeding the ranker |
| **LangSmith** (optional) | Graph invocation | Distributed tracing for the LangGraph pipeline |

---

## Evaluation layer

An async, non-blocking quality-scoring system that runs once a search job has its answer, off the path to the user, and only with `EVAL_ENABLED=true`. `EVAL_DASHBOARD_ENABLED` is separate and only opens the routes that show the records. Full design in [2026-05-29-eval-architecture.md](2026-05-29-eval-architecture.md).

Evaluation starts once the chat has saved the answer, or at completion for a
search without a chat. A chat deleted meanwhile, or a turn that already has an
answer, starts none. It begins only after the answer has been handed over. A
local SQLite store is synchronous, though: while another process holds its lock,
storing a record blocks this process, other requests included, for up to five
seconds.

`withEvalPreference` checks the account identified at search start. A missing
user, a failed lookup or a non-null `users.eval_opted_out_at` skips the entire
worker, including the judge. No user ID means the server
setting applies. The wrapper also covers injected workers and must cover any
new live scoring path (#248). Re-enabling checks never replays old batches.
The user ID stays out of the event, but its chat and batch IDs can link it to
account data. The choice lives on the user row and is exported as
`user.evalOptedOutAt`. Settings loads it separately when the privacy card
mounts. Neither a slow read nor a failed save blocks other controls.

```mermaid
flowchart LR
    RESPONSE[Search job\nfinished] -->|async · non-blocking| CHOICE{Account allows checks?}
    CHOICE -->|yes or no account| EVAL

    subgraph EVAL [Evaluation Pipeline]
        direction TB
        T1["Tier 1 — Automatic metrics\nobscurity score · funnel counts\nsearch source quality"]
        T15["Tier 1.5 — Deterministic checks\ncitation support rate\ngeneric-why detection"]
        T2["Tier 2 — LLM-as-Judge\nScaleway judge scores each band\nrelevance · obscurity_fit\nevidence_quality · discovery_value"]
        T1 --> T15 --> T2
    end

    EVAL --> DB[(recommendation_events\nband_eval_scores\neval_baselines)]
```

| Tier | Mechanism | When | Signals |
|-------|-----------|------|---------|
| **1 — Automatic metrics** | Runs immediately | Eligible batches | Obscurity score (Last.fm listener count), funnel counts (hits / extracted / verified), search source quality |
| **1.5 — Deterministic checks** | Runs immediately | Eligible batches | Citation support rate (evidence URLs per recommendation), generic-why detection |
| **2 — LLM-as-Judge** | Async, fire-and-forget | Eligible batches with a configured judge | The Scaleway judge (`SCW_JUDGE_MODEL`) scores each band on `relevance`, `obscurity_fit`, `evidence_quality`, `discovery_value` |

Eval data is stored in `recommendation_events`, `band_eval_scores` and `eval_baselines`, in local SQLite (in memory for memory installs) and only while `EVAL_ENABLED=true`; the dashboard alone reads what is there. With both off the eval store records and returns nothing. Events past `EVAL_RETENTION_DAYS` go with their scores at startup and daily, whether eval is on or off (`eval/retiredEvalRepository.ts` purges an existing file, #429).

The dashboard page, its two scripts and the four JSON endpoints share one HTTP
Basic challenge (`eval` realm), independent of account auth. Without a nonblank
`EVAL_DASHBOARD_PASSWORD` the API warns at startup and refuses all seven
routes with 401. [Live evaluation](../deployment.md#live-evaluation) does not depend on it.

Recommendation feedback (the one-tap batch reactions) is not eval data
(#307). It lives
with the account data, works with evaluation off, and is read with
`npm run feedback:list`; see [Storage](#storage).

The `services/eval` workspace holds the golden dataset (`golden-set.json`), judge calibration data, and `run-golden.ts`/`run-calibration.ts` runners for evaluating the pipeline offline, outside of live traffic.

> **Judge provider history.** Designed for Claude; built on Mistral (until 2026-08-31 the Mistral key was wrongly posted to Anthropic, and `model_id` stayed hard-coded to `claude-opus-4-8` until 2026-09-04); **moved to Scaleway on 2026-10-05** together with calibration, which until then still called Anthropic and never ran. Both now use the same call (`judgeBands`) and the same configured model (#237, #204, [ADR 0004](../adr/0004-llm-models-per-role-on-scaleway.md)).

---

## Storage

`storage/createStorage.ts` assembles preferences, users, invites, chat sessions,
recommendation feedback and account export/erasure as one `StorageRepositories`
set, and selects the eval store beside it (a local SQLite file on its own
connection, memory on a memory install, not on Turso yet (planned, #248); with
evaluation and dashboard off it records nothing and only purges expired records from an existing file). `server.ts` awaits
`openStorage()` and passes that complete set to `createApp()` and its preference
repository to the recommendation pipeline. Consumers still receive only the
repository interfaces they use. The admin CLI (`scripts/admin.ts`) opens the
same stores through `openAdminStorage()`, which goes to the cloud database
directly under `turso-sync` and refuses a memory store.

Recommendation feedback (`feedback/`) keeps one row per event and user with the
batch it judges (query, mode, obscurity target, bands shown). Account export and
erasure cover it through the shared `USER_SCOPED_TABLES` list, in the same
database as the rest of the account. `createApp()` purges rows older than 90
days at startup and daily. SQLite adapters replace the old eval-era table shape
in place; Turso gets the new table from migration `006`.

`createStorage()` supports synchronous SQLite, memory and direct Turso setup;
`openStorage()` additionally opens the asynchronous sync replica. Direct Turso
and the replica share `createTursoRepositories()` so neither can omit the account
data store. Each set uses one client, or one SQLite connection with foreign keys
enabled. SQLite schema initialization lives with the adapters, including the
saved-band schema formerly initialized by the standalone preference factory.

The existing individual `createApp()` repository overrides remain available for
tests. An override replaces only that repository; it does not change the backend
of the remaining defaults. Supplying custom repositories is an explicit choice:
the caller must supply compatible account export/erasure when needed. Supplying
a complete `storage` set takes precedence over individual overrides. An
incomplete sync set or an unavailable selected database refuses startup; account
repositories never silently fall back to another database or memory.

### Preferences store (`PREFERENCE_STORE`)

| Backend | Config | Use case |
|---------|--------|----------|
| `sqlite` (default) | `DATABASE_PATH` | Local, zero-config |
| `memory` | — | Ephemeral / testing |
| `turso` | `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` | Cross-device cloud sync — every statement over the network |
| `turso-sync` | `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` + `TURSO_SYNC_PATH` | Local replica synced with Turso Cloud — reads/writes stay local, so the app keeps working offline |

Tables: `saved_bands` (rating, categories, notes), `artist_groups`, `artist_group_members`, `recommendation_feedback`

### Session store

Selected alongside preferences: SQLite (`DATABASE_PATH`, default
`bandsearch.db`), memory, direct Turso or the sync replica. Tables:
`chat_sessions` (`title`; `renamed_at`, set when the user named the chat, so
the list never replaces that name with the first question; and `reference_ids`,
the optional subset of saved bands selected for the chat), `chat_messages`.
Each answer stores its batch (recommendations, mode, obscurity target, event
id) in `chat_messages.batch_json` (migration `007`), so a reopened chat shows
its cards again (`sessions/chatTurn.ts`).

### Auth store

Same backend as preferences. Tables: `users` (bcrypt-hashed passwords, `disabled_at`, `eval_opted_out_at`) and `invites` (SHA-256 hashed codes bound to one email). JWTs with 30-day expiry; password recovery via single-use recovery codes.

Memory mode loses the account and its choice on restart and has no durable
account export or erasure (`userDataStore: null`). SQLite, Turso and the sync
replica export and erase feedback alongside the account, even when automatic
checks are disabled. The feedback row carries the batch ID and can exist
without a corresponding evaluation event.

---

## Authentication

`AUTH_MODE` selects one of two modes (default `progressive`).

**`progressive`** (personal install) — determined by the number of registered users at runtime:

| Users registered | Mode |
|-----------------|------|
| 0 | Pass-through — no auth checks |
| 1 | Auto-attach — all requests associated with the single user |
| ≥ 2 | Enforced — `Authorization: Bearer <token>` required for preference endpoints |

**`enforced`** (closed beta, used by `render.yaml`; [ADR 0005](../adr/0005-closed-beta-via-email-bound-invites.md)) — every protected request needs a valid token for an existing, non-disabled user; `/health`, `/version` and `/auth/*` stay public. `JWT_SECRET` is required, and `POST /auth/register` needs an email-bound, single-use invite code. `REGISTRATION_OPEN=false` closes registration in either mode.

```mermaid
flowchart TD
    R["Request"] --> M{"AUTH_MODE"}
    M -- "enforced" --> T{"Valid token,\nuser not disabled?"}
    T -- "yes" --> OK["Handle request"]
    T -- "no" --> E401["401"]
    M -- "progressive" --> N{"Registered users"}
    N -- "0" --> OK
    N -- "1" --> A["Attach the single user"] --> OK
    N -- "2 or more" --> T
```

---

## Desktop client (`apps/desktop`)

- **Stack:** Tauri (Rust shell) + React (TypeScript)
- **API selection** — Rust resolves a custom override, explicit Local in a source checkout or the hosted Render default. Only Local spawns Node. Installers lack the API source. Browser development uses localhost. Before creating clients the webview binds its login token and pending searches to the resolved base URL, dropping them on a change or an absent marker.
- **Screens:** Welcome, Login, Register, Reset Password, Chat, Chats (`#/chats`: past chats to open, rename or delete, `createChatsShell.ts` + `ui/ChatsView.ts`), Saved Artists, Settings, Privacy policy (`#/privacy`) and a Connecting screen while the API starts (responsive layout via `matchMedia`, breakpoint 767 px), plus supporting UI like `FeedbackReactionBar` (voluntary recommendation feedback), `ObscurityTargetPicker` and `UpdateBanner` (in-app update notice)
- **Content-Security-Policy (#333):** `app.security.csp` in `tauri.conf.json`
  allows only the bundled script (`script-src 'self'`; Tauri adds its hash),
  closes `object-src`, `frame-src`, `base-uri` and `form-action`, and keeps
  inline `style=""` working (`style-src-attr`). `connect-src` allows Tauri's
  IPC, `https:` (the hosted API and any endpoint saved in Settings), and plain
  `http` only for `localhost`, `127.0.0.1` and `*.local`, the same exceptions
  Android will use (#159, #391). It cannot be narrower than `https:` while the
  endpoint is user-set, so the policy stops injected scripts, not a script that
  is already running from sending data out. An `http://` endpoint on another
  host (for example a LAN IP) no longer connects.
- **API key storage (desktop only):** OS config directory (`~/.config/bandsearch/config.json` on Linux)
- **Chat search path:** `chatAppModel.ts` owns the search lifecycle — submit,
  retry, cancel, loading and the last query. `chatRenderAdapter.ts` turns the
  model into view props and owns the viewport. `createDesktopReactShell.ts`
  owns what the user sees: Search and Retry share one path, so either failure
  shows the same inline error, while a stopped search settles without one. The
  mount only re-renders. `bootstrapDesktopApp.ts` reuses an unanswered question
  on retry instead of appending it again (#304).
- **Past chats (#373):** at launch the app reopens the latest chat with its
  messages and recommendation cards (`restoreLastChat` in
  `bootstrapDesktopApp.ts`). The Chats screen (`createChatsShell.ts`,
  `ui/ChatsView.ts`) lists `GET /sessions`, opens a chat as it was, and deletes
  one with an 8-second undo (`chatDeletions.ts`) before it calls
  `DELETE /sessions/:id`. `pendingSearchStore.ts` keeps one waited-for search
  job per chat on the device, so a search stays with its chat while the user
  looks at another and is picked up again when that chat opens.
- **Saved-band actions:** `savedBandActions.ts` owns identity matching, creation,
  rating, Category/Note updates, removal, and client collection updates. Cards
  carry a typed target with artist name, optional MusicBrainz ID, and suggested
  note through the view, mount, and shell; actions never recover identity from
  the latest assistant message. `chatAppModel.ts` uses the same matching rule for
  saved state. Before creating an uncached artist, the module reads stored bands
  to preserve annotations even when the collection has not loaded yet. The
  module orders writes by interaction so a slow Save cannot overwrite a later
  rating or annotation. Failed writes leave the next action able to run. The
  Category/Note editor (`ui/CategoryNoteEditor.ts`, used by the card and by
  Saved Artists rows) sends only fields the user edits, preserving untouched
  categories and note provenance (ADR 0002). A Saved Artists row is edited by
  its id (`updateSavedBand`), not by identity matching (#380).

### App shell: desktop and Android

Both platforms run the same React UI in the same Rust crate
(`apps/desktop/src-tauri`). What only a desktop can do is compiled for desktops
only. Android is built from source and not released yet
([roadmap](../ROADMAP.md#phase-11--android)).

```mermaid
flowchart LR
    UI["React UI"] --> SHELL["App shell<br/>lib.rs · config.rs"]
    SHELL -->|"desktop only"| DESK["desktop.rs<br/>menu · updates · local API"]
    SHELL -->|"Android only"| PANIC["panic_report.rs<br/>panic line in the system log"]
    UI -->|"HTTPS"| API["Hosted or custom API"]
    DESK -.->|"Local, source checkout"| LOCAL["Local Node.js API"]
```

| | Desktop | Android |
|---|---|---|
| API | Hosted, custom or Local | Hosted or custom; settings that select Local are reported as an error |
| Commands the UI may call | `shared_commands!` and `desktop_commands!` | `shared_commands!` only: read the settings, save the server address |
| Provider keys in the app | Yes, for the local API | No |
| Menu, in-app updates | Yes | No |

`src/app_commands.rs` is the one list of commands, and `capabilities/` grants
them per platform. The build fails if the window gets more or fewer permissions
than its platform needs (`src/acl_check.rs`). How to add a command and how to
build the APK is in [development.md](../development.md#adding-a-tauri-command).

---

## Prompt guards

`agent/promptGuards.ts` wraps all user-controlled content before sending to models — escapes special characters, formats preference context blocks, and structures conversation history to prevent prompt injection. See [ADR 0001](../adr/0001-prompt-injection-guardrails.md) for the design rationale.

---

## Key design decisions

| Decision | Rationale |
|----------|----------|
| **One model for all graph nodes, chosen per role** | Consistent structured-JSON output across plan / extract / reflect / rank; each node keeps its own temperature (planner 0.2, extractor 0.1, reflector 0.15, ranker 0.35); provider and model come from `config/models.ts` (Scaleway `deepseek-v4-flash-0731` by default, ADR 0004) |
| **Optional async judge on Scaleway** | Keeps the LLM judge off the critical response path; never the research model and preferably another family, against self-evaluation bias; calibration uses the same call and model, so its result describes the production judge; eval can be added/removed without touching the graph |
| **Budget-aware graph** | Complete graph deadline and cancellation owned by `researchBudget.ts`; research stages preserve time for final ranking, whose retries share one cap |
| **Pluggable storage** | Abstract repository pattern allows SQLite → Turso swap without touching business logic |
| **Progressive auth** | Single-user deployments require no configuration; auth activates as users are added |
| **Dedup cache for Brave** | `BraveDedupCache` (Map) prevents redundant API calls within a single recommendation request |
| **Reflection as nested subgraph** | LangGraph subgraph encapsulates the reflection loop's own state and conditional edges cleanly, keeping the main graph linear |
| **Symmetric merge helpers** | `mergeExtractedCandidates` and `mergeVerifiedCandidates` follow the same contract (flat array → deduped array); reused across reflection rounds and as a defensive layer inside `formatEvidenceForPrompt` |
| **Defensive ranker dedup** | `formatEvidenceForPrompt` deduplicates `verifiedCandidates` with `mergeVerifiedCandidates` (artist identity, possible matches included) before building the LLM evidence block, regardless of upstream state |
| **One rule for artist identity** | `shared/schemas/src/artistIdentity.ts` decides whether two mentions name the same artist (same / possibly / different) for verification, dedupe, conversation memory, the eval metrics and the desktop's saved bands (#366) |
