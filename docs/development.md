# Development guide

Everything you need to work on Bandsearch locally beyond the README's quick
start: the desktop app, calling the API by hand, checks, translations and
golden runs. Hosting and operating the API is in [deployment.md](deployment.md).

## Prerequisites

- Node.js 26.15.0+ (the version in `.nvmrc`) and npm. npm is the only package
  manager: `package-lock.json` is the one lockfile, and `devEngines` in
  `package.json` refuses other package managers.
- To run the local API, a Scaleway Generative APIs key (`SCW_SECRET_KEY`) and a Brave Search API key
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
npm run desktop             # opens a native window using Hosted by default
```

Tauri expects a Node sidecar next to the Rust crate (`bundle.externalBin`). For
local development, link your system Node once (the file is gitignored):

```bash
# Linux / macOS — the host triple comes from: rustc -vV | grep ^host
ln -sf "$(which node)" apps/desktop/src-tauri/binaries/node-$(rustc -vV | sed -n 's/^host: //p')
```

On Windows, copy `node.exe` to
`apps/desktop/src-tauri/binaries/node-x86_64-pc-windows-msvc.exe` instead.

The desktop default is `https://bandsearch-api.onrender.com`, including for
older configs with no override. It requires an account and invitations for new
registrations. To run locally, install the workspace dependencies, configure
both provider keys and stop any API already using `PORT` (default 3001).
Open Settings from sign-in and choose **Use Local**. The app reloads and
starts the sidecar. If it exits, Settings lets you enter missing keys or
switch back to Hosted. The local database stays at the workspace root.
Installers include Node but lack `services/api/src/server.ts`, so they
offer Hosted and custom servers only. See the [transfer guide](../README.md#desktop).

Plain browser development and Playwright use `http://localhost:3001` by
default. A browser override is kept in localStorage. Browser mode never
starts a sidecar.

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

A nonblank `api_endpoint_url` wins. Otherwise only `use_local_api: true`
selects Local. A missing file gets defaults. For a configuration error, check
file permissions and JSON syntax, repair the file and choose **Try again**.
The app refuses to overwrite a file it cannot read, and a broken link counts as
unreadable, not as missing. Each save replaces the file in one step, and
fails if another program changed the file since the app read it. The webview keeps the
login token separately. On a missing or changed `bandsearch_server` marker,
startup clears the token, pending searches and remembered chat ID before
building any API clients.

### Adding a Tauri command

Tauri rejects any app command the window has no permission for. To add one:

1. Write the `#[tauri::command]` function in `apps/desktop/src-tauri/src/lib.rs`,
   or in `desktop.rs` when only a desktop can do it (menu, updates, local API).
2. Add its name in `apps/desktop/src-tauri/src/app_commands.rs`: to
   `shared_commands!` for every platform, to `desktop_commands!` for desktops
   only. The lists register the command and generate its `allow-<name>` permission.
3. Grant `"allow-<name-with-dashes>"` in `apps/desktop/src-tauri/capabilities/`:
   `default.json` for a shared command, `desktop.json` for a desktop one.

The build fails unless the main window, and nothing else, gets exactly the
permissions of the platform it builds for. A permission for a plugin also goes
into `src/acl_check.rs`. `cargo test` checks all platforms. Android
has two commands, and a test lists them by name: adding one is a decision, not a
side effect. `gen/schemas/` is written by every build for its own platform and is
not tracked.

## Android app

Android runs the same Tauri app without the local API: no Node sidecar, no
updater, no menu, and only the two commands of `shared_commands!`. It talks to
the hosted API or to an address set in Settings. The app is built but not
released yet; the open work is in the [roadmap](ROADMAP.md#phase-11--android).

### Tools

| Tool | Version | Pinned in |
|---|---|---|
| JDK | 21 (Gradle 9.6.1 cannot run on 27) | `JAVA_HOME` |
| Android SDK platform | 37 (runs on 29, Android 10, and later) | `gen/android/app/build.gradle.kts`, `tauri.android.conf.json` |
| Android Gradle Plugin | 9.5.2 | both `build.gradle.kts` of `gen/android` |
| Gradle | 9.6.1, checked by SHA-256 | `gen/android/gradle/wrapper/gradle-wrapper.properties` |
| NDK | r30, 30.0.16248370 | `NDK_HOME` only |

```bash
rustup target add aarch64-linux-android
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk
export ANDROID_HOME="$HOME/Android/Sdk"
export NDK_HOME="$ANDROID_HOME/ndk/30.0.16248370"
```

### Building an APK

```bash
npm run tauri --workspace @bandsearch/desktop -- android build --apk --target aarch64 --ci
# apps/desktop/src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk
```

The file name says "universal", but it contains only the ABI of `--target`. A
phone installs only signed APKs. For your own phone, the debug key that Android
tools create is enough:

```bash
zipalign -P 16 -f 4 app-universal-release-unsigned.apk bandsearch.apk
apksigner sign --ks ~/.android/debug.keystore --ks-pass pass:android bandsearch.apk
```

Never give an APK signed this way to anyone else: every debug key has the same
public password, and the release key cannot update the app later. Uninstalling
deletes the app's settings and login.

### The project in `gen/android`

`tauri android init` generated it once, and it is tracked because we edit it.
**Do not run `init` again over it**: it would undo the edits without a word.
`apps/desktop/test/android-project.test.ts` checks them:

- Android Gradle Plugin 9.5.2 instead of the template's 9.3.1.
- `distributionSha256Sum`, so Gradle is checked before it runs. The wrapper jar
  has the checksum that [Gradle publishes](https://gradle.org/release-checksums/).
- `android:allowBackup="false"`: Google's cloud backup leaves the login token out.
  A transfer to a new phone may still copy it; the rules for that, and the other
  manifest and network rules, follow in
  [#391](https://github.com/eikrad/bandsearch-app/issues/391).
- Bandsearch launcher icons. The adaptive foreground is the app icon without its
  background tile, fitted into the 66 of 108 dp that every launcher shape shows.

`useHttpsScheme` in `tauri.android.conf.json` gives the page the origin
`https://tauri.localhost`. The login is stored per origin, so changing the
setting signs everyone out.

### Panics on Android

A Rust panic ends the app. `src/panic_report.rs` first writes one line to the
system log, tag `Bandsearch`, with the version and the place in the source:

```
rust-panic app=0.5.1 at src/config.rs:120:9
```

It never contains the panic's text, which may hold a login token or a question.
To read it from a phone:

```bash
adb logcat -d -s Bandsearch
```

Whether the line arrives can only be seen on a phone. The feature `panic-probe`
builds an app that panics by itself about five seconds after its start; its line
ends in `bandsearch-panic-probe`. `build.rs` refuses the feature without the
variable:

```bash
BANDSEARCH_PANIC_PROBE=1 npm run tauri --workspace @bandsearch/desktop -- android build --apk --target aarch64 --ci --features panic-probe
```

Both builds have the same file name and app ID. Before you install or pass on an
APK, check which one it is (needs `unzip`):

```bash
cd apps/desktop
npx tsx scripts/verify-android-apk.ts <apk>          # fails for a probe build
npx tsx scripts/verify-android-apk.ts <apk> --probe  # fails for a normal build
```

### Upgrading Tauri

1. Run `tauri android init --ci` in a throwaway checkout and compare the result
   with `gen/android`. Take over what changed, but keep the edits above.
2. Check that the Android Gradle Plugin version is the same in both
   `build.gradle.kts` files.
3. If Gradle changed, take both checksums (distribution and wrapper jar) from
   [Gradle](https://gradle.org/release-checksums/), not from the generated files,
   and update them in the project and in `android-project.test.ts`.
4. Run `npm test` and `cargo test`, build a normal and a probe APK, check both with
   `verify-android-apk.ts`, and repeat the panic check on a phone.

## Checks

```bash
npm test               # all workspace tests
npm run ci             # lint + typecheck + test
npm run test:e2e       # Playwright smoke tests (starts the API and a static frontend)
npm run test:e2e:live  # also the @live specs against the real pipeline (slow)
```

The pre-commit hook (installed by `npm install`) runs lint, typecheck and
tests. CI runs them on `ubuntu-latest` and `windows-latest`, plus the
Playwright smoke tests and the Rust tests of the desktop app
(`npm run tauri:test --workspace @bandsearch/desktop`). It does not compile the
Android app. [CONTRIBUTING.md](../CONTRIBUTING.md) has the details.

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
person. Much of the chat screen and the privacy policy text are still English
only (#329).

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
