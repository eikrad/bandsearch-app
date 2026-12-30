# Maintenance Log

Weekly dependency and health checks for the Bandsearch application. A Tauri upgrade
also needs the [Android checklist](development.md#upgrading-tauri).

---

## 2026-12-30

**Summary:** nothing broken on `staging`. Two new denial-of-service advisories in `zbus` (Linux desktop app) are fixed, and a crate version withdrawn by its author is replaced.

### Checks performed
- Branch `claude/eloquent-volta-f78h5u` started from `origin/staging` (`4e2383c`). No open PRs.
- The Weekly Security Audit on `main` (Dec 28) opened issue #450 for `zbus`.
- Node 26.15.0 from nodejs.org (SHA-256 checked), Python 3.13 with the CI lint tools, cargo-audit 0.23.0.
- Baseline before changes: lint, typecheck and all tests green.
- npm versions published on the day of the run were left out.

### Fixed
- **Security: `zbus` 5.15.0 -> 5.19.2** (`Cargo.lock` only; Linux, via `tauri-plugin-opener`). Fixes RUSTSEC-2026-0724 and RUSTSEC-2026-0740 (both medium, CVSS 5.5): one crafted D-Bus message from another local program can cut the app off from D-Bus or use up its memory. Issue #450 names only the first, for which 5.19.1 would do; the second was published on Dec 29 and needs 5.19.2, a one-day-old release, taken for that reason. Brings `zbus_macros`, `zvariant*`, `zbus_names` and the new small crate `zcheapstr`.
- **`field-offset` 0.3.6 -> 0.3.8** (Linux, via GTK): the author withdrew ("yanked") all older 0.3 versions from 0.3.2 on. 0.3.8 closes a hole that let safe code keep a reference to freed memory.

### Updates (`package-lock.json` only)
- `openai` 7.82.1, `chart.js` 4.6.4 with `@kurkle/color` 0.6.7, `i18next` 27.2.17, `iconv-lite` 0.7.4; dev: `oxlint` 1.100.0, `tsx` 4.23.18.

### Security results
| Ecosystem | Result |
|---|---|
| npm | 0 before and after |
| Rust | `cargo audit`: 0 vulnerabilities after the update; 6 warnings, unchanged (unmaintained `chrono`, `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`; unsound `glib` 0.18), no fix within Tauri 2.12 |
| Python | no dependencies |

### Not applied
| Package | Now -> available | Why |
|---|---|---|
| `helmet` | 8.3.1 -> 9.0.0 | **Major**, owner decision. Probably drop-in: the API uses the defaults |
| Tauri (`tauri`, `@tauri-apps/cli`, `@tauri-apps/api`) | 2.12 -> 2.13 | Needs a test build on all platforms first, and now also the [Android checklist](development.md#upgrading-tauri) |
| Node | 26.15.0 -> 26.15.1 | Not a security release; `.nvmrc` left alone |
| `langsmith`, `@cfworker/json-schema` | 0.16.3, 4.2.1 | Published yesterday and today |

### Needs owner attention
- Issue #450 stays open until this reaches `main`: the audit checks `main` only. The released desktop app (0.5.1) keeps the old `zbus` until the next release.

### Verification
After the changes: lint, typecheck, tests (api 1267, desktop 703 with 1 skipped, eval 121, schemas 67), all 52 Playwright tests and all 58 Rust tests green (Linux). Not verified: Windows (CI runs it), installers, the Android build, live model calls.

---

## 2026-12-23

**Summary:** nothing broken on `staging`. Two new denial-of-service advisories in `ws` are fixed. One API test that could fail on a busy machine is now deterministic.

### Checks performed
- Branch `claude/eloquent-volta-w6c6u3` started from `origin/staging`. CI of this week's pull requests is green; the Weekly Security Audit on `main` (Dec 21) passed. The only open PR is the owner's #445; its files are not touched here.
- Node 26.15.0 from nodejs.org (SHA-256 checked), Python 3.13 with the CI lint tools, cargo-audit 0.23.0.
- Baseline before changes: lint, typecheck and all tests green, except one timing failure (next section).
- Versions published on the day of the run (Dec 23) were left out.

### Fixed
- **Security: `ws` 8.23.2 -> 8.23.4** (transitive, via the Turso client, `openai` and `langsmith`; lockfile only). 8.23.4 fixes GHSA-8862-65x6-997w (decompression continues past the payload limit) and GHSA-25qv-j4h4-x525 (quadratic time on many small chunks), both remote denial of service. This project uses `ws` only as a client, so the risk is a malicious or compromised peer. `npm audit` does not list them; they are in the `ws` release notes.
- **Test that depended on machine speed** (`brave-search-client.test.ts`, "clients of one process share the rate limit"): it measured real 40 ms gaps and failed once in the baseline while the machine was busy. It now uses the mocked clock, like its neighbours, and checks that no request starts before the full interval. It still fails when the clients do not share a gate. The rate limiter itself was correct and is unchanged.

### Updates (`package-lock.json` only)
- `@langchain/core` 1.5.7, `@langchain/openai` 1.9.1, `@langchain/langgraph` 1.8.2, `openai` 7.81.0, `langsmith` 0.14.6 -> 0.16.2 (pre-1.0; transitive, inside the range `@langchain/core` declares; optional tracing only). `@langchain/openai` 1.9.0 makes an explicit `useResponsesApi: false` always win; `scalewayChat.ts` sets exactly that and wants Chat Completions.
- `typescript` 7.0.2 -> 7.1.2 (no new errors), `oxlint` 1.99.0, `@playwright/test` 1.66.1, `i18next` 27.2.16, `jwa` 2.0.2, `ip-address`, `js-base64`, `@cfworker/json-schema`, `@types/express-serve-static-core`.

### Security results
| Ecosystem | Result |
|---|---|
| npm | 0 before and after (all, and `--omit=dev`); the two `ws` advisories above were not listed |
| Rust | `cargo audit`: 0 vulnerabilities; 6 warnings, unchanged (unmaintained `chrono`, `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`; unsound `glib` 0.18) |
| Python | no dependencies |

### Not applied
| Package | Now -> available | Why |
|---|---|---|
| `helmet` | 8.3.1 -> 9.0.0 | **Major**, owner decision. Probably drop-in: the API uses the defaults |
| Tauri (`tauri`, `@tauri-apps/cli`, `@tauri-apps/api`) | 2.12 -> 2.13 | Needs a test build on all three platforms first (see 2026-12-02 and 2026-12-16) |
| Node | 26.15.0 -> 26.15.1 | Not a security release; `.nvmrc` left alone |

### Verification
After the changes: lint, typecheck, tests (api 1265, desktop 689, eval 121, schemas 67) and all 48 Playwright tests green. Not verified: Windows (CI runs it), native desktop builds, live model calls. The Rust app was not rebuilt, as nothing in it changed.

---

## 2026-12-16

### Checks performed
- `git fetch origin staging`; branch `claude/eloquent-volta-ijceon` reset to `origin/staging` (`7f72c54`). **No open PRs** at the start of the run. Dependabot #396 (`typescript` 6 -> 7) was closed: #416 replaced ESLint/`typescript-eslint` with oxlint, and TypeScript 7.0.2 is now on `staging`. That ends the blocker reported in the last three entries. No open security-audit issue.
- GitHub Actions: all CI and Commit-message runs of the feature PRs merged this week (#415-#425) ended green. Three intermediate CI failures (on the branches of #417, #422 and #416) were fixed within those PRs, and #396's last CI run failed before it was closed. The Dependabot "npm_and_yarn in / for typescript" jobs of 2026-12-12 passed. `main` is green: Weekly Security Audit of 2026-12-15 passed; the last CI and Release runs on `main` are those of v0.5.1 (2026-12-08).
- Releases: v0.5.1 is still the latest. The unpublished v0.5.0 draft (11 assets) is still listed.
- Toolchain: Node 26.15.0 with npm 11.21.3 from nodejs.org into a scratch directory, SHA-256 checked; 26.15.0 is still the newest 26.x LTS (nodejs.org release index). A copy of it as the stand-in for the gitignored `binaries/node-*` sidecar. Rust 1.97, cargo-audit 0.23.0, RustSec database at `6ec1da0` (2026-12-16). Python 3.13 environment with the CI lint tools (ruff 0.17.7, black 26.12.0) and pip-audit.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 667/667, api 1142/1142, eval 121/121, schemas 67/67. Rust on Linux: `cargo build --locked` and `cargo test --locked` (28/28) green, `gen/schemas` unchanged.
- Security: `npm audit` (all and `--omit=dev`), `cargo audit --file apps/desktop/src-tauri/Cargo.lock`, `pip-audit` on the `uv export` requirements and `pip-audit --local` on the lint-tool environment (34 distributions), the release notes of updated packages. Outdated survey: `npm outdated` (root and workspaces), `npm update --dry-run`, `uv lock --upgrade --dry-run` and `uv lock --check`, `cargo update --dry-run`.
- Playwright E2E: this time the Chromium download worked, so Playwright 1.66.0 ran with its own build 1259 (in a scratch `PLAYWRIGHT_BROWSERS_PATH`), no stand-in.

### Broken
- **Nothing broken on `staging`.**

### Fixes applied
- **Security (npm, `package-lock.json` only, `npm update ws`)**: `ws` 8.23.1 -> 8.23.2 fixes two high-severity remote denial-of-service issues (CVSS 7.5, availability only): GHSA-rx28-c24h-x234 (memory exhaustion: incomplete fragmented messages keep large buffers alive while only a few bytes count toward `maxPayload`) and GHSA-w7p6-25gg-jppr (uncaught `TypeError`, which crashes the process, on compressed frames followed by invalid UTF-8). `ws` comes in only transitively, through the libsql Turso client (`@libsql/isomorphic-ws`), `openai` and `langsmith`, all as a WebSocket *client*. The advisories demonstrate the server side, so exposure here is a malicious or compromised peer. **`npm audit` does not report them yet**: they are repository advisories of `websockets/ws` and not yet in the GitHub Advisory Database. They were found in the `ws` release notes. [GHSA-rx28-c24h-x234](https://github.com/websockets/ws/security/advisories/GHSA-rx28-c24h-x234) · [GHSA-w7p6-25gg-jppr](https://github.com/websockets/ws/security/advisories/GHSA-w7p6-25gg-jppr)
- **Safe npm updates** (`npm update --before=2026-12-16 <names>`, `package-lock.json` only, `package.json` ranges unchanged). Versions published on the day of the run were left out (`openai` 7.75.0/7.76.0, `ws` 8.23.3, `@types/express-serve-static-core` 5.1.5, `langsmith` 0.15.0). Fresh releases carry the most supply-chain risk, and last week Dependabot's release-age cutoff failed on exactly such versions.
  - LangChain, moved together: `@langchain/core` 1.5.3 -> 1.5.5, `@langchain/openai` 1.8.7 -> 1.8.8 (needs `@langchain/core` `^1.5.4`), `@langchain/langgraph` 1.7.7 -> 1.8.1 with `@langchain/langgraph-sdk` 1.17.0 -> 1.18.3 (pinned `~1.18.2` by langgraph). `npm ls` shows one deduped `@langchain/core` and no invalid peers. The langgraph changelog for 1.7.8-1.8.1 was checked: it deprecates `streamEvents` v3, stream transformers and `RemoteGraph` streaming (none used here), changes the abort `signal` of graphs invoked *inside* a node (the reflection subgraph is added as a node, not invoked), and changes interrupt/drain handling for checkpointed graphs (none used). Transitive: `openai` 7.71.0 -> 7.74.1, `js-base64` 3.9.10.
  - API: `express-rate-limit` 8.7.5 -> 8.7.6. It deprecates the default export and logged `WRN_ERL_DEPRECATED_DEFAULT_EXPORT` 23 times in the API tests, so `services/api/src/app.ts` now imports the named `rateLimit` export (separate `refactor(api)` commit; the `.default` interop shim stays for helmet only). `qs` 6.17.2 (transitive, via Express).
  - Desktop: `i18next` 27.2.11 -> 27.2.13.
  - Dev tooling: `oxlint` 1.97.0 -> 1.98.0 with all 19 platform bindings (lint still clean with `--deny-warnings`; the 15 `libc` fields in `package-lock.json` are intact), `@playwright/test` / `playwright` / `playwright-core` 1.65.2 -> 1.66.0 (Chromium build 1255 -> 1259; CI installs it with `npx playwright install`), `tsx` 4.23.16, `@types/node` 26.6.12, `@types/react` 19.3.4, `@types/express-serve-static-core` 5.1.4.
- `allowScripts` unchanged: no package with an install script changed version; `npm ci` is silent.
- Python and Rust: nothing to change. `uv.lock` has no third-party packages (`uv lock --check` clean). `cargo audit` reports no vulnerable or yanked crate, so `Cargo.lock` was left alone, as in earlier weeks.
- CI action pins not checked against upstream this week: the GitHub API refused reads of the `actions/*` repositories from this environment. Dependabot tracks them monthly.

### Deferred (minor, not major): Tauri 2.13
`tauri` 2.13.1 and `@tauri-apps/cli` 2.13.1 (2026-12-12) are out, plus `@tauri-apps/api` 2.13.0. The reasons in the 2026-12-02 entry still hold (new Linux GUI stack, wider `core:default` permissions, regenerated `gen/schemas/`, CI does not compile Windows/macOS, Rust minimum 1.92). The one remaining precondition is a three-platform test build (`docs/releasing.md`, "Test builds"). JS and Rust were again left together on 2.12. Note: #421 set a window CSP this week, so a Tauri 2.13 test build should also check that the CSP still loads the app.

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 0 (all) and 0 (`--omit=dev`), before and after. **Not seen by `npm audit`:** two high `ws` advisories (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr) -> fixed (8.23.2). |
| Node runtime | nodejs.org | 26.15.0 is still the newest 26.x LTS; no new security release. |
| Python | `pip-audit` | nothing to audit (`dependencies = []`); the CI tool environment (34 distributions) also clean. |
| Rust | `cargo audit` | 0 vulnerabilities, 0 yanked (526 crates). Informational warnings unchanged (transitive, no fix within Tauri 2.12): unmaintained `chrono`, `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`; unsound `glib` 0.18. |

### Other observations
- v0.5.1 and the Render deployment still run Node 26.14.0, and `ws` 8.23.1 is in their lockfile. Both fixes reach users only with the next release from `main` and the next Render deploy.
- `uv lock --upgrade --dry-run` prints "Lockfile changes detected" although nothing can be upgraded (no dependencies); `uv lock --check` passes. Not a real change.
- Unchanged from earlier entries: the clippy `needless_borrow` in `main.rs`, `rust-version = "1.77"` in `Cargo.toml` (Tauri needs 1.90), the updater ticket (#332). The CSP ticket (#333) has its fix on `staging` (#421) and closes when it reaches `main`.
- A full `cargo update` would change 327 lockfile entries, including the Tauri 2.13 GUI-stack migration.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `helmet` (`services/api`) | 8.3.1 | 9.0.0 | Major (2026-12-09), still no 9.0.x patch. Breaking: CSP directive values must be a string, array or `Set`, HSTS `max-age` capped, empty `Referrer-Policy` invalid, some warnings become errors; Node 22+ (met). The API calls `helmet()` with defaults only, so it is probably a drop-in update. Needs the owner's go-ahead and a separate PR. |
| `langsmith` (transitive, via `@langchain/core`) | 0.14.6 | 0.15.0 | Pre-1.0 minor (breaking by semver convention), published today. `@langchain/core` accepts `>=0.11.0 <1.0.0`, so a plain `npm update` would take it. Only used for optional tracing (`LANGSMITH_TRACING`). Suggest taking it next week once it has aged. |
| `tauri` and Tauri crates | 2.12.7 | 3.0.0-alpha.7 | Pre-release of the next major only. (2.13.1 deferred, see above.) |

### Verification
- After all changes, with Node 26.15.0 and npm 11.21.3: `npm ci`, `npm ls --all` (no errors), `npm run ci` (desktop 667/667, api 1142/1142, eval 121/121, schemas 67/67, no more deprecation warnings), `npm run build --workspace @bandsearch/desktop` and `npm run test:e2e` with the CI dummy keys (39/39) all green. `npm audit`: 0.
- Rust on Linux (no Rust change): `cargo build --locked`, `cargo test --locked` (28/28) green.
- Not verified here: Windows (CI runs it) and macOS, and the native desktop builds on those platforms.

---

## 2026-12-09

### Checks performed
- `git fetch origin staging`; branch `claude/eloquent-volta-bobdfl` created from `origin/staging` (`06a1b3c`). Open PRs at the start: the owner's #413 (rename a chat; CI green, not touched) and Dependabot #396 (`typescript` 6 -> 7; CI red). Neither was duplicated.
- GitHub Actions: `main` is green (CI, Release for v0.5.1, MusicBrainz extract, Weekly Security Audit of 2026-12-07). On `staging` the only red runs are three Dependabot "update" jobs for `typescript` (see "Broken" below).
- Releases: **v0.5.1 was published on 2026-12-08** (14 assets), so the "v0.5.0 is still a draft" problem from earlier entries is overtaken. The old v0.5.0 draft (11 assets, never published) is still listed; it can be deleted (owner action, not done here).
- Toolchain: Node 26.14.0 (old `.nvmrc`) and 26.15.0 (new), both with npm 11.21.3, installed from nodejs.org into a scratch directory after checking their SHA-256 sums; a copy of that Node as the stand-in for the gitignored `binaries/node-*` sidecar. Rust 1.97 with the system GTK 3.24 / WebKitGTK 2.52 / libsoup 3.4 development libraries; cargo-audit 0.23.0 (built fresh) with the RustSec database at `94bf588` (2026-12-09).
- Baseline (before changes, Node 26.14.0) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 623/624 (1 skip: `tauri-config.test.ts`, before the sidecar stand-in was in place), api 1113/1113, eval 121/121, schemas 59/59.
- Security: `npm audit` (all and `--omit=dev`), `cargo audit --file apps/desktop/src-tauri/Cargo.lock`, `pip-audit` on the `uv export` requirements (empty: `dependencies = []`) and `pip-audit --local` in a Python 3.13 environment with the CI lint tools; nodejs.org release index for the 26.x line. Outdated survey: `npm outdated` (root and workspaces), `npm update --dry-run`, `cargo update --dry-run`, `cargo info` for the Tauri crates.
- Playwright E2E run locally as before: Playwright 1.65.2 expects Chromium build 1255, the CDN is blocked, so the pre-installed build 1243 was linked in its place in a scratch `PLAYWRIGHT_BROWSERS_PATH` (nothing under `/opt` changed).

### Broken
- **Nothing broken in the code on `staging`.**
- **Dependabot "npm_and_yarn in / for typescript" jobs fail** (runs [48158939445](https://github.com/eikrad/bandsearch-app/actions/runs/48158939445), [48035984347](https://github.com/eikrad/bandsearch-app/actions/runs/48035984347)). These are Dependabot trying to rebuild #396 after `staging` moved. The log shows `npm error notarget No matching version found for @typescript-eslint/eslint-plugin@8.75.0 with a date before 12/5/2026`: Dependabot runs npm with a release-age cutoff (about three days), and #405 had already locked `typescript-eslint` 8.75.0, published 2026-12-07, which is newer than that cutoff. So npm refuses the lockfile's own version and the job errors out before it even reaches the real problem. The failure is in Dependabot's job, not in this repository's CI. It goes away once 8.75.0 is old enough (around 2026-12-10), but #396 would then still fail CI: `typescript-eslint` 8.75.0 (latest stable) and even the newest canary 8.75.1-alpha.12 still declare `typescript` `>=4.8.4 <6.1.0`. GitHub also reports #396 as conflicting (`dirty`). Note that this week's lockfile updates also include packages published on 2026-12-08, so Dependabot npm jobs may show the same kind of failure for a few days after this PR is merged.
  Suggested owner action: close #396 and add an `ignore` rule in `.github/dependabot.yml` for `typescript` `version-update:semver-major` until `typescript-eslint` supports 7.x, so Dependabot stops reopening a PR that cannot pass.

### Fixes applied
- **Security (Node runtime): 26.14.0 -> 26.15.0** in `.nvmrc`, the root `engines` (`package.json` and the root entry of `package-lock.json`), `README.md` and `docs/development.md`; the guard in `shared/schemas/test/render-config.test.ts` now requires at least 26.15.0. Node 26.15.0 (2026-12-07) is the current 26.x LTS and a security release with four high-severity fixes (HTTP/2 use-after-free on `FileHandle` reads, CVE-2026-143941; TLS `authorized` flag kept across renegotiation, CVE-2026-143942; bracketed IPv6 server identities, CVE-2026-143943; prompts when parsing public PEM keys, CVE-2026-143948), twelve medium ones (mostly TLS session resumption, HTTP/2 and `https` identity checks) and OpenSSL 3.5.10. A package audit does not see these. CI, Render and the desktop release (which downloads this version as the sidecar) all read `.nvmrc`; npm stays 11.21.3. [Node 26.15.0 release](https://nodejs.org/en/blog/release/v26.15.0) · [December 2026 security releases](https://nodejs.org/en/blog/vulnerability/december-2026-security-releases)
- **Yanked crates (Rust, `Cargo.lock` only, `cargo update -p serde -p serde_core -p serde_derive`)**: `serde`, `serde_core` and `serde_derive` 1.0.229 -> 1.0.230. 1.0.229 was yanked on crates.io and 1.0.230 was published on 2026-12-08; `cargo audit` warned about all three. No RustSec advisory is attached. No other crate changed.
- **Safe npm updates** (`npm update <names>`, `package-lock.json` only, `package.json` ranges unchanged):
  - LangChain, moved together: `@langchain/core` 1.5.2 -> 1.5.3, `@langchain/openai` 1.8.6 -> 1.8.7 (it needs `@langchain/core` `^1.5.3`). `@langchain/langgraph` 1.7.7, `-checkpoint` 1.2.3 and `-sdk` 1.17.0 accept it; `npm ls` shows one deduped `@langchain/core` and no invalid peers. Transitive: `openai` 7.68.0 -> 7.71.0, `langsmith` 0.14.3 -> 0.14.6, `@cfworker/json-schema` 4.1.8.
  - API: `helmet` 8.3.0 -> 8.3.1 (package size only, per its changelog).
  - Dev tooling (transitive): `minimatch` 11.0.12, `brace-expansion` 5.1.4, `flatted` 3.6.1, `@eslint-community/regexpp` 4.12.4.
- `allowScripts` unchanged: no package with an install script changed version; `npm ci` is silent.

### Deferred (minor, not major): Tauri 2.13
`@tauri-apps/api` / `@tauri-apps/cli` 2.13.0 and `tauri` 2.13.0 are still the only Tauri updates. The reasons in the 2026-12-02 entry still hold (new Linux GUI stack, wider `core:default` permissions, regenerated `gen/schemas/`, CI does not compile Windows/macOS). One precondition is now met: a release is out (v0.5.1). What remains is the three-platform test build (`docs/releasing.md`, "Test builds"). `tauri` 2.13 also raises its declared Rust minimum to 1.92 (2.12: 1.90). JS and Rust were again left together on 2.12.

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| Node runtime | nodejs.org | **26.14.0 superseded by the 26.15.0 security release** (4 high, 12 medium, 1 low) -> fixed. |
| npm | `npm audit` | 0 (all) and 0 (`--omit=dev`), before and after. |
| Python | `pip-audit` | nothing to audit (`dependencies = []`); the CI tool environment (36 distributions) also clean. |
| Rust | `cargo audit` | 0 vulnerabilities. **New warning**: `serde`/`serde_core`/`serde_derive` 1.0.229 yanked -> fixed (1.0.230). Informational warnings unchanged (transitive, no fix within Tauri 2.12): unmaintained `chrono`, `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`; unsound `glib` 0.18. |

### Other observations
- v0.5.1 and the Render deployment both run Node 26.14.0. The Node fixes reach users only with the next release from `main` and the next Render deploy.
- Unchanged from earlier entries: the clippy `needless_borrow` in `main.rs`, `rust-version = "1.77"` in `Cargo.toml` (Tauri needs 1.90), and the CSP and updater tickets (#333, #332).
- A full `cargo update` would change 321 lockfile entries, including the Tauri GUI-stack migration; only the yanked crates were updated, as in earlier weeks.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `helmet` (`services/api`) | 8.3.1 | 9.0.0 | **New major, published 2026-12-09.** Breaking: requires Node 22+ (met), CSP directive values must be a string, array or `Set`, HSTS `max-age` capped at ~100 years, empty `Referrer-Policy` no longer valid, some warnings become errors. The API calls `helmet()` with defaults only (`services/api/src/app.ts`), so it is probably a drop-in update; still a major, so it needs the owner's go-ahead and a separate PR. Suggest waiting a few days for a 9.0.x patch. |
| `typescript` | 6.0.3 | 7.0.2 | Major. Still blocked: `typescript-eslint` 8.75.0 (stable) and 8.75.1-alpha.12 (canary) require `typescript` `<6.1.0`. Dependabot #396 cannot pass (above). |
| `tauri` and Tauri crates | 2.12.7 | 3.0.0-alpha.6 | Pre-release of the next major only. (2.13.0 deferred, see above.) |

### Verification
- After all changes, with Node 26.15.0 and npm 11.21.3: `npm ci`, `npm run ci` (desktop 624/624, api 1113/1113, eval 121/121, schemas 59/59), `npm run build --workspace @bandsearch/desktop` and `npm run test:e2e` with the CI dummy keys (25/25) all green.
- Rust on Linux: `cargo build --locked` and `cargo test --locked` (28/28) green; the build did not change `gen/schemas`. `cargo audit` afterwards: 0 vulnerabilities, 0 yanked, the six informational warnings above.
- Not verified here: Windows and macOS native builds (CI does not build the Rust crate; the release workflow does), and the Node 26.15.0 sidecar inside an installed desktop app.

---

## 2026-12-07 — expanded security review (#405)

The scheduled audit ran on `main` at `9c78074`. The table compares committed lockfiles against the same advisory sources. The release row describes the source tag used to build the installer. Render's live runtime and installed binaries were outside this check.

| Source | Node pin | npm findings, all / production | RustSec vulnerabilities |
|---|---|---|---|
| Latest published desktop, v0.4.6 (`360ca11`) | 26.12.1 | 2 / 0 | 4 (`cookie`, `url`, two in `serde_json`) |
| `main` (`9c78074`) | 26.12.1 | 2 / 0 | 2 in `serde_json` |
| `staging` (`accecd7`) before this change | 26.12.1 | 0 / 0 | 2 in `serde_json` |
| #405 branch | 26.14.0 | 0 / 0 | 0 |

- The npm findings were critical `cross-spawn` and low `minimatch`, both in the development dependency tree. Render now uses `npm ci` so its production install consumes the audited lockfile. A separate clean production install loaded Express, tsx and the native SQLite module.
- API, CI and future desktop sidecars now select Node 26.14.0, the latest 26.x LTS at review time. It includes the November HTTP/2 and TLS security fixes that a package audit does not check. [Node security release](https://nodejs.org/en/blog/release/v26.13.1)
- `serde_json` moved from 1.0.154 to 1.0.157. RustSec database `3fb8d8a` reported two findings before the update and zero after it. Five unmaintained crates remain (`chrono`, `proc-macro-error`, `zbus_names`, `zvariant` and `zvariant_derive`). A sixth warning concerns unsound iterator implementations in `glib` 0.18.5. [RawValue advisory](https://rustsec.org/advisories/RUSTSEC-2026-0649) · [Stack overflow advisory](https://rustsec.org/advisories/RUSTSEC-2026-0650) · [glib advisory](https://rustsec.org/advisories/RUSTSEC-2024-0429)
- Of 37 direct npm packages, 34 match the registry's latest stable tag after the LangChain Core, LangGraph, i18next and typescript-eslint updates. The remaining three are the Tauri JS API and CLI, plus TypeScript. TypeScript 7.0.2 is outside typescript-eslint 8.75.0's supported peer range. [TypeScript PR #396](https://github.com/eikrad/bandsearch-app/pull/396)
- A full `cargo update --dry-run` proposed resolving 250 packages, including the Tauri platform migration. This patch updates the vulnerable crate on the current Tauri line. The project's declared Rust minimum (1.77) also predates Tauri's declared minimum (1.90). The Linux build used Rust 1.100.
- The locked Python project has no third-party packages. A separate Python 3.13 environment with the CI tools (`pip`, `ruff`, `black`, `pip-audit`) passed `pip-audit --local` across 34 installed distributions.
- All external Actions in the seven workflows now use upstream commit hashes. Release jobs limit token permissions, scope the release PR credential to the steps that need it, and pass only the signing secrets to the installer workflow. Release jobs run without dependency caches. The weekly audit keys its scanner cache by OS, architecture and scanner version. Dependabot tracks Action versions on `staging`. GitHub reports branch protection on `main` and `staging`, secret scanning and push protection enabled, and zero open secret alerts. Dependabot alerts and automated security updates are disabled. Code scanning's default setup is unconfigured.
- `actionlint` passed. The final offline `zizmor` scan reported one low finding about the relative path of the same-repository reusable release workflow. The caller deliberately builds with the workflow from the same commit. Gitleaks scanned 702 commits reachable from the reviewed refs. Its single match was the public advisory ID GHSA-x5fp-wj9c-mxmx in a historical maintenance entry.
- **Verification on Linux.** Node 26.14.0 and npm 11.21.3 passed lint, typecheck, all 1,844 workspace tests, the desktop web build and 19 Chromium E2E tests. The native desktop build and all 28 Rust tests passed with the locked dependencies.
- **Release exposure.** GitHub still serves v0.4.6 as latest. The v0.5.0 draft predates these fixes and its Linux build job failed. A new signed release from corrected source and a Render deployment are needed to deliver the runtime fixes. [Release run](https://github.com/eikrad/bandsearch-app/actions/runs/46425068077)
- **Desktop follow-ups.** Tauri 2.13 needs the three-platform installer and permission checks described in the 2026-12-02 entry. It changes the Linux GUI stack and removes the `glib` and `proc-macro-error` warnings. The desktop CSP and updater consent/error handling also have open tickets. [CSP #333](https://github.com/eikrad/bandsearch-app/issues/333) · [Updater #332](https://github.com/eikrad/bandsearch-app/issues/332)

---

## 2026-12-02

### Checks performed
- `git fetch origin`; branch `claude/eloquent-volta-c12sgw` created from `origin/staging` (`ccdd56f`). Open PRs at the start of the run: Dependabot #400 (`i18next` 27.2.10), #399 (`@tursodatabase/sync` 0.7.2 -> 0.8.4), #398 (`@types/node` 26.6.11), #397 (`eslint` 10.16.0), #396 (`typescript` 6 -> 7), and the owner's #383 (`fix(api)`: migrate target). They were **not duplicated**: `i18next`, `@types/node`, `eslint` (with its own `@eslint/*` dependencies), `@tursodatabase/sync` and `typescript` were left out of this week's update. #383 was not touched.
- GitHub Actions: all feature-PR CI runs since last week are green; Weekly Security Audit (2026-11-30, `main`) passed. **The Release run for v0.5.0 (2026-11-30) failed**, see "Broken" below.
- Toolchain as last week: Node 26.12.1 (from `.nvmrc`) and npm 11.20.0 (what CI uses), installed in a scratch directory; a local copy of that Node as the stand-in for the gitignored `binaries/node-*` sidecar. Rust 1.97, cargo-audit 0.23.0 (installed fresh).
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 565/565, api 1088/1088, eval 121/121, schemas 57/57. **Nothing broken on `staging`.**
- Security: `npm audit`, `cargo audit --file apps/desktop/src-tauri/Cargo.lock`, `pip-audit` on the `uv export` requirements (empty: `dependencies = []`). Outdated survey: `npm outdated` (root and per workspace), crates.io for the Tauri crates.
- Playwright E2E run locally: Playwright 1.65.2 expects Chromium build 1255, the CDN is blocked, so the pre-installed build 1243 was linked in its place in a scratch `PLAYWRIGHT_BROWSERS_PATH` (nothing under `/opt` changed). `npm run test:e2e` with the CI dummy keys: 19/19 passed.

### Broken
- **v0.5.0 is still an unpublished draft.** In the Release run of 2026-11-30 ([run 46425068077](https://github.com/eikrad/bandsearch-app/actions/runs/46425068077)) the Windows and macOS builds passed, but the `build (ubuntu-latest)` job failed after compiling and signing all three Linux bundles, while uploading them: `##[error]other side closed`. That is a network error on GitHub's side, not a code problem. Because one build failed, the `publish` job was skipped, so the release stays a draft and the in-app updater still offers v0.4.6. The draft already holds the Windows and macOS assets, `latest.json`, the `.deb` with its signature and the `.rpm` without its signature; the AppImage is missing. **Owner action:** re-run the failed job (Actions -> the run -> "Re-run failed jobs"); if the upload then trips over assets that already exist, delete the partial Linux assets from the draft first, or delete the draft and tag and release again (`docs/releasing.md`). Not done here: re-running the release would publish it, which is the owner's decision.

### Fixes applied
- **Security (npm, `package-lock.json` only, `npm update cross-spawn`)**: `cross-spawn` 7.0.6 -> 7.1.2 fixes GHSA-ghv9-86vm-4v8m (**critical**: command injection on Windows when spawning batch files; affects `>=7.0.0 <7.1.0`, published after the 2026-11-30 weekly audit ran). It comes in only through `eslint` (`cross-spawn@^7.0.6`, so no `eslint` bump needed), i.e. dev tooling, but the CI matrix runs lint on Windows. `npm audit`: 1 critical -> **0**.
- **Soundness (Rust, `Cargo.lock` only, `cargo update -p pin-project-lite`)**: `pin-project-lite` 0.2.17 -> 0.2.19. 0.2.17 (and 0.2.18) were **yanked** this week; 0.2.19 (published 2026-12-02) fixes the macro accepting `project_replace` together with `PinnedDrop`, which could break the drop guarantee. Transitive via `tokio`, `futures-util`, the async crates.
- **Safe npm updates** (`npm update <names>`, `package-lock.json` only, `package.json` ranges unchanged):
  - LangChain: `@langchain/langgraph` 1.7.5 -> 1.7.6, `@langchain/openai` 1.8.5 -> 1.8.6 (needs `@langchain/core` `^1.5.1`, which is installed; `npm ls` shows one deduped `@langchain/core` 1.5.1). Transitive: `openai` 7.64.0 -> 7.68.0, `langsmith` 0.14.0 -> 0.14.3, `@cfworker/json-schema` 4.1.7, `js-base64` 3.9.8.
  - API: `ws` 8.23.1, `ip-address` 10.7.7.
  - Dev tooling: `@playwright/test` / `playwright` / `playwright-core` 1.65.1 -> 1.65.2 (same Chromium build 1255), `globals` 17.14.0 -> 17.15.0, `minimatch` 11.0.10, `brace-expansion` 5.1.2, `flatted` 3.5.1.
- `allowScripts` unchanged: no package with an install script changed version; `npm ci` with npm 11.20.0 is silent.
- After all changes, with npm 11.20.0: `npm ci`, `npm run ci` (desktop 565/565, api 1088/1088, eval 121/121, schemas 57/57), `npm run build --workspace @bandsearch/desktop`, E2E 19/19, `cargo build --locked` and `cargo test --locked` (28/28) all green. The Rust build did not change `gen/schemas`.

### Deferred (minor, not major): Tauri 2.13
`tauri` 2.13.0 (with `tauri-build` / `tauri-plugin` 2.8.0, `tauri-utils` 2.11.0) and `@tauri-apps/api` / `@tauri-apps/cli` 2.13.0 were released on 2026-11-28. It is semver-compatible and was tried locally (`cargo update -p tauri --precise 2.13.0 -p tauri-plugin -p tauri-build` plus the JS packages): Linux `cargo build` and `cargo test` (28/28) passed. It was **not applied**, because it is more than a routine bump:
- It replaces the whole Linux GUI binding stack: `gtk`/`gdk`/`atk` 0.18 -> 0.19, `glib`/`gio`/`cairo-rs` 0.18 -> 0.22, `webkit2gtk` 2.0 -> 3.1, `soup3` 0.5 -> 0.9, `wry` 0.57 -> 0.58, `tao` 0.37 -> 0.38, `tray-icon` 0.27, `muda` 0.22 (87 lockfile entries change).
- It widens what `core:default` grants the window (the app's capability uses `core:default`): new `core:path:allow-resolve-external-bin` and more tray commands in the defaults; new `core:app` profile permissions appear (not granted). The regenerated `gen/schemas/` would have to be committed with it.
- CI does not compile the Rust crate, so Windows and macOS would first be built by the release workflow; and v0.5.0 is not out yet (above).
- Upside: it removes the unsound `glib` 0.18 (RUSTSEC-2024-0429) and unmaintained `proc-macro-error` (RUSTSEC-2024-0370) warnings from `cargo audit`.
Suggestion: once v0.5.0 is published, move Tauri JS and Rust to 2.13 together in a dedicated PR and check it with a test build (`docs/releasing.md`, "Test builds") on all three platforms.

### Dependabot PRs (open, not duplicated)
| PR | Change | CI | Assessment |
|---|---|---|---|
| #400 | `i18next` 27.2.9 -> 27.2.10 | green | Patch; safe to merge. |
| #398 | `@types/node` 26.6.10 -> 26.6.11 | green | Types only, patch; safe to merge. |
| #397 | `eslint` 10.15.0 -> 10.16.0 | green | Dev tooling, minor; safe to merge. Its `cross-spawn` range is unchanged, so this PR's security fix does not depend on it. |
| #399 | `@tursodatabase/sync` 0.7.2 -> 0.8.4 | green | Pre-1.0 minor (breaking by semver convention); also changes the range in `services/api/package.json`. The tests replace `connect` with a fake database (`services/api/test/turso-sync-client.test.ts`), so green CI does not exercise the real package against a Turso server. Needs owner review and a manual sync check. |
| #396 | `typescript` 6.0.3 -> 7.0.2 | **red** | Major. `npm ci` fails with `ERESOLVE`: `typescript-eslint` 8.74.0 (latest) requires `typescript` `>=4.8.4 <6.1.0`. Cannot merge until `typescript-eslint` supports 7.x (only `8.74.1-alpha` canaries so far). |
All of them and this PR edit `package-lock.json`; whichever merges later may need a rebase (Dependabot does that itself).

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | **1 critical at baseline, new**: `cross-spawn` 7.0.6 (GHSA-ghv9-86vm-4v8m) -> **0**. |
| Python | `pip-audit` | nothing to audit (`dependencies = []`); "No known vulnerabilities found", exit 0. |
| Rust | `cargo audit` | 0 vulnerabilities. **New warning**: `pin-project-lite` 0.2.17 yanked -> fixed (0.2.19). Informational warnings unchanged (transitive, no fix within Tauri 2.12): unmaintained `chrono` (RUSTSEC-2026-0543), `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`; unsound `glib` 0.18. Tauri 2.13 would remove the `glib` and `proc-macro-error` ones (see above). |

### Other observations
- `cargo clippy` `needless_borrow` at `apps/desktop/src-tauri/src/main.rs:626` (`build_app_menu(&app.handle())`) is still there. No workflow runs clippy. Unchanged.
- `apps/desktop/src-tauri/Cargo.toml` still declares `rust-version = "1.77"` (the Tauri crates need 1.90). Unchanged; owner's call.
- The weekly audit still caches `cargo-audit` under a key without a version. Unchanged.
- `pnpm-lock.yaml` is no longer in the repository (last week's note about #205 is resolved).
- Still worth doing before or with the next release: a test build that installs an update from the previous release, to confirm the in-app update flow end to end.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` | 6.0.3 | 7.0.2 | Major. `typescript-eslint` 8.74.0 (newest stable) still requires `typescript` `<6.1.0`; Dependabot #396 fails CI for that reason. Wait for a stable `typescript-eslint` that accepts 7.x. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.4 | Pre-1.0 minor bump (breaking by semver convention); open as Dependabot #399 with green CI, needs owner review of the sync API. |
| `tauri` and Tauri crates | 2.12.7 | 3.0.0-alpha.6 | Pre-release of the next major only; nothing to do. (2.13.0 is available but deferred, see above.) |

---

## 2026-11-25

### Checks performed
- `git fetch origin`; branch `claude/eloquent-volta-upd44z` created from `origin/staging` (`eeec61b`). No open PRs at the start of the run. No open `security-audit` issue (but see the weekly-audit fix below: the workflow could not open one).
- GitHub Actions: the latest runs on `staging` (PR #347 into `main`) and on `main` (CI push, Release, release-please for v0.4.6, Weekly Security Audit on 2026-11-23) all succeeded. All recent feature-PR CI runs were green.
- Toolchain as last week: Node 26.12.1 (from `.nvmrc`) and npm 11.20.0 (the npm Node 26.12.1 ships, which CI uses), installed in a scratch directory; a local copy of that Node as the stand-in for the gitignored `binaries/node-*` sidecar.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 558/559 (1 skip: `tauri-config.test.ts`, before the sidecar stand-in was in place; 559/559 afterwards), api 1071/1071, eval 121/121, schemas 57/57. Rust: `cargo build --locked` ok, `cargo test --locked` 28/28. **Nothing broken on `staging`** as far as the checks go, but the weekly audit workflow was silently broken (below).
- Security: `npm audit`, `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (cargo-audit 0.23.0), `pip-audit` on the `uv export` requirements (empty: `dependencies = []`). Outdated survey: `npm outdated` (root and per workspace), `cargo update --dry-run`, `cargo info` for the Tauri crates.
- Playwright E2E run locally again: Playwright 1.65.1 expects Chromium build 1255, the CDN is blocked, so the pre-installed build 1243 was linked in its place in a scratch `PLAYWRIGHT_BROWSERS_PATH` (nothing under `/opt` changed). `npm run test:e2e` with the CI dummy keys: 19/19 passed.

### Fixes applied
- **Weekly Security Audit never reported anything (`fix(ci)`, `.github/workflows/weekly-audit.yml`).** Each audit step ran `REPORT=$(audit ...) || true` and then `STATUS=$?`. `$?` there is the status of `|| true`, so it was always 0, `has_vulns` was always `false`, and the "Open or update security issue" step never ran. The 2026-11-23 run passed although `Cargo.lock` already contained `url` 2.5.8 (RUSTSEC-2026-0592, published 2026-11-20). Verified locally that `cargo audit` exits 1 on the old lockfile and 0 on the new one, and that `pip-audit` on the empty export exits 0, so the fix will not open a false issue for Python. The steps now use `STATUS=0; REPORT=$(audit ...) || STATUS=$?`. Note: scheduled workflows run from `main`, so the fix only takes effect once `staging` is merged into `main`; the first run after that may open an issue for `main`'s older `Cargo.lock` until this PR's lockfile is released too.
- **Security (Rust, `Cargo.lock` only, `cargo update -p url -p cookie`)**: `url` 2.5.8 -> 2.5.9 (RUSTSEC-2026-0592, stack overflow in `Url::origin()` on nested `blob:` URLs; via `reqwest`/`tauri-plugin-updater` and the Tauri build crates), `cookie` 0.18.1 -> 0.18.3 (RUSTSEC-2026-0594, medium 6.5: private-cookie nonces can repeat in processes that fork; via `reqwest`). `form_urlencoded` 1.2.2 -> 1.2.3 comes with `url`. `cargo audit`: 2 vulnerabilities -> **0**.
- **Tauri family, Rust (`cargo update -p wry -p tao -p tauri-plugin -p tauri-winres`)**: `wry` 0.57.0 -> 0.57.4, `tao` 0.37.1 -> 0.37.3, `tauri-plugin` 2.7.1 -> 2.7.4, `tauri-winres` 0.3.6 -> 0.3.7. `wry` 0.57.4 adds `dom_query` 0.30 / `html5ever` 0.40 and friends to the lockfile, but only for Android targets (checked with `cargo tree --target`), so nothing new is compiled for Linux, Windows or macOS. `tauri` 2.12.7, `tauri-build` 2.7.6, `tauri-plugin-updater` 2.14.1 and `tauri-plugin-opener` 2.7.3 are already the newest 2.x releases. The JS side (`@tauri-apps/api` 2.12.5, `@tauri-apps/cli` 2.12.6, `@tauri-apps/plugin-opener` 2.7.3) is also already at the newest release and on the same 2.12 minor, so nothing to move there.
- **Safe npm updates** (`npm update`, `package-lock.json` only, `package.json` ranges unchanged):
  - LangChain, moved together: `@langchain/core` 1.4.1 -> 1.5.1, `@langchain/openai` 1.8.4 -> 1.8.5. `@langchain/langgraph` 1.7.5, `-checkpoint` 1.2.3 and `-sdk` 1.17.0 stay and accept `@langchain/core` 1.5 (`npm ls`: one deduped `@langchain/core`, no invalid peers). Transitive: `langsmith` 0.13.0 -> 0.14.0, `openai` 7.60.0 -> 7.64.0.
  - API: `express-rate-limit` 8.7.4 -> 8.7.5, `object-inspect` 1.14.0.
  - Desktop: `i18next` 27.2.5 -> 27.2.9.
  - Dev tooling: `typescript-eslint` and all `@typescript-eslint/*` 8.73.0 -> 8.74.0, `@types/node` 26.6.6 -> 26.6.10, `@types/react` 19.3.0 -> 19.3.3, `@types/estree` 1.0.11, `brace-expansion` 5.1.0. `@types/express` 5.0.6 depends on `@types/body-parser` `*`, so `npm update` moved it 1.19.6 -> 2.2.0; 2.x is the typing for body-parser 2, which is what Express 5 uses, and the typecheck passes.
- `allowScripts` unchanged: no package with an install script changed version (`better-sqlite3` stays 13.2.0, `esbuild` 0.28.2); `npm ci` with npm 11.20.0 is silent.
- After all changes, with npm 11.20.0: `npm ci`, `npm run ci` (desktop 559/559, api 1071/1071, eval 121/121, schemas 57/57), `npm run build --workspace @bandsearch/desktop`, E2E 19/19, `cargo build --locked` and `cargo test --locked` (28/28) all green. The Rust build did not change `gen/schemas`.

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 0 at baseline and after. |
| Python | `pip-audit` | nothing to audit (`dependencies = []`); "No known vulnerabilities found", exit 0. |
| Rust | `cargo audit` | **2 vulnerabilities at baseline, both new**: `url` 2.5.8 (RUSTSEC-2026-0592) and `cookie` 0.18.1 (RUSTSEC-2026-0594) -> **0**. Informational warnings unchanged (transitive, no fix available): unmaintained `chrono` (RUSTSEC-2026-0543), `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`; unsound `glib` 0.18. |

### Other observations
- `cargo clippy --all-targets -- -D warnings` (Rust 1.97) still fails with the one `needless_borrow` lint, now at `apps/desktop/src-tauri/src/main.rs:626` (was 623; `build_app_menu(&app.handle())` should be `build_app_menu(app.handle())`). No workflow runs clippy. Still not changed here (code, not dependencies).
- `apps/desktop/src-tauri/Cargo.toml` still declares `rust-version = "1.77"`, although the Tauri crates need Rust 1.90. Unchanged; owner's call whether to raise it.
- The weekly audit caches the `cargo-audit` binary under a key without a version (`cargo-audit-${{ runner.os }}`), so it is never upgraded. The advisory database is fetched fresh on every run, so findings stay current; only new cargo-audit features or fixes are missed. Not changed.
- Still worth doing before the next release (from last week): a test build that installs an update from the previous release, to confirm the in-app update flow with `tauri-plugin-updater` 2.14. The `wry`/`tao` patch updates this week were only compiled on Linux; the release workflow builds Windows and macOS.
- `pnpm-lock.yaml` is still present and not used by CI (tracked in #205).
- A full `cargo update` would move ~200 crates within semver; only the security and Tauri-family updates above were applied, as in previous weeks. Dependabot is configured for the rest.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` | 6.0.3 | 7.0.2 | Major. `typescript-eslint` 8.74.0 (newest) still requires `typescript` `>=4.8.4 <6.1.0`. Unchanged; wait for a `typescript-eslint` release that accepts 7.x. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.4 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. A new patch (0.8.4) appeared this week; still held. |
| `tauri` and Tauri crates | 2.12.7 | 3.0.0-alpha.6 | Pre-release of the next major only (`tauri-build` 3.0.0-alpha.4, plugins 3.0.0-alpha.3); nothing to do. |

---

## 2026-11-18

### Checks performed
- `git fetch origin`; branch `claude/eloquent-volta-ldn9fh` created from `origin/staging` (`ff9f064`). No open PRs at the start of the run.
- Toolchain: Node 26.12.1 (from `.nvmrc`), installed via `npm i node@26.12.1` in a scratch directory. The sandbox's own npm is 10.9.9, but Node 26.12.1 ships npm 11.20.0, which is what CI uses, so npm 11.20.0 was installed alongside and the final verification ran with it.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 406/407 (1 skip), api 874/874, eval 118/118, schemas 40/40. **Nothing broken on `staging`.** The desktop skip is `tauri-config.test.ts`, which skips while the gitignored `binaries/node-*` sidecar is missing; with the local stand-in in place (see next point) it runs and passes, so the later counts read 407/407.
- Rust: the Tauri system libraries are available again, so the crate was built and tested before and after the update, with a local stand-in for the gitignored `binaries/node-*` sidecar. Baseline `cargo build --locked` ok, `cargo test --locked` 26/26.
- Security: `npm audit`, `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (cargo-audit 0.23.0, installed fresh), `pip-audit` not applicable (`pyproject.toml` has `dependencies = []`, `uv.lock` holds only the project itself). Dependabot alerts are disabled for the repository, so there was nothing to read there. Outdated survey: `npm outdated -ws --include-workspace-root`, crates.io for the Tauri crates.
- Playwright E2E **run locally this week**: Playwright 1.65.1 expects Chromium build 1255 and the browser CDN is blocked, so the pre-installed build 1243 was linked in its place. `npm run test:e2e` (same dummy keys as CI): 19/19 passed. CI runs the real browser.
- Re-checked last week's flagged items: see the tables. Two of them are **resolved** this week (`minimatch`, `zip`).

### Fixes applied
- **Security (npm, `package-lock.json` only, via `npm update`)**: `minimatch` 10.2.6 -> 11.0.9 fixes GHSA-g3hv-75wg-m249 (DoS via glob amplification). It was blocked for two weeks because `eslint` and `typescript-eslint` required `minimatch@^10`. The new `eslint` 10.15.0 (`minimatch@^11.0.5`), `@eslint/config-array` 0.23.6 and `typescript-eslint` / `@typescript-eslint/*` 8.73.0 (`minimatch@^11.0.1`) now accept it, so no `overrides` entry was needed. `npm audit`: 9 moderate -> **0**.
- **Security (Rust, `Cargo.lock` only)**: `tauri-plugin-updater` 2.12.0 -> 2.14.1, which moves `zip` 4.6.1 -> 9.7.0 and fixes all six `zip` advisories (RUSTSEC-2026-0367, -0368, -0369, -0429 and the two new this week, -0545 and -0548). This is a semver-compatible update of the plugin (`tauri-plugin-updater = "2"` in `Cargo.toml` is unchanged); the `zip` major comes with it. `cargo audit`: 6 vulnerabilities -> **0**. Changes in the updater between 2.12 and 2.14 that matter here (from its changelog): it verifies the package bytes against the signing key before installing, it uses `minisign-verify` 0.3 (rejects non-canonical signatures), and AppImage updates on Linux are more robust. The app only uses `check()` and `download_and_install()`, which kept their API; the build and the tests (including the updater config test) pass.
- **Tauri, moved together (JS and Rust stay on 2.12)**:
  - JS (`npm update`): `@tauri-apps/api` 2.12.4 -> 2.12.5, `@tauri-apps/cli` 2.12.4 -> 2.12.6, `@tauri-apps/plugin-opener` 2.7.2 -> 2.7.3.
  - Rust (`cargo update -p tauri --precise 2.12.7`, `cargo update -p tauri-plugin-opener`): `tauri` 2.12.2 -> 2.12.7, `tauri-build` 2.7.2 -> 2.7.6, `tauri-runtime` 2.12.4, `tauri-runtime-wry` 2.12.5, `tauri-utils` 2.10.4, `tauri-codegen` / `tauri-macros` 2.7.6, `tauri-plugin-opener` 2.7.0 -> 2.7.3. A plain `cargo update -p tauri` did not move it, because the newer `tauri` also needs newer versions of `tauri-utils`/`tauri-runtime`, which other crates share; `--precise` lets cargo update them together. Note that `tauri` 2.12.7 was published on the day of this run (2.12.6 two days earlier).
- **Other safe npm updates** (`npm update`, `package-lock.json` only, `package.json` ranges unchanged):
  - LangChain, moved together: `@langchain/core` 1.3.7 -> 1.4.1, `@langchain/langgraph` 1.7.3 -> 1.7.5, `@langchain/langgraph-sdk` 1.15.0 -> 1.17.0, `@langchain/langgraph-checkpoint` 1.2.2 -> 1.2.3, `@langchain/openai` 1.8.3 -> 1.8.4. `@langchain/openai` 1.8.4 requires `@langchain/core` `^1.4.0`, so these could not be split. All peer ranges are satisfied (`npm ls` shows one deduped `@langchain/core`). Transitive: `openai` 7.60.0, `langsmith` 0.13.0.
  - API: `better-sqlite3` 13.1.1 -> 13.2.0, `ws` 8.23.0, `router` 2.3.0, `encodeurl` 2.0.3.
  - Dev tooling: `eslint` 10.15.0, `typescript-eslint` 8.73.0, `@playwright/test` / `playwright` 1.65.1.
- **`allowScripts` in the root `package.json` updated** with `npm install-scripts approve better-sqlite3`: the entry `better-sqlite3@13.0.3` was replaced by `better-sqlite3@13.2.0`. npm 11.20 (the npm CI uses) warned on every `npm ci` that `better-sqlite3`'s install script was not covered by the allowlist. That warning had already been there since last week's bump to 13.1.1. It is a warning, not a failure, because `better-sqlite3` ships prebuilt binaries. After the update `npm ci` is silent.
- After all changes, with npm 11.20.0: `npm ci`, `npm run ci` (desktop 407/407, api 874/874, eval 118/118, schemas 40/40), `npm run build --workspace @bandsearch/desktop`, E2E 19/19 (run with npm 10, same lockfile), `cargo build --locked` and `cargo test --locked` (26/26) all green. The Rust build did not change `gen/schemas`.

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 9 moderate at baseline, **all the single `minimatch` advisory** GHSA-g3hv-75wg-m249 and its dependants -> **0**. |
| Python | `pip-audit` | nothing to audit (`dependencies = []`) |
| Rust | `cargo audit` | **6 vulnerabilities at baseline, all `zip` 4.6.1** (RUSTSEC-2026-0367, -0368, -0369, -0429 and new -0545: AES entries returned without checking their authentication code; new -0548: `ZipStreamReader` uses local-header names that can differ from the central directory) -> **0** via `tauri-plugin-updater` 2.14.1. Informational warnings (transitive, no fix available): unmaintained `proc-macro-error`, `zbus_names`, `zvariant`, `zvariant_derive`, unsound `glib` 0.18, and **new this week**: unmaintained `chrono` 0.4.44 (RUSTSEC-2026-0543), which comes in through the Tauri dependency tree. |

### Other observations
- `cargo clippy --all-targets -- -D warnings` (Rust 1.97) still fails with the one `needless_borrow` lint at `apps/desktop/src-tauri/src/main.rs:623` (`build_app_menu(&app.handle())` should be `build_app_menu(app.handle())`). No workflow runs clippy, so CI is unaffected. Still not changed here (code, not dependencies); a one-character fix if wanted.
- `apps/desktop/src-tauri/Cargo.toml` declares `rust-version = "1.77"`, but every current Tauri crate needs Rust 1.90 (`zip` 9 needs 1.88). The field is out of date; it does not break anything, because the release workflow builds with the latest stable Rust. Owner's call whether to raise it to 1.90.
- **Suggested owner check before the next release:** the updater plugin jumped two minor versions and now checks the package signature before installing. A test build (`docs/releasing.md`, "Test builds") that installs an update from the previous release would confirm the in-app update flow end to end. Nothing in the local tests can cover that.
- `pnpm-lock.yaml` is still present and not used by CI (unchanged, not touched).

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` | 6.0.3 | 7.0.2 | Major. `typescript-eslint` 8.73.0 still requires `typescript` `>=4.8.4 <6.1.0`; it supports TypeScript 7 only through the `@typescript/native` preview (7.1 dev/beta builds). Wait for a stable `typescript-eslint` release that accepts 7.x. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.3 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. Unchanged. |
| `tauri` and Tauri crates | 2.12.7 | 3.0.0-alpha.6 | Pre-release of the next major only; nothing to do. |

Resolved since last week: `minimatch` (now 11.0.9 through eslint/typescript-eslint) and `zip` (now 9.7.0 through `tauri-plugin-updater` 2.14.1).

---

## 2026-11-12 (merge round: open PRs cleared)

At the owner's request every open PR was merged or closed:
- **Merged:** #292 (maintenance 2026-11-04 + 2026-11-11), then Dependabot #283 (`serde_json` 1.0.151 -> 1.0.154), #284 (`tauri` 2.12.1 -> 2.12.2) and #282 (`tauri-build` 2.7.1 -> 2.7.2). All had green CI. They were merged with merge commits because this repository currently allows **only** merge commits: rebase and squash merging are disabled in the settings, although `docs/releasing.md` asks for "Rebase and merge" on feature PRs. All titles are `chore`, so the CHANGELOG is unaffected.
- **Closed as superseded:** #290 (its commit landed via #292).

Verification on the resulting `staging` (`ddc1f30`): `cargo test --locked` in `apps/desktop/src-tauri` passed 26/26, with `Cargo.lock` at `tauri` 2.12.2, `tauri-build` 2.7.2 and `serde_json` 1.0.154.

The build regenerated `apps/desktop/src-tauri/gen/schemas/*.json`, because `tauri` 2.12.2 adds core permissions (`core:app:allow-exit`, `core:window:allow-set-fullscreen-on-monitor`, ...). The regenerated files are committed with this entry, so a build no longer leaves the tree dirty. No capability was changed: the app does not grant the new permissions.

The Tauri JS packages (`@tauri-apps/api` 2.12.4, `@tauri-apps/cli` 2.12.4) are already ahead of the Rust crates and stay compatible within 2.x.

---

## 2026-11-11

### Checks performed
- `git fetch origin`. Last week's maintenance PR **#290 is still open and unmerged**, and `staging` has moved on since (`e1f7730`, docs-only #291). To avoid conflicting lockfile and log edits, this branch is `origin/staging` **plus #290's single commit cherry-picked** (identical patch). If #290 is merged first, rebasing drops the duplicate; if it is not, merging this PR also lands #290's changes, and #290 can then be closed. Other open PRs: Dependabot #282 (`tauri-build`), #283 (`serde_json`), #284 (`tauri`), all Rust. They were **not duplicated**.
- `staging` CI: `ci.yml` only runs on `pull_request` and pushes to `main`, so there are no direct `staging` runs. The latest PR run against it (#290: checks on ubuntu and windows, e2e, conventional-commits) was green.
- Toolchain: Node 26.12.1 (from `.nvmrc`), installed via `npm i node@26.12.1` in a scratch directory.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 402/403 (1 pre-existing skip), api 843/843, eval 118/118, schemas 40/40. **Nothing broken on `staging`.**
- The Tauri system libraries (`libwebkit2gtk-4.1-dev`, `libgtk-3-dev`) are available in this sandbox this week, so the Rust side was **built and tested locally** for the first time in several cycles. A local stand-in for the gitignored `binaries/node-*` sidecar was used, and regenerated `gen/schemas` files were reverted. Result: `cargo build` ok, `cargo test` 26/26.
- Security: `npm audit`, `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (cargo-audit installed fresh), `pip-audit` not applicable (`dependencies = []`). Outdated survey: `npm outdated -ws --include-workspace-root`.
- Playwright E2E not run locally (browser CDN blocked); CI runs it.

### Fixes applied
- **Security / soundness (Rust, `Cargo.lock` only, `cargo update -p rustix -p tokio -p async-executor`)**: `rustix` 1.1.4 -> 1.1.6 (RUSTSEC-2026-0486, xattr functions mark unwritten bytes as initialised), `tokio` 1.52.1 -> 1.54.1 (RUSTSEC-2026-0386, `AsyncFd::new` violates I/O safety; patched in >= 1.53.3), `async-executor` 1.14.0 -> 1.14.1 (1.14.0 was yanked). All transitive, semver-compatible. Verified with `cargo build` and `cargo test` (26 passed).
- **Safe npm updates** (`npm update`, `package-lock.json` only, `package.json` ranges unchanged):
  - LangChain, moved together: `@langchain/core` 1.3.4 -> 1.3.7, `@langchain/langgraph` 1.6.1 -> 1.7.3, `@langchain/langgraph-sdk` 1.12.10 -> 1.15.0, `@langchain/openai` 1.8.0 -> 1.8.3, `@langchain/google-genai` 2.3.4 -> 2.3.6, `@langchain/protocol` 0.0.20 -> 0.0.21. Transitive: `openai` 7.45.1 -> 7.55.0, `langsmith` 0.11.4 -> 0.12.0, both within `@langchain/*` ranges.
  - API: `better-sqlite3` 13.0.3 -> 13.1.1, `express-rate-limit` 8.7.3 -> 8.7.4, `dotenv` 18.0.9 -> 18.0.10, `qs` 6.17.1, `ws` 8.22.2, `semver` 7.8.6.
  - Dev tooling: `typescript-eslint` (and all `@typescript-eslint/*`) 8.72.1 -> 8.72.2, `@playwright/test` / `playwright` 1.64.1 -> 1.65.0.
- **Deliberately not bumped:** `@tauri-apps/plugin-opener` 2.7.2 -> 2.7.3. It was reset to 2.7.2 in the lockfile because Tauri JS packages and Rust crates should move together, and the Rust Tauri bumps are pending in Dependabot #282-#284.
- After: `npm ci`, `npm run ci` (same counts as baseline), desktop build, `cargo build` / `cargo test` all green. `npm ls` shows only the usual unmet *optional* peers.

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 10 moderate, **all the same single advisory** reported last week: `minimatch` 10.2.6 GHSA-g3hv-75wg-m249 (DoS via glob amplification, fixed in >= 11.0.1). npm now also lists every dependant (`eslint`, `@eslint/config-array`, the `@typescript-eslint/*` chain), so the count rose from 1 to 10 without any new vulnerable package. `eslint` 10.14.0 (latest) still requires `minimatch@^10`; `npm audit fix --force` would downgrade to eslint 9 and was rejected. Dev/lint tooling only, not shipped. |
| Python | `pip-audit` | nothing to audit |
| Rust | `cargo audit` | **4 vulnerabilities, unchanged** (`zip` 4.6.1: RUSTSEC-2026-0367, -0368, -0369, -0429). New this week and **fixed**: `rustix` RUSTSEC-2026-0486, `tokio` RUSTSEC-2026-0386, yanked `async-executor` 1.14.0. Remaining informational warnings are transitive and unchanged: unmaintained `proc-macro-error`, `zbus_names`, `zvariant*`; unsound `glib` 0.18. |

### Other observations
- `cargo clippy --all-targets -- -D warnings` (Rust 1.97) fails with one `needless_borrow` lint at `apps/desktop/src-tauri/src/main.rs:623` (`build_app_menu(&app.handle())` should be `build_app_menu(app.handle())`). No workflow runs clippy, so CI is unaffected. It was not changed here (code, not dependencies). It is a one-character fix if wanted.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `zip` (Rust, transitive via `tauri-plugin-updater`) | 4.6.1 | 9.x | Fix needs a major `zip`; only upstream `tauri-plugin-updater` can move it. Low exposure: the updater only unpacks minisign-verified release archives. Re-check each week. |
| `minimatch` (dev, via eslint / typescript-eslint) | 10.2.6 | 11.0.8 | Major; blocked until `eslint` and `typescript-eslint` accept `minimatch@11`. An `overrides` entry would force an untested major under eslint. |
| `typescript` | 6.0.3 | 7.0.2 | Major; `typescript-eslint` has no TypeScript 7 support yet. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.3 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. |

---

## 2026-11-04

### Checks performed
- `git fetch origin`; branch `claude/eloquent-volta-9i7142` reset to `origin/staging` (`29cbb77`). Open PRs: Dependabot #282 (`tauri-build`), #283 (`serde_json`), #284 (`tauri`), all Rust. They were **not duplicated**.
- Toolchain: sandbox default is Node 22; CI/production use the exact version in `.nvmrc` (26.12.1), installed via `npm i node@26.12.1` in a scratch directory.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 402/403 (1 pre-existing skip), api 843/843, eval 118/118, schemas 40/40. **Nothing broken on `staging`.**
- `npm audit`, `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (installed fresh, v0.22.2), `pip-audit` not applicable (`dependencies = []`).
- **Not run:** `cargo check` / `cargo test` (Tauri system libraries cannot be installed in this sandbox); no Rust code or lockfile was changed. Playwright E2E not run (browser CDN blocked); CI runs it.

### Fixes applied
- **Safe npm updates** (`npm update`, `package-lock.json` only, `package.json` ranges unchanged): `@langchain/core` 1.3.1 -> 1.3.4 and `@langchain/langgraph` 1.5.3 -> 1.6.1 (bumped together so the LangChain packages stay compatible), `express-rate-limit` 8.7.1 -> 8.7.3, `eslint` 10.13.0 -> 10.14.0, `globals` 17.13.0 -> 17.14.0.
- After: `npm run ci` green with the same counts as baseline, desktop build green.

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | **1 moderate, new this week**: `minimatch` GHSA-g3hv-75wg-m249 (DoS via glob amplification), fixed in >= 11.0.1. `eslint`, `@eslint/config-array` and `@typescript-eslint/typescript-estree` all still depend on `minimatch@^10`, so there is no fix within their ranges; `npm audit fix --force` would downgrade eslint to 9 and was rejected. Dev/lint tooling only. Re-check weekly. |
| Python | `pip-audit` | nothing to audit |
| Rust | `cargo audit` | 4 vulnerabilities, all `zip` 4.6.1 (RUSTSEC-2026-0367, -0368, -0369 and the new -0429), plus the usual informational unmaintained warnings (`proc-macro-error`, `zbus_names`, `zvariant*`, `glib`). |

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `zip` (Rust, transitive via `tauri-plugin-updater`) | 4.6.1 | 9.x | Fix needs a major `zip`; only upstream `tauri-plugin-updater` can move it. Low exposure: the updater only unpacks minisign-verified release archives. Re-check each week. |
| `typescript` | 6.0.3 | 7.0.2 | Major; `typescript-eslint` has no TypeScript 7 support yet. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.3 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. |

---

## 2026-10-28

### Checks performed
- `git fetch origin`; branch reset to `origin/staging` (`88c8846`). No open PRs at the start of the run.
- Toolchain: sandbox default is Node 22; `.nvmrc` pins 26.12.1. Installed Node 26.12.1 via `npm i node@26` in a scratch directory.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 402/403 (1 pre-existing skip), api 843/843, eval 118/118, schemas 40/40.
- `npm audit`: **3 vulnerabilities** at baseline (see below). `cargo audit` (v0.22.2): 3 vulnerabilities (`zip`).
- **Not run:** `cargo check` / `cargo test` (the sandbox has no GTK/webkit system libraries, `gdk-3.0.pc` missing). CI does not compile the Rust crate either.

### Fixes applied
- **Security (npm, lockfile only, `npm audit fix`)**, all transitive via `express`:
  - `body-parser` 2.0.0-2.3.0 -> fixed (high, GHSA-27r3-jxmh-p828, DoS via trailing bytes after a compressed request body)
  - `qs` <= 6.16.0 -> fixed (moderate, GHSA-6pq8-jhm2-2vcw, `qs.stringify` with `arrayFormat: 'comma'` throws on a crafted array element)
  - `ip-address` <= 10.7.3 -> fixed (moderate, GHSA-rxp7-6hxx-x8q5, quadratic-time `Address6` zone-id match)
- **Safe npm updates** (`npm update`, `package-lock.json` only, ranges in `package.json` unchanged): `@langchain/core` 1.2.20 -> 1.3.1, `@langchain/langgraph` 1.5.1 -> 1.5.3, `@langchain/openai` 1.6.3 -> 1.8.0 (these three share `@langchain/core` as peer; moved together, `npm ls` shows no peer conflicts), `@tauri-apps/api` / `@tauri-apps/cli` 2.12.4, `@tauri-apps/plugin-opener` 2.7.2, `dotenv` 18.0.9, `@types/node` 26.6.6.
- **Tauri crates deliberately not bumped.** The Rust side (`tauri` 2.12.1, `tauri-plugin-opener` 2.7.0) cannot be compiled here and CI does not build it, so a bump would be unverified. Tauri only requires JS and Rust to agree on major.minor (2.12), which still holds. **Suggest** running `cargo update -p tauri -p tauri-build -p tauri-plugin-opener` (2.12.2 / 2.7.2 / 2.7.2) on a machine with the Tauri toolchain.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `zip` (Rust, transitive via `tauri-plugin-updater`) | 4.6.1 | 9.0.0 | RUSTSEC-2026-0367, -0368, -0369 (symlink / SUID handling in archive *extraction*). Only upstream `tauri-plugin-updater` can move it. Unchanged since last week. |
| `typescript` | 6.0.3 | 7.0.2 | Major; `typescript-eslint` peer range still caps TypeScript below 6.1. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.3 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. |

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 3 (1 high, 2 moderate) at baseline -> **0** |
| Python | `pip-audit` | nothing to audit (`dependencies = []`) |
| Rust | `cargo audit` | 3 (all `zip`, awaiting upstream); informational unmaintained warnings (`proc-macro-error`, `zbus_names`, `zvariant*`, `glib`) unchanged, transitive |

### Post-change verification
- `npm ci`, `npm run ci` and `npm run build --workspace @bandsearch/desktop` green with the same counts as baseline.

---

## 2026-10-21

### Checks performed
- `git fetch origin`. The 2026-10-14 maintenance PR (#273: `rustls` fix and npm updates) is still open and unmerged, so this branch is **stacked on its head** (`42f1c9d`) instead of `origin/staging`; its fixes are not repeated here. Other open PRs: #271, #272, #274 (docs / release merge-back, untouched).
- Toolchain: sandbox default is Node 22; CI uses Node 26. Installed Node 26.12.0 via `npm i node@26` in a scratch directory.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 402/403 (1 pre-existing skip), api 843/843, eval 118/118, schemas 36/36.
- `npm audit`: **0 vulnerabilities**. `cargo audit` (installed fresh): **5 vulnerabilities** (see below).
- `npm outdated` per workspace.
- **Not run:** `cargo check` / `cargo test` (Tauri system libraries cannot be installed in this sandbox). The Rust change is a lockfile patch bump of two transitive crates.

### Fixes applied
- **Security (Rust, lockfile only, `cargo update -p rustls-webpki -p webpki-root-certs`)**: `rustls-webpki` 0.103.15 -> 0.103.16 (RUSTSEC-2026-0382, certificate verification may accept distrusted intermediates) and `webpki-root-certs` 1.0.9 -> 1.0.10 (RUSTSEC-2026-0383, bundled roots trust distrusted emSign intermediates).
- **Safe npm updates** (`npm update`, `package-lock.json` only, ranges unchanged): `@langchain/core` 1.2.17 -> 1.2.20, `@langchain/google-genai` 2.3.2 -> 2.3.4, `@langchain/langgraph` 1.5.0 -> 1.5.1, `@langchain/openai` 1.6.2 -> 1.6.3. They were bumped together so the LangChain packages stay compatible.
- **Deliberately not bumped:** `@tauri-apps/api` 2.12.4, `@tauri-apps/cli` 2.12.4, `@tauri-apps/plugin-opener` 2.7.2. The Tauri JS packages and Rust crates should move together and the Rust side cannot be built here.

### Majors / not fixable - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `zip` (Rust, transitive via `tauri-plugin-updater`) | 4.6.1 | 9.0.0 | RUSTSEC-2026-0367, -0368, -0369 (symlink / SUID handling in archive *extraction*). Fix needs a major `zip`; only upstream `tauri-plugin-updater` can move it. Low exposure: the updater only unpacks minisign-verified release archives. Re-check each week. |
| `typescript` | 6.0.3 | 7.0.2 | Major; `typescript-eslint` peer range still caps TypeScript below 6.1. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.3 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. |

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 0 |
| Python | `pip-audit` | nothing to audit (`dependencies = []`) |
| Rust | `cargo audit` | 5 at baseline -> **3** (all `zip`, awaiting upstream); informational unmaintained warnings (`proc-macro-error`, `zbus_names`, `zvariant*`, `glib`) unchanged, transitive |

### Post-change verification
- `npm ci`, `npm run ci` and `npm run build --workspace @bandsearch/desktop` green with the same counts as baseline.

---

## 2026-10-14

### Checks performed
- `git fetch origin`; branch reset to `origin/staging` (`e21d66d`). Open PRs: #271 (docs roadmap), #272 (release v0.4.3 merge-back); no dependency PRs open.
- Toolchain: sandbox default is Node 22; CI uses Node 26. Installed Node 26.11.1 via `npm i node@26` in a scratch directory.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) - **green**: desktop 402/403 (1 pre-existing skip), api 843/843, eval 118/118, schemas 36/36.
- `npm audit`: **0 vulnerabilities**. `cargo audit` (installed fresh, v0.22.2): **4 vulnerabilities** in `rustls` 0.23.45 (see below).
- `npm outdated` per workspace.
- **Not run:** `cargo check` / `cargo test` (Tauri system libraries cannot be installed in this sandbox). The Rust change is a patch bump of one transitive crate, lockfile only.

### Fixes applied
- **Security (Rust, lockfile only, `cargo update -p rustls`)**: `rustls` 0.23.45 -> 0.23.46 fixes RUSTSEC-2026-0346 (`Debug` output of client session values exposes TLS secrets), -0347 (buffered data sent to outer server after ECH rejection), -0348 (brotli certificate decompression can allocate up to 1 GiB before authentication), -0349 (unauthenticated ServerHello can downgrade later connections to classical key exchange). All published 2026-10-14. `cargo audit` now reports 0 vulnerabilities.
- **Safe npm updates** (`npm update`, `package-lock.json` only, ranges in `package.json` unchanged): `@langchain/langgraph` 1.4.18 -> 1.5.0 (minor), `@playwright/test` 1.64.1, `@types/node` 26.6.5, `dotenv` 18.0.8, `express` 5.3.0, `react` / `react-dom` 19.3.1, `typescript-eslint` 8.71.2, `zod` 4.6.7. After: `npm ci`, `npm run ci` (same counts as baseline), desktop build, `npm audit` all green.
- **Deliberately not bumped:** `@tauri-apps/api` 2.12.4, `@tauri-apps/cli` 2.12.2, `@tauri-apps/plugin-opener` 2.7.1. The Tauri JS packages and Rust crates should move together and the Rust side cannot be built here.

### Majors - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` | 6.0.3 | 7.0.2 | Major; `typescript-eslint` peer range still caps TypeScript below 6.1. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.3 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. |

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 0 |
| Python | `pip-audit` | nothing to audit (`dependencies = []`) |
| Rust | `cargo audit` | 4 (`rustls`) at baseline -> **0** after update; informational unmaintained warnings (`proc-macro-error`, `glib`, ...) unchanged, transitive |
## 2026-10-23 (out of band: Node security release)

### Trigger
- Render notice about the eMudhra intermediate-certificate compromise (2026-10-19) and Node's 2026-10-21
  security release (TLS hostname-check bypass, Brotli decompression RCE, eMudhra distrust). Patched Node 26:
  `26.12.1`. See Render's [eMudhra advisory](https://render.com/docs/advisory-emudhra).

### Fixes applied
- `.nvmrc` `26` -> `26.12.1` (exact; Render resolves the API's Node from it), root `engines.node` `>=26.12.1`.
- Desktop installers bundled a hardcoded Node `v26.5.1` sidecar (`release.yml`, all three platforms): now read
  from `.nvmrc`. Every shipped desktop release up to v0.4.3 carries the vulnerable Node until the next release.
- All `setup-node` steps use `node-version-file: .nvmrc` instead of `node-version: 26`, so CI tests the Node
  production runs. Tests in `shared/schemas/test/` guard all three.
- No npm package bundles its own CA store; `uv.lock` has no `certifi`. The API's HTTPS clients use Node's.
- Desktop `Cargo.lock` (`cargo update -p`): `webpki-root-certs` 1.0.9 -> 1.0.11, `rustls-webpki` 0.103.15 ->
  0.103.16, the minimums the advisory gives for the eMudhra distrust. `rustls-native-certs` uses the OS store.

### Checks performed
- `npm run ci` (lint incl. `lint:py` via `uvx`, typecheck, tests) green on local Node 26.8.1.
- `cargo check --locked` for the desktop crate green.
- Not run: desktop build with the new sidecar (needs the release workflow).

---

## 2026-10-07

### Checks performed
- `git fetch origin`; `git checkout -B claude/eloquent-volta-ouyr43 origin/staging` (`635e805`, merge of #243).
- Toolchain: the sandbox has no `nvm` and defaults to Node 22.22.0; CI uses Node 26. Installed Node 26.10.0
  via `npm i node@26` in a scratch directory and put it on `PATH`. Python lint tools (`ruff`, `black`) installed via pip.
- Baseline (before changes) `npm ci` + `npm run ci` (lint + typecheck + test) + `npm run build --workspace
  @bandsearch/desktop` - **green**: desktop 392/393 (1 pre-existing skip), api 761/761, eval 118/118, schemas 35/35.
- `npm audit`: **3 vulnerabilities** at baseline (see Fixes applied). `uv export` + `pip-audit`: nothing to audit
  (`dependencies = []`). `cargo audit` (cargo-audit already installed): 0 vulnerabilities, 7 informational warnings.
- `npm outdated` per workspace and root; `cargo update --dry-run`.
- **Not run:** `cargo check` / `cargo test`. `apt-get install librsvg2-dev patchelf` (and the other Tauri system
  libraries) failed with "Unable to locate package" in this sandbox's network, so the Tauri crate cannot be built here.
  CI has no Rust job. `test:e2e` not run (no user-facing code touched).

### Fixes applied
- **Security (npm, lockfile only, `npm audit fix`)**: `proxy-addr` 2.0.7 (critical, GHSA-jqcg-44mw-7w3h, IP spoofing
  via IPv4-mapped IPv6 trust subnet), `ip-address` 10.4.0 (moderate, 4 advisories incl. SSRF-relevant link-local/NAT64
  classification), `brace-expansion` (high, 3 ReDoS/stack-exhaustion advisories) - all transitive. `npm audit` now
  reports **0 vulnerabilities**.
- **Safe npm updates** (`npm update`, `package-lock.json` only, caret ranges unchanged):
  `@langchain/core` 1.2.14 -> 1.2.17, `dotenv` 18.0.5 -> 18.0.6, `eslint` 10.11.0 -> 10.12.0,
  `express-rate-limit` 8.7.0 -> 8.7.1, `globals` 17.12.0 -> 17.13.0, `typescript-eslint` 8.70.1 -> 8.71.1.
- **Deliberately left to open Dependabot PRs** (#229-#235): `@types/node` 26.6.4, `tauri` 2.12.1, `tauri-build` 2.7.1,
  `tauri-plugin-opener` 2.7.0, `@tauri-apps/cli` 2.12.1, `@tauri-apps/plugin-opener` 2.7.0, `@langchain/langgraph`
  (PR targets 1.4.18; latest is 1.4.21). `@tauri-apps/api` 2.11.1 -> 2.12.1 has no PR of its own; it was **not** bumped
  so the Tauri JS and Rust crates stay in sync - the owner should move it together with the Tauri PRs.
- Rust: no `Cargo.lock` change (no vulnerabilities; blanket `cargo update` avoided per precedent).

### Majors - flagged, NOT applied
| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` | 6.0.3 | 7.0.2 | Major; `typescript-eslint` peer range still caps TypeScript below 6.1. |
| `@tursodatabase/sync` (`services/api`) | 0.7.2 | 0.8.2 | Pre-1.0 minor bump (breaking by semver convention); needs owner review of the sync API. |

### Security audit results
| Ecosystem | Tool | Result |
|---|---|---|
| npm | `npm audit` | 3 at baseline (1 critical, 1 high, 1 moderate) -> **0** after `npm audit fix` |
| Python | `pip-audit` | nothing to audit (`dependencies = []`) |
| Rust | `cargo audit` | 0 vulnerabilities; 7 informational unmaintained/unsound warnings (`proc-macro-error`, `unic-*`, `glib`), all transitive, unchanged |

### Notes
- Dual lockfiles still present: `pnpm-lock.yaml` is not used by CI (`npm ci` only) and was not touched.
- After updates: `npm ci`, `npm run ci` and desktop build all green with the same counts as baseline.

---

## 2026-09-23

### Checks performed
- `git fetch origin`: the designated branch (`claude/eloquent-volta-56037b`) had already been deleted
  from the remote by the time this cycle started (`fetch` reported `[deleted] -> origin/claude/
  eloquent-volta-56037b`) — i.e. it was a fresh seed with no unique commits, not a branch to compare
  against `origin/staging`. Ran `git checkout -B claude/eloquent-volta-56037b origin/staging`
  (`ec82aac`, merge of #206) per this cycle's own seeding instructions, confirmed clean working tree.
- Matched local toolchain to CI (`node-version: 26` in both `ci.yml` jobs, `engines: ">=26"` in root
  `package.json`, `.nvmrc` = `26`): sandbox default was Node `v22.22.2`; installed Node 26 via `nvm
  install 26` → resolved `v26.10.0` (plain, correctly-labeled version this cycle, no alpha-mislabeling
  artifact). Installed the Tauri Linux system deps fresh (`libwebkit2gtk-4.1-dev libgtk-3-dev
  libayatana-appindicator3-dev librsvg2-dev patchelf`), as every cycle needs in this sandbox.
- Baseline `npm ci` + `npm run ci` (lint+typecheck+test) + `npm run build --workspace
  @bandsearch/desktop` — **fully green** before any changes: lint clean (including `lint:py` via
  `ruff`/`black` on the placeholder `main.py` — one environment-only warning, see Notes), typecheck
  clean, tests **1,160/1,161** (desktop 390/391 pass + 1 pre-existing skip, api 710/710, eval 26/26,
  schemas 34/34 — `api` +2 and `eval` +10 over last cycle's counts, organic growth, not this cycle's
  doing), build clean. `npm ci` surfaced no `allowScripts` warning.
- `npm audit` (workspace-wide), `uv export --format requirements-txt --no-hashes` + `pip-audit`,
  `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (`cargo-audit` 0.22.2, already present in
  this sandbox — no fresh compile needed this cycle) — all re-run rather than trusting last week's
  automated `weekly-audit.yml` run.
- Rust build/test verification: `pkg-config --exists gdk-3.0` / `webkit2gtk-4.1` both succeeded after
  installing the system deps above. Created the local-dev-only Node sidecar symlink per
  `apps/desktop/src-tauri/binaries/README`'s documented command, ran `cargo check` and `cargo test`
  (23/23 pass, same count as 2026-09-16), then **deleted the symlink again** before committing
  (confirmed `git status` clean of it afterward).
- Additionally ran `cargo clippy --all-targets -- -D warnings` in `apps/desktop/src-tauri`, which is
  not part of `ci.yml` (CI has no Rust job at all — only the `checks` job's JS/Python lint+typecheck+
  test and the separate `e2e` job; the task framing's assumption of "a Rust job and Python job" in
  `ci.yml` does not match what's actually in the file) but was worth checking as extra baseline
  signal — see Notes for the one finding.
- `npm outdated` per workspace (root, `apps/desktop`, `services/api`, `services/eval`,
  `shared/schemas`) — worked correctly per-workspace this cycle (npm 11.19.1); ran per-workspace
  regardless, per standing precedent.
- `uv pip list --outdated` / reconfirmed `pyproject.toml` still declares `dependencies = []` —
  nothing installed, nothing outdated, `main.py` remains the trivial placeholder.
- `cargo update --dry-run --manifest-path apps/desktop/src-tauri/Cargo.toml` — 184 packages have
  newer in-range versions available (including `tauri 2.11.5→2.11.6`, `tauri-plugin-updater
  2.11.0→2.12.0`, large transitive churn). None of the 7 informational-warning crates
  (`proc-macro-error`, `unic-*` ×5, `glib`) appear in the diff — confirmed by grepping the dry-run
  output for each — so none of them have a newer in-range version to fix the warning with; no
  security-relevant bump was available this cycle, so — same precedent as every prior cycle — no
  blanket `cargo update` was applied.
- Fetched the 3 open PRs against `staging` via `list_pull_requests` and cross-referenced every
  candidate bump against them: #211 (`zod` 4.5.4→4.6.5), #212 (`dotenv` 17.4.2→18.0.0, major — left
  entirely untouched, Dependabot's own diff), #213 (`@types/react-dom` 19.2.7→19.3.0). Also confirmed
  a 4th open PR, #214 (`eikrad`'s own docs fix, unrelated to dependencies) — left alone, not read
  beyond confirming it exists and isn't a maintenance/Dependabot PR.
- Checked `.github/workflows/weekly-audit.yml`'s most recent run (`35597005133`, 2026-09-21,
  `success`) and confirmed 0 open `security-audit`-labelled issues via a fresh `list_issues` query —
  consistent with this cycle's own from-scratch audit finding nothing.
- Checked recent `CI` workflow runs on `staging`: most recent (`35153810577`, PR #206's merge,
  2026-09-16) is `completed`/`success`; no runs since because nothing has merged to `staging` since.
- Re-ran `npm run ci` + desktop build + `npm audit` (all Node 26) after applying updates.

### CI health (staging)
Confirmed clean via fresh `actions_list`/`list_issues` queries, not assumed from task framing: most
recent `CI` run on `staging` (`35153810577`, tip `ec82aac`, PR #206) `completed`/`success`; most
recent `Weekly Security Audit` run (`35597005133`, 2026-09-21) `completed`/`success`, and 0 open
`security-audit`-labelled issues — consistent with this cycle's own audit (see below).

### Fixes applied

- **No new npm security vulnerabilities this cycle.** Baseline `npm audit`: **0 vulnerabilities**
  (workspace-wide), unchanged after updates.

- **No Rust security fix needed this cycle.** `cargo audit`: **0 vulnerabilities** before and after
  (nothing changed in `Cargo.lock` this cycle — see Checks performed for why). 7 informational
  unmaintained/unsound warnings remain, identical set and count to 2026-09-16
  (`proc-macro-error`, `unic-char-property`/`unic-char-range`/`unic-common`/`unic-ucd-ident`/
  `unic-ucd-version`, `glib` iterator unsoundness) — all transitive, no independently-fixable
  upstream version available this week either.

- **Safe npm updates** — applied only where **not** already covered by one of the 3 open Dependabot
  PRs (`npm update` targeted at specific packages; all already used caret ranges, no `package.json`
  edits needed):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | root | `@types/node` | 26.6.1 | 26.6.2 |
  | root | `eslint` | 10.10.0 | 10.11.0 |
  | root | `tsx` | 4.23.13 | 4.23.15 |
  | root | `typescript-eslint` (+ `@typescript-eslint/*` sub-packages) | 8.70.0 | 8.70.1 |
  | `apps/desktop` | `@tauri-apps/cli` | 2.11.4 | 2.11.5 |
  | `services/api` | `@langchain/langgraph` | 1.4.15 | 1.4.17 |

  **Deliberately left untouched** (each already has an open Dependabot PR targeting the same or a
  newer version): `zod` (4.5.4→4.6.5, PR #211), `@types/react-dom` (19.2.7→19.3.0, PR #213),
  `dotenv` (17.4.2→18.0.3 available, but PR #212 already targets the major 17.4.2→18.0.0 — not
  duplicated or superseded here regardless).

  Only `package-lock.json` changed (142 insertions / 127 deletions). `pnpm-lock.yaml` was **not**
  regenerated or touched — see Notes.

  **Rust**: no targeted bump applied — no security-relevant crate needed one this cycle (see Checks
  performed), and a blanket `cargo update` would pull in 184 unrelated packages, breaking with every
  prior cycle's "keep the diff minimal" precedent. `Cargo.lock` is unchanged this cycle.

### Majors — flagged, NOT applied

| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` (root) | 6.0.3 | 7.0.2 | Major rewrite, flagged every cycle since 2026-07-08 — still blocked. `typescript-eslint@8.70.1` (this cycle's own latest) still declares peer `"typescript": ">=4.8.4 <6.1.0"`, so TS7 remains out of range; no indication upstream `typescript-eslint/typescript-eslint#10940` has landed since 2026-08-26. |
| `dotenv` (`services/api`) | 17.4.2 | 18.0.3 | Major bump. Dependabot's own PR #212 already targets this exact major (17.4.2→18.0.0, one patch behind true latest 18.0.3) — not duplicated, superseded, or otherwise touched here; the "one patch behind" gap is the same category of note as prior cycles' near-miss Dependabot PRs, worth a glance by the owner when reviewing #212. |

No other npm, Rust, or Python major was outstanding this cycle.

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | **0 vulnerabilities** (baseline and after updates) |
| Python | `pip-audit` (via `uv export`) | **0 vulnerabilities** — `dependencies = []` in `pyproject.toml`, nothing to audit, reconfirmed |
| Rust | `cargo audit` 0.22.2 (523 crate deps scanned) | **0 vulnerabilities**, before and after. 7 informational unmaintained/unsound warnings, unchanged from 2026-09-16 (`proc-macro-error`, `unic-*` ×5, `glib` iterator unsoundness) — all transitive, no independently-fixable upstream version. Yanked-crate check hit `503` through the sandbox's outbound proxy again (`index.crates.io` reachable, `static.crates.io` returns 403 direct but proxies fine for `cargo fetch`/`cargo audit`'s advisory-db scan) — same as several prior cycles; the vulnerability/warning scan itself is unaffected. |
| GitHub | `security-audit`-labeled issues | 0 open (reconfirmed fresh via `list_issues`; also cross-checked against `weekly-audit.yml`'s last run, 2026-09-21, `success`) |

### Notes

- **New finding — `cargo clippy --all-targets -- -D warnings` fails on `staging` as-is, pre-existing,
  not introduced this cycle.** Not part of `ci.yml` (see Checks performed — this repo's CI has no
  Rust job at all, only `cargo check`/`cargo test` are run manually by this maintenance routine as
  extra signal), so it is not a CI regression, but flagging since the task framing for this cycle
  assumed clippy was part of the baseline. One error: `apps/desktop/src-tauri/src/main.rs:595` —
  `let menu = build_app_menu(&app.handle())?;` trips `clippy::needless_borrow` (`app.handle()`
  already returns a reference; `&app.handle()` is redundant) under `-D warnings`. Left unfixed this
  cycle — a one-line application-code change is outside "safe dependency bump" scope for this
  routine, and the file isn't touched by anything else here — but it's a trivial fix
  (`build_app_menu(&app.handle())` → `build_app_menu(app.handle())`) worth a human doing directly
  rather than a dependency-maintenance PR carrying an unrelated source-code diff.
- **Dependabot backlog — 3 PRs open against `staging`, all left untouched, cross-checked live via
  `list_pull_requests` rather than trusted from task framing (which matched exactly).** #211 (`zod`
  4.5.4→4.6.5), #212 (`dotenv` 17.4.2→18.0.0, major — Dependabot's own diff, not duplicated or
  second-guessed), #213 (`@types/react-dom` 19.2.7→19.3.0). None were merged, closed, edited, or
  duplicated this cycle. A 4th open PR, #214, is an unrelated docs fix by the repo owner — left
  completely alone.
- **Dual lock files (still open, carried forward again).** `package-lock.json` (root) and
  `pnpm-lock.yaml` both still exist. `pnpm-lock.yaml` was last committed 2026-09-16 (the `@libsql/
  client` 0.18.0 bump, PR #199) and still resolves `@types/node@26.4.0` / `eslint@10.8.1` /
  `typescript-eslint@8.67.0`, all now stale against `package-lock.json`'s post-this-cycle state
  (`26.6.2` / `10.11.0` / `8.70.1`). CI (`ci.yml`) uses `npm ci` exclusively, so `package-lock.json`
  remains the sole tool of record. Per this cycle's explicit instruction, only `package-lock.json`
  was touched or regenerated — `pnpm` was not invoked, nothing in `pnpm-lock.yaml` was changed.
  Carrying the note forward again: still the repo owner's call whether to adopt pnpm for real or
  drop the file.
- **`.husky/pre-commit` runs under whatever Node the shell defaults to, not whatever `nvm use`
  selected earlier in the session — recurred this cycle, same as 2026-08-26.** The first commit
  attempt ran the hook's `npm test` under this sandbox's default Node 22 (a separate shell
  invocation from the one that had Node 26 on `PATH`), hit the exact `apps/desktop/test/
  browser-entry.test.ts` `bootBrowserDesktopApp is not a function` `mock.module` failure documented
  in 2026-08-19/2026-08-26, and aborted (`husky - pre-commit script failed (code 1)`) — a
  session-mechanics quirk, not a new repo issue (`npm run ci` had passed clean under Node 26 moments
  before). Re-ran the commit with Node 26 explicitly on `PATH` in the same invocation as `git
  commit`, which let the hook pass and the commit land normally. Worth remembering for the commit
  step specifically in future cycles, not just the baseline-check step.
- **`.nvmrc` (`26`) and `.python-version` (`3.13`) both present and consistent with `ci.yml`** —
  matched without incident this cycle; sandbox Node install via `nvm install 26` resolved a
  correctly-labeled `v26.10.0` (no repeat of the 2026-08-26 alpha-mislabeling artifact).
  `scripts/lint-py.sh` (ruff + black on the placeholder `main.py`) passed clean; `black --check`
  printed its own advisory-only warning that the sandbox's Python 3.11 can't safety-verify code
  formatted for the repo's pinned 3.13 target — a sandbox/tooling note, not a repo defect (`black`
  still reported "1 file would be left unchanged").
- Re-ran `npm run ci` (lint+typecheck+test, all workspaces) and `npm run build --workspace
  @bandsearch/desktop` on Node 26 after all dependency updates — all still green, identical pass
  counts to baseline: **1,160/1,161 tests** (desktop 390/391 pass + 1 pre-existing skip, api
  710/710, eval 26/26, schemas 34/34); lint and typecheck clean; `npm audit` still 0 vulnerabilities.
  `test:e2e` was not run — no user-facing code was touched this cycle (lockfile-only npm bumps, no
  `Cargo.lock` changes).

---

## 2026-09-16

### Checks performed
- `git fetch origin` then compared the working branch (`claude/eloquent-volta-5i21zt`, seeded fresh
  for this cycle) against `origin/staging`: 0 commits ahead, 4 behind (`881afc9` docs reconcile,
  `a87d5b9` judge-model-provenance fix, plus their merge commits — PR #195/#196). `git merge --ff-only
  origin/staging` fast-forwarded cleanly (`9196b99` → `cad6ff3`), no conflicts.
- Matched local toolchain to CI (`node-version: 26` in `.github/workflows/ci.yml`, `engines: ">=26"`
  in root `package.json`): sandbox default was Node `v22.22.2`; installed Node 26 via `nvm install
  26` → resolved `v26.9.0`. Unlike the 2026-08-26 cycle, `process.version` reported the plain,
  correctly-labeled `v26.9.0` this time (no alpha-mislabeling artifact) — `npm ci` ran clean with no
  workaround needed.
- Baseline `npm ci` + `npm run ci` (lint+typecheck+test) + `npm run build --workspace
  @bandsearch/desktop` (mirrors the `e2e` job's build step) — **fully green** before any changes:
  lint clean, typecheck clean, tests **1,149/1,150** (desktop 390/391 pass + 1 pre-existing skip —
  see Notes for why that skip count moved later in the cycle —, api 708/708, eval 16/16, schemas
  34/34), build clean. `npm ci` itself also surfaced no `allowScripts` warning this cycle — the
  2026-08-26 finding (`better-sqlite3@13.0.3` / `esbuild@0.28.2` not yet in the allowlist) has since
  been closed; `package.json`'s `allowScripts` block already matches the installed versions exactly.
- `npm audit` (workspace-wide), `uv export --format requirements-txt --no-hashes` + `pip-audit`,
  `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (installed `cargo-audit` 0.22.2 fresh,
  ~6 min compile, not cached in this sandbox) — all re-run rather than trusting last cycle or the
  automated Monday workflow.
- `npm outdated` per workspace (root, `apps/desktop`, `services/api`, `services/eval`,
  `shared/schemas`) — ran per-workspace per the 2026-08-26 cycle's note about the combined
  `--workspaces --include-workspace-root` form returning `{}` incorrectly; this cycle's npm (11.19.1)
  still not confirmed fixed upstream, so kept using the per-workspace form.
- `uv pip list --outdated` — reconfirmed `pyproject.toml` still declares `dependencies = []`
  (nothing installed, nothing to be outdated); `main.py` remains a trivial `uv init` placeholder with
  no imports, so `ruff`/`black` config exists purely to lint that one file plus any future Python
  script under `scripts/`.
- `cargo update --dry-run --manifest-path apps/desktop/src-tauri/Cargo.toml` — 162 packages have
  newer in-range versions available, including `tauri-plugin-updater 2.10.1 → 2.11.0` and
  `tauri-plugin-opener 2.5.4 → 2.5.5`, both of which are exactly what open Dependabot PRs #198 and
  #197 already target. A blanket `cargo update` would have duplicated those PRs' diffs, so — same
  precedent as every prior cycle — nothing from this dry-run was applied wholesale; only the one
  security-relevant crate (see Fixes applied) was bumped with a targeted, precise update.
- Fetched the 8 open Dependabot PRs (#197–#203, #206) via `list_pull_requests` (base `staging`) and
  cross-referenced every finding and every candidate bump against them before touching anything, so
  as not to duplicate or conflict with Dependabot's own queue. Also confirmed PR #194 (2026-09-02
  Claude weekly-maintenance, still open) was left completely untouched — not merged, not closed, not
  rebased.
- Checked `.github/workflows/weekly-audit.yml` — confirmed 0 open `security-audit`-labelled issues
  via `list_issues` (fresh query, not assumed from task framing).
- Checked recent `CI` workflow runs on `staging` via `actions_list` — last several runs (including
  each of the 8 open Dependabot PRs' own CI) all `completed`/`success`.
- Attempted `apps/desktop/src-tauri` Rust build verification: `pkg-config --exists gdk-3.0` /
  `webkit2gtk-4.1` both succeeded in this sandbox. Created the local-dev-only Node sidecar symlink
  per `apps/desktop/src-tauri/binaries/README`'s documented command, ran `cargo check` and
  `cargo test`, then **deleted the symlink again** before committing (confirmed `git status` showed
  no trace of it afterward, consistent with the README's "NOT committed to the repository").
- Re-ran the full `npm run ci` suite + desktop build + `cargo check`/`cargo test` (all Node 26)
  after every change.

### CI health (staging)
Confirmed clean via a fresh `list_issues`/`actions_list` query rather than trusting task framing:
0 open `security-audit`-labelled issues, last several `CI` runs on `staging`-targeting PRs (through
run `34819365556`, PR #206) all `completed`/`success`, including every one of the 8 open Dependabot
PRs' own CI runs.

### Fixes applied

- **Security fix — npm, moderate, applied.** Baseline `npm audit` found 1 moderate-severity finding:
  `qs` `2.2.5 - 6.15.3` (array-limit bypass via bracket-key comma parsing, GHSA-x5fp-wj9c-mxmx; DoS
  via attacker-controlled `isBuffer`, GHSA-4mjr-xmp4-gh2g), pulled in transitively via
  `services/api`'s `express@5.2.1` → `body-parser@2.3.0` → `qs`. Not covered by any of the 8 open
  Dependabot PRs. `body-parser@2.3.0` declares `qs: "^6.15.2"`, which already permits the patched
  `6.16.0`, so `npm audit fix` resolved it cleanly with no `package.json` edits — only
  `package-lock.json` changed (`qs` 6.15.3 → 6.16.0). `npm audit` after: **0 vulnerabilities**.

- **Security fix — Rust, medium, applied.** `cargo audit` baseline found 1 new advisory this cycle:
  `rustls` `0.23.43` — RUSTSEC-2026-0285 (TLS 1.3 handshake messages incorrectly accepted across
  encryption level boundaries, CVSS 5.3 medium, dated 2026-09-14 — i.e. this week), pulled in
  transitively via `reqwest`/`hyper-rustls`/`tokio-rustls`/`rustls-platform-verifier`, ultimately
  through `tauri-plugin-updater`. Not covered by any open Dependabot PR (the open
  `tauri-plugin-updater` PR #198 bumps the plugin itself, not `rustls` directly, and it's Dependabot's
  own diff — not duplicated here). Verified `>= 0.23.45` is in-range of every dependent's existing
  `Cargo.toml` constraint and applied the fix with:
  ```
  cargo update -p rustls --precise 0.23.45 --manifest-path apps/desktop/src-tauri/Cargo.toml
  ```
  This bumped `rustls 0.23.43 → 0.23.45` and transitively `rustls-webpki 0.103.13 → 0.103.15` (9
  lines changed in `Cargo.lock`, no `Cargo.toml` edits — same targeted-`cargo update` pattern as the
  2026-08-26 (`event-listener`/`anyhow`) and 2026-07-15/07-08 (`plist`/`quick-xml`) cycles, kept
  minimal rather than a blanket update). Re-ran `cargo audit`: **1 vulnerability → 0**, informational
  warnings **unaffected** (7 remain — see Security audit results). Verified with a real `cargo check`
  + `cargo test` (see Checks performed) — **23/23 Rust unit tests pass**, identical count to before
  the bump.

- **Safe npm updates** — applied only where **not** already covered by one of the 8 open Dependabot
  PRs (`npm update` targeted at specific packages; all already used caret ranges, no `package.json`
  edits needed):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | root | `@playwright/test` | 1.62.1 | 1.63.0 |
  | root | `@types/node` | 26.4.0 | 26.6.1 |
  | root | `@types/react` | 19.2.18 | 19.3.0 |
  | root | `eslint` | 10.9.1 | 10.10.0 |
  | root | `globals` | 17.11.0 | 17.12.0 |
  | root | `typescript-eslint` (+ `@typescript-eslint/*` sub-packages) | 8.68.0 | 8.70.0 |
  | `apps/desktop` | `react` / `react-dom` | 19.2.8 | 19.3.0 |
  | `services/api` | `@langchain/google-genai` | 2.3.0 | 2.3.2 |
  | `services/api` | `@langchain/langgraph` | 1.4.13 | 1.4.15 |

  **Deliberately left untouched** (each already has an open Dependabot PR targeting the same or a
  newer version — bumping here would duplicate or conflict): `express-rate-limit` (8.6.2 → 8.7.0,
  PR #203), `tsx` (4.23.12 → 4.23.13, PR #202), `@types/react-dom` (PR #201 targets 19.2.7; `npm
  outdated` now shows `19.3.0` available — the PR is one minor behind true latest, worth a glance by
  the owner when merging #201, same "PR slightly behind latest" situation as the 2026-08-12 cycle's
  `tsx` note), `zod` (PR #200 targets 4.5.4; latest is now `4.6.5` — same one-behind situation),
  `@libsql/client` (0.17.4 → 0.18.0, PR #199), `dirs`/`tauri-plugin-updater`/`tauri-plugin-opener`
  (Rust, PRs #206/#198/#197).

  Only `package-lock.json` and `apps/desktop/src-tauri/Cargo.lock` changed. `pnpm-lock.yaml` was
  **not** regenerated — see Notes.

### Majors — flagged, NOT applied

| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` (root) | 6.0.3 | 7.0.2 | Major rewrite, flagged every cycle since 2026-07-08 — still blocked. Re-verified for this repo this cycle: `typescript-eslint@8.70.0` (this cycle's own latest) still declares peer `"typescript": ">=4.8.4 <6.1.0"`, so TS7 remains out of range. Upstream `typescript-eslint/typescript-eslint#10940` (TS7/`tsgo` support) was last checked open as of 2026-08-26 and there is no indication it has landed since. |

No other npm, Rust, or Python major was outstanding this cycle. `react`/`react-dom`/`@types/react`
19.2.x → 19.3.0 and `@langchain/*` bumps above are minor/patch releases, not majors — applied, not
flagged.

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | 1 moderate (`qs`, via `express`→`body-parser`) → **fixed this cycle**; 0 vulnerabilities remaining |
| Python | `pip-audit` (via `uv export`) | **0 vulnerabilities** — `dependencies = []` in `pyproject.toml`, nothing to audit, reconfirmed |
| Rust | `cargo audit` 0.22.2 (518 crate deps scanned) | 1 medium (`rustls` RUSTSEC-2026-0285, new this week) → **fixed this cycle**; 0 vulnerabilities remaining. 7 informational unmaintained/unsound warnings remain (`proc-macro-error`, `unic-char-property`/`unic-char-range`/`unic-common`/`unic-ucd-ident`/`unic-ucd-version`, `glib` iterator unsoundness) — down from 17 as of 2026-08-26, the GTK3 `gtk-rs` bindings warnings that made up the bulk of that count are no longer present (resolved upstream via transitive version movement across the last three weeks' Dependabot merges, not by anything in this cycle). All 7 remaining are transitive with no independently-fixable upstream version. |
| GitHub | `security-audit`-labeled issues | 0 open (reconfirmed fresh via `list_issues`, not assumed from task framing) |

### Notes

- **Dependabot backlog — 8 PRs open against `staging`, all left untouched.** #197
  (`tauri-plugin-opener` 2.5.4→2.5.5), #198 (`tauri-plugin-updater` 2.10.1→2.11.0), #199
  (`@libsql/client` 0.17.4→0.18.0), #200 (`zod` 4.4.3→4.5.4), #201 (`@types/react-dom`
  19.2.5→19.2.7), #202 (`tsx` 4.23.12→4.23.13), #203 (`express-rate-limit` 8.6.2→8.7.0), #206
  (`dirs` 6.0.0→7.0.0, Rust major). None were merged, closed, edited, or duplicated this cycle —
  cross-checked every fix and bump above against this list first. #206 is itself a Rust major
  (`dirs` 6→7) that Dependabot opened on its own; per this cycle's scope that's Dependabot's PR to
  review/merge, not something to duplicate or second-guess here.
- **PR #194 (2026-09-02 Claude weekly-maintenance) left alone, as instructed** — still open, not
  merged, not closed, not rebased, not read for content beyond confirming it exists and is
  unrelated to this cycle's branch.
- **Dual lock files (still open, carried forward again):** `package-lock.json` (root) and
  `pnpm-lock.yaml` both still exist. `pnpm-lock.yaml` was last committed 2026-08-31 (a
  `@langchain/langgraph` bump) — about 2.5 weeks stale relative to this cycle's changes, and it
  still resolves `@types/node@26.4.0` where `package-lock.json` now resolves `26.6.1`. CI
  (`.github/workflows/ci.yml`) uses `npm ci` exclusively, so `package-lock.json` remains the sole
  tool of record. Considered regenerating `pnpm-lock.yaml` to close the gap (per this cycle's
  instructions, only if trivial and safe) but decided against it: this sandbox has no `pnpm`
  installed, installing it and running `pnpm install` purely to sync a file nothing in CI or
  Dependabot reads is outside "safe patch/minor bump" scope and risks introducing unrelated
  resolution churn right before a PR review. Carrying the note forward instead, as prior cycles
  have — someone does appear to be updating it by hand periodically (2026-08-25 and 2026-08-31
  commits), so this may resolve itself; still worth the owner's explicit call on adopting pnpm for
  real vs. dropping the file.
- **Rust build/test verified this cycle** (GTK3 `-dev`/pkg-config packages present in this sandbox,
  same as 2026-08-26) — used the local-dev-only Node sidecar symlink documented in
  `apps/desktop/src-tauri/binaries/README`, ran `cargo check` + `cargo test` (23/23 pass, one more
  than the 21/21 last actually run in the 2026-08-26 cycle — a test was added since), then removed
  the symlink before committing anything (confirmed `git status` clean of it).
- **Desktop test skip count moved during this cycle, not a regression.** Baseline `npm run test -w
  @bandsearch/desktop` showed 390/391 (1 pre-existing skip — `apps/desktop/test/
  tauri-config.test.js` skips gracefully when the Node sidecar binary can't be resolved, per its own
  documented behavior). While the sidecar symlink was in place for the Rust `cargo check`/`cargo
  test` pass above, a later `npm run ci` re-run picked it up and that same test ran instead of
  skipping (391/391, 0 skipped) — expected given the symlink's presence, not a code change. Confirmed
  it returns to skipping once the symlink is removed; nothing in the diff affects this test either
  way.
- Re-ran `npm run ci` (lint+typecheck+test, all workspaces) and `npm run build --workspace
  @bandsearch/desktop` on Node 26 after all dependency updates — all still green: **1,149/1,150
  tests** (desktop 390/391 pass + 1 pre-existing skip in the final state with the symlink removed,
  api 708/708, eval 16/16, schemas 34/34); lint and typecheck clean. `test:e2e` was not run — no
  user-facing code was touched this cycle (lockfile-only npm bumps + a transitive `Cargo.lock`
  security bump).

---

## 2026-08-26

### Checks performed
- `git fetch origin staging` then `git merge --ff-only origin/staging` — reported "Already up to
  date." The working branch (`claude/eloquent-volta-u683om`) was seeded from `origin/main`'s tip
  (`f88d073`, "Merge pull request #130 from eikrad/staging") rather than `origin/staging`'s
  (`09400b9`), same recurring pattern as 2026-08-12 and 2026-07-15. Investigated before trusting
  the ff-only result: `git merge-base --is-ancestor origin/staging HEAD` confirmed `origin/staging`
  is a real ancestor of `HEAD`, and `git diff --stat origin/staging HEAD` was empty — the one
  "ahead" commit is a no-diff merge of `staging` into `main`, identical in content to
  `origin/staging`'s tip. Same "seeded from `main`, but content-identical" situation as 2026-08-12's
  `383ce9a`, not a real divergence. Working tree confirmed clean before starting.
- Matched local toolchain to CI (`node-version: 26` in both jobs of `.github/workflows/ci.yml`,
  `engines: ">=26"` in root `package.json`): default sandbox Node was `v22.22.2`; installed Node 26
  via `nvm install 26` → resolved `v26.8.0`. **New finding this cycle**: this sandbox's Node 26
  build reports `process.version` as `v26.8.0-alpha.0.0.0` (not the plain `v26.8.0` its own
  `/versions/node/v26.8.0/` install path implies), which broke `npm ci` outright — `node-gyp`
  derives the release-headers URL from `process.version` and requested
  `.../v26.8.0-alpha.0.0.0/node-v26.8.0-alpha.0.0.0-headers.tar.gz`, a 404 (verified the real,
  correctly-versioned headers exist at `.../v26.8.0/node-v26.8.0-headers.tar.gz`). This is a
  sandbox/nvm-mirror labeling artifact, not a repo defect — GitHub-hosted runners via
  `actions/setup-node@v7` pull the official, correctly-versioned Node 26 build and would never hit
  this. Reproduced twice (plain `npm ci` fails deterministically both times) before working around
  it locally with `npm_config_target=26.8.0 npm ci` (overrides node-gyp's derived target version
  without touching any repo file) to get a trustworthy local baseline. Same "false failure from a
  sandbox Node-build quirk" category as 2026-08-19's Node 22-vs-26 `mock.module` finding, different
  specific mechanism this time.
- Baseline `npm ci` (with the above workaround) + `npm run ci` (lint+typecheck+test) + `npm run
  build --workspace @bandsearch/desktop` (mirrors the `e2e` job's build step) — **fully green**
  before any changes: lint clean, typecheck clean, tests 722/723 (desktop 226/227 pass + 1
  pre-existing skip, api 454/454, eval 16/16, schemas 25/25), build clean.
- `npm audit` (workspace-wide), `uv export --format requirements-txt --no-hashes` + `pip-audit`,
  `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (installed `cargo-audit` 0.22.2 fresh,
  ~5 min compile, not cached in this sandbox) — all re-run rather than trusting last cycle.
- `npm outdated` per workspace (root, `apps/desktop`, `services/api`, `services/eval`,
  `shared/schemas`) — **note**: `npm outdated --workspaces --include-workspace-root` (the combined
  form used in prior cycles) silently returned `{}` in this npm version (11.19.0, bundled with this
  sandbox's Node 26 build) even though real outdated packages existed; ran per-workspace instead
  (`npm outdated --json` at root, then `-w <workspace>` for each) which correctly surfaced them.
  Worth using the per-workspace form next cycle too until confirmed fixed upstream.
- `uv pip list --outdated` — reconfirmed `pyproject.toml` still declares `dependencies = []`
  (nothing installed, nothing to be outdated).
- `cargo update --dry-run --manifest-path apps/desktop/src-tauri/Cargo.toml` — 143 packages have
  newer in-range versions available. Cross-referenced the diff against the `cargo audit` informational
  warnings list and found two (`event-listener`, `anyhow`) are RustSec advisories with a real patched
  version available in-range — see Fixes applied.
- Re-verified the `typescript` v7 block specifically for this repo (not carried over from
  Job-Tracker): `npm view typescript-eslint@8.68.0 peerDependencies` (the version this cycle bumped
  to) still declares `"typescript": ">=4.8.4 <6.1.0"` — identical range to the previously-installed
  8.67.0, so TS7 (`6.0.3` → `7.0.2`) is still out of range. Checked upstream
  `typescript-eslint/typescript-eslint#10940` directly (still **open**): it's about integrating
  TypeScript 7's Go-based `tsgo`/`typescript-go` implementation, blocked on ESLint lacking an async
  parser API plus `tsgo` itself still being pre-stable — maintainers note this is unlikely to land
  for another 1–2 TS-eslint majors, not a near-term fix.
- Checked `.github/dependabot.yml` — unchanged since 2026-07-08 (npm root, cargo at
  `/apps/desktop/src-tauri`, uv at `/`, github-actions, all → `staging`). Confirmed via `git log`
  on `pnpm-lock.yaml`/`package-lock.json` (see Notes) rather than assuming prior cycles' "growing
  gap" framing still holds.
- Attempted `apps/desktop/src-tauri` Rust build verification, which every prior cycle since
  2026-07-08 could not do in-sandbox (GTK3 pkg-config gap or missing Node sidecar symlink). This
  cycle `pkg-config --exists gdk-3.0` / `webkit2gtk-4.1` both succeeded (dev headers now present in
  this sandbox — an environment change, not a repo change). Temporarily created the local-dev-only
  sidecar symlink per `apps/desktop/src-tauri/binaries/README`'s documented command
  (`ln -sf "$(which node)" binaries/node-x86_64-unknown-linux-gnu`), ran `cargo check` and
  `cargo test`, then **deleted the symlink again** before committing (README: "these binaries are
  NOT committed to the repository" — confirmed `git status` showed no trace of it afterward).
- Re-ran the full `npm run ci` suite + desktop build + `cargo test` (all Node 26, workaround
  applied) after every change.

### CI health (staging)
Confirmed clean per task framing (zero open Dependabot PRs, zero open `security-audit` issues, PR
#131 open/green and unrelated/untouched). Not independently re-queried against the Actions API
this cycle beyond that framing since nothing surfaced to contradict it.

### Fixes applied

- **Rust — informational/unsound advisories, 2 of 19 resolved via in-range `Cargo.lock` bump.**
  `cargo audit` baseline: 0 vulnerabilities, 19 informational unmaintained/unsound warnings (same
  set as every prior cycle). Cross-checked `cargo update --dry-run`'s available bumps against the
  RustSec advisory files directly (`~/.cargo/advisory-db`) rather than assuming "informational
  means unfixable" — two turned out to have real patched versions in-range of `Cargo.toml`'s
  existing constraints (both are transitive deps, no `Cargo.toml` edit needed):

  | Crate | Advisory | Before | Patched (per advisory) | After |
  |---|---|---|---|---|
  | `event-listener` (transitive, via `tauri`/`async-*`) | RUSTSEC-2026-0221 (`!Send` tag crosses thread boundary via `StackSlot`) | 5.4.1 | `>= 5.4.2` | 5.4.2 |
  | `anyhow` (transitive) | RUSTSEC-2026-0190 (`Error::downcast_mut()` unsoundness) | 1.0.102 | `>= 1.0.103` | 1.0.104 |

  Applied with targeted `cargo update -p <crate> --precise <version>` (same pattern as the
  2026-07-15/2026-07-08 `plist`/`quick-xml` fixes) rather than a blanket `cargo update`, to keep the
  diff minimal and avoid mixing in 141 unrelated non-security bumps. `Cargo.lock` diff: 9 lines (4
  insertions / 5 deletions), no `Cargo.toml` changes. Re-ran `cargo audit`: **19 → 17 informational
  warnings**, still 0 vulnerabilities. Verified with a real `cargo check` + `cargo test` (see Checks
  performed) — **21/21 Rust unit tests pass** (one more than the 20/20 last actually run in the
  2026-07-08 cycle; a test was added since). The remaining 17 warnings (GTK3 `gtk-rs` bindings ×9,
  `proc-macro-error`, `unic-*` ×5, `glib` iterator unsoundness) still have no independently-fixable
  upstream version — unchanged from every prior cycle's assessment.

- **npm — no new security vulnerabilities this cycle.** `npm audit`: **0 vulnerabilities**
  (workspace-wide), both before and after updates.

- **Safe npm updates** — `npm update` targeted at the packages `npm outdated` (run per-workspace,
  see Checks performed) flagged as in-range, all root `devDependencies` (no `package.json` range
  changes needed, all already used caret ranges):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | root | `@types/node` | 26.2.0 | 26.3.0 |
  | root | `@types/react-dom` | 19.2.4 | 19.2.5 |
  | root | `eslint` | 10.8.1 | 10.9.1 |
  | root | `typescript-eslint` (+ `@typescript-eslint/*` sub-packages) | 8.67.0 | 8.68.0 |

  `apps/desktop`, `services/api`, `services/eval`, `shared/schemas` had **nothing outdated** this
  cycle (all already at latest in-range, including `@langchain/langgraph` 1.4.12 and
  `@langchain/google-genai` 2.3.0, merged via Dependabot before this cycle started). `pg`,
  `@types/pg`, `better-sqlite3`, `@tursodatabase/sync` (still 0.7.2, unchanged, per the
  fragility note — nothing available to bump anyway) all current.

  Only `package-lock.json` changed (148 lines: 74 insertions / 74 deletions). `pnpm-lock.yaml` was
  **not** regenerated — see Notes for this cycle's (improved) divergence picture.

### Majors — flagged, NOT applied

| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` (root) | 6.0.3 | 7.0.2 | Major rewrite, flagged every cycle since 07-08 — still blocked. Re-verified specifically for this repo this cycle (not assumed from the sibling Job-Tracker finding): `typescript-eslint@8.68.0` (this cycle's own latest) still declares peer `"typescript": ">=4.8.4 <6.1.0"`; upstream `typescript-eslint/typescript-eslint#10940` (TS7/`tsgo` support) remains open and is explicitly described by maintainers as unlikely to land within 1–2 of their own majors. |

No other npm, Rust, or Python major was outstanding this cycle.

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | **0 vulnerabilities** (baseline and after updates) |
| Python | `pip-audit` (via `uv export`) | **0 vulnerabilities** — `dependencies = []` in `pyproject.toml`, nothing to audit, reconfirmed |
| Rust | `cargo audit` 0.22.2 (518 crate deps scanned) | 0 vulnerabilities before and after. **19 → 17 informational warnings** — 2 resolved this cycle (`event-listener` RUSTSEC-2026-0221, `anyhow` RUSTSEC-2026-0190, see Fixes applied); 17 remain (GTK3 `gtk-rs` bindings ×9, `proc-macro-error`, `unic-*` ×5, `glib` iterator unsoundness), all transitive through `tauri`'s GTK3 Linux backend with no independently-fixable upstream version. |
| GitHub | `security-audit`-labeled issues | 0 open (per task framing, not independently re-queried this cycle) |

### Notes

- **Lock file divergence — smaller and apparently no longer abandoned (re-measured, not assumed
  from prior cycles).** Every cycle since 2026-06-10 has flagged `pnpm-lock.yaml` as growing stale
  dead weight (up to ~6.5 weeks behind by 2026-07-15). This cycle it's a different picture: `git log
  -1 -- pnpm-lock.yaml` shows it was last committed **2026-08-25 — the day before this cycle**,
  and diffing actual resolved versions (not just the commit date) shows it already matches
  `package-lock.json`'s *pre-cycle* state for the packages checked (`@langchain/langgraph@1.4.12`,
  `better-sqlite3@13.0.3`) — it just doesn't yet reflect this cycle's own bumps
  (`typescript-eslint@8.67.0` in `pnpm-lock.yaml` vs. `8.68.0` now in `package-lock.json`), which is
  expected for a file nobody in this routine touches. `.github/dependabot.yml` and every workflow
  still only cover/run npm, so `package-lock.json` remains the sole tool of record — but someone
  (outside this maintenance routine) appears to be keeping `pnpm-lock.yaml` reasonably current by
  hand now, worth the owner confirming intent (adopt pnpm for real, or this is incidental and will
  drift again) rather than continuing to flag it as unowned dead weight by default.
- **New finding — root `package.json`'s `allowScripts` allowlist is stale against currently-pinned
  versions.** `npm ci`/`npm install` now warns `2 packages have install scripts not yet covered by
  allowScripts: better-sqlite3@13.0.3 (install: node-gyp rebuild), esbuild@0.28.2 (postinstall: node
  install.js)` — but `package.json`'s `allowScripts` block still pins the old
  `better-sqlite3@12.11.1` / `esbuild@0.28.1` (pre-dating this repo's own already-merged
  `better-sqlite3` 12→13 major and a subsequent esbuild patch bump). This appears to be npm 11.19's
  install-script governance (bundled with this cycle's Node 26; not present under the sandbox's
  default npm 10.9.7 under Node 22, so this is the first cycle positioned to notice it). Currently
  **advisory-only, not build-breaking**: verified `better-sqlite3` still loads and queries
  correctly (`require('better-sqlite3')(':memory:')` round-tripped a query) because it ships
  pre-built binaries in `prebuilds/` and doesn't strictly need its install script to run on common
  platforms — confirmed via a full `npm run ci` pass, fully green either way. Not fixed this cycle
  (editing a supply-chain allowlist felt outside "safe patch/minor dependency bump" scope), but
  flagging with the exact stale/current version pairs so the owner can decide whether to update the
  `allowScripts` keys to `better-sqlite3@13.0.3` / `esbuild@0.28.2` (or drop the block if it's no
  longer serving its purpose) before a future cycle where a script's actually being skipped starts
  to matter.
- **`npm outdated --workspaces --include-workspace-root` returned `{}` incorrectly this cycle**
  under npm 11.19.0 (this sandbox's Node 26 build) even with real outdated packages present at
  root — worked around by running it per-workspace instead (see Checks performed). Not a repo
  issue; flagging in case it reproduces in a future cycle's sandbox and costs time re-diagnosing.
- **Sandbox Node 26 build mislabeled as `v26.8.0-alpha.0.0.0`, broke `npm ci` outright until
  worked around** — see Checks performed for the full mechanism. Recommend nothing repo-side; this
  is purely this sandbox's `nvm` mirror, and CI's `actions/setup-node@v7` pulls a normal,
  correctly-versioned Node 26.
- **`.husky/pre-commit` runs under whatever Node the ambient shell defaults to, not whatever
  version an interactive `nvm use` selected earlier in the session** — the first commit attempt
  this cycle ran the hook's `npm test` under the sandbox's default Node 22 (despite `npm run ci`
  having just passed clean under Node 26 moments before), hit the exact `apps/desktop/test/
  browser-entry.test.ts` `bootBrowserDesktopApp is not a function` `mock.module` failure documented
  in the 2026-08-19 entry, and aborted the commit (`husky - pre-commit script failed (code 1)`) —
  a session-mechanics quirk (`nvm use` doesn't persist across separate shell invocations here), not
  a new repo issue. Re-ran the commit with Node 26 explicitly selected in the same shell invocation
  as `git commit`, which let the hook's `npm test` pass and the commit land normally. Worth
  remembering for the commit step specifically, not just the baseline-check step, next cycle.
- **Rust build/test actually verifiable this cycle**, unlike every cycle since 2026-07-08 — this
  sandbox now has the GTK3 `-dev`/pkg-config packages present (`pkg-config --exists gdk-3.0` /
  `webkit2gtk-4.1` both succeed, where prior cycles hit either a 404'd apt mirror or missing
  headers). Used the local-dev-only Node sidecar symlink documented in
  `apps/desktop/src-tauri/binaries/README`, ran `cargo check` + `cargo test` (21/21 pass), then
  removed the symlink before committing anything (confirmed `git status` clean of it). Worth
  keeping this cargo-verification step in future cycles' baselines now that it's actually possible
  here, rather than reflexively assuming it will fail again.
- Re-ran `npm run ci` (lint+typecheck+test, all workspaces) and `npm run build --workspace
  @bandsearch/desktop` on Node 26 after all dependency updates — all still green, identical pass
  counts to baseline: **722/723 tests** (desktop 226/227 pass + 1 pre-existing skip, api 454/454,
  eval 16/16, schemas 25/25); lint and typecheck clean. `api`'s count grew from 424 (2026-08-19) to
  454 — accounted for by PR #131's already-merged EU AI Act/GDPR transparency feature, not by
  anything this cycle touched. `test:e2e` was not run — no user-facing code was touched this cycle
  (lockfile-only npm bumps + a transitive `Cargo.lock` bump).

---

## 2026-08-19

### Checks performed
- `git fetch origin staging` then `git reset --hard origin/staging` (`6168af7`, merge of #120) —
  the working branch (`claude/eloquent-volta-jdicez`) did not exist on the remote yet this cycle,
  so this was a clean start rather than a correction. Confirmed working tree clean afterward.
- Confirmed via `.github/workflows/ci.yml` (`cache: npm`, `npm ci`) and `.github/workflows/
  weekly-audit.yml` (same) that npm/`package-lock.json` is the tool of record, not
  `pnpm-lock.yaml`/`pnpm-workspace.yaml` — reconfirmed rather than assumed.
- Baseline `npm ci` + `npm run ci` (lint+typecheck+test) on the sandbox's default Node 22 hit one
  failure: `apps/desktop/test/browser-entry.test.ts` (`bootBrowserDesktopApp is not a function`)
  via `node:test`'s `mock.module`/`--experimental-test-module-mocks`. Rather than treat this as a
  repo bug, installed real Node 26 via `nvm` (matching `engines: ">=26"` and CI's pinned version),
  reinstalled (`npm ci`), and re-ran — **fully green, 0 failures**. Root cause was a Node
  22-vs-26 behavioral difference in the experimental mock-module API, not a code defect; CI itself
  runs Node 26 so this was never actually broken on `staging`.
- `npm audit` (workspace-wide), `uv export --format requirements-txt --no-hashes` + `pip-audit`,
  and `cargo audit --file apps/desktop/src-tauri/Cargo.lock` (installed `cargo-audit` 0.22.2, not
  cached in this sandbox) — all re-run fresh rather than trusting Monday's automated run.
- `npm outdated` across all workspaces; attempted `cargo install cargo-outdated` (timed out after
  3 minutes mid-compile in this sandbox — not installed, not blocking since Cargo is already a
  Dependabot-covered ecosystem and `cargo audit` came back clean) and `uv pip list --outdated`
  (clean — `pyproject.toml` still declares `dependencies = []`).
- Compared `package-lock.json` vs `pnpm-lock.yaml` resolved versions directly (not just file
  mtimes) to check for real divergence, not just staleness.
- Re-ran the full `npm run ci` suite (Node 26) after applying updates.

### CI health (staging)
Confirmed clean per task framing (zero open PRs, zero open `security-audit` issues, last several
`CI` runs on `staging` all `success` — mostly this past Monday's Dependabot merges). Not
independently re-queried this cycle beyond that framing since nothing was found to contradict it.

### Fixes applied

- **No repo bugs found.** The Node 22 test failure above was a sandbox/tooling artifact, not a
  `staging` defect — nothing to fix in the codebase.

- **npm — no new security vulnerabilities this cycle.** `npm audit`: **0 vulnerabilities**
  (workspace-wide), both before and after updates.

- **Safe npm updates** — `npm update` targeted at the two packages `npm outdated` flagged as
  in-range (no `package.json` range changes needed, both already used caret ranges):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | `services/api` | `@langchain/langgraph` | 1.4.9 | 1.4.10 |
  | root | `@types/pg` | 8.21.0 | 8.23.1 |

  Only `package-lock.json` changed (20 lines: 10 insertions / 10 deletions). `pnpm-lock.yaml` was
  **not** regenerated — see Notes below for why, and the divergence this surfaced.

### Majors — flagged, NOT applied

| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` (root) | 6.0.3 | 7.0.2 | Major rewrite, flagged every cycle since 07-08 — still unresolved; needs a dedicated compatibility pass across all 4 npm workspaces + `typescript-eslint`. |

No other npm, Rust, or Python major was outstanding this cycle.

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | **0 vulnerabilities** (baseline and after updates) |
| Python | `pip-audit` (via `uv export`) | **0 vulnerabilities** — `dependencies = []` in `pyproject.toml`, nothing to audit, reconfirmed rather than assumed |
| Rust | `cargo audit` 0.22.2 (518 crate deps scanned) | **0 vulnerabilities**. 19 informational unmaintained/unsound warnings, same category/count as prior cycles (GTK3 `gtk-rs` bindings ×9, `proc-macro-error`, `unic-*` ×5, `anyhow` `Error::downcast_mut()` unsoundness, `event-listener` `!Send` unsoundness, `glib` iterator unsoundness) — no independent fix available, all transitive through `tauri`'s GTK3 Linux backend. |
| GitHub | `security-audit`-labeled issues | 0 open (per task framing, not independently re-queried this cycle) |

### Notes

- **Lock file divergence confirmed, not just staleness (pre-existing, not fixed this cycle, call
  for repo owner)** — went beyond checking mtimes this cycle and diffed actual resolved versions:
  `package-lock.json` already resolved `@langchain/langgraph` to `1.4.9` before this cycle's
  update, while `pnpm-lock.yaml` was still pinned at `1.3.2` (the exact floor of its own
  `^1.3.2` specifier — i.e. never bumped since introduction). `pnpm-lock.yaml` is not listed in
  `.github/dependabot.yml` (npm ecosystem only tracks `package-lock.json`) and no workflow ever
  runs `pnpm install`, so it is pure dead weight that will keep drifting every cycle. Did not
  regenerate it or delete it — per standing guidance this is the repo owner's call (drop
  `pnpm-lock.yaml`/`pnpm-workspace.yaml`, or wire up real pnpm support) — but flagging with
  concrete evidence of drift now, not just "these files coexist."
- **`cargo-outdated` unavailable this cycle** — `cargo install cargo-outdated --locked` did not
  finish compiling within a 3-minute budget in this sandbox (unlike `cargo-audit`, which
  installed in ~5 min the same session). Not treated as blocking: Cargo is fully covered by
  Dependabot (`.github/dependabot.yml`, weekly) and `cargo audit` found 0 vulnerabilities, so
  there was no security-relevant gap — but a future cycle with more sandbox budget could still
  install it for a non-security "outdated" sweep beyond what Dependabot's PRs already surface.
- Re-ran `npm run ci` (lint+typecheck+test, all workspaces) on Node 26 after the dependency
  updates — all still green, identical pass counts to baseline: **691/692 tests** (desktop
  226/227 pass + 1 pre-existing skip, api 424/424, eval 16/16, schemas 25/25); lint and typecheck
  clean. `test:e2e` was not run — no user-facing code was touched this cycle (pure
  `services/api` + root devDependency lockfile bump).

---

## 2026-08-12

### Checks performed
- `git fetch origin`, then compared the working branch (`claude/eloquent-volta-l94b2x`) against
  `origin/staging`: 0 commits behind, but 1 commit "ahead" (`383ce9a`, PR #102 "Update for Main").
  Investigated before touching anything, per this cycle's instructions — that commit turned out to
  be the merge of `staging` into `main` (already on `origin/main`'s tip, confirmed via
  `git merge-base --is-ancestor`), so it was not unique/unpushed work, just the branch having been
  seeded from `origin/main`'s tip instead of `origin/staging`'s. Reset to `origin/staging`
  (`ff80c78`, merge of #101) — same underlying "seeded from the wrong ref" pattern as the
  2026-07-15 and 2026-08-05 cycles, this time pointing at `main` rather than being stale.
- Confirmed `npm ci` + `cache: npm` in `.github/workflows/ci.yml` and `package-lock.json` (not
  `pnpm-lock.yaml`) is what CI actually installs from — npm/`package-lock.json` is authoritative.
- Baseline: `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`,
  `npm --workspace @bandsearch/desktop run build` — all green before any changes.
- `npm outdated` / `npm audit` across all workspaces (root, `apps/desktop`, `services/api`,
  `services/eval`, `shared/schemas`).
- Confirmed root `pyproject.toml` still declares `dependencies = []` — nothing to audit on the
  Python side, reconfirmed rather than assumed.
- Installed `cargo-audit` 0.22.2 (not cached in this sandbox) via `cargo install cargo-audit
  --locked`, then ran `cargo audit --no-yanked` in `apps/desktop/src-tauri` (yanked-crate checks
  hit `503` from the registry through the sandbox's outbound proxy; the vulnerability/warning scan
  itself is unaffected by that flag).
- Cross-referenced `npm outdated` against the 10 open Dependabot npm/cargo PRs (via `git fetch`
  branch list and `list_pull_requests`) to avoid duplicating any in-flight bump.
- Checked recent CI runs on `staging` via the GitHub Actions API.
- Re-ran the full baseline suite after applying updates.

### CI health (staging)
Most recent `CI` run against `staging`'s current tip (`ff80c78`, run `31590463407`) is
`completed`/`success`. No red runs found in recent history.

### Fixes applied

- **npm — no new security vulnerabilities this cycle.** Baseline `npm audit`: **0 vulnerabilities**
  (workspace-wide). Nothing to fix.

- **Safe npm updates** — applied only where not already covered by an open Dependabot PR
  (`npm update` targeted at specific packages; no `package.json` range changes):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | root | `typescript-eslint` (+ `@typescript-eslint/*` sub-packages) | 8.66.0 | 8.67.0 |
  | root | `globals` | 17.9.0 | 17.11.0 |
  | `services/api` | `pg` (+ transitive `pg-protocol`) | 8.22.0 → n/a | 8.23.0 / 1.16.0 |

  Only `package-lock.json` changed (142 lines: 71 insertions / 71 deletions). `better-sqlite3`,
  `esbuild`, `eslint`, `tsx` were left untouched despite being outdated — each already has an open
  Dependabot PR (#111, #108, #109, #112) targeting the same or a newer version; bumping them here
  would either duplicate or conflict with those PRs. Note: the open `tsx` PR (#112) targets
  4.23.11, one patch behind the true latest (4.23.12) — left as-is rather than superseding an
  in-flight PR; worth a glance by the owner when merging #112.

- **Rust — no fix needed/applied this cycle.** `cargo audit --no-yanked`: **0 vulnerabilities**,
  19 informational unmaintained/unsound warnings — identical set and count to the 2026-08-05
  cycle (no new advisories this week). `Cargo.lock` still resolves `plist 1.10.0` / `quick-xml
  0.41.0` (RUSTSEC-2026-0194/0195 fix unregressed). `cargo update --dry-run` shows the same
  category of non-security patch/minor bumps across the `tauri` 2.x family as prior cycles (plus
  churn already covered by the open cargo Dependabot PRs #105/#107/#110) — none applied, consistent
  with "keep security-driven PRs minimal" precedent.

### Majors — flagged, NOT applied

| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` (root) | 6.0.3 | 7.0.2 | Major rewrite, flagged every cycle since 07-08; still needs a dedicated compatibility pass across all 4 npm workspaces + `typescript-eslint`. Note: open PR #113 ("complete TypeScript migration with strict mode") may be adjacent to this — worth the owner checking whether #113 also lands the v7 bump before a future cycle attempts it separately. |
| `@types/node` (root) | 25.9.5 | 26.2.0 | Type-defs major ahead of `engines: ">=22"` / CI's pinned Node 22 — low risk but flagged per policy, unchanged from prior cycles. |
| `better-sqlite3` (`services/api`) | 12.11.1 | 13.0.3 | Native-addon major; already has an open Dependabot PR (#111) — not duplicated here, needs its own rebuild/verification pass per prior cycles' notes. |

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | **0 vulnerabilities** (baseline and after updates) |
| Python | manual (`dependencies = []` in `pyproject.toml`) | Nothing to audit, reconfirmed |
| Rust | `cargo audit` 0.22.2 (535 crate deps scanned) | **0 vulnerabilities**. 19 informational unmaintained/unsound warnings, unchanged from 2026-08-05 (GTK3 `gtk-rs` bindings ×5, `proc-macro-error`, `unic-char-*`/`unic-common`/`unic-ucd-*` ×6, `anyhow` `Error::downcast_mut()` unsoundness, `event-listener` `!Send` unsoundness, `glib` iterator unsoundness) — no independent fix available. |
| GitHub | `security-audit`-labeled issues | 0 open issues (repo-wide) — reverified fresh rather than assumed from last week. |

### Open-PR backlog — flag for owner

**11 PRs are currently open against `staging`** (#103–#112 Dependabot bumps across npm/cargo/
github-actions, plus #113 a large manual "complete TypeScript migration with strict mode" PR) with
none merged since at least the 2026-08-05 cycle. This is a sizeable, growing backlog — prior
cycles' logs have flagged pileups like this before, and it's worth the owner's attention: either a
batch-review/merge session for the low-risk Dependabot PRs, or an explicit decision to let them
keep queuing. Per this cycle's constraints, none of the 11 were merged, closed, or edited — only
this cycle's own PR was opened.

### Notes

- **Lock file drift (pre-existing, not fixed this cycle, call for repo owner)** —
  `package-lock.json` and `pnpm-lock.yaml` (+ `pnpm-workspace.yaml`) still coexist at the root.
  Reconfirmed this cycle that CI (`.github/workflows/ci.yml`) only ever runs `npm ci` (with
  `cache: npm`) and every `package.json` script in this repo invokes `npm`/`npx` — so
  `package-lock.json` is the ecosystem CI and this maintenance routine actually depend on, and
  `pnpm-lock.yaml`/`pnpm-workspace.yaml` look like unintentional drift (an abandoned pnpm
  experiment, or a stale artifact from before the repo settled on npm workspaces) rather than a
  second supported install path. Still not independently resolved this cycle — remains the repo
  owner's call whether to delete the pnpm files or adopt pnpm properly — but flagged more pointedly
  this time since it's now been observed across multiple consecutive cycles without action.
- Local branch was seeded from `origin/main`'s tip rather than `origin/staging`'s this cycle (see
  Checks performed) — third consecutive cycle with a branch-seeding issue (07-15: seeded from
  `main`; 08-05: 76 commits stale; 08-12: seeded from `main`'s post-merge tip). Worth a look at
  whatever automation seeds these session branches.
- Re-ran `npm run lint`, `npm run typecheck`, `npm run test` (all workspaces), and
  `apps/desktop`'s `npm --workspace @bandsearch/desktop run build` after the dependency updates —
  all still green, identical pass counts to baseline: **685/686 tests** (desktop 221/222 pass + 1
  pre-existing skip, api 423/423, eval 16/16, schemas 25/25); lint and typecheck clean.
- `cargo audit`'s yanked-crate check failed with `503 Service Unavailable` through this sandbox's
  outbound proxy (unrelated to the advisory-database scan, which completed normally) — ran with
  `--no-yanked` to get a clean result; worth re-running the yanked check outside this sandbox if a
  yanked-crate concern ever comes up specifically.

---

## 2026-08-05

### Correction / backlog note — please read first

The task framing for this cycle carried forward two stale assumptions from before the session
started; both were checked directly against the GitHub API and the repo tree before anything was
touched, rather than propagated:

1. **Open-PR backlog.** Framing assumed #96 (2026-07-22) and #97 (2026-07-29) were still open —
   that part held up (verified via `list_pull_requests`, state=open): both are indeed still open
   against `staging`, alongside #98 (docs, base `main`, unrelated). But #96's mergeable state is
   now `dirty` (conflicts — `staging` has moved on to `dee443f` since #96's base `617d586`, 76
   commits behind), while #97's is `clean` (still same tip as `staging`'s current head, since no
   other maintenance PR has merged since). **Recommend closing #96 in favor of #97** (their
   contents are near-duplicate weekly-maintenance diffs, and #96 would need a manual rebase to
   even apply) **and merging #97**, then reviewing #98 separately.
2. **"No Dependabot config and no weekly-audit workflow."** This is **no longer true** — both
   `.github/dependabot.yml` (npm + cargo + uv + github-actions, all targeting `staging`) and
   `.github/workflows/weekly-audit.yml` (npm audit + pip-audit + cargo-audit, opens/updates a
   `security-audit`-labeled issue on findings) already exist on `staging`, added by the merged
   PR #92 (2026-07-08 cycle) and referenced in the 2026-06-24/07-08/07-15 log entries below. Per
   this cycle's instructions not to add Dependabot config: nothing was added — it's already
   there — but the instructions' premise ("this manual PR cycle is the entire mechanism") is
   stale and worth flagging so it isn't repeated again next week.

### Checks performed
- Verified the working branch (`claude/eloquent-volta-f8vh9h`) had zero unique commits versus
  `origin/staging` (`git log claude/eloquent-volta-f8vh9h..origin/staging` showed 76 commits
  behind; the reverse showed 0 ahead), then reset it to `origin/staging`'s tip (`dee443f`, the
  merge of #95) before starting — the branch had been seeded stale, same situation as the
  2026-07-15 cycle.
- Baseline: `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`,
  `npm --workspace @bandsearch/desktop run build` — all green before any changes.
- `npm outdated` / `npm audit` across all workspaces (root, `apps/desktop`, `services/api`,
  `services/eval`, `shared/schemas`).
- Confirmed root `pyproject.toml` still declares `dependencies = []` and `uv.lock` resolves only
  the `bandsearch` root package itself (`grep -c "^\[\[package\]\]" uv.lock` → 1) — nothing to
  audit on the Python side, reconfirmed rather than assumed.
- Installed `cargo-audit` (not cached in this sandbox) via `cargo install cargo-audit --locked`
  in `apps/desktop/src-tauri` and ran `cargo audit`.
- Inspected `apps/desktop/src-tauri/Cargo.lock` directly for `plist`/`quick-xml` versions before
  touching anything.
- `cargo update --dry-run` in `apps/desktop/src-tauri` for informational (non-security) Rust
  bumps.
- Attempted `cargo check` in `apps/desktop/src-tauri` (see Notes for the sandbox blocker hit).
- Checked recent CI runs on `staging`-targeting PRs via the GitHub Actions API.
- Re-ran the full baseline suite after applying updates.

### CI health (staging)
Most recent CI runs for PRs against `staging`/`main` are all `completed` / `success`, including
#97's own run (`30484908285`, 2026-07-29) and #98's (`30493384140`, 2026-07-29). No red runs
found in the recent history. GitHub's check-status API for #96 and #97's head commits currently
reports no check-run contexts registered against the *commit itself* (`pending`/`total_count: 0`
via `get_status`) — this is a quirk of how `get_status` reports GitHub Actions check-runs (as
opposed to legacy commit statuses) rather than a sign CI didn't run; the Actions run history above
confirms both PRs' CI completed successfully at the time they were opened.

### Fixes applied

- **Security fix — npm, high severity, applied.** Baseline `npm audit` found 2 high-severity
  findings:
  - `brace-expansion` `4.0.0 - 5.0.8` — DoS via unbounded expansion length / unbounded
    intermediate arrays (transitive, via `eslint` → `minimatch`).
  - `ip-address` `<=10.3.0` — leading-zero octet decoding mismatch (decimal vs. octal) and CIDR
    suffix / IPv4-mapped IPv6 misclassification, enabling SSRF / trust-boundary bypass
    (transitive, via `services/api`'s `express-rate-limit`).

  `npm audit fix` resolved both cleanly — `brace-expansion` 5.0.7 → 5.0.9, `ip-address` 10.2.0 →
  10.4.0 (via `express-rate-limit`'s own patch bump, see table below). Only `package-lock.json`
  changed; no `package.json` edits needed anywhere. `npm audit` after: **0 vulnerabilities**.

- **Rust — no security fix needed this cycle.** Inspected `Cargo.lock` before touching anything:
  `plist 1.10.0` / `quick-xml 0.41.0` are already resolved (fixed via merged #94, 2026-07-15
  cycle) — RUSTSEC-2026-0194/0195 remain fixed, confirmed not regressed. `cargo audit` found
  **0 vulnerabilities**; only informational unmaintained/unsound warnings remain (see security
  audit table below), same category as every prior cycle, no independent fix upstream.

- **Safe npm updates** — `npm update` at root picked up in-range patch/minor bumps across all
  workspaces (no `package.json` range changes required):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | root | `eslint` | 10.6.0 | 10.8.0 |
  | root | `@playwright/test` (+ `playwright`, `playwright-core`) | 1.61.1 | 1.62.1 |
  | root | `typescript-eslint` (+ `@typescript-eslint/*` sub-packages) | 8.63.0 | 8.66.0 |
  | root | `tsx` | 4.23.0 | 4.23.8 |
  | root | `globals` | 17.7.0 | 17.9.0 |
  | `apps/desktop` | `react` / `react-dom` | 19.2.7 | 19.2.8 |
  | `services/api` | `@langchain/langgraph` (+ `-sdk`, `p-queue`) | 1.4.7 | 1.4.9 |
  | `services/api` | `express-rate-limit` | 8.5.2 | 8.6.2 |
  | `services/api` | `helmet` | 8.2.0 | 8.3.0 |
  | transitive (security, see above) | `brace-expansion` | 5.0.7 | 5.0.9 |
  | transitive (security, see above) | `ip-address` | 10.2.0 | 10.4.0 |
  | transitive (various) | `@eslint/config-helpers`, `ignore` | — | patch bumps only |

  `shared/schemas` had nothing outdated within range. `services/eval` had nothing outdated.
  `apps/desktop` (beyond react/react-dom) had nothing else outdated.

  **Rust**: `cargo update --dry-run` shows ~150 lines of available non-advisory patch/minor
  bumps across the `tauri` 2.x family (`tauri 2.11.0→2.11.5`, `tauri-build`/`-codegen`/`-macros`/
  `-plugin` `2.6.0→2.6.3`, `tauri-runtime 2.11.0→2.11.3`, `tauri-runtime-wry 2.11.0→2.11.4`,
  `tauri-utils 2.9.0→2.9.3`, `wry 0.55.0→0.55.1`, `hyper 1.9.0→1.11.0`, `regex 1.12.3→1.13.1`,
  etc., plus several crate additions/removals from transitive resolution churn). None are
  security-driven, so — consistent with every prior cycle's "keep security-driven PRs minimal"
  precedent — none applied; flagged for a future dedicated Rust-refresh cycle.

### Majors — flagged, NOT applied

| Package | Current | Latest | Why held back |
|---|---|---|---|
| `typescript` (root) | 6.0.3 | 7.0.2 | Major rewrite, flagged every cycle since 07-08; needs a dedicated compatibility pass across all 4 npm workspaces + `typescript-eslint`. |
| `@types/node` (root) | 25.9.5 | 26.1.2 | Type-defs major ahead of `engines: ">=22"` / CI's pinned Node 22 — low risk but flagged per policy, unchanged from prior cycles. |
| `better-sqlite3` (`services/api`) | 12.11.1 | 13.0.3 | Native-addon major, first flagged by #96 (12.11.1 → 13.0.1) and still pending — needs its own rebuild/verification pass, not a routine bump. |

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | 2 high (`brace-expansion`, `ip-address`) → **0 after `npm audit fix`** |
| Python | manual (`dependencies = []`, `uv.lock` has no third-party entries) | Nothing to audit, reconfirmed |
| Rust | `cargo audit` (0.22.2, 493 crate deps scanned) | **0 vulnerabilities**. 19 informational unmaintained/unsound warnings (GTK3 `gtk-rs` bindings, `proc-macro-error`, `unic-char-*`/`unic-common`/`unic-ucd-*`, `anyhow` `Error::downcast_mut()` unsoundness, `event-listener` `!Send` unsoundness — new this cycle, `glib` iterator unsoundness) — one more than the 18 seen in prior cycles (`event-listener` RUSTSEC-2026-0221, dated 2026-07-13); no independent fix available, same "informational only, no advisory" category as every prior cycle. |

### Rust dependency audit (informational, not applied)

`cargo update --dry-run` in `apps/desktop/src-tauri` shows dozens of available non-security
patch/minor bumps across the `tauri` 2.x crate family and its transitive dependencies (see Fixes
applied above for representative examples). None correspond to a `cargo audit` finding, so none
were applied this cycle — flagged for a future dedicated "Rust dependency refresh" cycle rather
than folded into this security-focused pass, consistent with #96/#97's precedent.

### Notes

- **Lock file drift (pre-existing, not fixed this cycle, call for repo owner)** —
  `package-lock.json` and `pnpm-lock.yaml` still coexist at the root. CI only reads
  `package-lock.json` (`npm ci`). Not independently re-measured this cycle beyond confirming both
  files still exist and diverge — per standing guidance this remains the repo owner's call, not
  an agent's, and is flagged again rather than fixed.
- **Rust build/test not verifiable in this sandbox this cycle** — `cargo check` in
  `apps/desktop/src-tauri` fails here for a reason unrelated to today's dependency changes:
  `gdk-sys`'s build script requires `gdk-3.0.pc` via pkg-config, and this sandbox has GTK3
  runtime libraries but not the `-dev`/pkg-config files (`pkg-config --exists gdk-3.0` fails).
  Attempted `apt-get install libgtk-3-dev libwebkit2gtk-4.1-dev` to close the gap — blocked by
  404s from the Ubuntu package mirrors on several transitive packages (`libjavascriptcoregtk-4.1-dev`,
  `libwebkit2gtk-4.1-0/-dev`, `libnghttp2-dev`, `libgdk-pixbuf-2.0-dev`, etc.), same category of
  environment limitation as the 2026-07-22 cycle (mirror-blocked), not the 2026-07-29 cycle's
  (that cycle had the dev headers already present and hit the sidecar-symlink issue instead — see
  below). Also confirmed the tracked `apps/desktop/src-tauri/binaries/node-x86_64-unknown-linux-gnu`
  sidecar symlink is still broken in this sandbox (`-> /usr/bin/node`, which doesn't exist here;
  real node is at `/opt/node22/bin/node`) — but since the GTK3 pkg-config gap fails the build
  before the sidecar step is ever reached, there was nothing to gain from temporarily repointing
  it this cycle, so it was left untouched (not staged, not modified). CI has no `cargo check`/
  `cargo test` step currently (Rust coverage is `cargo-audit`-via-`weekly-audit.yml` plus
  Dependabot only) — recommend a real `cargo check`/`cargo test` pass outside this sandbox (or in
  CI, if a Rust job is ever added) before merging, same recommendation as 2026-07-22.
- Re-ran `npm run lint`, `npm run typecheck`, `npm run test` (all workspaces), and
  `apps/desktop`'s `npm --workspace @bandsearch/desktop run build` after every dependency change
  — all still green, identical pass counts to baseline: **678/678 tests** (desktop 221/222 pass +
  1 pre-existing skip, api 423/423, eval 16/16, schemas 17/17); lint and typecheck clean.

---

## 2026-07-15

### Checks performed
- Reset working branch to `staging`'s current tip (`617d586`) before starting — branch had been
  seeded from `main` instead.
- Baseline: `npm ci`, `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build` (desktop)
  — all green before any changes.
- `npm outdated` / `npm audit` across all workspaces (root, `apps/desktop`, `services/api`,
  `services/eval`, `shared/schemas`).
- Reviewed `apps/desktop/src-tauri/Cargo.toml` / `Cargo.lock` for outstanding Rust advisories.
- Checked recent CI runs on `staging` via GitHub Actions API.
- Confirmed root `pyproject.toml` still declares `dependencies = []` — no Python runtime deps.
  `uv.lock` exists but only resolves the virtual root package itself (no third-party entries).
  Ran `uv export --no-hashes` → `pip-audit -r <exported requirements>` anyway for completeness:
  clean, as expected (nothing to audit). Note: running bare `pip-audit` with no scope in this
  sandbox instead audits the *ambient* system Python environment's site-packages (unrelated to
  this project) and surfaces unrelated findings (e.g. `pyjwt`, `setuptools`, `urllib3`, `wheel`)
  — those are sandbox/system noise, not project findings, and are irrelevant here.
- Re-ran the full baseline suite after applying updates.

### CI health (staging)
Most recent runs on `staging` (`CI` and `Protect main`) both `completed` / `success`
(e.g. run `27791377341`, 2026-06-18). No red runs found in the last 5 on the branch.

### Fixes applied

- **Security fix (re-applied) — RUSTSEC-2026-0194 / RUSTSEC-2026-0195 (quick-xml, via `plist` →
  `tauri-utils`).** Staging's current tip does **not** include the fix from the still-unmerged
  PR #92, so `apps/desktop/src-tauri/Cargo.lock` still resolved `plist v1.9.0` → `quick-xml
  v0.39.2`. Both advisories affect `quick-xml < 0.41.0`:
  - RUSTSEC-2026-0194 — quadratic run time when checking a start tag for duplicate attribute
    names (high, 7.5).
  - RUSTSEC-2026-0195 — unbounded namespace-declaration allocation in `NsReader` enabling
    memory-exhaustion DoS.

  Verified via crates.io dependency metadata that `plist 1.9.0` requires `quick-xml ^0.39.2`
  (vulnerable) while `plist 1.10.0` (released 2026-07-04) requires `quick-xml ^0.41.0` (patched).
  Re-applied the fix with:
  ```
  cargo update -p plist --precise 1.10.0 --manifest-path apps/desktop/src-tauri/Cargo.toml
  ```
  This bumped `plist 1.9.0 → 1.10.0` and transitively `quick-xml 0.39.2 → 0.41.0` in
  `Cargo.lock` (4 lines changed, no `Cargo.toml` edits needed — `plist` is a transitive dep of
  `tauri-utils`, not declared directly).

  Did **not** re-apply the Dependabot/`weekly-audit.yml` coverage extensions from PR #92 — those
  are unrelated infra changes, not security-critical, and are left for that PR's own review since
  we were asked not to copy it wholesale. Current staging tip already has the baseline Dependabot
  config (npm + cargo + github-actions, all targeting `staging`) and `weekly-audit.yml` (npm audit
  only) from the 2026-06-24 cycle; neither has grown since.

- **Safe npm updates** — `npm update` at root picked up in-range patch/minor bumps across all
  workspaces (no `package.json` range changes required):

  | Workspace | Package | Before | After |
  |---|---|---|---|
  | root | `eslint` | 10.6.0 | 10.7.0 |
  | root | `@types/node` | 25.9.4 | 25.9.5 |
  | root | `typescript-eslint` (+ sub-packages) | 8.62.1 | 8.64.0 |
  | `services/api` | `@langchain/langgraph` | 1.4.7 | 1.4.8 |
  | `services/api` | `helmet` | 8.2.0 | 8.3.0 |
  | (transitive, various) | brotli, chrono-adjacent JS deps, etc. | — | patch bumps only |

  `apps/desktop` and `shared/schemas` had nothing outdated within range this cycle.
  `services/eval` had nothing outdated.

### Security audit results

| Check | Result |
|---|---|
| `npm audit` (all workspaces, before fix) | 0 vulnerabilities |
| `npm audit` (all workspaces, after fix) | 0 vulnerabilities |
| `pip-audit` | Clean — 0 vulnerabilities. No Python runtime deps declared (`dependencies = []`); `uv.lock` has no third-party entries, so there was nothing to find. |
| `cargo audit` | Could not run the `cargo-audit` binary in this environment — attempting `cargo install cargo-audit` failed to compile here due to a pre-existing sandbox toolchain limitation (see Notes). Cross-checked the known advisory manually instead, against the RustSec advisory database and crates.io dependency metadata (see Fixes applied above). No other RUSTSEC advisories were identified for crates in `Cargo.lock` during this manual pass, but this is **not** as exhaustive as a real `cargo audit` run — flagging as a residual verification gap for next cycle or for CI to close (see Notes). |

### Notes

- **Lock file drift (pre-existing, not fixed this cycle, call for repo owner)** — `package-lock.json`
  and `pnpm-lock.yaml` still coexist at the root. CI only reads `package-lock.json` (`npm ci`).
  `pnpm-lock.yaml` was last modified 2026-05-31; `package-lock.json` was just updated today
  (2026-07-15) as part of this cycle's dependency bumps. The gap between the two is now **~6.5
  weeks and growing every cycle** the pnpm file isn't touched. Per standing guidance, did not
  delete either file — this remains a decision for the repo owner (drop `pnpm-lock.yaml`, or wire
  CI/Dependabot to keep both in sync).
- **Rust build/test not verifiable in this sandbox** — `cargo check`/`cargo test` for
  `apps/desktop/src-tauri` fail in this execution environment for reasons unrelated to today's
  dependency changes: (1) the committed `binaries/node-x86_64-unknown-linux-gnu` sidecar symlink
  points at `/usr/bin/node`, which doesn't exist in this sandbox (node lives at
  `/opt/node22/bin/node` here) even though the binaries' own README says these should never be
  committed; (2) a `phf_macros`/`system-deps` build step fails here with "the self-contained
  linker was requested, but it wasn't found in the target's sysroot" — a toolchain-completeness
  issue in this sandbox, not a code or dependency problem. Neither failure reproduces in GitHub
  CI, and `.github/workflows/ci.yml` does not currently run any `cargo` step at all (Rust
  security coverage is Dependabot-only, per the 2026-06-24 note) — so this couldn't be
  cross-checked against a green CI Rust run either. The targeted `plist`/`quick-xml`
  `Cargo.lock` update was verified against upstream dependency metadata instead of a local
  build; recommend a real `cargo check`/`cargo test` pass (outside this sandbox) before or via
  the PR's own review.
- Re-ran `npm run lint`, `npm run typecheck`, `npm run test` (all workspaces), and
  `apps/desktop`'s `npm run build` after every dependency change — all still green, identical
  pass counts to baseline (desktop 222/221 pass tests unchanged, api 423/423, eval 16/16,
  schemas 17/17; lint and typecheck clean).

### Major upgrades pending (manual review — not applied)

| Package | Current | Latest | Risk notes |
|---|---|---|---|
| `typescript` (root) | `6.0.3` | `7.0.2` | Major bump, flagged in prior cycles too. Pulls in `typescript-eslint`/`@typescript-eslint/*` compatibility questions; needs a dedicated upgrade pass + full lint/typecheck/test re-run, not a drive-by bump. |
| `@types/node` (root) | `25.9.5` | `26.1.1` | Major bump tracking a newer Node major; project's `engines.node` is `>=22` and CI pins Node 22 — bumping types to 26 ahead of an actual Node runtime bump risks type/runtime mismatches. Re-evaluate together with any future Node engine bump. |

No other workspace (`apps/desktop`, `services/api`, `services/eval`, `shared/schemas`) has a
pending major this cycle — `@tauri-apps/*`, `react`/`react-dom`, `express`, `zod`,
`@langchain/*`, `better-sqlite3`, `pg`, etc. are all on current majors.
## 2026-07-08

### Checks performed
- Rebased working branch onto latest `origin/staging`
- Baseline: `npm run lint`, `npm run typecheck`, `npm run test` at root (covers `apps/desktop`,
  `services/api`, `services/eval`, `shared/schemas` via `--workspaces --if-present`) — all green
  (678 tests total: 222 desktop, 423 api, 16 eval, 17 schemas)
- Rust: `cargo check`, `cargo test` (`apps/desktop/src-tauri`) — both green (20/20 unit tests)
- Dependency audit across every ecosystem present:
  - npm (root + all workspaces) — `npm outdated`, `npm audit`
  - Python (root `pyproject.toml` / `uv.lock`) — `uv export` + `pip-audit`
  - Rust (`apps/desktop/src-tauri/Cargo.toml`) — `cargo outdated`-equivalent via `cargo update`
    dry-run + `cargo audit` (installed `cargo-audit` v0.22.2; not previously present)
- Re-checked `.github/workflows/ci.yml` Node version vs root `package.json` `engines` — still
  both Node 22, no regression since the 2026-06-10 fix
- Reviewed the `.github/dependabot.yml` / `.github/workflows/weekly-audit.yml` added in the
  2026-06-24 cycle for ecosystem-coverage gaps now that a Python project (`pyproject.toml`,
  `uv.lock`) exists at the repo root

### Fixes applied

- **Security (high, applied despite being a transitive major bump) — `quick-xml` advisories
  RUSTSEC-2026-0194 / RUSTSEC-2026-0195** — `cargo audit` flagged two high-severity (CVSS 7.5)
  issues in `quick-xml 0.39.2` (quadratic run time checking duplicate attribute names; unbounded
  namespace-declaration allocation enabling memory-exhaustion DoS), pulled in transitively via
  `plist 1.9.0` (used by `tauri-utils` for Info.plist generation). `plist 1.9.0` pins
  `quick-xml = "^0.39.2"`, so the fix required bumping `plist` itself — `quick-xml` alone could not
  be moved to the patched `0.41.0` without it. Ran `cargo update -p plist --precise 1.10.0`, which
  resolved `quick-xml` to `0.41.0` (fixed). This stayed inside `tauri`'s own declared range
  (`plist = "^1"`), so no `Cargo.toml` edits were needed — only `Cargo.lock` changed. Re-ran
  `cargo audit` (0 vulnerabilities, down from 2 high) and re-verified `cargo check` + `cargo test`
  (20/20) green after the bump. Flagging this prominently per policy: **the underlying `plist`
  bump (1.9.0 → 1.10.0) was a deeper transitive resolution than a routine patch, applied solely
  because it was the only path to the security fix.**

- **Dependabot ecosystem gap** — `.github/dependabot.yml` (added 2026-06-24) had no entry for the
  Python/`uv` project at the repo root. Added a `package-ecosystem: "uv"` entry (directory `/`,
  weekly, target `staging`).
- **Dependabot Cargo path bug** — the existing Cargo entry pointed `directory: "/apps/desktop"`,
  but `Cargo.toml` actually lives at `apps/desktop/src-tauri/Cargo.toml`. Dependabot would never
  have found a manifest at the configured path. Fixed to `/apps/desktop/src-tauri`.
- **Weekly audit workflow gap** — `.github/workflows/weekly-audit.yml` (added 2026-06-24) only ran
  `npm audit`. Extended it to also run `pip-audit` (via `astral-sh/setup-uv` + `uv export`) and
  `cargo-audit` (against `apps/desktop/src-tauri/Cargo.lock`), modeled on the sibling
  `eikrad/Job-Tracker` repo's workflow. All three tools now report into the same step summary and
  the same `security-audit`-labelled issue on high/critical findings.

### Dependency status

**Root workspace (`package.json`)** — patch/minor bumps applied via `npm update`:

| Package | Before | After | Status |
|---|---|---|---|
| `tsx` | `4.22.4` | `4.23.0` | Updated (within `^4.22.4` range) |
| `typescript-eslint` | `8.62.1` | `8.63.0` | Updated (within `^8.62.1` range) |
| `@types/node` | `25.9.4` | `25.9.5` | Updated (patch only — `26.x` major pending, see below) |
| `typescript` | `6.0.3` | `6.0.3` | Current within range — `7.x` major pending, see below |
| `eslint`, `@playwright/test`, `husky`, `globals`, `@eslint/js`, `@types/express` | — | — | No newer versions in range this cycle |

**`apps/desktop` (npm)** — no outdated packages (`@tauri-apps/api`, `@tauri-apps/cli`, `react`,
`react-dom`, `esbuild` all current).

**`services/api` (npm)** — no outdated packages (`express`, `zod`, `@langchain/langgraph`,
`@langchain/google-genai`, `better-sqlite3`, `dotenv`, `jsonwebtoken`, `bcryptjs`, `helmet`,
`express-rate-limit`, `@libsql/client`, `pg` all current).

**`services/eval`, `shared/schemas` (npm)** — no dependencies outdated.

**Root Python (`pyproject.toml` / `uv.lock`)** — `dependencies = []`; no runtime dependencies are
declared, so there is nothing to bump. `ruff`/`black` are used as lint tools outside the `uv.lock`
dependency graph (invoked directly or via `.venv` if present).

**`apps/desktop/src-tauri` (Cargo)**:

| Crate | Before | After | Status |
|---|---|---|---|
| `plist` (transitive, via `tauri-utils`) | `1.9.0` | `1.10.0` | Updated — security fix, see above |
| `quick-xml` (transitive, via `plist`) | `0.39.2` | `0.41.0` | Updated — security fix, see above |
| `tauri`, `tauri-build`, `tauri-plugin-opener`, `serde`/`serde_json`, `dirs` | `2` / `1` / `5` | unchanged | Current within broad `Cargo.toml` constraints |

### Security audit results

| Ecosystem | Tool | Result |
|---|---|---|
| npm (all workspaces) | `npm audit` | 0 vulnerabilities |
| Python (root) | `pip-audit` (via `uv export --format requirements-txt`) | 0 vulnerabilities (no declared runtime deps) |
| Rust (`apps/desktop/src-tauri`) | `cargo audit` | 2 high (RUSTSEC-2026-0194, RUSTSEC-2026-0195) → **fixed this cycle**; 0 vulnerabilities remaining; 18 informational "unmaintained/unsound" warnings remain (see Notes) |

### Major upgrades pending (not applied — flagged for manual review)

| Package | Current | Latest | Notes |
|---|---|---|---|
| `typescript` | `6.0.3` | `7.0.2` | Major rewrite; needs a dedicated compatibility pass across all 4 npm workspaces before adopting |
| `@types/node` | `25.9.5` | `26.1.1` | Type-defs major tracks a newer Node line than the `engines: ">=22"` floor; low risk but flagged per policy |

### Notes

- **Dual lock files (still open, re-flagged again this cycle):** `package-lock.json` (root) and
  `pnpm-lock.yaml` both still exist. `pnpm-lock.yaml` was last committed 2026-05-31 — over five
  weeks stale relative to this cycle — while `package-lock.json` is updated by every npm-based
  maintenance cycle (most recently this one). Concretely, `pnpm-lock.yaml` still resolves
  `@types/node` to `25.9.1` and `typescript-eslint`'s peer to `^8.60.0`, while `package-lock.json`
  now resolves `25.9.5` / `8.63.0` respectively — the drift is real and growing. CI uses `npm ci`
  (reads only `package-lock.json`), so anyone installing locally with `pnpm install` is working
  against materially different resolved versions than CI. Not resolved this cycle — removing
  either lock file is a call for the repo owner, not an agent.
- **Rust `cargo-audit` "unmaintained"/"unsound" warnings (informational, not blocking):** 18
  warnings remain after the `quick-xml` fix above — the GTK3 bindings pulled in by `tauri`'s Linux
  backend (`gtk`, `gtk-sys`, `gdk*`, `atk*`, RUSTSEC-2024-041x series), plus `proc-macro-error`,
  the `unic-*` crates, and unsound-but-currently-unfixed advisories in `anyhow` and `glib`. These
  are all transitive through `tauri` itself and have no independently-updatable fix from this
  repo (no newer non-vulnerable version exists yet upstream); they will keep surfacing via
  Dependabot's Cargo advisories and the weekly audit workflow until `tauri` moves off GTK3
  bindings. Not a regression — `cargo audit` exits 0 (warnings only, no vulnerabilities).
- **Local dev environment requirement:** `apps/desktop/src-tauri/binaries/node-<target-triple>` is
  a tracked symlink (see `apps/desktop/src-tauri/binaries/README`) that must resolve to a real
  `node` binary for `cargo check`/`cargo test`/`cargo build` to succeed (Tauri's `externalBin`
  resource check runs even for `cargo check`). `apps/desktop/test/tauri-config.test.js` skips
  gracefully with the exact remediation command when the resolved binary is missing — this is
  expected in environments without a matching system `node` path and is not a code defect.

---

## 2026-06-24

### Checks performed
- Reviewed root `package.json`, `apps/desktop/package.json`, `services/api/package.json`
- Reviewed `apps/desktop/src-tauri/Cargo.toml`
- Reviewed `.github/workflows/ci.yml`
- Compared all versions against ecosystem state

### Infrastructure added

- **Dependabot** — Added `.github/dependabot.yml` to automate weekly PR generation for:
  - npm (root, covers all workspaces) — targets `staging`
  - Cargo (`/apps/desktop`) — targets `staging`; also raises security alerts via GitHub Advisory DB
  - GitHub Actions — targets `staging`

- **Weekly security audit** — Added `.github/workflows/weekly-audit.yml`. Runs every Monday
  at 06:00 UTC and can be triggered manually via `workflow_dispatch`:
  - Audits all npm workspace packages with `npm audit` (single run at root covers everything)
  - Writes a full report to the workflow step summary
  - If high- or critical-severity vulnerabilities are found, opens (or updates) a GitHub Issue
    labelled `security-audit` + `maintenance`

  Rust/Cargo security vulnerabilities are covered by Dependabot's security alerts (advisory
  database), so `cargo audit` is not duplicated in the workflow.

### Dependency status

**Root workspace (`package.json`):**

| Package | Version | Status |
|---|---|---|
| `tsx` | `^4.22.3` | Current |
| `typescript` | `^6.0.3` | Current |
| `eslint` | `^10.4.0` | Current |
| `@playwright/test` | `^1.59.1` | Current |
| `@types/node` | `^25.6.0` | Current |
| `husky` | `^9.1.7` | Current |
| `typescript-eslint` | `^8.60.0` | Current |

**`services/api` (from prior cycle):**

| Package | Version | Status |
|---|---|---|
| `express` | `^5.2.1` | Current |
| `zod` | `^4.4.3` | Current |
| `@langchain/langgraph` | `^1.3.2` | Current |
| `@langchain/google-genai` | `^2.1.31` | Current |
| `better-sqlite3` | `^12.10.0` | Current |
| `jsonwebtoken` | `^9.0.3` | Current |
| `helmet` | `^8.2.0` | Current |
| `express-rate-limit` | `^8.5.2` | Current |

**`apps/desktop` Rust — Cargo:**
Broad `2.x` constraints tracked by `Cargo.lock`. Dependabot will open PRs for patch/minor bumps.

### Known open issue
- **Dual lock files** — `package-lock.json` (root) and `pnpm-lock.yaml` coexist. CI uses `npm ci`
  (reads `package-lock.json`). If pnpm is used locally the resolved versions may drift from CI.
  Consider removing `pnpm-lock.yaml` or switching CI to pnpm.

### No major upgrades pending
All packages are on current major versions this cycle.

---

## 2026-06-10

### Checks performed
- Reviewed root `package.json`, `apps/desktop/package.json`, `services/api/package.json`
- Reviewed `apps/desktop/src-tauri/Cargo.toml`
- Reviewed CI workflow in `.github/workflows/ci.yml`
- Compared versions across all workspaces

### Fixes applied

- **CI Node version (bug fix)** — Bumped Node from `20` to `22` in `.github/workflows/ci.yml`. The root `package.json` declares `"engines": { "node": ">=22" }` but CI was running Node 20, meaning every CI run executed on a Node version the project explicitly does not support. This is now consistent.

### Dependency status

**Root workspace (`package.json`):**

| Package | Version | Status |
|---|---|---|
| `tsx` | `^4.22.3` | Current |
| `typescript` | `^6.0.3` | Current |
| `eslint` | `^10.4.0` | Current |
| `@playwright/test` | `^1.59.1` | Current |
| `husky` | `^9.1.7` | Current |
| `globals` | `^17.6.0` | Current |
| `typescript-eslint` | `^8.60.0` | Current |

**`apps/desktop` (`apps/desktop/package.json`):**

| Package | Version | Status |
|---|---|---|
| `@tauri-apps/api` | `^2.11.0` | Current |
| `@tauri-apps/cli` | `^2.11.2` | Current |
| `react` | `^19.2.6` | Current |
| `react-dom` | `^19.2.6` | Current |
| `esbuild` | `^0.28.0` | Current |

**`apps/desktop` Rust (`apps/desktop/src-tauri/Cargo.toml`):**
Uses broad `version = "2"` constraints for tauri — resolved by `Cargo.lock`.

| Crate | Constraint | Status |
|---|---|---|
| `tauri` | `2` | Current |
| `tauri-build` | `2` | Current |
| `tauri-plugin-opener` | `2` | Current |
| `serde` / `serde_json` | `1` | Current |
| `dirs` | `5` | Current |

**`services/api` (`services/api/package.json`):**

| Package | Version | Status |
|---|---|---|
| `express` | `^5.2.1` | Current |
| `zod` | `^4.4.3` | Current |
| `@langchain/langgraph` | `^1.3.2` | Current |
| `@langchain/google-genai` | `^2.1.31` | Current |
| `better-sqlite3` | `^12.10.0` | Current |
| `dotenv` | `^17.4.2` | Current |
| `jsonwebtoken` | `^9.0.3` | Current |
| `bcryptjs` | `^3.0.3` | Current |
| `helmet` | `^8.2.0` | Current |
| `express-rate-limit` | `^8.5.2` | Current |
| `@libsql/client` | `^0.17.3` | Current |
| `pg` | `^8.21.0` | Current |

### Notes

- **Dual lock files:** `package-lock.json` (root) and `pnpm-lock.yaml` both exist. CI uses `npm ci` (reads `package-lock.json`). If pnpm is used locally the resolved versions may differ from CI. Consider removing one set of lock files to avoid drift.

### No major upgrades pending
All packages are on current major versions this cycle.
