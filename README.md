# Bandsearch

[![CI](https://github.com/eikrad/bandsearch-app/actions/workflows/ci.yml/badge.svg)](https://github.com/eikrad/bandsearch-app/actions/workflows/ci.yml)
![Status: Alpha](https://img.shields.io/badge/status-alpha-orange)
[![Release](https://img.shields.io/github/v/release/eikrad/bandsearch-app?include_prereleases)](https://github.com/eikrad/bandsearch-app/releases)

AI-powered music recommendations for niche and lesser-known artists. Describe bands you love, and Bandsearch surfaces similar but lesser-known picks — verified against MusicBrainz and ranked by a language model hosted in the EU (Scaleway).

Bandsearch is a chat-style desktop app (Linux, Windows, macOS) backed by a Node.js API that you can run locally or host yourself. It is in **alpha**: usable, actively developed, and still changing.

## What it does

- **Finds the small bands** — you name bands or describe a sound; a language model plans targeted web searches (Brave) and reads Last.fm's similar-artist lists to collect candidates.
- **Checks every suggestion** — each band is verified against a real MusicBrainz record before it is shown, and each pick comes with a short explanation and the sources behind it.
- **Lets you choose how obscure** — *Cult Following*, *Underground* or *Truly Obscure*, each a range of Last.fm listeners.
- **Holds a conversation** — ask for more from the bands a search already found, or ask about a card by its position. Even after a restart, a saved chat remembers every band it has shown and skips them in the next search.
- **Remembers your taste** — save bands, rate them, add categories and notes, and group them; preference-aware searches take your saved bands into account.
- **Reopens your latest chat** with its messages and recommendation cards, even on another device signed into the same account. New chat starts clean. Choose saved bands in the empty composer to use just those bands as style references for the whole chat, including after reopening.
- **Keeps your past chats** — the Chats list shows each one with its name and date; open one to see it as it was, cards included, rename it (it is named from its first question until you do, on every device), or delete it (with 8 seconds to undo). A search stays with the chat it was asked in while you look at another.
- **Keeps searching when you leave** — return to chat to pick up the same search. If the search was lost, Retry asks the question again with your current settings.
- **Speaks your language** — the app is available in English, German and Danish, and the chat replies in the language you write in. Parts of the chat screen and the privacy policy are still in English only.
- **Your data, your choice** — the hosted service uses Turso. A local API uses SQLite by default. Export or delete your account from Settings.

## How it works

```mermaid
flowchart LR
    You(["You"]) --> App["Desktop app<br/>Tauri + React"]
    App --> API["Bandsearch API<br/>Node.js + Express"]
    API --> LLM["Language model<br/>Scaleway"]
    API --> Web["Brave Search<br/>Last.fm"]
    API --> MB["MusicBrainz"]
    API --> DB[("SQLite or Turso")]
```

The desktop app connects to the hosted API by default. A new search follows these steps.

```mermaid
flowchart TD
    Q["Your message"] --> Plan["Plan searches<br/>(language model)"]
    Plan --> Find["Collect candidates<br/>Last.fm, then web search if needed"]
    Find --> Verify["Verify bands<br/>MusicBrainz"]
    Verify --> Enough{"Enough good<br/>candidates?"}
    Enough -- "no" --> Find
    Enough -- "yes" --> Rank["Rank and explain<br/>(language model)"]
    Rank --> Answer["Recommendations<br/>with sources"]
```

Each recommendation batch gets an ID so feedback and quality scores can refer to the same set of bands. An answer in words carries no batch ID.

The full pipeline, its state and its limits are described in [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md).

## Quick start

### Desktop

Download an [installer](https://github.com/eikrad/bandsearch-app/releases) for Linux, Windows or macOS. Windows and Linux offer one-click updates.

Bandsearch connects to `https://bandsearch-api.onrender.com`. An idle server can take over a minute to wake. Sign in, or create an account with the email address and code from your invitation. No personal provider keys are needed. You can open **Settings** from sign-in or a failed connection and choose a trusted custom server.

**Upgrading from a local installation?** A blank endpoint now selects Hosted. A saved custom address still wins. Sign in again after upgrading or changing servers. Your local database and keys stay on disk. Accounts are separate and nothing is uploaded automatically. Changing servers reloads the window and discards unsent text.

**Local** is available when running from a [source checkout](docs/development.md#desktop-app-tauri). Installers do not contain the API.

**Android** has no release yet. The app shell can be [built from source](docs/development.md#android-app).

To copy saved artists to the hosted service, follow these steps.

1. Run the app from the original checkout and select **Settings → Use Local**.
2. Sign in if prompted and choose **Saved Artists → Export**.
3. Switch to **Settings → Use Hosted**, sign in and import `bandsearch-artists.json` in Saved Artists.

Import sends the file to the selected server (up to 5 MiB), skips existing artists and leaves groups and chats behind. Imported notes are stored but do not influence recommendations. The account archive from **Export my data** cannot be imported.

### Running your own API

You need **Node.js 26.15.0+** (see `.nvmrc`), npm, a [Scaleway Generative APIs](https://www.scaleway.com/en/generative-apis/) key and a [Brave Search API](https://brave.com/search/api/) key.

```bash
git clone https://github.com/eikrad/bandsearch-app
cd bandsearch-app
npm install
cp .env.example .env        # add SCW_SECRET_KEY and BRAVE_API_KEY
npm run dev                 # API on http://localhost:3001
```

Ask it something:

```bash
curl -X POST http://localhost:3001/recommendations \
  -H "content-type: application/json" \
  -d '{"query": "I like Alcest and Agalloch"}'
```

For desktop development, see [the Tauri setup guide](docs/development.md#desktop-app-tauri). Stop any standalone API on the same port before selecting Local.

## Configuration

Configure a self-hosted API with environment variables. [`.env.example`](.env.example) lists them all with comments; only `SCW_SECRET_KEY` and `BRAVE_API_KEY` are required. Useful optional ones:

- `LASTFM_API_KEY` — Last.fm similar artists, listener counts and biographies (better obscurity targeting)
- `PREFERENCE_STORE` — `sqlite` (default), `memory`, `turso` or `turso-sync`
- `AUTH_MODE` — `progressive` (default, personal use) or `enforced` (closed, invite-only deployment)
- [Live evaluation](docs/deployment.md#live-evaluation) is off by default. `EVAL_ENABLED=true` records and scores searches; `EVAL_DASHBOARD_ENABLED=true` opens the dashboard and its JSON routes, which all require `EVAL_DASHBOARD_PASSWORD` via HTTP Basic auth.
- `MUSICBRAINZ_EXTRACT_PATH` — the local MusicBrainz artist extract, so verification no longer waits for the web service ([docs/deployment.md](docs/deployment.md#musicbrainz-artist-extract))

The full table, storage backends, authentication modes and hosting on Render are in [docs/deployment.md](docs/deployment.md).
The [desktop verification record](docs/ROADMAP.md#render-verification) covers the hosted login, recommendations and persistence after restart.

## Project structure

```
apps/desktop/     Tauri + React app: desktop, and an unreleased Android build
services/api/     Express API with the LangGraph research pipeline
services/eval/    golden dataset, eval runner, run history and dashboard
shared/schemas/   shared TypeScript contracts (API shapes, artist identity)
tests/e2e/        Playwright end-to-end tests
docs/             architecture, decisions, guides and roadmap
```

**Tech stack:** TypeScript throughout · Express · LangGraph / LangChain · Scaleway Generative APIs · Brave Search · MusicBrainz · Last.fm · Tauri v2 (Rust) + React · SQLite / Turso.

## Documentation

| Read this | For |
|-----------|-----|
| [docs/README.md](docs/README.md) | Index of all documentation |
| [docs/development.md](docs/development.md) | Local setup, desktop app, Android build, tests, translations |
| [docs/deployment.md](docs/deployment.md) | Configuration, storage, auth, hosting, privacy |
| [docs/architecture/ARCHITECTURE.md](docs/architecture/ARCHITECTURE.md) | How the system works |
| [docs/evaluation.md](docs/evaluation.md) | Measuring recommendation quality |
| [docs/releasing.md](docs/releasing.md) | Versions, releases and in-app updates |
| [Android v1 test strategy](docs/superpowers/plans/2026-08-30-android.md#android-v1-test-strategy) | Planned checks for the Android closed beta |
| [docs/ROADMAP.md](docs/ROADMAP.md) | What is done and what comes next |
| [CONTEXT.md](CONTEXT.md) | Glossary of the project's terms |

## Privacy

Self-hosters sharing an instance should give users a monitored privacy contact before inviting them.

In **Settings → Privacy & data**, clear **Allow automatic quality checks** to
stop the server recording and scoring new recommendations for your account.
This also stops the optional second AI model from judging those batches.
The choice follows your account. Earlier quality records stay until the usual
[purge](docs/deployment.md#retention-of-quality-records) (90 days by default). Feedback you choose to send is still stored.

By default Render receives API requests and Turso stores account data and chats. Your search text goes to Scaleway (language model, hosted in France) and Brave Search; only artist names go to MusicBrainz and, if enabled, Last.fm. Recommendations are marked as AI-generated. The privacy policy is in the app under **Settings → Privacy & data**; details are in [docs/deployment.md](docs/deployment.md#privacy-and-transparency). The AI literacy note, the DPIA screening and the processor terms check are in [docs/privacy/](docs/privacy/ai-literacy.md).

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) (branching, checks, Conventional Commits) and the [Code of Conduct](CODE_OF_CONDUCT.md). Report security issues privately as described in [SECURITY.md](SECURITY.md), not as public issues.

## Acknowledgements

- [MusicBrainz](https://musicbrainz.org) — open music encyclopedia for artist metadata (CC0 1.0)
- [Scaleway Generative APIs](https://www.scaleway.com/en/generative-apis/) — EU-hosted models for recommendations (DeepSeek V4 Flash) and the quality judge (Gemma 4)
- [Brave Search](https://brave.com/search/api/) — web search for niche artist discovery
- [Last.fm](https://www.last.fm/api) — similar artists and listener counts
- [LangChain / LangGraph](https://www.langchain.com) — structure for the model calls and the research pipeline
- [Tauri](https://tauri.app) — the native desktop shell

## License

Apache 2.0 — see [LICENSE](LICENSE).
