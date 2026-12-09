# Milestone D — MVP Stabilization & Private Release Gate (`v0.5.1`)

**Revision:** Rev 3 (incorporates Plan Gate Round 1 `AM1`–`AM10` and Round 2 `AM11`–`AM16` from Opus 5.5, Neon, and Grok 4.7)  
**Branch:** `feat/milestone-d-stabilization` (from `main` @ `effb527`)  
**Target Version:** `0.5.1` (`package.json`, Settings → About `v0.5.1-preview.<sha>` on preview; `v1.0.0` reserved until owner approves all Milestone D `[Human Gate]`s)  
**PRD Coverage:** Milestone D (`PRD.md §9`), MVP Release Acceptance Checklist (`PRD.md §10`, automated items + explicit `[Human Gate]` handoff for items #3–#6, #8–#9, #22–#23), Non-Functional Requirements (`PRD.md §7`), and complete P0 traceability matrix (§4)  
**Authoritative References:** `PRD.md`, `AGENTS.md`, `COPY.md`

---

## 1. Scope & Explicit Non-Goals

### In Scope

1. **Eliminate Recurring `main` CI Flakes (`AM1`, `AM11`, `AM12`):**
   - **E2E Flake #1 — `tests/e2e/layout-a11y.spec.ts:107` (`/api/me net::ERR_ABORTED`):** Because `data-state="setup-incomplete"` derives only from shell/database/library readiness and does not wait on `GET /api/me`, navigating away aborts in-flight `/api/me` requests. Fix by arming `const meFinished = page.waitForEvent('requestfinished', (req) => new URL(req.url()).pathname === '/api/me')` **before** every full-page `page.goto` (both the initial warmup `page.goto('/library')` at line 111 and every `page.goto` inside the `SCREENS` loop at line 114) and awaiting `meFinished` before leaving each screen or closing the session. Keep `expect(session.failedRequests).toEqual([])` strictly unchanged; never suppress `ERR_ABORTED` or add Playwright retries (`retries: 0` stays).
   - **E2E Flake #2 — `tests/e2e/setlists-performance.spec.ts:293` (`app-build` stays `BUILD_A.id` after `perf-exit` → `update-refresh`):** Clicking `perf-exit` unmounts `performance-view` before Tab 2's async `performingLock.release()` finishes releasing `alabaster-performing` in Chromium's LockManager IPC (and symmetrically, mounting `performance-view` precedes async `performingLock.acquire()`). Fix by polling `navigator.locks.query()` to assert `alabaster-performing` is **held** before Tab 1's first `update-refresh` click and **released** (plus `tab2` off `/perform/`) before Tab 1's second `update-refresh` click; update the stale `'v0.1.0'` test title; and bump `DEFAULT_CONTROLLER_TIMEOUT_MS` (`src/client/pwa/apply-update.ts:49`, `2_000` → `5_000`) to prevent slow-CI activation timeouts.
   - **Vitest Flake #3 — `tests/component/runtime.test.ts:313` (superseded `pageshow` leaves `resuming === true`):** Real production race in `src/client/bootstrap/runner.ts:1018-1023`: an aborted `#run(signal, trigger)` does not check `isAborted(signal)` before calling `#drainPendingDeletionsLocked()` or `await this.refresh()`, allowing an aborted run from an earlier `pageshow` to bump `this.#generation` and supersede a newer `pageshow`'s `verifyCurrentOwnership()` refresh. Fix by guarding `if (isAborted(signal)) return` both before `#drainPendingDeletionsLocked()` and before `await this.refresh()` in `runner.ts`.
   - **Vitest Flake #4 — `tests/unit/sync/sync.test.ts:778` (`AM15a`, `expected null to be 140000`):** Hardcoded `await new Promise((r) => setTimeout(r, 40))` races under CI CPU load before `fake-indexeddb` finishes the `performance-ended` pull. Fix by replacing the `40 ms` sleep with deterministic `vi.waitFor(...)` polling `state.lastSyncedAt === nowMs && state.syncPhase === 'idle'`.
   - **Verification:** Run `--repeat-each=20` on `tests/e2e/layout-a11y.spec.ts` and `tests/e2e/setlists-performance.spec.ts`, plus 20 consecutive runs of `tests/component/runtime.test.ts` and `tests/unit/sync/sync.test.ts`, recording results; require final SHA CI to run and pass the WebKit step (never skipped).

2. **OnSong Bracketed `Key: [X]` Normalization & Real-World Public-Domain Corpus (`AM2`, `AM3`):**
   - **Single shared OnSong key helper (`IMP-01`, `IMP-02`):** Add one exported helper `normalizeOnSongKeyValue(raw: string): string | null` in `src/client/import/detect.ts` used by `hasHeaderShape`, `isOnSongHeader`, and `headerDirective` in `src/client/import/convert.ts`:
     - Trims `raw`; if wrapped in a single outer bracket pair `/^\[([^\[\]]*)\]$/`, trims the inner text; otherwise uses trimmed `raw`.
     - Returns the normalized key **only** when `KEY_VALUE.test(candidate)` passes (preserving unicode accidentals `♯`/`♭` and internal spacing like `Bb m` / `E♭ minor`, while rejecting `Key: [of my heart]`, `Key: [G] major lift`, `Key: of [G]`, `Key: [G][C]`, `Key: [[G]]`, `Key: [G`).
     - Emits `{key: <normalized>}` only when valid; anything else stays verbatim with `headerValue`. Never strips brackets from body lines or other header names.
     - Unit tests in `tests/unit/import/import.test.ts` cover all valid forms (`[G]`, `[ G ]`, `[Dm]`, `[F♯m]`, `[Bb m]`, `[E♭ minor]`), every false positive above, and pin the expected `.txt` detection side effect when a `.txt` file carries `Key: [G]` plus inline chords (now detected as `onsong`).
   - **Public-domain English & Spanish test corpus (`tests/fixtures/chordpro/public-domain/` + `SOURCES.md`):**
     - 12 verified pre-1929 public-domain hymns & spirituals (8 English, 4 Spanish — **both** original works and Spanish translations published before 1929, e.g., 19th-century *Himnario* translations by Juan B. Cabrera / Thomas M. Westrup / Federico Fliedner) with chords authored fresh for this repo:
       - Covers standard ChordPro, short directives (`{t:}`, `{st:}`, `{soc}`/`{eoc}`, `{c:}`), `{chorus}` recall, `{comment}`/`{ci}`/`{cb}`/`{highlight}`, missing header directives (no `{title}`, `{artist}`, `{key}`), lyrics outside sections, `#` comments, OnSong headers with `Key: [G]`/`Key: [D]`, chords-over-lyrics `.txt`, lyrics-only `.txt`, mid-song `{key:}` modulation, `{capo:}` hint, slash & extended chords, Spanish `¡`/`¿` & uppercase/lowercase accented characters (`Á É Í Ó Ú Ñ Ü`) with mid-word chords on accented syllables, `{start_of_tab}`/`{start_of_grid}`, `x_*`/`{meta:}` unknown directives, `{image src="https://example.invalid/pic.jpg"}`, HTML-like lyrics, CRLF, and UTF-8 BOM.
     - `tests/fixtures/chordpro/public-domain/SOURCES.md` documents every fixture's filename, title, author/composer with dates, translator with dates (for Spanish), first publication year, source edition/hymnal, public-domain basis, and states that chord arrangements were written for this repository.
   - **Full-pipeline corpus regression (`tests/unit/music/corpus-regression.test.ts`):**
     - Verifies `SOURCES.md` and the fixture directory match 1:1.
     - Runs every fixture through `detectFormat` → `convert` → `parseChart` → `layoutChart` (all 12 transpositions, capo 0–7, lyrics-only) → Visual/Source projection round-trip via `project()` and `blocksText()` from `src/client/editor/visual/project.ts` (verifying safe unsupported-directive fallback where applicable without loading Tiptap) → guitar & piano adapter validation → plain-text export, asserting zero crashes, preserved text/unknown directives, and zero network fetches.

3. **Automated P0 Stabilization E2E Suite (`tests/e2e/milestone-d.spec.ts` + `tests/e2e/milestone-d-webkit.spec.ts`, `AM4`–`AM6`, `AM13`–`AM15`):**
   - Each `describe` block in `tests/e2e/milestone-d.spec.ts` uses its own isolated `startWranglerDev` instance so server writes in one suite never affect `enrollAlice` (`150` songs) in another.
   - **MD-1 — Offline Backup Export → Fresh-Install Restore, Merge Union & Unsafe Archive Rejection (`BAK-03`, `BAK-04`, `PRD §10 #19`, `AM13`):**
     - Enroll Alice on Profile A, switch offline (`setOffline(true)`), create new MD-1 songs (including a song with 2 arrangements and tags), create a multi-entry setlist with explicit key/capo overrides & entry notes, and export a full backup `.zip` offline. Never reconnect Profile A and assert zero `/api/sync/push` requests in `proxy.requests(...)`.
     - **Fresh install (empty target):** Launch a dedicated unseeded `startWranglerDev` instance (only `seed-local.sql`, no `seed-content.sql`) so Alice's fresh Profile B starts with **0 songs** (assert empty library before going offline). Switch Profile B offline, restore the exported `.zip` (on an empty songbook, Merge/Replace choice is hidden and restore runs directly), and assert exact song count, exact arrangement source text, metadata, tags, setlist order, and entry key/capo/notes overrides.
     - **Non-empty Merge:** Enroll Bob (`seed-content.sql` gives Bob 12 distinct songs) on Profile C, switch offline, restore Alice's backup `.zip` using **Merge With Songbook**, and assert the union contains both Bob's untouched existing songs and Alice's restored songs/setlists.
     - **Unsafe archives:** Attempt offline restore of:
       1. A non-`.zip` file (`notes.txt`) → throws `ZipError('notZip')` inside `readHardenedZip` → renders `t('backup.restore.error.notZip')`.
       2. A corrupted `.zip` file (`corrupt.zip`) → throws `ZipError('corrupted')` → `BackupError('corrupted')` → renders `t('backup.restoreRejected')`.
       3. A valid exported backup `.zip` modified to add a `../evil.chordpro` zip-slip entry → throws `ZipError('unsafePath')` inside `readHardenedZip` → `parseBackupBytes` maps to `BackupError('unsafePath')` → renders `t('backup.restoreRejected')`.
       Assert an unchanged IndexedDB snapshot (exact entity counts & outbox count) after every rejection.
     - Tighten `tests/unit/backup/backup.test.ts:736` (`zipSlip.file('../evil.txt', 'nope')`) from `.toBeInstanceOf(BackupError)` to `.toMatchObject({ name: 'BackupError', code: 'unsafePath' })`.
   - **MD-2 — Quota Exhaustion (`429`), Service Outage (`503`), and Stale-Device Deletion Non-Resurrection (`SYN-06`, `SYN-07`, `PRD §10 #16–#17`, `AM15`):**
     - Dedicated `beforeEach` resetting `proxy.mode`, `proxy.overrides`, and `proxy.faults = []`; explicit per-test timeout (`120_000 ms`).
     - **Quota (`429`) & Outage (`503`) recovery:** Enroll Alice on Profile A, create a brand-new offline song, arm `proxy.fault(...)` on `/api/sync/push` returning JSON error envelopes (`RATE_LIMITED` 429 with `Retry-After: 5` for 3 attempts — exhausting `MAX_ATTEMPTS = 3` and persisting `nextRetryAt` — then repeat for `SERVICE_UNAVAILABLE` 503 with `Retry-After: 4` for 3 attempts). Reconnect and assert: Settings → Sync enters `data-sync-status="paused"` with `t('sync.paused')` (zero raw `429`/`503`), `sync-now-button` is disabled during cooldown and proxy request timestamps confirm zero premature pushes before cooldown elapses, IndexedDB outbox retains the edit, Performance Mode opens cleanly and fires zero `/api/*` requests; once faults are cleared and the real cooldown window elapses (`sync-now-button` re-enables), triggering sync converges to `t('sync.upToDate')`.
     - **Stale-device deletion non-resurrection:** Create two brand-new songs (`Delete Conflict Song` and `Clean Delete Song`, never mutating `seed-content.sql` rows) on Device A and sync so Device A and Device B both hold rev 1. Take Device B offline and edit `Delete Conflict Song`'s song details (title/notes, producing server `'deleted'` conflict; keep `Clean Delete Song` unedited). Delete both songs on Device A and sync Device A (assert both absent on A). Reconnect Device B:
       - Assert `Clean Delete Song` disappears cleanly from Device B via tombstone pull.
       - Assert `Delete Conflict Song` surfaces the recoverable remote-deleted conflict (`sync.conflict.remoteDeletedHeadline`), Device A still lacks the song even after Sync Now (never silently resurrected), and clicking **Keep Deleted** (`conflict-keep-deleted`) on Device B tombstones B's copy and clears its outbox row.
   - **MD-3 — Responsive Layout, Touch Targets, Missing-Header & Untrusted-Chart Safety, Zero CSP/Network Leaks & WCAG 2.2 AA Sweep (`PRD §7`, `PRD §10 #21`, `AM15`):**
     - Split into three independent tests — iPhone (`390×844`, `touch: true`), iPad (`820×1180`, `touch: true`), and Mac (`1280×800`) — each with explicit timeout `180_000 ms`.
     - Exact test sequence per viewport: enroll Alice online, switch offline (`setOffline(true)`), import two fixtures offline — (a) a headerless chart `headerless-hymn.chordpro` (no `{title}`, `{artist}`, `{key}`, `{tempo}`, `{time}`, `{copyright}`, and all song-level detail fields left empty so `hasExtraDetails === false`; expected `<h1>` title from filename stem `"headerless-hymn"`) and (b) an untrusted-directive chart (`{image src="https://example.invalid/pic.jpg"}` + HTML-like lyrics `<script>alert(1)</script>`) — then sweep every enrolled screen completely offline: `/library`, `/drafts`, `/songs/:id` (both imported charts), `/import`, `/setlists`, `/setlists/:id`, `/perform/...` (`light`, `dark`, and `dark + high-contrast`), and `/settings` (Account, Sync, Backup).
     - Assert across every visited screen and both `light` and `dark` color schemes:
       - Zero serious/critical `axe-core` violations (bundled locally, works offline).
       - Zero horizontal overflow (`document.documentElement.scrollWidth <= viewport.width`).
       - All visible interactive targets (`a[href], button, summary`, plus checkbox/radio wrapping labels) `>= 44×44 CSS px` — if any enrolled component fails, fix the UI component itself rather than narrowing the assertion.
       - Zero CSP violations (`session.violations()`) and zero external network requests (`context.on('request')` allowlisting same-origin only after enrollment).
       - Headerless chart DOM checks: `SongView` shows `<h1>` `"headerless-hymn"`, renders `Last edited …` instead of empty `summaryLine`, omits `toggle-details` (`hasExtraDetails === false`), renders chart body cleanly; `PerformanceView` renders `perf-title`, omits `perf-key-summary`, and allows semitone transposition.
       - Untrusted chart DOM checks: zero `<img>` or `<script>` nodes inside `[data-testid="chart"]` (escaped plain text only) and zero requests to `example.invalid`.
   - **MD-4 (`tests/e2e/milestone-d-webkit.spec.ts`, tagged `@webkit`):**
     - Separate file so `--grep @webkit` never starts MD-1/MD-2/MD-3 Wrangler instances. Single persistent WebKit context on `390×844` (`touch: true`), zero Chromium-only CDP calls.
     - Exercises offline Setlist → Performance Mode (transposition, light + dark/high-contrast `axe-core`, zero overflow, zero CSP violations) and `BackupRestoreDialog` (valid backup preview, `.txt` → `t('backup.restore.error.notZip')`, corrupted `.zip` → `t('backup.restoreRejected')`).
     - Wired into `.github/workflows/ci.yml`: `pnpm exec playwright test tests/e2e/editor.spec.ts tests/e2e/milestone-d-webkit.spec.ts --grep @webkit` (runs in CI; local host runs Chromium).

4. **Representative 5,000-Song Benchmark & MVP Boundary Verification (`AM8`, `AM9`):**
   - **Representative 5,000-song benchmark (`tests/component/library-benchmark.test.ts`):**
     - Build 5,000 songs using realistic multi-section ~2.5–3.5 KB charts cycled/varied from the public-domain corpus, matching `PRD.md §7` text-first sizing.
     - Measure & assert (noting jsdom/Node benchmark environment; physical-device measurement stays in `[Human Gate]` §I): (a) full DOM typed search (`< 1,000 ms`), (b) warmed-up median-of-5 **index query** (`< 300 ms`), and (c) warmed-up median-of-5 **typical chart render** through `ChartView` on `amazing-grace.chordpro` (~3 KB, after warming lazy `@/music`, `< 250 ms`), logging all measured medians.
   - **MVP boundary test (`tests/unit/build/mvp-boundaries.test.ts`):**
     - Reuses `checkDeployConfig` from `scripts/check-deploy-config.ts`, and verifies `PRD §10 #20`: no forbidden P1/P2 packages (`tesseract.js`, `pdfjs-dist`, `chordsheetjs`) in `package.json` or `pnpm-lock.yaml`, no R2/KV/Durable Objects bindings in `wrangler.json`, no `navigator.bluetooth` / `requestMIDIAccess` in `src/client/`, and no permanent scan/blob object stores in `tests/fixtures/db/library-v1.stores.json`.
   - **Dynamic SemVer E2E assertions:** Update `tests/e2e/backup-restore.spec.ts:69` and `tests/e2e/sync.spec.ts:85` to read `package.json` dynamically, and bump `package.json` to `0.5.1`.

5. **NodeNext-Clean Physical-Device Test-Pack Generator (`scripts/generate-test-pack.ts`, `AM7`, `AM14`):**
   - Imports **only** `node:*`, `jszip`, and `.ts`-suffixed script modules (100% compatible with `tsconfig.node.json` NodeNext and Node TS stripping; zero `@/` or extensionless `src/` imports). Every `zip.file(...)` call passes `{ createFolders: false }` (mirroring `buildHardenedZipBlob` so JSZip never emits deflated empty directory entries rejected by `readHardenedZip`).
   - Exports pure in-memory builders (`buildPublicDomainChartsZip()`, `buildManifestArrangementsZip()`, `buildRepresentativeBackupZip(songCount = 5000)`). Direct CLI execution (`pnpm test-packs` in `package.json`) writes three gitignored files into `.test-packs/` (added to `.gitignore`; never written during `pnpm test`):
     1. `.test-packs/public-domain-charts.zip` — all 12 real-world mixed-format public-domain charts (`.chordpro`, `.cho`, `.onsong`, `.txt`), no partial manifest, testing mixed-format ZIP import cleanly.
     2. `.test-packs/public-domain-arrangements.zip` — pure root-level `.chordpro` multi-arrangement pack (including two arrangements of *Amazing Grace* and two arrangements of *¡Santo! ¡Santo! ¡Santo!*) paired 1:1 with a valid `charts.json` (`kind: 'chordpro'`), zero unlisted or mixed-extension files.
     3. `.test-packs/representative-5000-backup.zip` — valid C2 `alabaster-backup` v1 ZIP with deterministic UUIDs, exactly 5,000 songs × 1 arrangement each (`5,001` entries, strictly under `maxEntries: 10_000`), ~2.5–3.5 KB chart bodies (well under `64 MiB` expanded, `32 MiB` archive, `16 MiB` manifest; zero chart text inside `backup.json`), tags, and 10 setlists.
   - **`tests/unit/build/test-pack.test.ts`:**
     - Validates both `buildPublicDomainChartsZip()` and `buildManifestArrangementsZip()` through `readFiles` asserting zero `kind: 'rejected'` entries and multi-arrangement manifest group linking.
     - Validates `buildRepresentativeBackupZip(5000)` through `parseBackupBytes` + `buildBackupRestorePlan` asserting `songs === 5000`, `entries <= BACKUP_ZIP_LIMITS.maxEntries`, `archiveBytes <= maxArchiveBytes`, `expandedBytes <= maxExpandedBytes`, `manifestBytes <= MAX_BACKUP_MANIFEST_BYTES`.
     - Validates `buildRepresentativeBackupZip(50)` through the full pipeline `parseBackupBytes` → `buildBackupRestorePlan` → `restoreBackup` into `fake-indexeddb`, asserting exact restored entity counts.

6. **Milestone D Physical-Device Playbook & Documentation (`docs/device-verification.md`, `README.md`, `AM10`, `AM16`):**
   - Retitle `docs/device-verification.md` to `# Device verification — [Human Gate] checklists` (keeping existing sections A–H intact).
   - Add **Section I — Milestone D Physical MVP Release Gate (`[Human Gate]` — Pending)**:
     - Explicit rollup of every outstanding prior gate (`A2` in `docs/cloudflare-access-setup.md`, `A3` repeat, `MR`, and `E`/`F`/`G`/`H` in `docs/device-verification.md`), all explicitly **Pending**.
     - 1:1 checklist covering all 8 `PRD §10` Human Gates (`#3, #4, #5, #6, #8, #9, #22, #23`), including live Access denial/revocation, Gmail (Google/Passkey/OTP) & non-Google (OTP/Passkey) account mapping, installed PWA offline cold launch, physical usability & accessibility (VoiceOver, Dynamic Type, safe areas, Wake Lock, auto-scroll), and measured cold launch (`< 3 s`), search (`< 300 ms`), and chart open (`< 250 ms`).
     - Safe preview-only protocol for `representative-5000-backup.zip`: **ONLY** on preview (`v0.5.1-preview.<sha>`, DB `alabaster-notes-preview` / `b8396471-…`), on a **dedicated allowlisted test account** (never **Replace Songbook** on the owner's real library), export a backup first, stay in airplane mode during local 5,000-song benchmarks (or restore on ONE device only if testing sync — never restore identical IDs across multiple synced devices), record Cloudflare Workers/D1/Access free-tier usage before & after, and follow the explicit cleanup procedure afterward.
     - Exact agent-side preview verification wording: *"Automated pre-handoff check verifies only via unauthenticated `curl -i` that preview routes (`/`, `/sw.js`, `/manifest.webmanifest`, `/apple-touch-icon-180x180.png`, `/api/me`, `/api/devices`, `/api/sync/snapshot`) return Cloudflare Access redirects/blocks and never serve app HTML, assets, or JSON; all authenticated Access, passkey, OTP, and physical-device checks remain Pending."*
     - Explicit owner sign-off block gating `v1.0.0` production release.
   - `README.md` and the PR summary are authored by **Gemini 4 Neon** (this session, per `AGENTS.md`), updating the slices summary (`v0.3.1`–`v0.5.1`), `pnpm test-packs`, Playwright WebKit instructions, and docs index, and explicitly recording in the PR summary that preview deployment of this unmerged Milestone D branch was authorized by the owner to execute the pending `[Human Gate]` checks.

### Explicit Non-Goals
- No P1/P2 features (no OCR/scanning, Bluetooth pedals, Nashville numbers, print/PDF views, Spanish UI, local app lock, shared libraries, or `open-setlist` features).
- No new runtime dependencies, no D1 schema migrations, no Dexie schema bump.
- **No autonomous merge to `main` and no production deployment:** Milestone D contains release-blocking `[Human Gate]` items. Per `PRD.md §9–§10`, `AGENTS.md`, and owner instruction, we open the PR, verify CI green (including WebKit), deploy the Milestone D branch to **preview** (`DEPLOY_CHANNEL=preview`) with unauthenticated `curl -i` Access-interception verification only, and hand off all authenticated Access and physical-device `[Human Gate]` checks as **Pending**.

---

## 2. File Inventory & Boundaries

| File | Action | Purpose |
| --- | --- | --- |
| `package.json` | Edit | Bump version to `0.5.1`; add `"test-packs": "node scripts/generate-test-pack.ts"` |
| `.gitignore` | Edit | Ignore `.test-packs/` |
| `src/client/import/detect.ts` | Edit | Export `normalizeOnSongKeyValue` and wire into `hasHeaderShape` / `isOnSongHeader` |
| `src/client/import/convert.ts` | Edit | Use `normalizeOnSongKeyValue` in `headerDirective` |
| `src/client/bootstrap/runner.ts` | Edit | Guard `isAborted(signal)` before `#drainPendingDeletionsLocked()` and `refresh()` inside `#run()` (`AM12`) |
| `src/client/components/library/SongList.vue` | Edit | Cancel search debounce on route leave/update and flush pending `search.value` inside `update()` so filter/sort changes never drop typed search text |
| `src/client/pwa/apply-update.ts` | Edit | Increase `DEFAULT_CONTROLLER_TIMEOUT_MS` (`2_000` → `5_000`) for slow CI worker activation |
| `src/client/views/PerformanceView.vue` | Edit | Fix WCAG 2.2 AA `scrollable-region-focusable` on `perf-scroll-area` (`role="region"`, `:aria-label`, `tabindex="0"`, focus ring) uncovered by MD-3 |
| `tests/e2e/support/access-proxy.ts` | Edit | Add `at: number` timestamp to `ProxyEntry` for deterministic MD-2 `Retry-After` gap verification |
| `tests/e2e/layout-a11y.spec.ts` | Edit | Await `/api/me` `requestfinished` on warmup + every loop `page.goto` (`AM11`) |
| `tests/e2e/setlists-performance.spec.ts` | Edit | Assert `alabaster-performing` Web Lock held before 1st Refresh & released before 2nd Refresh (`AM11`); tidy `'v0.1.0'` test title |
| `tests/unit/sync/sync.test.ts` | Edit | Replace brittle `setTimeout(40)` with `vi.waitFor` in AM15a test (`AM12`) |
| `tests/e2e/backup-restore.spec.ts` | Edit | Read version dynamically from `package.json` |
| `tests/e2e/sync.spec.ts` | Edit | Read version dynamically from `package.json` |
| `tests/unit/backup/backup.test.ts` | Edit | Tighten zip-slip assertion (`../evil.txt`) to `code: 'unsafePath'` (`AM13`) |
| `tests/unit/bootstrap/runner.test.ts` | Edit | Deterministic regression test proving an aborted `#run()` never drains or calls `refresh()` (`AM12`) |
| `tests/unit/import/import.test.ts` | Edit | Exhaustive OnSong `Key: [X]` positive, negative, unicode & `.txt` side-effect tests (`AM2`) |
| `tests/fixtures/chordpro/public-domain/*` | Add (12 charts + `SOURCES.md`) | Verified pre-1929 public-domain English & Spanish corpus + provenance ledger with source editions (`AM3`) |
| `tests/unit/music/corpus-regression.test.ts` | Add | Full-pipeline corpus regression (`project()`/`blocksText()`) + 1:1 `SOURCES.md` check (`AM3`) |
| `tests/unit/build/mvp-boundaries.test.ts` | Add | Automated `PRD §10 #20` boundary checks reusing `checkDeployConfig` (`AM9`) |
| `tests/unit/build/test-pack.test.ts` | Add | Validates all 3 generated packs via `readFiles`, `parseBackupBytes` → `buildBackupRestorePlan` → `restoreBackup` (`AM7`, `AM14`) |
| `tests/component/library-benchmark.test.ts` | Edit | Realistic ~3 KB corpus charts + median-of-5 index query (`< 300 ms`) & `ChartView` render (`< 250 ms`) (`AM8`) |
| `tests/component/library-ui.test.ts` | Edit | Regression tests pinning `SongList.vue` search-debounce cancellation on route leave/reset and search-flush on rapid filter/sort changes |
| `tests/e2e/milestone-d.spec.ts` | Add | Isolated-Wrangler MD-1 (fresh install, merge union, bad ZIPs), MD-2 (`429`/`503` + stale deletion), MD-3 (3-viewport responsive/44px/a11y/CSP/headerless/untrusted sweep) |
| `tests/e2e/milestone-d-webkit.spec.ts` | Add | Standalone `@webkit` offline Setlist/Performance/Backup smoke (`AM6`) |
| `.github/workflows/ci.yml` | Edit | Add `tests/e2e/milestone-d-webkit.spec.ts` to WebKit CI command (`AM6`) and set `NODE_OPTIONS: --max-old-space-size=4096` on the `pnpm lint` step |
| `eslint.config.ts` | Edit | Ignore `.test-packs/**` in `globalIgnores` |
| `scripts/generate-test-pack.ts` | Add | NodeNext-clean CLI (`{ createFolders: false }`) & pure builders for `.test-packs/` (`AM7`, `AM14`) |
| `docs/device-verification.md` | Edit | Retitle & add Section I — Milestone D Physical MVP Release Gate (`AM10`, `AM16`) |
| `README.md` | Edit | Gemini 4 Neon update for `v0.3.1`–`v0.5.1`, `pnpm test-packs`, WebKit Playwright & docs index (`AM10`, `AM16`) |

---

## 3. Verification & Delivery Gates

1. Local verification on exact final commit:
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm format:check`
   - `pnpm test`
   - `pnpm build`
   - `pnpm check:deploy-config`
   - `pnpm check:migrations`
   - `pnpm test:e2e`
   - Stability loops:
     - `pnpm exec playwright test tests/e2e/layout-a11y.spec.ts tests/e2e/setlists-performance.spec.ts --repeat-each=20`
     - 20 consecutive Vitest runs of `tests/component/runtime.test.ts` and `tests/unit/sync/sync.test.ts`
   - `pnpm test-packs` (verify `.test-packs/` generates cleanly for owner preview testing)
2. PR Council review (non-Sol/non-Astra panel per owner direction: `claude-opus-5-5`, `gemini-4-neon`, `grok-4.7` at `xhigh`) passing (`>= 9/10`, zero blocking findings) on the exact final SHA.
3. Push `feat/milestone-d-stabilization`, open PR with populated §4 evidence matrix and Pending `[Human Gate]` checklist, wait for GitHub Actions CI green (confirming Chromium E2E and WebKit E2E both run and pass).
4. Deploy **preview** (`unset CLOUDFLARE_ENV && DEPLOY_CHANNEL=preview pnpm build && pnpm check:deploy-config && pnpm exec wrangler deploy -c wrangler.json --env=preview`), run unauthenticated `curl -i` checks confirming Cloudflare Access redirects/blocks on all preview routes (`docs/device-verification.md` A.3), and hand off all `[Human Gate]` checks as **Pending** (no merge to `main`, no production deployment).

---

## 4. P0 Requirement & `PRD §10` Evidence Matrix

### 4.1 `PRD §10` MVP Release Acceptance Checklist (23 Items)

| # | `PRD §10` Criterion | Verification Source | Status |
| --- | --- | --- | --- |
| 1 | Local mock auth gated by `ENVIRONMENT=local` + `ALLOW_MOCK_AUTH=true`; prod/preview reject mock headers, missing/invalid JWTs, cross-library access | `tests/worker/local-mock.test.ts`, `tests/worker/api.test.ts`, `tests/unit/server/access-jwt.test.ts`, `tests/unit/server/deploy-config.test.ts`, `scripts/check-deploy-config.ts` | Automated |
| 2 | CI frozen-lockfile installs, committed Drizzle/D1 migrations, shared Zod contracts, HTTP error mapping, bounded retries, per-op receipts, outbox retention | `.github/workflows/ci.yml`, `pnpm check:migrations`, `tests/worker/migrations.test.ts`, `tests/worker/upgrade.test.ts`, `tests/unit/shared/schemas.test.ts`, `tests/unit/api/http.test.ts`, `tests/worker/sync.test.ts`, `tests/unit/sync/sync.test.ts` | Automated |
| 3 | Live Cloudflare Access dashboard, IdPs, exact-email allowlist, protected routes, free-tier settings | `docs/cloudflare-access-setup.md` (`[Human Gate] A2`), `docs/device-verification.md` §I | **Pending `[Human Gate]`** |
| 4 | Unauthorized email (incl. another Gmail) blocked from assets & API; no unprotected preview URL bypass | `docs/cloudflare-access-setup.md`, `docs/device-verification.md` §I (automated unauth `curl -i` check verifies redirects only) | **Pending `[Human Gate]`** |
| 5 | Approved Gmail (Google/Passkey/OTP) & non-Google (OTP/Passkey) resolve to same library without duplication | `docs/device-verification.md` §B.7 & §I (automated identity mapping in `tests/worker/a3-api.test.ts`) | **Pending `[Human Gate]`** |
| 6 | Passkey sign-in & recovery on installed iPhone/iPad/Mac web apps; session revocation & user removal | `docs/device-verification.md` §B.6–B.7, §C & §I | **Pending `[Human Gate]`** |
| 7 | Switching accounts cannot reveal or sync another user's local library or pending edits | `tests/e2e/enrollment.spec.ts` (E7–E10), `tests/e2e/library.spec.ts` (B2-5), `tests/unit/bootstrap/account.test.ts`, `tests/unit/db/live-reads.test.ts` | Automated |
| 8 | Approved user installs, enrolls, and synchronizes on physical iPhone, iPad, and Mac | `docs/device-verification.md` §B, §C, §H & §I | **Pending `[Human Gate]`** |
| 9 | Enrolled physical devices cold-launch after app closure in airplane mode with no valid online session | `docs/device-verification.md` §B.5–B.6, §C & §I (automated browser smoke in `tests/e2e/offline.spec.ts`, `tests/e2e/enrollment.spec.ts`) | **Pending `[Human Gate]`** |
| 10 | All downloaded charts searchable & renderable offline, including never-previously-opened charts | `tests/e2e/library.spec.ts` (B2-1, B2-3), `tests/e2e/enrollment.spec.ts`, `tests/component/library-benchmark.test.ts` | Automated |
| 11 | Compose, edit, import text, transpose, change capo, create setlists, export backups offline | `tests/e2e/library.spec.ts`, `tests/e2e/editor.spec.ts`, `tests/e2e/setlists-performance.spec.ts`, `tests/e2e/backup-restore.spec.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-1) | Automated |
| 12 | Visual/Source/Preview round-trips supported ChordPro without losing chords, lyrics, section order, or metadata | `tests/unit/editor/visual-editor.test.ts`, `tests/unit/editor/visual-property.test.ts`, `tests/unit/editor/project.test.ts`, `tests/e2e/editor.spec.ts`, **new** `tests/unit/music/corpus-regression.test.ts` | Automated |
| 13 | Music tests validate all 12 transpositions, slash bass, capo mapping, representative guitar/piano chord tones | `tests/unit/music/transpose.test.ts`, `tests/unit/music/transpose-source.test.ts`, `tests/unit/music/guitar.test.ts`, `tests/unit/music/piano.test.ts`, `tests/unit/music/layout.test.ts`, **new** `tests/unit/music/corpus-regression.test.ts` | Automated |
| 14 | Setlist key and capo overrides do not modify source arrangement | `tests/unit/setlists/setlists.test.ts`, `tests/e2e/setlists-performance.spec.ts` (#1, #2) | Automated |
| 15 | Foreground reconnect sync propagates offline changes between devices without duplication | `tests/e2e/sync.spec.ts`, `tests/unit/sync/sync.test.ts`, `tests/worker/sync.test.ts` | Automated |
| 16 | Concurrent edits preserve both versions; deletions do not silently resurrect from stale devices | `tests/e2e/sync.spec.ts`, `tests/worker/sync.test.ts`, `tests/unit/sync/sync.test.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-2) | Automated |
| 17 | Failed login, offline network, quota exhaustion, or service outage never block local performance or erase pending edits | `tests/e2e/sync.spec.ts` (401 + perf), `tests/e2e/setlists-performance.spec.ts`, `tests/unit/server/d1-outage.test.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-2 `429`/`503`) | Automated |
| 18 | Updates never force reload during performance; data survives successful upgrade | `tests/e2e/updates.spec.ts`, `tests/e2e/setlists-performance.spec.ts` (#3, stabilized via `AM11`) | Automated |
| 19 | Full backup restores into fresh local database; malformed or oversized imports fail safely | `tests/unit/backup/backup.test.ts` (`AM13`), `tests/e2e/backup-restore.spec.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-1), **new** `tests/unit/build/test-pack.test.ts` | Automated |
| 20 | No permanent scan storage, required paid API, object storage, or Bluetooth pedal dependency in MVP | `scripts/verify-build.ts`, `scripts/check-deploy-config.ts`, **new** `tests/unit/build/mvp-boundaries.test.ts` | Automated |
| 21 | Automated accessibility, responsive layout, and representative-library performance tests pass | `tests/e2e/layout-a11y.spec.ts` (`AM11`), `tests/e2e/mr-a11y.spec.ts`, `tests/e2e/editor.spec.ts` (`@webkit`), **new** `tests/e2e/milestone-d.spec.ts` (MD-3), **new** `tests/e2e/milestone-d-webkit.spec.ts` (MD-4 `@webkit`), **updated** `tests/component/library-benchmark.test.ts` | Automated |
| 22 | Owner reviews physical-device usability, accessibility, wake-lock/auto-scroll, measured cold launch, and deployed free-tier consumption with representative library | `docs/device-verification.md` §E–§I + `.test-packs/representative-5000-backup.zip` (`pnpm test-packs`) | **Pending `[Human Gate]`** |
| 23 | Owner confirms all release-blocking human checks and approves private MVP release | `docs/device-verification.md` §I sign-off table | **Pending `[Human Gate]`** |

### 4.2 Functional P0 Requirement Traceability (`PRD §4`)

| Area | P0 IDs | Primary Automated Evidence | Human Gate Companion |
| --- | --- | --- | --- |
| Access & Enrollment | `AUTH-01`–`06`, `AUTH-08`–`11` | `tests/worker/{api,a3-api,local-mock,bootstrap}.test.ts`, `tests/unit/server/{access-jwt,jwks,config,deploy-config,same-origin}.test.ts`, `tests/unit/bootstrap/{account,remove-local,runner}.test.ts`, `tests/e2e/{api-local,enrollment,backup-restore}.spec.ts` | `docs/cloudflare-access-setup.md`, `docs/device-verification.md` §A–§D, §G, §I |
| Song Library | `LIB-01`–`06` | `tests/unit/db/{library-writes,live-reads,data-rules}.test.ts`, `tests/unit/library/{search,song-form}.test.ts`, `tests/component/{library-ui,songs-now,library-benchmark}.test.ts`, `tests/e2e/{library,mr-a11y}.spec.ts` | `docs/device-verification.md` §I (B2 gate passed Dec 5, 2026) |
| Import | `IMP-01`–`04` | `tests/unit/import/import.test.ts`, `tests/component/{import-hardening,mr-fixes,library-ui}.test.ts`, `tests/e2e/library.spec.ts`, **new** `tests/unit/music/corpus-regression.test.ts`, **new** `tests/unit/build/test-pack.test.ts` | `docs/device-verification.md` §I (`.test-packs/public-domain-*.zip`) |
| Songwriting Editor | `EDT-01`–`09` | `tests/unit/editor/{autosave,chords,history,project,sections,source-editor,unsaved,visual-editor,visual-property}.test.ts`, `tests/component/editor-ui.test.ts`, `tests/e2e/editor.spec.ts` (Chromium + WebKit) | `docs/device-verification.md` §E, §I |
| Music Engine | `MUS-01`–`07` | `tests/unit/music/{parse,parse-oracle,chord-symbol,transpose,transpose-source,layout,guitar,piano,suggestions,light,lines,tag,differences}.test.ts`, `tests/component/music/{chart-view,diagrams}.test.ts`, **new** `tests/unit/music/corpus-regression.test.ts` | `docs/device-verification.md` §E, §F, §I |
| Setlists | `SET-01`–`05` | `tests/unit/setlists/setlists.test.ts`, `tests/component/setlists-performance-ui.test.ts`, `tests/e2e/setlists-performance.spec.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-1, MD-3) | `docs/device-verification.md` §F, §I |
| Performance Mode | `PERF-01`–`08` | `tests/unit/performance/controllers.test.ts`, `tests/component/setlists-performance-ui.test.ts`, `tests/e2e/setlists-performance.spec.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-2, MD-3), **new** `tests/e2e/milestone-d-webkit.spec.ts` | `docs/device-verification.md` §F, §I |
| Offline & Sync | `OFF-01`–`05`, `SYN-01`–`07` | `tests/unit/sw/{install,routing,guard}.test.ts`, `tests/unit/readiness/*.test.ts`, `tests/unit/sync/sync.test.ts` (`AM12`), `tests/worker/sync.test.ts`, `tests/component/{readiness-ui,sync-ui,runtime,page-lifecycle}.test.ts` (`AM12`), `tests/e2e/{offline,eviction,updates,sync}.spec.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-2) | `docs/device-verification.md` §B–§D, §H, §I |
| Backup & Export | `BAK-01`–`05` | `tests/unit/export/export.test.ts`, `tests/unit/backup/backup.test.ts`, `tests/component/backup-auth-ui.test.ts`, `tests/e2e/backup-restore.spec.ts`, **new** `tests/e2e/milestone-d.spec.ts` (MD-1), **new** `tests/unit/build/test-pack.test.ts` | `docs/device-verification.md` §G, §I |
