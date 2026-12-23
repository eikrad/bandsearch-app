# Running and hosting the API

How to configure, host and operate the Bandsearch API: configuration,
storage, authentication, the closed-beta admin commands, Render, and the
privacy duties a deployment carries. Local development is in
[development.md](development.md); the design behind each part is in
[architecture/ARCHITECTURE.md](architecture/ARCHITECTURE.md).

## Configuration

All variables, with comments, are in [`.env.example`](../.env.example).
Required:

| Variable | Description |
|----------|-------------|
| `SCW_SECRET_KEY` | Scaleway Generative APIs, the only LLM provider; also enables the LLM judge |
| `BRAVE_API_KEY` | Brave Search, for finding candidate bands on the web |

Common optional variables:

| Variable | Default | Description |
|----------|---------|-------------|
| `SCW_MODEL` | `deepseek-v4-flash-0731` | Research model ([ADR 0004](adr/0004-llm-models-per-role-on-scaleway.md)) |
| `SCW_JUDGE_MODEL` | `gemma-4-26b-a4b-it` | LLM-as-judge model; must differ from the research model |
| `SCW_REASONING_EFFORT` / `SCW_JUDGE_REASONING_EFFORT` | `none` | Scaleway reasoning per role; `none` keeps calls fast. `gpt-oss-120b` needs `low` or higher |
| `SCW_BASE_URL` | `https://api.scaleway.ai/v1` | Project-scoped Scaleway endpoint, if you use one |
| `LLM_PROVIDER` | `scaleway` | `scaleway` is the only accepted value |
| `PORT` | `3001` | API port |
| `AUTH_MODE` | `progressive` | `enforced` closes the deployment ([Authentication](#authentication)) |
| `JWT_SECRET` | random, in memory | Set it so sessions survive a restart; required when `AUTH_MODE=enforced` |
| `REGISTRATION_OPEN` | `true` | `false` rejects every `POST /auth/register` |
| `PREFERENCE_STORE` | `sqlite` | `sqlite`, `memory`, `turso` or `turso-sync` ([Storage](#storage)) |
| `MUSICBRAINZ_EXTRACT_PATH` | — | Local MusicBrainz artist extract ([below](#musicbrainz-artist-extract)); unset, every lookup goes to the web service |
| `DATABASE_PATH` | `bandsearch.db` | SQLite file, as a plain path. The API refuses to start on a `file:` URI |
| `LASTFM_API_KEY` | — | Last.fm: similar artists, listener counts, tags, biographies, image fallback |
| `LANGSMITH_TRACING` / `LANGSMITH_API_KEY` | `false` / — | LangSmith tracing of every model call, for development. Leave it off on [servers with users](#privacy-and-transparency) |
| `RESEARCH_TIMEOUT_MS` | `180000` | Deadline for one search, ranking included; ranking keeps up to 20 s of it |
| `RESEARCH_TARGET_VERIFIED_CANDIDATES` | `8` | Verified bands wanted before reflection stops |
| `RESEARCH_MAX_INITIAL_SEARCHES` / `RESEARCH_MAX_REFLECTION_SEARCHES` / `RESEARCH_TOTAL_SEARCH_BUDGET` | `6` / `4` / `10` | Brave search caps for the first pass, for reflection, and in total |
| `CORS_ORIGIN` | `*` (`.env.example` sets `http://localhost:1420`) | Allowed browser origin for routes outside `/eval/*` |
| `EVAL_ENABLED` | `false` | [Live evaluation](#live-evaluation): records searches and has the judge score them. `true` or `false`; the API refuses to start on anything else |
| `EVAL_DASHBOARD_ENABLED` | `false` | Opens the password-protected `/eval/*` routes, which show what is recorded. Records nothing itself |
| `EVAL_DASHBOARD_PASSWORD` | — | Operator password you generate, required for all `/eval/*` routes |
| `EVAL_RETENTION_DAYS` | `90` | How long recommendation events and their scores are kept, also after evaluation is switched off ([retention](#retention-of-quality-records)). A whole number from 1 to 36500 in plain digits; blank means 90, and the API refuses to start on anything else |

## Storage

`PREFERENCE_STORE` selects the database for **all** account data, despite its
name: saved bands, artist groups, users, invites, chat sessions and
recommendation feedback. Account export and deletion cover that one database.
If the selected backend cannot be opened, the server refuses to start rather
than falling back to another store.

| `PREFERENCE_STORE` | Description |
|--------------------|-------------|
| `sqlite` (default) | Local file (`DATABASE_PATH`), zero-config |
| `memory` | In-process only, lost on restart; account export and deletion report unavailable |
| `turso` | Turso cloud database (`TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`); every statement goes over the network |
| `turso-sync` | Local replica (`TURSO_SYNC_PATH`) synced with Turso Cloud; reads and writes stay local, so it keeps working offline |

Eval telemetry does not live on Turso yet: with `EVAL_ENABLED=true` it goes to
the local SQLite file at `DATABASE_PATH` (in memory for a memory install). On
Render that file is lost with every deploy. Keeping the records in the account
database is planned and not built ([#248](https://github.com/eikrad/bandsearch-app/issues/248)).
With evaluation off the server records no live quality data, but still
deletes [expired records](#retention-of-quality-records) from that file.
Recommendation feedback (`POST /recommendations/:eventId/feedback`) is account
data, works with the dashboard off, takes its owner from the authenticated
identity and is kept for 90 days.

Apply pending migrations before deploying a new API version to Turso or a
ledger-managed SQLite database. Migration
`007_chat_cards.sql` adds storage for recommendation cards on chat messages.
Migration `008_chat_renamed_at.sql` records which chat names the user chose
(#374); without it, on `turso` and `turso-sync` alike, the list of past chats
fails, the last chat is not restored at launch, and renaming fails.
Migration `009_chat_references.sql` adds the nullable saved-band ID list on
chat sessions. Apply it before the API starts accepting new chat questions.
Migration `010_eval_opt_out.sql` adds `users.eval_opted_out_at` (NULL allows
automatic quality checks). Until it has run on Turso, searches made with an account
are never checked: a choice the server cannot read counts as no. Run `npm run migrate` for ledger-managed SQLite or
the Turso command below for both Turso modes. Verify that sync replicas have
the column before serving traffic. Older versions ignore opt-outs. Keep
`EVAL_ENABLED=false` during mixed-version rollout and rollback (up to 0.5.1 the
switch was `EVAL_DASHBOARD_ENABLED`, so keep that off too),
and keep the column when rolling back.

Nothing runs migrations on Render, which deploys as soon as `main` moves, so run
them before you merge `staging` into `main`.
Run the migrations with the following command:

```bash
TURSO_DATABASE_URL=... TURSO_AUTH_TOKEN=... npm run migrate:turso --workspace @bandsearch/api
```

Both migrate commands read the repo-root `.env`, as the server does, so the
variables can live there instead. The command picks the database, never the
environment: `migrate:turso` runs against `TURSO_DATABASE_URL` and stops if it
is unset, and `migrate` runs against the local SQLite file at `DATABASE_PATH`
(resolved against the repo root) even when a Turso URL is configured. A database
that already has tables but no `schema_migrations` ledger is refused unchanged,
because migrate cannot tell which migrations it already has. A local SQLite file
the server created is one of these, and it needs no migration: the server brings
its schema up at start.

### MusicBrainz artist extract

A local, read-only SQLite copy of the MusicBrainz artist facts the search reads
(name, aliases, country, life span, tags, genres, band members): about 530 MB
for 3 million artists, answering a lookup of 50 names in milliseconds instead
of one web request a second (3.5 ms on a Render free instance, 94 ms just after
it woke up).

- With `MUSICBRAINZ_EXTRACT_PATH` set, verification asks the extract first and
  the web service only for the names it misses, aliases included: those may
  have been added since the dump. Artist lookups by id (genre groups) work the
  same way. Artist search (`/artists/search`) and the eval's tag and member
  lookups stay on the web service.
- A configured path whose file is missing stops the server at startup.
- Names are indexed by the artist identity rule (`foldArtistName`). When that
  rule changes, the workflow rebuilds the extract; until the next deploy picks
  it up, names the old index misses go to the web service, slower but right.

- Built from the JSON dump (`artist.tar.xz`) by
  `npx tsx services/api/scripts/build-musicbrainz-extract.ts <artist.tar.xz> <out.sqlite>`.
- The `MusicBrainz extract` workflow rebuilds it once a month and publishes it,
  gzipped, as a release asset: tag `musicbrainz-extract` from `main`,
  `musicbrainz-extract-preview` from other branches that change the builder.
  Both are prereleases, so `releases/latest` keeps pointing at the app.
- MusicBrainz data is CC0, according to the dump's `COPYING`.

## Authentication

Local accounts (bcrypt passwords, 30-day JWTs) in one of two modes, chosen by
`AUTH_MODE`.

### `progressive` (default, personal installs)

| Users registered | Behaviour |
|------------------|-----------|
| 0 | Pass-through: every request is accepted without a token |
| 1 | Auto-attach: requests belong to the single user, even without a valid token |
| ≥ 2 | `Authorization: Bearer <token>` required for preference endpoints |

Anyone who can reach the URL can register. Do not expose this mode to the
internet.

### `enforced` (closed beta, set by `render.yaml`)

For a hosted deployment with a known set of testers
([ADR 0005](adr/0005-closed-beta-via-email-bound-invites.md)):

- Every protected request needs a valid token for a user that exists and is not
  disabled. `/artists/*` is protected too; `/health`, `/version` and `/auth/*`
  stay public.
- `JWT_SECRET` is required; the server refuses to start without it.
- `POST /auth/register` needs an `inviteCode`: bound to one email address,
  single-use, valid for 14 days. Any invalid code gets the same
  `403 invite_invalid`. The email address is **not verified**; the code is the
  secret, and the binding makes a forwarded code useless to anyone else.
- `GET /auth/status` reports `authMode` and `inviteRequired`; the app shows an
  invite-code field accordingly.

In both modes, `/auth/register`, `/auth/login` and `/auth/reset-password` are
limited to 20 requests per 15 minutes per client IP, and
`REGISTRATION_OPEN=false` closes registration completely. Registering returns a
token and a **recovery code**, the only way to reset a forgotten password.

### Live evaluation

Two switches, both off by default and independent of each other:

- `EVAL_ENABLED=true` records each finished search and has the judge score it,
  unless the account [opted out](#privacy-and-transparency).
- `EVAL_DASHBOARD_ENABLED=true` opens the eval routes, which show what is
  recorded. Off, they return 404. On its own it shows earlier records and adds
  none.

**Upgrading from 0.5.1 or earlier:** `EVAL_DASHBOARD_ENABLED=true` used to record
as well. It no longer does. Set `EVAL_ENABLED=true` to keep recording; until you
set it either way, the API logs a reminder at startup.

A judge call that takes longer than 60 seconds is ended, and a restart loses the
call it interrupts: the search then stays recorded without judge scores. A failed
call is logged with a reason (`timeout`, `http_429`, `unreadable_answer`), never
with the search or the judge's words.

To use the dashboard, generate a unique password in a password manager, set
`EVAL_DASHBOARD_PASSWORD` as a server secret and enable the dashboard. Restart
the API after changing any of these settings. Use HTTPS beyond loopback and keep
Authorization headers out of proxy logs.

Open `/eval/dashboard` and enter `eval` and the password **at the browser
prompt**. Any username works. The browser reuses the login for the page's two
scripts and its metrics and events requests. A URL such as
`https://eval:password@host/eval/dashboard` can load the page but both
fetches fail with “Request cannot be constructed from a URL that includes
credentials”. URLs also expose secrets in history and logs. For scripts,
supply Basic auth on every request. To enter the password interactively,
run `curl --user eval https://host/eval/metrics`. Responses use `no-store`,
but the browser may remember the login.

`GET /eval/events` returns the 50 newest searches. Pass `?limit=` with a whole
number in plain digits for more or fewer; above 200 you get 200. Zero, negative,
fractional, empty, exponent (`1e2`), hexadecimal and repeated values answer 400.

The page shows stored texts, such as searches, as plain text. Its script
policy allows only the API's own `/eval/dashboard.js` and `/eval/chart.js`, so
it needs no CDN and markup in a search cannot run (#434). With the dashboard
enabled, Node prints one `ExperimentalWarning` about `stripTypeScriptTypes` at
startup. It is expected: the server turns the page's TypeScript into JavaScript.

A missing or blank password triggers a startup warning and locks all seven
routes with 401, even locally. It does not stop recording and scoring; only
`EVAL_ENABLED=false` does. Enforced account auth refuses to start without
`JWT_SECRET` because it cannot enforce account access. Here the API can deny
every eval request and keep unrelated searches running. Neither progressive
account access nor a valid account token grants dashboard access.

Eval routes send no CORS headers, regardless of `CORS_ORIGIN`. A page on
another origin cannot read the responses or send password guesses with an
Authorization header. Baseline creation requires JSON, so a simple browser
form cannot create a snapshot.

All seven routes share a limit of 20 failed credential attempts per IP per
15 minutes, separate from account login. Requests without credentials and
completed requests with valid credentials do not count. An aborted attempt
counts even with the right password, and a valid request counts while it is
still running: more than 20 at once from one IP get 429. One page load sends
five. Once the allowance runs out, everyone sharing that IP gets 429 on further
attempts until reset.

Counters are local to one API process and reset on restart. The server trusts
one proxy hop, as on Render. Non-browser clients reaching the API directly
can spoof `X-Forwarded-For` to bypass the limit. Use a unique password you
generate and restrict network access to the eval routes.

### Administering a closed beta

There is no admin UI or endpoint: the admin is whoever holds the database
credentials. The commands use the same database as the server (Turso when
`PREFERENCE_STORE` is `turso` or `turso-sync`, otherwise the local SQLite file):

```bash
npm run invite:create --workspace @bandsearch/api -- --email tester@example.com [--days 14]   # prints the code once
npm run invite:list   --workspace @bandsearch/api
npm run invite:revoke --workspace @bandsearch/api -- --email tester@example.com
npm run user:disable  --workspace @bandsearch/api -- --email tester@example.com   # locks them out on their next request
npm run user:enable   --workspace @bandsearch/api -- --email tester@example.com
npm run feedback:list --workspace @bandsearch/api -- [--days 7] [--json]       # what testers said about their recommendations
```

Only the SHA-256 hash of an invite code is stored, so a lost code cannot be
shown again: revoke it and issue a new one. `feedback:list` prints the
recommendation feedback of the last N days (7 by default) with the tester's
address, the query, mode, obscurity target and the bands shown; `--json` gives
the rows for a script.

## Hosting on Render

`render.yaml` configures a [Render](https://render.com) Web Service
(`bandsearch-api`, Node, Frankfurt, free plan, `npm start`, health check
`/health`) that deploys from `main`, with `PREFERENCE_STORE=turso`,
`AUTH_MODE=enforced` and live evaluation and its dashboard off. Render takes the Node version
from `.nvmrc`.

1. Create a Turso database and run `npm run migrate:turso` against it (above).
2. Set the secrets in the Render dashboard (they are not synced from
   `render.yaml`): `SCW_SECRET_KEY` (a key of its own), `BRAVE_API_KEY`,
   `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN`, `JWT_SECRET`.
3. Create your first invite (`npm run invite:create`, with the Turso variables
   set) and register with it.
4. Desktop uses `https://bandsearch-api.onrender.com` by default. For another
   deployment choose a custom API URL in Settings before signing in.
5. The build downloads the [MusicBrainz artist extract](#musicbrainz-artist-extract)
   from the `musicbrainz-extract` release, which the `MusicBrainz extract`
   workflow publishes from `main`. Until it exists the build fails and Render
   keeps the running version: on the first deploy, let the workflow finish (or
   run it from the Actions tab), then redeploy.

**Release order for #238.** Confirm the API change is live on Render before
publishing the desktop release. Saved Artists transfers use
`POST /preferences/import`, which accepts JSON up to 5 MiB and responds
with 413 for larger files. The other routes retain the 32 KiB limit.
The desktop release notes should mention the new default, fresh sign-in and
[local recovery and transfer steps](../README.md#desktop).

**Free-plan limits:** the service spins down after 15 minutes without traffic,
so the first request after a pause can take over a minute, and there is no SLA.
The desktop app wakes a hosted API when the user comes back and keeps it awake
while the app is in use. The Starter plan removes the cold start
([ADR 0003](adr/0003-android-hosting-render-over-fly.md) explains why the
project stays on the free plan for now).

Search jobs live in the server's memory: a restart or redeploy loses running
searches, and the app then reports the search as lost and offers Retry
([ADR 0006](adr/0006-search-jobs-survive-the-client.md)).

## Privacy and transparency

Bandsearch is a minimal-risk AI system under the EU AI Act, and the
transparency duty in Art. 50 applies to it. The chat composer permanently
states that an EU-hosted language model (Scaleway, France) writes the
recommendations, and each recommendation carries an "AI-generated, not
human-curated" caption. Recommendation cards carry `data-ai-generated="true"`,
and a finished search returns `aiGenerated`, `generatedAt`, `pipelineVersion`
and the generating `model` in its `meta`.

When you host Bandsearch for other people outside purely personal or household
use, you are the data controller for their information. Before inviting them,
give them your name and a monitored email address, for example in the invitation.
Explain your lawful basis, handle requests to access, correct or erase data, and
notify the supervisory authority and affected people of breaches when required.
The API logs a reminder when registration takes the instance from one account to
two. Creating the second account with the operator CLI prints the same reminder.
[European Commission guidance on controller obligations](https://commission.europa.eu/law/law-topic/data-protection/information-business-and-organisations/obligations_en)

The privacy policy is `apps/desktop/src/ui/privacyPolicyText.ts`, shown in the
app at `#/privacy` and linked from **Settings → Privacy & data**. It names every
processor that receives data (Render, Scaleway, Brave Search, MusicBrainz, optional
Last.fm and Turso), the lawful basis, retention periods and how to exercise
your rights. The Settings controls use these account routes.

| Endpoint | Purpose |
|----------|---------|
| `GET /account/eval-telemetry`, `PUT /account/eval-telemetry` | Read or change automatic quality checks for the authenticated account. PUT takes exactly `{"allowed":false}` or `{"allowed":true}`. Both return the saved choice, even with live evaluation off. |
| `GET /account/export` | Art. 15/20 account data (profile including `evalOptedOutAt`, saved bands, groups, chat sessions with messages and recommendation cards, feedback) |
| `POST /account/delete` | Art. 17: erases every user-scoped row, password-confirmed |

The server reads the account once when a search finishes. A check already
started can finish. A second server sharing the Turso database may see an
older choice until replicas sync. A memory deployment loses the choice along
with the account on restart. Earlier events and scores remain outside account
export and deletion until the [purge](#retention-of-quality-records) (90 days by
default). A chat ID or batch ID may link them to an account.

Leave `LANGSMITH_TRACING` off on servers with users; `render.yaml` sets it to
`false`. Traces carry the full prompts, so LangSmith receives every search text
and chat context, and with live evaluation the judge's prompts as well. The
privacy policy does not name LangSmith.

That line in `render.yaml` does not switch off the other names: LangChain also
traces when `LANGSMITH_TRACING_V2`, `LANGCHAIN_TRACING_V2` or
`LANGCHAIN_TRACING` is `true`, so remove any of them from the Render dashboard.
`LANGCHAIN_VERBOSE=true` sends nothing to LangSmith but prints every prompt to
the server log; leave it off too. The API warns at startup and names each of
these variables that is on, with or without live evaluation.

Leave `EVAL_REPLAY_DIR` unset on servers with users. It can record requests
before the account check. Restrict [live evaluation](#live-evaluation) to
trusted operators. The same password protects the page, search texts and
scores, metrics, baseline list and baseline creation.

The written records behind the policy are in `docs/privacy/`: the
[AI literacy note](privacy/ai-literacy.md) (AI Act Art. 4; read it before you
operate a deployment), the [DPIA screening](privacy/dpia-screening-2026-12-14.md)
(GDPR Art. 35) and the [processor terms check](privacy/processor-terms-check-2026-12-14.md).
Redo the screening when one of its listed triggers happens, for example when
signup opens beyond invitations.

Erasure deletes from every table in `USER_SCOPED_TABLES`
(`services/api/src/privacy/userDataStore.ts`) in one transaction; a schema test
checks that every table with a `user_id` column is on that list. Data flows
per provider are mapped in
[architecture/2026-08-30-data-flow-and-eu-residency.md](architecture/2026-08-30-data-flow-and-eu-residency.md)
(a dated snapshot).

### Retention of quality records

The API deletes recommendation events older than `EVAL_RETENTION_DAYS`, with
their scores, at startup and then daily. This applies whether evaluation is on
or off, to the SQLite file at `DATABASE_PATH`. With evaluation off the purge
itself creates neither that file nor eval tables. With `PREFERENCE_STORE=sqlite`
the account data still creates the file. Baselines are kept: they hold aggregate
metrics and a label the operator types freely, so keep personal data out of it.

- **Before you upgrade:** earlier versions stopped deleting once evaluation was
  switched off. The first start of this version deletes those overdue records,
  and that cannot be undone. Keeping them longer needs a documented purpose and
  a disclosure to your users, not just a higher number.
- **A period other than 90 days:** the privacy policy in the app states the
  default. If yours differs materially, tell your users the actual period.
- **Several processes on one file** need the same `EVAL_RETENTION_DAYS`. The
  shortest period that any of them applies wins.
- **Permissions:** the API must be able to write to the file and its directory.
  A purge that fails is logged with `"component":"eval_retention"` and an error
  code, and tried again the next day. The API keeps running.
- **`EVAL_DATABASE_NOT_RECOGNISED`:** the purge deletes nothing unless the eval
  tables have the columns, declared types, `NOT NULL` settings, primary keys and
  foreign keys of a known eval version. It also refuses triggers on them and any
  other table that refers to them. Indexes, unique constraints and default values
  are not compared. Check that `DATABASE_PATH` is the right file. Otherwise undo
  the change to the tables, or delete the expired records by hand.
- **`EVAL_DATES_INVALID`:** the purge deletes nothing while an event has a date
  that is not written like `2026-12-23T08:30:00.000Z`. This lists such events:

  ```sql
  SELECT id, created_at FROM recommendation_events
  WHERE created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', created_at);
  ```

  Correct their `created_at`, or delete them after their rows in
  `band_eval_scores` and, in old files, `recommendation_feedback`. Stop the API
  and back up the file first, and delete the backup afterwards. The dates of
  scores do not matter: scores go with their event.
- **Feedback in old eval files:** until #307, `recommendation_feedback` was an
  eval table with five columns (`id`, `event_id`, `user_id`, `feedback_type`,
  `created_at`). Those rows go with their event. If an earlier version already
  deleted the event, they go by their own `created_at`. An unreadable date on
  such a row also causes `EVAL_DATES_INVALID`, and this lists them to correct or
  delete:

  ```sql
  SELECT id, created_at FROM recommendation_feedback
  WHERE event_id NOT IN (SELECT id FROM recommendation_events WHERE id IS NOT NULL)
    AND created_at IS NOT strftime('%Y-%m-%dT%H:%M:%fZ', created_at);
  ```

  Today's feedback table is account data with a retention of its own. This
  purge leaves it alone.
- **Large backlogs:** the deletion runs in one go and can hold up requests while
  it lasts. If a first start has very many overdue records, plan it for a quiet
  time.
- **`turso-sync`:** `DATABASE_PATH` and `TURSO_SYNC_PATH` must lead to different
  files. With evaluation off the purge refuses to open the replica and logs it.

Some copies are out of its reach and need cleaning up by hand: a file at an
earlier `DATABASE_PATH`, the file left behind when you switch to
`PREFERENCE_STORE=memory` (a memory install touches no file), backups, and
recordings in `EVAL_REPLAY_DIR`.

Deletion from the disk can lag behind. `secure_delete` overwrites deleted
content in the pages SQLite changes. In write-ahead log mode, though, the text
can stay readable in the main file until a checkpoint completes, and an open
reader can delay that. The `-wal` file can keep it even after a complete
checkpoint, until those frames are overwritten or the file is truncated or
removed. A file written by an earlier version can also keep a few fragments
until SQLite reuses the space. Physical erasure across all SQLite stores is
tracked in [#438](https://github.com/eikrad/bandsearch-app/issues/438).
