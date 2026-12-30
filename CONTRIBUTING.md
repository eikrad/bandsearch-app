# Contributing

Thanks for contributing to Bandsearch.

## Workflow

1. Create a branch from `staging` (not `main` — PRs must target `staging`; `main` only updates by merging `staging` in after validation, and this is enforced by CI).
2. Keep changes scoped to one phase or concern.
3. Run checks locally before committing (the same checks also run automatically via a husky pre-commit hook):
   - `npm run ci` — lint + typecheck + test in one command. The API tests never open
     your dev database: without a configured `databasePath`, `createApp()` and
     `createPreferenceRepository()` use in-memory SQLite. Only `validateRuntimeEnv()`
     (what the server passes) defaults to `bandsearch.db`.
   - `npm run tauri:test --workspace @bandsearch/desktop` — Rust tests of the app shell, if you
     changed `apps/desktop/src-tauri`. They need Rust and are not part of `npm run ci`, but CI
     runs them on every pull request.
   - `npm run test:e2e` — Playwright end-to-end smoke tests, if you touched user-facing flows.
     Needs browsers once (`npx playwright install chromium`). Runs against its own
     `e2e-bandsearch.db` and signs itself in, so it does not touch your dev database.
     CI runs this on every pull request, with dummy API keys — these specs never reach
     the recommendation pipeline, so no real credentials are involved and forked PRs work.
   - `npm run test:e2e:live` — additionally runs the `@live` specs, which drive the real
     LLM + Brave + MusicBrainz pipeline. Excluded from the default run: MusicBrainz
     throttles at roughly one request per second, so the same query has taken anywhere
     from 26 s to over 150 s depending on recent usage. Expect minutes, and occasional
     upstream timeouts that are not your change.
4. Open a pull request against `staging` with:
   - clear summary
   - test evidence
   - follow-up tasks (if any)

## Commit style

- Use [Conventional Commits](https://www.conventionalcommits.org/): `feat:`, `fix:`,
  `feat!:` (breaking), `perf:`, `security:`, `revert:`, `docs:`, `chore:`, `build:`,
  `ci:`, `test:`, `refactor:`, `style:`, optionally with a scope (`fix(api): …`).
  Versions, the CHANGELOG and the release notes are generated from them (see
  [docs/releasing.md](docs/releasing.md)), and a check fails pull requests with a
  commit that lacks a prefix.
- Keep commits focused and reviewable.
- Never edit version numbers by hand; the release PR does it.

## Project conventions

- Keep secrets out of git.
- Keep API keys server-side only.
- Follow the schemas in `shared/schemas`.
