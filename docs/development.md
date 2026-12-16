# Development guide

Everything you need to work on Bandsearch locally beyond the README's quick
start: the desktop app, calling the API by hand, checks, translations and
golden runs. Hosting and operating the API is in [deployment.md](deployment.md).

## Prerequisites

- Node.js 26.15.0+ (the version in `.nvmrc`) and npm. npm is the only package
  manager: `package-lock.json` is the one lockfile, and `devEngines` in
  `package.json` refuses other package managers.
- A Scaleway Generative APIs key (`SCW_SECRET_KEY`) and a Brave Search API key
  (`BRAVE_API_KEY`). The API refuses to start without either.
- For `npm run lint` (and so `npm run ci` and the pre-commit hook): `ruff` and
  `black`, from a repo-local `.venv` or on the `PATH` (`scripts/lint-py.sh`).
  They check the placeholder `main.py`/`pyproject.toml`, which are not part of
  the application.
- For the desktop app: [Rust](https://rustup.rs) and the platform build tools
  below.

## Running the API

```bash
npm install
cp .env.example .env        # add SCW_SECRET_KEY and BRAVE_API_KEY
npm run dev                 # http://localhost:3001
```

Account data goes to `bandsearch.db` (SQLite) by default; see
[deployment.md § Storage](deployment.md#storage) for the other backends.

### Calling it by hand

The simplest call holds the request open until the answer is ready:

```bash
curl -X POST http://localhost:3001/recommendations \
  -H "content-type: application/json" \
  -d '{"query": "I like Alcest and Agalloch"}'
```

The app instead starts a **search job** and follows it, which survives a
dropped connection ([ARCHITECTURE.md § Search jobs](architecture/ARCHITECTURE.md#search-jobs)):

```bash
curl -X POST http://localhost:3001/recommendations/jobs \
  -H "content-type: application/json" \
  -d '{"query": "I like Alcest and Agalloch"}'          # → {"jobId":"…"}
curl -N -H "accept: text/event-stream" http://localhost:3001/recommendations/jobs/<jobId>
```

When all 200 job slots are running, a search from another user is refused with
`503 search_capacity_exceeded`; retry later. Replacing your own running search
stays possible.

## Desktop app (Tauri)

```bash
npm run desktop             # opens a native window and starts the API itself
```

Tauri expects a Node sidecar next to the Rust crate (`bundle.externalBin`). For
local development, link your system Node once (the file is gitignored):

```bash
# Linux / macOS — the host triple comes from: rustc -vV | grep ^host
ln -sf "$(which node)" apps/desktop/src-tauri/binaries/node-$(rustc -vV | sed -n 's/^host: //p')
```

On Windows, copy `node.exe` to
`apps/desktop/src-tauri/binaries/node-x86_64-pc-windows-msvc.exe` instead.

### Platform prerequisites

**Linux:**

```bash
# Arch / Manjaro
sudo pacman -S webkit2gtk-4.1 libappindicator-gtk3 librsvg

# Debian / Ubuntu
sudo apt install libwebkit2gtk-4.1-dev libappindicator3-dev librsvg2-dev patchelf
```

**macOS:** Xcode Command Line Tools (`xcode-select --install`).

**Windows:** [Visual Studio Build Tools](https://visualstudio.microsoft.com/visual-cpp-build-tools/)
with the **Desktop development with C++** workload. WebView2 is built into
Windows 10 1803+ and Windows 11.

### Where the app keeps its settings

Settings saved in the app (Scaleway and Brave keys, optional Turso database,
API endpoint) are written to `bandsearch/config.json` in the OS config
directory. A Gemini key stored by an earlier version is removed, since the API
no longer uses Gemini.

| OS | Path |
|----|------|
| Linux | `~/.config/bandsearch/config.json` |
| macOS | `~/Library/Application Support/bandsearch/config.json` |
| Windows | `%APPDATA%\bandsearch\config.json` |
| Android | `/data/user/0/app.bandsearch/bandsearch/config.json` (app-private) |

The path is Tauri's `config_dir()` plus `bandsearch/config.json` on every
platform (`src-tauri/src/config.rs`). A missing file means defaults. A file that
cannot be read or parsed is shown as an error in Settings (API endpoint card),
saves refuse to overwrite it, and desktop starts no sidecar until it is fixed or
removed. Saves replace the file atomically.

The local sidecar runs only while no remote API endpoint is set in Settings.

### Adding a Tauri command

Tauri rejects any app command the window has no permission for. To add one:

1. Write the `#[tauri::command]` function: in `apps/desktop/src-tauri/src/lib.rs`
   if every platform has it, in `src/desktop.rs` if only desktop does (anything
   for the local sidecar, its secrets, or the updater). `main.rs` only calls
   `bandsearch_lib::run()`; Android loads the same library.
2. Add its name to the `shared` or `desktop` section of the list in
   `apps/desktop/src-tauri/src/app_commands.rs`. That one list registers the
   command and generates its `allow-<name>` permission for the targets that have it.
3. Grant `"allow-<name-with-dashes>"` in `apps/desktop/src-tauri/capabilities/default.json`
   (shared) or `capabilities/desktop.json` (desktop platforms only).
4. Build once for desktop (`cargo check` in `apps/desktop/src-tauri`) and commit the
   regenerated `gen/schemas/`. `build.rs` empties the ignored
   `permissions/autogenerated/` on every build, so a removed command leaves no
   stale permission. An Android build rewrites `gen/schemas/acl-manifests.json`
   without the desktop commands: rebuild for desktop before committing.

Forgetting step 3 fails the build; `npm test` and `cargo test` check the same.

### Android build and panic diagnostics

`tauri.android.conf.json` drops the Node sidecar (`externalBin: null`) and sets
`minSdkVersion` 29 and `useHttpsScheme` (origin `https://tauri.localhost`). The
toolchain is the one in `docs/superpowers/plans/2026-08-30-android.md` (JDK 21,
NDK r30 via `NDK_HOME`, platform 37, AGP 9.5.2, Gradle 9.6.1).

The Gradle project `tauri android init` generated is committed in
`src-tauri/gen/android/`, with AGP raised from the template's 9.3.1 to 9.5.2. Do not
re-run `init` over it: change the Gradle files directly. `tauri.android.conf.json`
is read only by `init`, so a later `minSdkVersion` change there does nothing
(test/tauri-config.test.ts keeps the two in step).

```bash
cd apps/desktop
npm run tauri android build -- --apk --target aarch64
```

A release build logs a Rust panic to Android's log before it aborts
(`adb logcat -s bandsearch`, `src-tauri/src/diagnostics.rs`). To check that on a
phone, build once with the test trigger, which panics five seconds after start
with `bandsearch-panic-test-marker`. Never ship that build:

```bash
npm run tauri android build -- --apk --target aarch64 --features panic-test-trigger
```

## Checks

```bash
npm test               # all workspace tests
npm run ci             # lint + typecheck + test
npm run test:e2e       # Playwright smoke tests (starts the API and a static frontend)
npm run test:e2e:live  # also the @live specs against the real pipeline (slow)
```

The pre-commit hook (installed by `npm install`) runs lint, typecheck and
tests. CI runs them on `ubuntu-latest` and `windows-latest`, plus the
Playwright smoke tests. [CONTRIBUTING.md](../CONTRIBUTING.md) has the details.

TypeScript is linted with [oxlint](https://oxc.rs/docs/guide/usage/linter)
(`.oxlintrc.json`), not ESLint: `typescript-eslint` caps its `typescript` peer
range below 7, so it would block the TypeScript 7 compiler. The config keeps the
rules of the former `typescript-eslint` recommended set, and
`eslint-disable-next-line` comments still work. Lint scripts pass directories
or `.`, not `*.ts`: `cmd.exe` does not expand globs, and oxlint does not expand
quoted ones.

## Translations (English, German, Danish)

The app's text lives in `apps/desktop/src/i18n/locales/`. English (`en.json`)
is the source; German and Danish are drafted by a model and reviewed by a
person. The chat screen and the privacy policy text are still English only
(#329, #349).

```bash
npm run i18n:translate          # draft new, changed and missing strings (de, da) via Scaleway; or: -- de
npm run i18n:review -- da       # walk the drafts one by one: accept, edit, reject; the glossary comes first
npm run i18n:check              # what CI checks: missing keys, placeholders, plural forms, glossary words
```

- **New or changed text:** add it to `en.json` (a key the views use must exist
  there, or the typecheck fails), then run `i18n:translate`. CI fails until
  every language has the key.
- **Glossary** (`apps/desktop/src/i18n/glossary.json`): fixed words for key
  terms, names that stay as they are, and the tone per language (German "du").
  Translations must use them; the check enforces it.
- **Review state** (`apps/desktop/src/i18n/review/`): `draft` or `reviewed` per
  string, with the English it was made from. A reviewed string is never
  redrafted unless its English changes. Drafts are shown in the app.
- `I18N_MODEL` picks the model (default `mistral-medium-3.5-128b`); the key
  comes from `SCW_SECRET_KEY` or the repository's `.env`.
- **Another language:** add it to `SUPPORTED_LANGUAGES` and `LANGUAGE_NAMES`
  (`apps/desktop/src/i18n/i18n.ts`) and `TARGET_LANGUAGES`
  (`apps/desktop/scripts/i18n/catalog.ts`), give every glossary term a rendering
  and a style line, then run `i18n:translate` and `i18n:review`.

Chat replies are not UI text: they follow the language of the user's message
(`services/api/src/replyLanguage.ts`).

## Measuring recommendation quality

With the API running:

```bash
npm run golden -w services/eval -- --label baseline --repeat 3   # three runs of one setup
npm run dashboard -w services/eval                               # rebuild the comparison dashboard
npm run calibrate -w services/eval                               # check the LLM judge against human labels
npm run routing -w services/eval                                 # check the follow-up turn router
```

Metrics, replay mode, constraints, run history and the dashboard are described
in [evaluation.md](evaluation.md).
