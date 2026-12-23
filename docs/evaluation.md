# Offline evaluation: golden runs and dashboard

How to measure recommendation quality outside live traffic. The online eval layer (tiers, tables, live dashboard) is described in [architecture/ARCHITECTURE.md](architecture/ARCHITECTURE.md#evaluation-layer).


The golden set (`services/eval/golden-set.json`) is the regression check for
recommendation quality. Start the API (`npm run dev` or the desktop
sidecar), then:

```bash
npm run golden -w services/eval -- --label baseline --repeat 3   # three runs of one setup
npm run dashboard -w services/eval                               # rebuild the dashboard on its own
```

For comparing models, start the API **and** the runner with `EVAL_REPLAY_DIR`
(e.g. `services/eval/replay`): Brave, MusicBrainz and Last.fm answers are
recorded on first use and replayed afterwards, so every model sees the same
search data and repeat runs skip MusicBrainz's 1 req/s limit. LLM calls always
run live. Coverage uses MusicBrainz tags and, for bands without any, Last.fm
listener tags (`LASTFM_API_KEY`). Some golden queries carry hard
**constraints** — "from Iceland", "formed after 2015", "shares a member with
Alcest" — that the runner checks against MusicBrainz with plain code, no LLM
involved.

Every run appends one line to `services/eval/history/golden-runs.jsonl`
(committed): git commit, the model the API reported, and per query the
status, `nuggetCoverage@8`, `antiBandRate@8`, latency and top 8. Anti-bands
and the top-8 overlap tell bands apart by the search's own artist identity, so
"Cure" counts against the anti-band "The Cure" (#366, metrics version 6). It then
rewrites `services/eval/reports/dashboard.html` (gitignored), a self-contained
page that compares each run with the latest run labelled `baseline` and with
the previous run: flipped queries with a sign test, how much the top 8 changed
against the noise floor of repeat runs, and changed settings. Its **Setups**
section groups repeats of one configuration and compares each setup with the
baseline's per query, with a 95% interval (paired bootstrap); only differences
outside the noise are highlighted.

Recommendations carry retrieved `evidenceUrls` and the nullable Last.fm
`listenerCount` observed during search through the API response. Production eval
and golden runs use these fields directly; source labels remain in
`sourceSignals`. This changes citation support and judge context (metrics
version 7), so version 6 judge and golden scores are not directly comparable.
Record a new `baseline` after this change.

The judge is checked the same way: `npm run calibrate -w services/eval` scores
the 25 hand-labelled examples and 21 directional checks with the configured
judge (`--judge <model>` compares candidates) and appends the agreement to
`services/eval/history/judge-runs.jsonl`.

The judge also applies the **reply language** rule: a why written in another
language than the query scores low on evidence quality, and the golden set has
German and Danish queries for it (#329, metrics version 4). Judge scores from
before that change are not comparable with later ones; the dashboard marks the
version change, and a new `baseline` has to be recorded.

A run on uncommitted tracked files is refused unless `--allow-dirty` is given;
`--no-history` skips recording. `BANDSEARCH_API_URL` points the runner at
another deployment, `BANDSEARCH_API_TOKEN` authenticates against one with more
than one account. The [live dashboard](deployment.md#live-evaluation) at
`GET /eval/dashboard` shows scores from real requests. It and its JSON routes
return 404 unless `EVAL_DASHBOARD_ENABLED=true`. All require HTTP Basic auth
with `EVAL_DASHBOARD_PASSWORD`. Without a configured password they return 401.

Live evaluation cannot tell a golden query from a user's search. Leave
`EVAL_ENABLED` off on the API you run golden queries against, or run them with an
account that turned off automatic quality checks in Settings. Otherwise they are
recorded and judged as live traffic.

## How follow-ups are routed

`npm run routing -w services/eval -- --repeat 3` asks the production turn router
(search, pick or answer, see
[conversation turns](architecture/ARCHITECTURE.md#conversation-turns)) about the
labelled messages in `services/eval/turn-routing-set.json`. The prompt was tuned
on the first conversation; the second is held out, so add new failures to the
first and keep the second for checking. A needless search only costs time; a
wrong pick or answer gives the user the wrong thing, so they are counted apart.
2026-11-22, `deepseek-v4-flash-0731`: 72 of 72 and 60 of 60 right, median 0.3 s.
