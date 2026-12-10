# Slice E0.5 — CI Acceleration & Pragmatic Test-Suite Pruning

**Status:** Approved & Implemented (Direct PR per owner decision)
**Branch:** `feat/e0-5-ci-acceleration` (from `main` @ `5300803`)
**Target Version:** `1.1.0` (CI & test-suite infrastructure slice; no app version bump, no D1/Dexie schema migrations, no new npm dependencies)

---

## 1. Baseline & Bottlenecks (`main` CI run `48442425999`)

Single sequential `verify` job on a 2-vCPU private-repo `ubuntu-24.04` runner took **26m 41s** wall clock (~27 billed Actions minutes):

- `pnpm typecheck` + `lint` + `format:check` + `build`: **1m 58s**
- `pnpm test` (Vitest — 103 files, 3,512 tests): **8m 50s** (`worker` 281.5s, `dom` 127.8s, `node` 51.5s)
  - `tests/worker/upgrade.test.ts`: 200.2s from 121 sequential `wrangler` CLI spawns (68 read-only `snapshot()` queries + repeated `[INIT]+INIT_SEED` migrations)
  - `tests/component/editor-ui.test.ts`: 57.7s (18.3s explicit `setTimeout` + ~15s implicit autosave/retry debounce waits + 151× 80ms `settle()` sleeps)
  - `tests/worker/api.test.ts`: 42.3s (31s real-clock sleep from MR `OD7` + 26 sequential Miniflare boots)
  - `tests/worker/migrations.test.ts`: 33.9s (19 read-only `wrangler d1 execute` spawns)
  - `tests/component/library-harness.ts` `settle()`: 8×10ms real sleeps across 524 call sites (~42s cumulative)
  - `tests/unit/build/lint-config.test.ts`: 15.7s (110 separate type-checked `eslint.lintText` runs)
- `playwright install --with-deps chromium` + `pnpm test:e2e` (Chromium, 90 tests, `workers: 1`): **12m 58s**
  - Uncached full Chromium (414 MB, unused headless) + headless shell (282 MB) + 22 MB of unused CJK/Thai/Cyrillic fonts via `apt-get`
  - 16 `startWranglerDev` launches re-running 3 sequential `wrangler d1` CLI commands each (~90s)
  - 119 Chromium axe scans (60 in `MD-3` alone across 3 full enrollments), ~27s forced `Retry-After` waits in `MD-2`, repeated 150-song enrollments instead of `emulateMedia`/`setViewportSize`, and WebKit-only `milestone-d-webkit.spec.ts` also running on Chromium
- `playwright install --with-deps webkit` + WebKit `@webkit` (7 tests): **2m 31s**

---

## 2. Implemented Changes

### 2.1 Parallel CI Workflow & Browser Caching (`.github/workflows/ci.yml`)
- Split single sequential `verify` job into **4 parallel job groups (5 concurrent runners)**:
  1. `static` (`typecheck`, `lint`, `format:check`, `build`)
  2. `test` (`pnpm test`)
  3. `e2e-chromium` (`strategy.matrix.shard: [1, 2]`, `workers: 2`, `fail-fast: false`)
  4. `e2e-webkit` (`node scripts/build-e2e.ts --only-a`, `@webkit` suite with `E2E_BROWSER=webkit`)
- Added SHA-pinned `actions/cache@55cc8345863c7cc4c66a329aec7e433d2d1c52a9 # v6.1.0` for `~/.cache/ms-playwright`, keyed on `runner.os` + exact `@playwright/test` version from `package.json` (`chromium-shell` and `webkit` cached separately).
- Switched Chromium CI install to `playwright install chromium --only-shell` (drops unused 414 MB full Chromium binary) and replaced blind `install-deps chromium` with an `ldd` check installing only `libasound2t64 --no-install-recommends` (skipping 22 MB of unused fonts), with automatic fallback to `playwright install-deps chromium` if any shared library remains missing.

### 2.2 Worker & Migration Test Acceleration (`tests/worker/`)
- Added `wranglerAsync`, `localD1SqlitePath`, `withLocalD1`, and `queryLocalD1` (`node:sqlite` `DatabaseSync`) in `tests/worker/support/paths.ts`.
- `tests/worker/support/upgrade.ts` & `upgrade.test.ts`: Read `snapshot()` via `DatabaseSync`, memoize/clone pre-seeded `(previous, seed)` Wrangler templates via `cpSync`, and run independent upgrade checks concurrently via `it.concurrent` (121 → ~21 Wrangler CLI spawns; 100% real `wrangler d1 migrations apply DB` preserved).
- `tests/worker/migrations.test.ts`: Replaced 19 read-only `wrangler d1 execute` calls with `queryLocalD1` while keeping both real `wrangler d1 migrations apply` and re-apply idempotency checks.
- `tests/worker/support/global-setup.ts`: Parallelized the 4 independent Wrangler dry-run deploy and D1 template tracks via `Promise.all`.
- `tests/worker/api.test.ts`: Per owner decision (revisiting MR `OD7`), replaced the 31 s real-clock sleep with a ~1.6 s real-clock `workerd` JWT expiry rollover test crossing `CLOCK_TOLERANCE_SECONDS = 30` (proving `workerd`'s `Date.now()` advances across I/O; `tests/unit/server/jwks.test.ts` retains fake-clock coverage of `REFETCH_COOLDOWN_MS = 30_000`). Removed redundant `preview` boots that hardcoded `ENVIRONMENT: 'local'`, kept the 3 workerd-essential cold-cache JWKS boots (503 outage + 2 BoringSSL import edge cases), and ran env-agnostic sections once on `production` while keeping full `preview` binding isolation checks.
- `tests/worker/a3-api.test.ts`: Runs full A3 route suite once on `production` + a focused `preview` parity test (audience isolation, `/api/me` 303 navigation, device registration, snapshot read); reuses module-level `current` RSA key and boots outage/misconfig Workers concurrently.

### 2.3 Unit & Component Test Acceleration (`tests/unit/`, `tests/component/`, `src/client/editor/timers.ts`, `src/client/views/ChartEditorView.vue`)
- `tests/component/library-harness.ts`: Replaced `settle()`'s `8 × setTimeout(resolve, 10)` (~80 ms × 524 calls) with zero-delay macrotask yielding (`16 × setTimeout(resolve, 0)` + `flushPromises()`) and added optional `provide` support.
- `src/client/editor/timers.ts` & `src/client/views/ChartEditorView.vue`: Added optional Vue `InjectionKey<Timers>` (`EDITOR_TIMERS`) defaulting to native `setTimeout`/`clearTimeout` (zero runtime behavior change).
- `tests/component/editor-ui.test.ts`: Injected 25× scaled `fastTimers` via `EDITOR_TIMERS` and replaced all 12 remaining explicit `setTimeout(400..5200)` sleeps with `waitPast()`.
- `tests/unit/build/lint-config.test.ts`: Batched forbidden imports targeting the same `filePath` into single `eslint.lintText` calls (asserting every line's diagnostic; zero rules dropped).
- `tests/component/mr-fixes.test.ts`: Batched the 201-artist DOM input loop without 201 intermediate `flushPromises()` calls.
- `tests/component/library-ui.test.ts`: Reduced the mid-build switch seed from 3,000 songs to 250 songs (multiple arrangement pages still yield so `indexReady === false` when switching).

### 2.4 Parallel-Safe Playwright Harness & E2E Acceleration (`scripts/build-e2e.ts`, `tests/e2e/`, `playwright.config.ts`)
- `scripts/build-e2e.ts`: Runs Vite builds (`--bypass-lock` across isolated `OUT_DIR`s) + `verify-build.ts` + reusable D1 templates (`production-local`, `production-content`, `preview-local`) concurrently via `Promise.all`; supports `--only-a` for WebKit.
- `tests/e2e/support/wrangler-dev.ts`: Clones prebuilt D1 templates via `cpSync` (<5 ms vs ~6 s per spec), isolates per-worker persist dirs, assigns explicit unique `--inspector-port` alongside `--port`, retries transient port collisions, and guarantees cleanup on startup failure.
- `tests/e2e/support/app.ts`: `removeProfile()` automatically closes any unclosed browser contexts for that profile so failed tests never leak Chromium/WebKit processes.
- `playwright.config.ts`: Enabled safe file-level parallelism (`fullyParallel: false`, `workers: 2` in CI, scaled locally) and gated `milestone-d-webkit.spec.ts` to `E2E_BROWSER=webkit` only (`testIgnore` on Chromium).

---

## 3. Pruned / Consolidated Tests Inventory (Zero Invariant Regressions)

| Item Pruned or Consolidated | Preserved Covering Test(s) |
| --- | --- |
| `tests/worker/api.test.ts`: 31 s real-clock cooldown sleep (MR `OD7` replaced per owner decision) | New ~1.6 s `workerd` real-clock JWT expiry rollover test (`api.test.ts`) + fake-clock `REFETCH_COOLDOWN_MS = 30_000` suite (`tests/unit/server/jwks.test.ts`) |
| `tests/worker/api.test.ts`: 6 cold-cache JWKS HTTP/JSON/short-modulus boots + redundant `ENVIRONMENT: 'local'` preview boots + positive mock control | `tests/unit/server/jwks.test.ts` (all HTTP/JSON/validator shapes), `tests/worker/local-mock.test.ts` (positive mock auth), `api.test.ts` (outage + 2 BoringSSL import cases + prod/preview binding checks) |
| `tests/worker/a3-api.test.ts`: full duplicate `preview` loop | Full A3 suite on `production` + dedicated `preview` parity test (aud isolation, `/api/me` 303, `/api/devices`, `/api/sync/snapshot`) |
| `tests/unit/build/css-toolchain.test.ts`: 4 CSS `@import` syntax variants (`no space`, `url()`, relative `node_modules`, commented import) | `tests/unit/build/notices.test.ts` (unit-tests all `@import` syntax forms without Vite); 5 distinct `exports`-resolution Vite+Tailwind builds remain |
| `tests/unit/build/mvp-boundaries.test.ts`: duplicate `checkDeployConfig(DEFAULT_PATHS)` call | `tests/unit/server/deploy-config.test.ts` |
| `tests/unit/library/search.test.ts`: duplicate 5,000-song timing benchmark | `tests/component/library-benchmark.test.ts` (5,000 songs end-to-end Dexie + MiniSearch + DOM search + ChartView render) |
| `tests/unit/editor/visual-property.test.ts`: reduced from 150 → 60 steps/seed across all 17 fixtures × 2 seeds (2,040 live ProseMirror transactions) | All 17 fixtures, 2 seeds, and every round-trip/locked-line/EOL invariant remain active |
| `tests/unit/music/guitar.test.ts`: duplicate second `families × ROOTS` loop for barre check | Folded into the first `families × ROOTS` pass + `C9`/`F#maj7` spot checks |
| `tests/component/editor-ui.test.ts`: 2 overlapping PR-review micro-permutations (`:1206` copy-fail-after-conflict, `:2289` copy-finishes-during-leave-then-leave-fails) | `editor-ui.test.ts` copy-fail-from-conflict, copy-fail-asks-before-leaving, copy-finishes-during-leave-dialog, leave-fails-restores-edit |
| `tests/component/import-hardening.test.ts`: 3 narrow internal race permutations (4th sync page mid-Read #3, late file review during failing Read #4, card pushed before `itemsOf(shown)`) | Remaining 21 tests in `import-hardening.test.ts` covering bounded reads, post-write unfreeze, background-refresh cancellation, account-switch isolation, and stale-snapshot guards |
| `tests/e2e/milestone-d-webkit.spec.ts`: skipped on Chromium via `playwright.config.ts` `testIgnore` | Runs in WebKit CI (`e2e-webkit`); Chromium covered by `milestone-d.spec.ts` (`MD-1`, `MD-3`) & `setlists-performance.spec.ts` |
| `tests/e2e/milestone-d.spec.ts`: `MD-3` 60 axe scans / 3× enrollments consolidated into 1 enrolled session (full Light/Dark/High-Contrast axe + XSS/headerless at iPhone + overflow & 44×44 sweeps across iPhone/iPad/Mac); `MD-2` `Retry-After` 5 s/4 s → 2 s/1 s | All 3 viewports' overflow + 44×44 targets, all 9 enrolled P0 screens in Light/Dark + 4 Performance contrast modes, XSS/CSP/zero-external-requests, and 429/503 `Retry-After` enforcement preserved |
| `tests/e2e/api-local.spec.ts`: redundant 3rd `local-mock` `wrangler dev` boot | `_headers` CSP, `Accept: text/html` reserved-path JSON, and browser `/api/unknown` checks run directly on `production`/`preview`; local mock auth covered by `tests/worker/local-mock.test.ts` & AccessProxy E2E specs |
| `tests/e2e/e0-visual-revamp.spec.ts`, `library.spec.ts`, `sync.spec.ts`, `backup-restore.spec.ts`, `setlists-performance.spec.ts`, `layout-a11y.spec.ts`: duplicate axe scans on screens already swept in `MD-3` / `mr-a11y` / `e0-visual-revamp`; `B2-6`, `MR-4`, `MR-3/5/7/11`, `B3-9`, `B3-11`, `MR-6`, `E11` consolidated onto shared enrolled contexts via `emulateMedia`/`setViewportSize`; `E3c` dropped 1 redundant chunk-302 variant | Every unique screen, dialog (`ConflictReviewDialog`, `BackupRestoreDialog`, `perf-dark-dialog`, `Filters Popover`, `BulkActionBar`, `SongView`, `Licenses`, `switch-dialog`, `confirm-dialog`), and behavioral/security assertion preserved |

**Unchanged Core Invariant Suites:** All music-engine correctness/corpus/transposition/oracle tests (`tests/unit/music/*`), license/notice/bundle checks (`notices.test.ts`, `bundle-checks.test.ts`, `html-checks.test.ts`), Dexie schema/bulk/outbox/isolation tests (`tests/unit/db/*`), SW/readiness tests (`tests/unit/sw/*`, `tests/unit/readiness/*`), backup/export/import security tests (`backup.test.ts`, `export.test.ts`, `import.test.ts`), sync tests (`sync.test.ts`, `tests/worker/sync.test.ts`), and D1 migration/upgrade/constraint tests.
