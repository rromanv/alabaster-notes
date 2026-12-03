# PLAN.md — Slice A1: PWA shell + local schema

| Field | Value |
| --- | --- |
| Slice | A1 — PWA shell + local schema (Milestone A, P0). One slice, one Draft PR. |
| Branch | `feat/a1-pwa-foundation`, from `main` |
| Authority | `PRD.md` v1.2, `AGENTS.md`, `COPY.md`, Council skill. This plan edits none of them. |
| Revision | 4. The owner approved a scope trim and a fourth plan round on 2026-12-02. Earlier rounds reviewed rev 1 `1098b5ea…`, rev 2 `dfcd211e…` and rev 3 `d5cb156b…`. Dispositions are in §14. |
| Human Gate | **Not required for A1.** A1 adds no deployment configuration. Physical iOS/iPadOS and live Access checks remain A2/A3 gates. |

## 1. Requirements covered

A1 is foundation work. "Partial" means A1 builds the part listed here, and the named slice finishes it.

| ID | A1 delivers | Finished by |
| --- | --- | --- |
| OFF-01 | Manifest, icons, a service worker that precaches every emitted runtime file into a per-build cache, each file bound to its build bytes by an integrity hash; no CDN or third-party runtime origin | Full for current bundles; later bundles covered by the build check (§7.2) |
| OFF-02 | Dexie v1 schemas (device registry; per-library songs, arrangements, setlists, entries, tags, song–tag links, preferences, outbox, conflicts, meta), forward-only migrations | A3 (bootstrap, library creation), B2/C1 (writes) |
| OFF-03 | Offline cold launch and deep-link navigation of the app shell | B2–C2 (data operations) |
| OFF-04 | `navigator.storage.persist()` request; storage-open errors reported with non-destructive recovery | C2 (backup guidance) |
| OFF-05 | Readiness states with explicit reasons, plus separate songbook and app lines: checking, setup incomplete, ready offline (unreachable in A1), storage errors | A3 (initial download, auth required), C3 (sync states) |
| SYN-01, SYN-06 | Entities and outbox share one database (atomic transaction proven by test); `deletedAt` tombstones; `libraryId` on every record | B2, C3 |
| PERF-08 (partial) | A1 never reloads a page and never activates a new worker while an app window is open (browser-default activation) | C1 (update prompt) |
| PRD §5.2, §6.5, §6.6, §7 | Responsive navigation, safe areas, 44×44 targets, SW cache policy, baseline CSP, accessibility smoke tests | A2 (headers), A3, C1, D |

PRD A1 exit criteria map to §12:

| Exit criterion | Covered by |
| --- | --- |
| Build, typecheck, lint | CI |
| Local migration tests | Factory, open-protocol, schema and migration suites |
| Cache and navigation tests | Service-worker suite and E2E 1, 2, 4–8 |
| Browser offline launch smoke test | E2E 1 |

## 2. Scope boundaries

**Moved out of A1 by the owner's trim (2026-12-02), as PRD §9 assigns them:**

| Moved to | What moves | Why |
| --- | --- | --- |
| C1 ("non-disruptive updates") | In-app update prompt: COPY.md "Update Ready", Refresh, `skipWaiting`, multi-window activation rules, previous-build retention, reload arming, update-check scheduling, `performanceActive` gating | PRD §9 lists non-disruptive updates under C1 |
| A3 ("identity mapping … account-switch isolation") | `createLibraryDb` and runtime opening of library databases; the ownership record and write guard; writing and reading the bootstrap marker; `profiles` writes | A1 has no signed-in identity to enforce |

**Handoff rules recorded for C1:**
- Any `skipWaiting()` path must either keep the previous build's files for windows still running it, or activate only when one window is open.
- Reload arming must be bound to the exact waiting worker and must expire.
- The prompt is shown outside performance mode only.

**Handoff rules recorded for A3:**
- Create-mode database handles are single-use: open, confirm `populate` ran, then close. Every query uses an open-existing handle, which can never create (§5.3).
- The owner record is written only in `populate`.
- The write guard covers every DBCore mutation type and calls `req.trans.abort()` on any violation.
- A bootstrap marker counts only when it is bound to the owner and to the active profile.

**Not in A1:** sign-in, enrollment and device registration (A3); ChordPro/Tonal (B1); song CRUD, search and import/export (B2); editors (B3); setlists and performance mode (C1); backup (C2); sync (C3); nothing from P1 or P2.

**No deployment configuration.** A1 adds no `@cloudflare/vite-plugin`, no `wrangler.jsonc`, and no Hono, D1, Drizzle or `src/server/`; those come in A2. On 2026-12-02 the owner confirmed that no Cloudflare project connected to this repo auto-builds or deploys pushed branches, so this PR cannot produce an unprotected URL (AUTH-01).

**A2 handoff notes:**
- The Worker handles `/api/*` and `/cdn-cgi/*` before static assets (`run_worker_first`).
- HTML and JS byte rewriting stays off, because integrity hashes depend on exact bytes.
- The CSP moves to response headers and gains `frame-ancestors 'none'`.

**Other boundaries:**
- `src/shared/` is not created; A2 introduces it.
- Empty-state actions (`New Song`, `Import Charts`, `Create Setlist`, `Start a Draft`) are not rendered until the slice that implements them.

## 3. Tooling — one pnpm-managed package

### Package configuration

- **`package.json`:**
  - `"packageManager": "pnpm@12.16.1"` (the locally installed version);
  - `"type": "module"`;
  - `engines.node: ">=26"`, with `.node-version` = `26`;
  - exact versions only, with `pnpm-lock.yaml` committed.
- **`pnpm-workspace.yaml` holds settings only, with no `packages:` globs.** pnpm 12 reads project settings only from this file, so the repo remains a single package. It contains:
  - an explicit `allowBuilds` list, so no unreviewed build scripts run;
  - pnpm's default `minimumReleaseAge` of 1440 minutes;
  - no `minimumReleaseAgeExclude` entry unless a written reason sits next to it.
- **Pin rule:** each dependency is pinned to the newest version published at least 24 hours before install. The PR lists the final resolved set.

### Versions (resolved under the pin rule on 2026-12-02)

| Group | Packages |
| --- | --- |
| Runtime: framework | vue 3.5.46, vue-router 5.6.0, pinia 4.1.0, @vue/devtools-api 8.2.1 (a required pinia peer) |
| Runtime: data | dexie 4.4.7, zod 4.6.7 |
| Runtime: bundled into the worker | workbox-core, workbox-precaching and workbox-routing 7.4.1 |
| Runtime: UI | reka-ui 2.12.0, class-variance-authority 0.7.1, clsx 2.1.1, tailwind-merge 3.7.3, @lucide/vue 1.85.0, plus @vueuse/core 15.1.0 only if the generated components need it |
| Dev: TypeScript | typescript 6.0.3, vue-tsc 3.3.14, @vue/tsconfig 0.9.1, @types/node 26.6.11 |
| Dev: build | vite 8.4.0, @vitejs/plugin-vue 6.1.0, vite-plugin-pwa 2.0.0, workbox-build 7.4.1, workbox-window 7.4.1 |
| Dev: styling | tailwindcss and @tailwindcss/vite 4.3.5, tw-animate-css 1.4.0 |
| Dev: lint and format | eslint 10.16.0, @eslint/js 10.0.1, typescript-eslint 8.74.0, eslint-plugin-vue 10.13.0, vue-eslint-parser 10.5.1, @vue/eslint-config-typescript 14.9.0, @vue/eslint-config-prettier 10.2.0, prettier 3.10.1, plus jiti 2.7.0 only if the ESLint TypeScript config needs it |
| Dev: tests | vitest 5.1.2, jsdom 31.0.1, @vue/test-utils 2.6.0, fake-indexeddb 6.2.8, @playwright/test 1.65.2, @axe-core/playwright 4.14.1 |

- workbox-build and workbox-window are peers of vite-plugin-pwa. The client does not import workbox-window; it uses the native Service Worker API (§8).
- One-off CLIs run through `pnpm dlx` at exact versions and are not dependencies: shadcn-vue 2.9.0 and @vite-pwa/assets-generator 2.0.0.
- **TypeScript 6.0.3, not 7.0.2.** TypeScript 7 is the native compiler and ships without the JS API that vue-tsc needs. typescript-eslint 8.74.0 also requires `typescript <6.1.0`.

### Scripts

- `dev`, `preview`.
- `build`: `vite build && node scripts/verify-build.ts dist`.
- `typecheck`: `vue-tsc --build`.
- `lint`: `eslint . --max-warnings=0`.
- `format:check`.
- `test`: `vitest run`.
- `test:e2e`: `node scripts/build-e2e.ts && playwright test`.
- `verify`: all of the above, in AGENTS.md order.

Node 26 runs these erasable-syntax TypeScript scripts natively.

### TypeScript

- Project references: `app` (client, DOM), `sw` (WebWorker lib), `node` (configs and scripts), `test`.
- `src/client/pwa/protocol.ts` uses no DOM-only or worker-only types, so both `app` and `sw` compile it.
- Options: `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `verbatimModuleSyntax`.

### ESLint

- Vue and typescript-eslint type-checked presets.
- `@typescript-eslint/no-explicit-any` is an error. `@ts-ignore` is banned, and `@ts-expect-error` needs a description.
- `vue/no-v-html` and `vue/no-bare-strings-in-template`.
- `no-console`, so no user content is logged.
- `no-restricted-imports` stops `src/client/**` importing `drizzle-orm`, `drizzle-kit`, `hono`, `wrangler`, `cloudflare:*` or `src/server/**`.
- Restricted calls:
  - `Dexie.delete`, `indexedDB.deleteDatabase`, and `new Dexie(` anywhere outside `db/factory.ts`;
  - `navigator.serviceWorker.register` outside `pwa/register.ts`;
  - `location.reload` outside `lib/reload.ts`;
  - `skipWaiting` anywhere in `src/` (C1 lifts this).
- Prettier handles formatting.

### CI

`.github/workflows/ci.yml` runs on pull requests and on pushes to `main`, with `permissions: contents: read` and actions pinned to commit SHAs. The steps:

1. pnpm/action-setup, which reads `packageManager`;
2. setup-node, using `.node-version` and the pnpm cache;
3. `pnpm install --frozen-lockfile`;
4. typecheck;
5. lint;
6. format:check;
7. test;
8. build;
9. `playwright install --with-deps chromium`;
10. test:e2e;
11. upload the Playwright report on failure.

## 4. Files

```
src/client/
  main.ts, App.vue, env.d.ts, styles/main.css  Tailwind v4 + shadcn-vue `stone` tokens (light/dark), system fonts only
  copy/en.ts             typed catalog: `approved` + `proposed` groups, `CopyKey`, `t(key)` (§11)
  router/index.ts        history mode; / → /library; /library /drafts /setlists /settings; catch-all not-found; lazy chunks; titles; focus (§10)
  layouts/AppShell.vue   skip link, landmarks, sidebar / bottom tab bar from nav/items.ts (§10)
  components/            LibraryGate, ReadinessNotice, StorageErrorNotice, RecoveryNotice, ui/button (shadcn-vue)
  views/                 Library, Drafts, Setlists, Settings (readiness lines + actions; version + build id), NotFound
  stores/                Pinia, transient only: readiness.ts
  readiness/             derive.ts (pure), copy-map.ts (§6.3), shell.ts (registration tracking), storage.ts (persist/estimate)
  db/                    factory.ts (guarded IDBFactory, permits, the only `new Dexie`), probe.ts, open.ts (protocol), device-db.ts,
                         schema/ (device + library versions), library-schema.ts (declaration + open-existing, used by tests and A3), records.ts, names.ts
  pwa/                   register.ts (native Service Worker API), protocol.ts (typed messages)
  lib/                   reload.ts (the only reload call site, explicit user actions only)
  sw/                    sw.ts, manifest-check.ts, install.ts (per-build cache install), precache-guard.ts, navigation.ts, reserved.ts, messages.ts
scripts/                 verify-build.ts, build-e2e.ts
public/                  icon.svg (text converted to paths) + committed generated icons; robots.txt `Disallow: /`
tests/                   unit/, component/, e2e/ (+ support/static-server.ts), fixtures/db/*.stores.json
.gitignore               node_modules, dist, .e2e, playwright-report, test-results, coverage, .env*, .dev.vars
```

## 5. Local data (Dexie)

### 5.1 Databases and stores

In Dexie's schema syntax, the first entry is the primary key and `&` marks a unique secondary index.

**Device registry `alabaster-device` (v1).** This is opened at runtime in A1, in create-or-open mode.
- `profiles: 'userId, &libraryId, lastActiveAt'` — the local enrollment record. The unique `libraryId` means one owner per library on this device. A3 writes it.
- `deviceState: 'key'` — for example `{ key: 'activeUserId', userId: string | null }`. A3 writes it.
- No tokens, cookies or credentials are stored anywhere.

**One database per library, `alabaster-library-<libraryId>` (v1).** This is declared and migration-tested in A1. Runtime opening and creation belong to A3. `libraryId` must match `^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$` before it becomes part of a name.

```
songs:          'id, updatedAt, titleSort, isFavorite, isDraft, isArchived, language'
arrangements:   'id, songId, updatedAt'
setlists:       'id, updatedAt'
setlistEntries: 'id, setlistId, [setlistId+position], arrangementId'
tags:           'id, normalizedLabel'
songTags:       'id, [songId+tagId], tagId'
preferences:    'key'
outbox:         '++seq, &opId, [entityType+entityId], status'
conflicts:      'id, [entityType+entityId], status'
meta:           'key'
```

Record rules:
- **IDs.** Every synced entity, including `songTags`, has its own stable `id` (a UUID). Dexie can't change a primary key after release, so this is decided now. An outbox `entityId` is always that `id`.
- **Sync fields.** Synced records carry `revision: number | null` (null means never synced), `updatedAt`, and `deletedAt: number | null` (a tombstone).
- **Flags.** Indexed flags are `0 | 1`, because IndexedDB can't index booleans.
- **Uniqueness.** IDs are the only unique keys, so offline edits on two devices can't collide on a label or on a song–tag pair.
- **`libraryId` everywhere.** Every record in a library database carries `libraryId`.
- **Outbox entries** hold:
  - `opId` (a UUID), `userId`, `libraryId`, `entityType`, `entityId`, `baseRevision`, `mutation`, `status`, `attempts` and `createdAt`;
  - optional non-indexed retry fields for C3: `lastAttemptAt`, `nextAttemptAt` and `lastErrorCode`.
  - `++seq` keeps FIFO order.
- **Conflicts** keep both versions and the base revision.
- **Where the types live.** A1 record types sit in `src/client/db/records.ts`, because they include local-only sync metadata. A2 introduces shared domain and transport schemas in `src/shared/`, and these local records will then derive from them.

### 5.2 Migrations: forward-only and strictly additive

- **Declarations.** Each database declares an ordered list of `{ version, stores, upgrade? }`, where `stores` is that version's complete store map.
- **Frozen fixtures.** Each version's map is frozen in `tests/fixtures/db/<db>-v<N>.stores.json`. A test fails if:
  - a declaration differs from its fixture;
  - a fixture has no declaration, meaning a past version was removed;
  - a version number is skipped;
  - a store is set to `null`.
- **Retirements are prohibited.** Every version keeps every table, primary key and index of the version before it, and there is no retirement mechanism. Older code therefore always declares a subset of any newer installed schema.
- **Data transforms** go in `upgrade()`. A failing upgrade aborts the version-change transaction, and the database stays at its previous version with its data intact.

### 5.3 Opening protocol: never deletes, never patches a newer database, never reopens on its own

Round 2 and 3 reviewers confirmed several Dexie 4.4.7 behaviors:
- It retries a `VersionError` with an unversioned open.
- It can patch an installed schema with a `+1` upgrade.
- It reopens implicitly: when `autoOpen` is on, after an abnormal close, and around bfcache `pagehide`/`pageshow`.
- Its `InvalidStateError` retry (`tempTransaction`, `enterTransactionScope`) calls `open()` directly, whatever `autoOpen` is set to.
- `on('close')` fires on every close.

The protocol is built around those behaviors:

1. **Guarded factory with one-time permits (`db/factory.ts`).** This is the only place a Dexie instance is created. Each instance gets `{ indexedDB: guarded, IDBKeyRange, autoOpen: false }`, where `guarded` wraps the real `IDBFactory`. Its `open(name, version)`:
   - throws `UnpermittedOpen` unless the protocol has granted a permit, and consumes the permit on success;
   - throws `StaleOpenRejected` unless `version === latest × 10`, the single expected native version.

   As a result, Dexie's unversioned retry, its schema-patch `+1` open and its `InvalidStateError` retry all reject synchronously without touching storage. Native opens happen only through this protocol. The guarded factory's `deleteDatabase` always throws `DeletionForbidden`, while `databases` and `cmp` pass through.
2. **Open modes.**
   - `create-or-open` is used only for the device registry, which may be created on first launch.
   - `open-existing` is used for library databases in tests and later by A3. It registers a `populate` handler that throws. Any creation is therefore aborted inside the native version-change transaction, so neither an explicit open nor a retry can recreate a deleted library; `databases()` stays unchanged.
   - A3's future create-only handles are single-use (§2).
3. **Probe (`db/probe.ts`).** `indexedDB.databases()` is the only probe. If it is missing, the state is `unavailable`; every target browser ships it.
   - If the installed version is above `latest × 10`, the result is `newer-version` (Reload), and the database is never opened.
   - If the database is missing in `open-existing` mode, the result is `absent`, and nothing is opened.
4. **Open.** Grant one permit, then call `db.open()` explicitly.
   - `blocked` → state `blocked`, which clears automatically when other connections close.
   - `StaleOpenRejected` → `newer-version`.
   - The `populate` abort in `open-existing` mode → `absent`.
   - An upgrade error or abort → `unavailable`.
   - `QuotaExceededError`, `OpenFailedError`, `UnknownError`, `InvalidStateError` and `MissingAPIError` → `unavailable`, with a Try again action.
   - A sticky `db.on('ready', fn, true)` handler re-checks that `backendDB().version === latest × 10` on every open, before any app query runs.
5. **`versionchange`.** The handler sets `closingByApp`, calls `close({ disableAutoOpen: true })`, and returns `false`, so Dexie's default handler never runs.
   - A `newVersion` above ours → `closed-by-newer-version`, with a Reload action.
   - A `newVersion` of `null` means the database is being deleted elsewhere, for example because site data was cleared. The protocol re-runs once: the device registry is recreated empty, and a library database reads `absent`.
6. **Closes, classified by cause** (`db.on('close')`):
   - **Started by the app** (`closingByApp`): ignored.
   - **After a `pagehide` with `persisted === true`** (Dexie's bfcache close): state `suspended`; the protocol re-runs on `pageshow`.
   - **Any other close** (Dexie's `InvalidStateError` close, or a browser forced close):
     - The state becomes `reconnecting`.
     - The query that triggered the close fails, because Dexie's retry has no permit.
     - The protocol re-runs automatically, at most once every 10 seconds and at most 3 times. It then ends `open`, or a classified state. After 3 failures the state is `unavailable`, with Try again.
   - Reopening therefore only ever happens through this protocol: Try again, Reload, relaunch, `pageshow`, or the bounded automatic re-run.
7. **No deletes.** No code calls `Dexie.delete`, `db.delete()` or `indexedDB.deleteDatabase`. Lint and the guarded factory enforce this, and a test spy confirms it.

Stored state that is read back (`deviceState`) is validated with Zod. Anything invalid is treated as absent and is never rewritten automatically.

## 6. Readiness

### 6.1 Signals

**`shell`** is derived in `readiness/shell.ts` from the registration. It is one of: `checking`, `unsupported`, `installing`, `verified`, `incomplete`, `outdated`, `error`.

- No Service Worker API, or a dev build → `unsupported`.
- `navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })` rejects → `error`.
- The registration resolves with no `installing`, `waiting` or `active` worker (an install that failed before listeners attached) → `error`.
- The check target is `navigator.serviceWorker.controller ?? registration.active`. With a target, `CHECK_PRECACHE` runs over a `MessageChannel` with a nonce and a 5-second timeout:
  - The reply's `buildId` differs from the page's `BUILD_ID` → `outdated`. The page is running a different build from the worker that holds the cache, so its own files are not known to be stored.
  - `total > 0` and `missing = 0` → `verified`.
  - `missing > 0` → `incomplete`.
  - No reply, or a malformed reply → `error`.
- With no target but an `installing` or `waiting` worker → `installing`. `statechange` is tracked:
  - `activated` re-runs the check.
  - `redundant` while `registration.active` is null → `error`.
- **Try again** (shown with `error`) calls `register()` again and resets tracking.
- The check re-runs at every launch and on `controllerchange`. Replies tied to an older target or nonce are discarded.

**`database`** is the device registry's state, one of: `opening`, `open`, `reconnecting`, `suspended`, `blocked`, `newer-version`, `closed-by-newer-version`, `unavailable`. A3 extends this to "the worse of the device and active-library databases".

**`library`** is `absent` when `deviceState.activeUserId` is null or missing, and `incomplete` otherwise. A1 cannot verify a library; A3 replaces this with the verified owner, profile and bootstrap read. `unknown` applies until the device registry is open.

**`online`** comes from `navigator.onLine` and the `online`/`offline` events. It is used only to choose wording.

**`storage`**: `navigator.storage.persist()` is requested once per launch until it is granted. The persisted flag and the estimate are informational, not a gate.

### 6.2 Derivation

`deriveReadiness(signals)` is pure. It returns a discriminated union:
- `{ state: 'checking' }`
- `{ state: 'ready-offline' }`
- `{ state: 'storage-error', reason }`
- `{ state: 'setup-incomplete', library: 'absent' | 'incomplete' | 'complete', shell: 'unsupported' | 'installing' | 'verified' | 'incomplete' | 'outdated' | 'error' }`

The two lines exist only on `setup-incomplete`, so no copy branch is unreachable. The first matching rule wins:

1. database `blocked` → `storage-error / blocked`
2. database `newer-version` or `closed-by-newer-version` → `storage-error / reload-required`
3. database `unavailable` → `storage-error / unavailable`
4. database `opening`, `reconnecting` or `suspended`, library `unknown`, or shell `checking` → `checking`
5. shell `verified` and library `complete` → `ready-offline`. This rule is the only path to ready-offline, and it implies database `open`. A1 can never reach it, because A1 never reports a library as `complete`.
6. otherwise → `setup-incomplete`

### 6.3 Copy maps

Every map is declared with `satisfies Record<…, { online: CopyKey; offline: CopyKey }>`, so a missing entry fails typecheck. COPY.md's **Incomplete Setup** text appears only when offline, and only where connecting is actually the next step.

| Overall state | Online | Offline |
| --- | --- | --- |
| checking | `readiness.checking` | same |
| ready-offline | `readiness.readyOffline` (COPY.md) | same |
| storage-error / blocked | `storage.blocked` | same |
| storage-error / reload-required | `storage.reloadRequired` + Reload | same |
| storage-error / unavailable | `storage.unavailable` + Try again | same |

| Songbook line | Online | Offline |
| --- | --- | --- |
| absent | `readiness.notOnDevice` | same |
| incomplete | `readiness.notOnDevice` | `readiness.incompleteSetup` (COPY.md) |
| complete | `readiness.songbookSaved` | same |

| App line | Online | Offline |
| --- | --- | --- |
| verified | `readiness.appSaved` | same |
| installing | `readiness.savingApp` | `readiness.incompleteSetup` |
| incomplete | `readiness.appIncomplete` | `readiness.incompleteSetup` |
| outdated | `readiness.appOutdated` + Reload | same |
| error | `readiness.appError` + Try again | `readiness.incompleteSetup` |
| unsupported | `readiness.offlineUnavailable` | same |

Where these appear:
- **Settings** shows the overall message for `checking`, `ready-offline` and storage errors. For `setup-incomplete`, it shows both lines: songbook first, then app.
- **LibraryGate** depends only on the database and library signals, never on the shell, so a slow worker never delays library content (PRD §7, cold launch). It shows:
  - the storage message for storage errors;
  - nothing while the database or library is still being checked;
  - its content (COPY.md empty states in A1) when the library is `complete`;
  - otherwise the songbook-line message.
- An A1 build always reports songbook `absent`. It never shows "Ready offline", and it never tells someone who is online to connect.
- vite-plugin-pwa's "offline ready" event is never shown to the user.
- The readiness region exposes `data-state`, `data-shell` and `data-library` for tests. These are not user-facing text.

## 7. Service worker

### 7.1 Build

- **vite-plugin-pwa 2.0.0 options:**
  - `strategies: 'injectManifest'`, `srcDir: 'src/client/sw'`, `filename: 'sw.ts'`;
  - `injectManifest.rollupFormat: 'iife'`, so the output is a classic worker;
  - `registerType: 'prompt'`, `injectRegister: false`, `devOptions.enabled: false`;
  - `useCredentials: true`, so the manifest link gets `crossorigin="use-credentials"` behind Access;
  - `includeManifestIcons: false`, and `integration.beforeBuildServiceWorker` clears `injectManifest.additionalManifestEntries`. vite-plugin-pwa would otherwise append the web manifest and the icons after custom transforms, with no integrity hash. With both set, the glob is the only source of entries, one per file.
- **What gets precached:**
  - `injectManifest.globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,woff2}']`.
  - An explicit `maximumFileSizeToCacheInBytes` of 5 MiB. The plugin fails the build on a size warning.
  - `build.assetsInlineLimit: 0` and `build.sourcemap: false`.
- **`injectManifest.manifestTransforms`:**
  1. Rewrite the `index.html` entry to `/`, because Cloudflare static assets' default `html_handling` answers `/index.html` with a 307 to `/`.
  2. Add `integrity: 'sha384-…'`, computed from each emitted file's bytes.
- **`NOT_PRECACHED = ['sw.js', 'robots.txt']`.** These are non-runtime files and the only allowed exceptions.

### 7.2 `verify-build.ts` (runs on every build, including the E2E builds)

The build fails unless all of the following hold.

- **Injected manifest.**
  - `dist/sw.js` contains exactly one JSON array that workbox-build injected with `fast-json-stable-stringify`. The script parses it.
  - Each `{ url, revision, integrity }` tuple matches an entry computed independently from the bytes in `dist/`.
  - No entry is missing, extra, duplicated or unsigned, and no integrity hash mismatches.
  - Every revision is the MD5 of the file's bytes. The only exception is `null` for content-hashed `/assets/*` URLs.
  - Every emitted file outside `NOT_PRECACHED` appears exactly once, with `index.html` appearing as `/`.
- **`dist/index.html`.**
  - The CSP `<meta>` is the first child of `<head>`.
  - `<meta charset>` sits within the first 1024 bytes.
  - It has `<html lang="en">`, a viewport with `viewport-fit=cover`, and a manifest link with `crossorigin="use-credentials"`.
  - It has no inline script, `<style>` element or `style` attribute, and no `src` or `href` points to another origin.
- **`dist/manifest.webmanifest`:** the required fields are present, every icon exists in `dist/`, and every URL is same-origin.
- **CSS:** no `url()` or `@import` points to another origin.

### 7.3 Runtime (`sw.ts`)

**Manifest self-check (`manifest-check.ts`).** This runs when the worker script is evaluated. If `self.__WB_MANIFEST` has an entry with no `sha384-` integrity, a duplicate URL, or conflicting revisions, the script throws. Installation then fails, and the previous worker and its cache stay in place.

**Per-build cache.**
- The cache name is `alabaster-shell-<BUILD_ID>`.
- `new PrecacheController({ cacheName, plugins: [precacheGuard] })` and `addToCacheList(manifest)` are used for bookkeeping only. `precache()`, `precacheAndRoute()`, `controller.install()`, `controller.activate()` and `cleanupOutdatedCaches()` are never called, so Workbox's default install and activate lifecycle never runs.
- **Install (`install.ts`).** One `event.waitUntil(installBuild())` runs the whole step:
  1. For each `[url, cacheKey]` in `controller.getURLsToCacheKeys()`, fetch `url` with `credentials: 'same-origin'`, the entry's integrity from `controller.getIntegrityForCacheKey(cacheKey)`, and `cache: 'reload'` for revisioned entries.
  2. Validate the response with the precache guard.
  3. `put` it under `cacheKey` in this build's cache.
  4. On any failure, delete this build's cache and then rethrow. A failed install leaves no new-build files anywhere, and every other build's cache is untouched.
- **Activate.**
  - Activation happens only by the browser's default rule: the new worker activates once no window is controlled by the old worker. A1 never calls `skipWaiting()`.
  - The activate handler, in one `event.waitUntil`, deletes every `alabaster-shell-*` cache other than this build's, then calls `self.clients.claim()`. Claiming lets the very first page be controlled without a reload.
  - Nothing is deleted while a controlled window is still running the old build, because activation can't happen until then. A window that loaded outside the worker (for example after a hard reload) reports `outdated` through the build-id check (§6.1).
  - The worker never touches IndexedDB.

**Precache guard (a `fetchDidSucceed` plugin, also called directly by the install).** A response is rejected unless:
- `status === 200`, `type === 'basic'` and `redirected === false`;
- the final URL is same-origin and has the requested pathname;
- the media type (parameters ignored) is allowed for the extension:

| Extension | Allowed media types |
| --- | --- |
| `/` and `.html` | `text/html` |
| `.js` | `text/javascript`, `application/javascript` |
| `.css` | `text/css` |
| `.svg` | `image/svg+xml` |
| `.png` | `image/png` |
| `.ico` | `image/x-icon`, `image/vnd.microsoft.icon` |
| `.webmanifest` | `application/manifest+json` |
| `.woff2` | `font/woff2` |

Unknown extensions are rejected. On top of the guard, integrity makes the browser reject any body that differs from the build.

**Routing.**
- A dedicated `new Router()` with `addFetchListener()` only. The global `registerRoute` is never used, so Workbox's `CACHE_URLS` message listener is never installed.
- The **navigation route is registered first**. It matches `request.mode === 'navigate' && !RESERVED.test(url.pathname)`, where `RESERVED = /^\/(?:api|cdn-cgi)(?:\/|$)/` is tested on the pathname only.
- `PrecacheRoute(controller)` is registered second. Its match is wrapped to exclude `navigate` requests, so `/` and every deep link share the navigation handler.
- There are no runtime caching routes, so API traffic stays network-only.

**Navigation handler (`navigation.ts`).** It tries each of these in order:
1. Serve the cached `/` from this build's cache.
2. On a miss, fetch `/` with the root entry's integrity and `cache: 'no-store'`. If the response passes both the browser's integrity check and the guard, store it under `controller.getCacheKeyForURL('/')` (repairing the cache) and serve it.
3. Otherwise, return `fetch(request)` unchanged. The browser follows an Access sign-in redirect, or loads a newer deployment's page. That response is never cached and never counted as the shell, and `CHECK_PRECACHE` keeps reporting the missing entry.

**Messages (`messages.ts`).**
- Accepted only from `WindowClient` sources whose `event.origin` matches the worker's origin.
- Parsed as a discriminated union. Unknown shapes are ignored.
- Asynchronous work runs inside `event.waitUntil()`, and replies go only to the supplied `MessagePort`.
- The only message is `CHECK_PRECACHE { nonce }`, which replies `{ nonce, buildId, total, missing }`. `missing` counts manifest entries absent from this build's cache or stored with a status other than 200.

## 8. Update behavior in A1 (browser default; the prompt is C1's)

- **Registration.** `pwa/register.ts` registers `/sw.js` through the native Service Worker API. It tracks `updatefound` and `statechange` only to feed the shell signal (§6.1).
- **Installing a new build.** It installs in the background into its own cache (§7.3) and waits. The browser activates it once no window is controlled by the old worker: after every Alabaster Notes window or tab is closed, or the installed app is fully closed. The next launch runs the new build.
- **What A1 never does.** No `skipWaiting()`, no update banner, no update-check scheduling, no messages that change the worker lifecycle. No update logic calls `location.reload()`. PERF-08's "no forced service-worker reloads" therefore holds trivially in A1.
- **Lazy-chunk failures.** A failed lazy-chunk load (for example, a window that loaded outside the worker while offline) shows `recovery.chunkFailed` with a Reload action. It never claims an update is available.

## 9. CSP, manifest, icons

**CSP**
- Injected in production builds with `transformIndexHtml` `injectTo: 'head-prepend'`, as the first child of `<head>`. §7.2 verifies this.
- Policy: `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'`.
- A2 moves it to response headers.
- Components avoid `style` attributes. Vue `:style` bindings go through the CSSOM, which CSP does not block.
- Any loosening needs a written reason and never touches `script-src`.

**Manifest**
- `name` "Alabaster Notes", `short_name` "Alabaster", `description` = the tagline.
- `id` and `scope` `/`, `start_url` `/library`, `display: standalone`, `lang: en`, `dir: ltr`.
- Warm-neutral theme and background colors.

**Icons**
- The text in `assets/icon.svg` is converted to paths, keeping the same look with no font dependency, and saved as `public/icon.svg`.
- PNGs are generated once with `pnpm dlx @vite-pwa/assets-generator@2.0.0 --preset minimal-2023 public/icon.svg` and committed: 64, 192, 512, maskable 512, apple-touch 180, and `favicon.ico`.
- The build never runs the generator. The icon is a placeholder identity (PRD §5.3).

## 10. Layout and accessibility (PRD §5.2, §7)

**`index.html`**
- `<html lang="en">`.
- `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">`, with no `maximum-scale` and no `user-scalable=no`.
- A light and a dark `theme-color`.
- `apple-mobile-web-app-title` "Alabaster" and an apple-touch-icon.
- `robots` `noindex, nofollow`.

**Layout**
- `min-h-dvh`, with `env(safe-area-inset-*)` padding on the tab bar and on the sidebar edges.
- rem-based type, so browser and OS text scaling work.
- Touch targets of at least 44×44 CSS px.

**AppShell**
- A skip link to `<main id="main">`, and a labeled navigation landmark.
- A sidebar at ≥768 px (with labels at ≥1024 px), and a bottom tab bar below that. Both are built from `nav/items.ts`.
- `aria-current="page"` on the current destination.

**Contrast and focus**
- shadcn-vue `stone` tokens, light and dark via `prefers-color-scheme`, meet WCAG 2.2 AA: 4.5:1 for text and 3:1 for UI parts and focus indicators.
- A visible `:focus-visible` ring in both themes.
- axe runs against both themes.

**Route changes**
- Focus moves to the view's `<h1 tabindex="-1">` with `preventScroll`, and the document title updates.
- This never happens on the initial load: it is skipped when `from === START_LOCATION`.

**Live regions**
- ReadinessNotice and RecoveryNotice use `role="status"`. StorageErrorNotice uses `role="alert"`.
- Notices never take focus, and every action is keyboard-operable.

## 11. Copy catalog (`src/client/copy/en.ts`)

- **COPY.md stays unchanged.** Entries are either `approved` (verbatim from COPY.md) or `proposed` (new in A1, pending owner approval). Components read every string through a typed `t(key)`.
- **Approved:**
  - app name, short name and tagline;
  - `readiness.readyOffline` ("Ready offline." plus its body) and `readiness.incompleteSetup`;
  - the empty-state headlines and supporting copy for Library, Setlists and Drafts;
  - the navigation labels, in COPY.md's exact capitalization: Library, Drafts, Setlists, Settings.
  - COPY.md's "Update Ready" text is not used in A1; C1 uses it.
- **Proposed.** I draft these and Gemini 4 Neon finalizes them in the Voice & Copy pass. The PR lists every proposed string for owner approval.

| Area | Keys |
| --- | --- |
| Accessibility and navigation | `a11y.skipToContent`, `nav.landmark` |
| Recovery and actions | `recovery.chunkFailed`, `action.reload`, `action.tryAgain` |
| Readiness | `readiness.checking`, `readiness.notOnDevice`, `readiness.songbookSaved`, `readiness.appSaved`, `readiness.savingApp`, `readiness.appIncomplete`, `readiness.appOutdated`, `readiness.appError`, `readiness.offlineUnavailable` |
| Storage | `storage.blocked`, `storage.reloadRequired`, `storage.unavailable` |
| Settings and not-found | `settings.offlineHeading`, `settings.aboutHeading`, `settings.version`, `notFound.title`, `notFound.action` |

- **Copy tests:**
  - Every approved value appears verbatim in COPY.md, including typographic apostrophes and ellipses.
  - Proposed values pass a voice check: no "IndexedDB", "Dexie", "service worker", "cache", "database", HTTP status codes, or "!".
  - Every key is used somewhere.
  - `vue/no-bare-strings-in-template` keeps raw text out of templates.

## 12. Tests

### Unit and component tests (Vitest)

Vitest runs a `node` project for logic and a `jsdom` project for components and page-lifecycle tests. Every database test gets a fresh `fake-indexeddb` `IDBFactory`, wrapped by the real guarded factory.

**Guarded factory**
- An open without a permit throws.
- A permit is consumed by the first open.
- Unversioned and other-version opens throw.
- `deleteDatabase` throws.
- `databases` and `cmp` pass through.

**Open protocol**
- Fresh install of the device registry.
- A database created by a test-only v2, then opened by v1 code → `newer-version`, with native version, schema and records unchanged.
- Interleaving: the probe reads v1, then a test-only v2 connection upgrades to native 20 (adding an index), then the v1 open is rejected. Native 20, the schema and the records are unchanged.
- `blocked` resolves once the other connection closes.
- `versionchange` → `closed-by-newer-version`, and the next query rejects with `DatabaseClosedError`. `newVersion: null` → the protocol re-runs. Nothing reopens on its own.
- `backendDB().close()` followed by a query reproduces Dexie's `InvalidStateError` retry:
  - The retry is rejected for lack of a permit, and the query fails.
  - The state goes `reconnecting` → protocol → `open`.
  - With a raw delete in between: the device registry is recreated by the protocol. An open-existing library database reads `absent`, and `databases()` is unchanged.
- An open-existing open of a missing database (explicit or by retry) creates nothing.
- (jsdom) `pagehide` with `persisted` → `suspended` with no reopen; `pageshow` → the protocol re-runs. If another connection upgraded the database meanwhile → `newer-version`.
- The bounded automatic re-run stops after 3 failures with `unavailable`.
- A test-only v2 whose `upgrade()` throws leaves the database at v1 with its data.
- Quota and unknown errors → `unavailable`.
- Missing `databases()` → `unavailable`.
- A spy confirms `deleteDatabase` is never called in any scenario.

**Schema and migrations**
- The fixtures equal the declarations.
- Every version is a superset of the one before it.
- A skipped, removed or `null` version fails.
- A v1 → test-only additive v2 upgrade keeps all data. This harness is reused for every future version.

**Data rules**
- An entity + outbox transaction rolls back when the outbox insert fails.
- Library records carry `libraryId`.
- An invalid library ID is rejected before it is used as a name.
- An invalid `deviceState` is treated as absent.

**Readiness**
- Every precedence rule.
- The invariant: ready-offline ⇒ shell `verified`, database `open`, library `complete`.
- Exhaustive maps, online and offline.
- `absent` never maps to Incomplete Setup.
- LibraryGate ignores shell state.

**Shell tracking**
- The check targets the controller, or `registration.active` when there is no controller.
- An empty registration → `error`.
- `installing` → `redundant` with no active worker → `error`.
- `activated` → the check re-runs.
- A build-id mismatch → `outdated`.
- No reply within 5 seconds → `error`.
- A stale reply after `controllerchange` is discarded.
- Try again calls `register()` again.

**Service worker**
- Manifest self-check: a missing integrity, a duplicate URL, or conflicting revisions make the worker throw.
- Install:
  - success fills only this build's cache;
  - a failure after earlier successful puts deletes this build's cache and leaves other builds' caches untouched.
- Activate deletes only the other `alabaster-shell-*` caches.
- The guard accepts a valid response and rejects:
  - 204 and 206 responses;
  - redirected, opaque and cross-origin responses;
  - a final-URL mismatch;
  - a wrong media type for each extension;
  - unknown extensions.
- `RESERVED` matches `/api`, `/api/`, `/api?x=1`, `/api/x/y` and `/cdn-cgi/access/login?x=1`. It does not match `/apix` or `/library?x=1`.
- Routing: navigation is matched before `PrecacheRoute` for `/` and for deep links, and a `CACHE_URLS` message is ignored.
- The navigation handler:
  - a hit is served;
  - a miss with a correct body repairs the cache;
  - a miss with substituted HTML is passed through uncached and stays `incomplete`.
- Messages with an unknown shape, a foreign origin or a non-window source are ignored.
- `CHECK_PRECACHE` counts a missing revisioned entry.

**Copy:** the checks in §11.

**Components**
- AppShell: labels, `aria-current`, skip link, landmark.
- LibraryGate: every database and library state.
- Settings: the overall message, both lines, and the Try again and Reload actions.
- StorageErrorNotice: `alert` role.
- RecoveryNotice: `status` role.
- Router focus: moves on navigation, not on the initial load.

### E2E (Playwright)

The E2E suite runs Chromium against production builds A and B, which differ only in `BUILD_ID`. Persistent contexts stand in for app relaunches.

`tests/e2e/support/static-server.ts` mimics Cloudflare static assets:
- `/index.html` → 307 to `/`.
- SPA fallback for navigations, *except* `RESERVED` paths. Those always get a distinct fixture response (`{"fixture":"reserved"}`) and are logged.
- Correct media types, and `Cache-Control: no-cache` on `/`, `sw.js` and the manifest.
- Per-path fault injection.

1. **Offline cold launch.**
   - Visit online until the shell is `verified`, close the browser, **stop the server**, and relaunch with `offline: true`.
   - A deep link to `/setlists`, never visited before, renders. Every destination works, and reload works.
   - Online and offline: LibraryGate shows `readiness.notOnDevice`, and Settings shows the songbook line `readiness.notOnDevice` and the app line `readiness.appSaved`.
   - "Ready offline." and the Incomplete Setup text never appear.
2. **Reserved paths.**
   - Online, `/api`, `/api?x=1`, `/api/x` and `/cdn-cgi/x` return the fixture, and the server logs each request.
   - Offline, they fail with a network error.
   - They are never answered with the shell.
3. **Data survival.** IndexedDB records seeded before a relaunch and before an update are intact afterward.
4. **Update without disruption.**
   - The page runs A. The server switches to B, and the test calls `registration.update()`.
   - B installs into `alabaster-shell-B` and waits. The page never reloads (a window marker survives), and nothing on screen changes.
   - With the context offline, the page opens an A route it never visited.
   - Close the browser and relaunch: B is active, Settings shows build B, `alabaster-shell-A` is gone, and the data is intact.
5. **Failed updates.**
   - (a) B's `/` is answered with different HTML (200, `text/html`). This fails integrity.
   - (b) A B-only chunk is answered with a 307 to the same pathname plus `?r=1`, with identical bytes and media type, so only the redirect check can reject it.
   - In both cases: B ends up redundant, `alabaster-shell-B` does not exist, `alabaster-shell-A` is complete and unchanged, and A launches offline.
6. **Failed first install, then recovery.**
   - On a fresh profile, one chunk is served as a redirect. The install goes redundant, and the Settings app line shows `readiness.appError`.
   - After the server is fixed, tapping **Try again** (not an external reload) → the shell is `verified`.
7. **Shell eviction.** After install, the test deletes the `/` entry from A's cache.
   - (a) With a correct server, navigations to `/` and to a deep link restore it, and the shell is `verified`.
   - (b) With the server substituting HTML, both navigations show the network response, Cache Storage gains nothing, and the app line reads `readiness.appIncomplete`.
8. **Build mismatch, as during a deploy that is still in progress.**
   - After A is active, the server serves B's page and assets but still serves A's `sw.js`. This keeps the A worker active and stops B from installing.
   - The test does a CDP `Page.reload({ ignoreCache: true })`, so the page loads B from the network without being controlled by the worker.
   - The app line shows `readiness.appOutdated`, never `verified`.
   - Tapping Reload (a normal navigation through the A worker) loads A's cached shell, and the shell reads `verified`.
9. **Responsive layout.**
   - Viewports 390×844 (touch), 820×1180 and 1280×800 each show the right navigation.
   - Targets are at least 44×44.
   - The keyboard skip link works.
   - Focus does not move on the initial load.
10. **Accessibility and CSP.**
    - axe finds no serious or critical issues on any screen, in light or dark.
    - There are zero CSP violations across navigation and the Try again and Reload actions.
    - Positive control: an inline script injected with `page.addScriptTag` is blocked and reported.
    - There are no unexpected failed requests.

## 13. Risks

| Risk | Mitigation |
| --- | --- |
| New majors (Vite 8/Rolldown, Vitest 5, ESLint 10, Pinia 4, Router 5, TS 6) interact badly | Exact pins under the 24-hour rule, within peer ranges; full suite; any pin-back is recorded with its reason |
| Safari drops IndexedDB connections after backgrounding (the reason Dexie retries) | A dropped connection is no longer silently retried. A1 re-runs the full protocol automatically, with bounds (§5.3 step 6). A1 makes no user writes, and B2 shows COPY.md's save-failure text for any write that fails during a reconnect |
| Updates wait until every window closes | Intended for A1, because it guarantees no stranded windows. C1 adds the "Update Ready" prompt |
| Safari may not enforce SRI on service-worker fetches | The guard applies everywhere. A3's `[Human Gate]` checklist adds "SRI enforced on iOS"; if it fails there, add a `/` body sentinel |
| A byte-changing proxy breaks integrity | Installs fail safely and the old worker stays. A2 keeps rewriting off |
| Chromium service-worker behavior differs from iOS Safari | Installed-PWA checks stay A3/D `[Human Gate]`s; A1 makes no device claims |
| shadcn-vue output fails strict TypeScript or lint | Generated files are owned code and get fixed; no suppressions |
| CSP blocks a dependency's style | E2E fails on any violation, and any change is explained in the PR |
| iOS storage eviction | Persistence is requested; backups land in C2; permanence is never claimed |

## 14. Dispositions

**Earlier rounds.**
- Round 1 (rev 1; scores Sol 6, Neon 7, Opus 7) and Round 2 (rev 2; Sol 7, Neon 9, Opus 7) were resolved in revisions 2 and 3.
- Their resolutions stand in revision 4. The only exceptions are items whose mechanism moved to C1 or A3 under the owner's trim; §2 records the C1 and A3 handoff rules.

**Round 3** (rev 3; Neon 9 Approve, Opus 8, Sol 6):

| # | Finding (raised by) | Resolution in revision 4 |
| --- | --- | --- |
| R3-1 | Dexie's `InvalidStateError` retry reopens outside the protocol: it can recreate a cleared library and commit a write, two creates can both succeed, and an ownerless library can be left behind (Sol Blocker, Opus Major) | §5.3 adds one-time open permits (the retry is rejected), open-existing handles with a throwing `populate` (nothing is ever recreated), closes classified by cause with a bounded automatic re-run, and single-use create handles (§2, for A3). Library creation and ownership move to A3. §12 covers it with tests |
| R3-2 | Workbox's default lifecycle breaks the cache guarantees: partial installs, default activate cleanup, cache names, the `CACHE_URLS` listener, route order (Sol Major; Opus and Neon Minor) | §7.3: per-build caches, a custom install with cleanup on failure, no default lifecycle calls, a dedicated `Router`, navigation registered first; E2E 4–5 |
| R3-3 | Reload arming not bound to the requested worker (Sol Major) | Moot in A1: no reload or `skipWaiting` path exists (§8). C1 handoff rule (§2) |
| R3-4 | Readiness can certify a different build; late windows (Sol Major; Opus Minor) | §6.1 `outdated` via the build-id check; E2E 8. Late windows cannot occur without `skipWaiting` |
| R3-5 | An empty registration has no state; no explicit retry action (Sol; Opus Minor) | §6.1 empty registration → `error`, Try again re-registers; E2E 6 uses the action |
| R3-6 | LibraryGate waits on the shell check (Opus Suggestion) | §6.3: the gate uses only database and library state |
| R3-7 | Discriminated readiness union; repair through Workbox's key (Neon) | §6.2; §7.3 navigation step 2 |

**Pushback (unchanged, verified by reviewers):**
- Navigation uses integrity-checked repair and then an uncached pass-through, not fail-closed. Fail-closed would trap users with expired sessions away from Access sign-in, and would break version skew after a deploy.
- Workbox install requests carry `credentials: 'same-origin'`.
- `skipWaiting()`, not `clientsClaim()`, is what switches already-controlled clients.

## 15. Assumptions and owner confirmations

- The owner confirmed on 2026-12-02:
  - no Cloudflare project connected to this repo auto-builds or deploys pushed branches;
  - a fourth plan round, with the trim recorded in §2.
- `PRD.md`, `AGENTS.md` and `COPY.md` are untracked on `main`. The first branch commit adds them unchanged, together with this plan.
- Drafts is a top-level destination because COPY.md gives it its own screen. B2 may fold it into Library.
- `assets/icon.svg` is a placeholder; the final visual identity is a separate decision.

## 16. Delivery

1. Create the branch and make the docs commit. Then build in this order: tooling and CI → shell, navigation and copy → Dexie and readiness → service worker → tests.
2. Run typecheck, lint, format:check, test, build and test:e2e, and fix every failure.
3. Run Gemini 4 Neon's Voice & Copy pass (proposed strings, README setup, PR summary), apply it, and re-run every check.
4. Push, open the Draft PR, and run the PR Council loop (at most 3 rounds). Never merge or deploy.

## 17. Owner-approved binding amendments (Round 4 → build)

Plan Gate Round 4 reviewed revision 4 at sha256 `c31ab52bce2f966272b5ee039773490fa945f4d2b23dd161d6b4478dd2834833`. Scores: Gemini 4 Neon 9 (Approve), Claude Opus 5.5 8 (1 Major), OpenAI GPT 6.2 Sol 7 (1 Blocker, 2 Major).

On 2026-12-02 the owner approved revision 4 together with the amendments below, and authorized the build. These amendments override any conflicting text above. The PR Council review (all three delegates at 9/10 or higher, at most 3 rounds) is the gate for the code.

### A1 — `BUILD_ID` (Opus Major)

- **Generation:** `vite.config.ts` generates `BUILD_ID = <UTC timestamp yyyymmddHHMMss>-<8 hex chars from crypto.randomUUID()>` once per build. E2E builds may set `BUILD_ID` explicitly, with distinct, ordered values.
- **Injection:** the value is injected through `define` as `__BUILD_ID__`. vite-plugin-pwa copies `define` into the worker build, so the page and the worker share the same value.
- **Verification:** `verify-build.ts` asserts that the identical value is embedded in both `dist/sw.js` and the app entry bundle.
- **Ordering:** builds are ordered by the timestamp prefix.

### A2 — Staging caches and garbage collection (Sol Blocker)

- **Install:** every install attempt writes into its own staging cache, `alabaster-shell-<BUILD_ID>--<attemptId>`. A marker entry `/__alabaster/complete` is written last. If the install fails, the worker deletes only that attempt's cache. It never mutates or deletes a published cache, so a failed reinstall of the active build leaves the active cache intact.
- **Activate:** the worker publishes the newest complete attempt for its own `BUILD_ID`. It then deletes:
  - superseded attempts of its own build;
  - caches of strictly older builds, including incomplete attempts of older builds.

  It never deletes a cache belonging to a newer build.
- **Lookups:** the worker resolves its active cache by name, and skips any attempt whose completion marker is missing.
- **Tests:** three overlapping generations (A active, B waiting, C installing), and a failed reinstall of the active build.

### A3 — One canonical lookup, no Workbox runtime routing (Sol Major)

- **Bookkeeping only:** `PrecacheController` is used just for cache keys and integrity values. `PrecacheRoute` and `PrecacheStrategy` are not used at runtime.
- **Single lookup:** serving and `CHECK_PRECACHE` both use `cache.match(cacheKey, { ignoreVary: true })` against the active cache.
- **Assets** that are in the manifest are served from the cache. On a miss, the worker runs a same-origin, integrity-checked repair fetch (`credentials: 'same-origin'`, `cache: 'no-store'`, guard applied). If that fails, the request fails and no unverified bytes are served. Assets outside the manifest go to the network unchanged. That is same-origin only, under CSP.
- **Navigation** behavior is unchanged from §7.3: cached, then integrity-checked repair, then uncached pass-through.
- **Tests:** a `Vary: Accept` response still serves offline, and tampered bytes on a miss are rejected.

### A4 — Open-permit lifecycle and close classification (Sol Major; Opus and Sol Minor)

- **Permits:**
  - Every protocol attempt uses a fresh, unpublished Dexie handle.
  - A permit is bound to that attempt's own `db.open()`. It is consumed before native delegation and revoked when the attempt settles, whatever the outcome.
  - The version is checked before the permit, and `UnpermittedOpen` is mapped explicitly.
  - Attempts for the same database are serialized.
- **Close classification:**
  - Close events that arrive while a protocol open is in flight are ignored.
  - `closingByApp` applies to a single close only.
  - `Dexie.disableBfCache = true` is set, and persisted `pagehide`/`pageshow` are handled by the app in capture listeners.
  - The first automatic re-run is immediate, and the counter resets whenever the state reaches `open`.
- **Probe:** a re-probe separates a rejected same-version schema patch (`unavailable`) from a genuinely newer database (`newer-version`).
- **Tests:**
  - a leaked-permit scenario;
  - overlapping attempts, with native-open counts;
  - Dexie's `pagehide` listener registered before the app's;
  - a same-version schema mismatch;
  - an open failure that already has a state triggers no further guarded opens.

### A5 — Test-only creation of library databases (Opus Minor)

- `tests/support/` provides a helper that creates library databases through the factory's create mode, using the library declaration.
- A lint rule restricts that create mode for `alabaster-library-*` names to `tests/`.

### A6 — Concrete E2E 7(b) (Opus Suggestion)

- The test substitutes A's `index.html` with one byte changed.

### A7 — Handoff refinements

- **C1:** retained caches must be kept *and served* to old windows. A retained cache is deleted only once no window reports that `BUILD_ID` (Opus).
- **A3:** a library handle is exposed only after a verified owner and profile match, including after each reopen (Sol).

### A8 — Lint bans (Opus Suggestion)

- Workbox lifecycle and routing APIs are banned in `src/`:
  - `precache`, `precacheAndRoute`, `cleanupOutdatedCaches`, `registerRoute`, `addRoute`;
  - `PrecacheController#install` and `PrecacheController#activate`;
  - `skipWaiting`.

### A9 — Scope of the no-stranding guarantee (Sol)

- A1's no-stranding guarantee covers windows that the worker controls.
- A page loaded outside the worker gets `outdated` with a Reload recovery action, and a test covers it.

### A10 — Neon minors

- **Wording:** "always reports `absent`" becomes "on a fresh profile".
- **Copy:** the Voice & Copy pass may add `notFound.body` and a route-title template.
- **Retry:** Try again calls are coalesced.
- **Install cleanup:** a stale incomplete attempt of the same build is removed at the next install.

## 18. Build-time decisions and Voice & Copy outcomes (recorded for the PR Council)

The build follows revision 4 plus §17. These are the places where the code goes beyond, or settles, the plan text. Each is covered by the tests named.

| # | Decision | Why | Evidence |
| --- | --- | --- | --- |
| B1 | The worker dispatches fetches itself (navigation first, then exact manifest URLs). Workbox's `Router` is not used, and `workbox-routing`/`workbox-core` are not direct dependencies; `PrecacheController` (bookkeeping only) brings its own `workbox-core`. | §17 A3 removed `PrecacheRoute`/`PrecacheStrategy`, and A8 bans `registerRoute`/`addRoute`, which the dedicated `Router` would need. | `sw/routing.ts`; `routing.test.ts` |
| B2 | `@vueuse/core` is not installed. | §3 made it conditional on the generated components needing it; the button does not. | `package.json` |
| B3 | `jiti` is installed. | ESLint 10 loads `eslint.config.ts` through jiti unless an `unstable_` flag is set. | `node_modules/eslint/lib/config/config-loader.js` |
| B4 | Zod runs with `z.config({ jitless: true })`. | Zod's JIT probe calls `new Function`, which the CSP reports as a `script-src` violation even though Zod catches it (found by E2E 1). | `db/records.ts`; E2E 1, 10 |
| B5 | The shadcn-vue CLI also installed an unrelated npm package named `cn`; it was removed, and the generated button imports the local `@/lib/utils` helper and uses 44 px sizes and the shared focus outline. | Supply chain and PLAN.md §10. | `components/ui/button/` |
| B6 | Try Again on an incomplete app line sends a new `REPAIR_PRECACHE` message. The worker re-fetches each missing entry through the same integrity-checked repair as the fetch handler, stores only verified bytes, and replies like `CHECK_PRECACHE`. Try Again in any other state still re-registers. | Navigations repair only `/`; lazy chunks were otherwise repaired only when that screen opened, so "reload to finish" was not true. | `sw/messages.ts`, `readiness/shell.ts`; `routing.test.ts`, `shell.test.ts`; E2E 7(b), 7(c) |
| B7 | The app line is re-checked (no network, no `checking` flash) when Settings opens and after a lazy chunk fails to load, in addition to launch and `controllerchange` (§6.1). | E2E 7(c): after a file failed to load, Settings still said the app was saved. | `shell.recheck()`; `shell.test.ts`, `readiness-ui.test.ts`; E2E 7(c) |
| B8 | A cached entry with a non-200 status is a miss for serving too, matching how `CHECK_PRECACHE` counts it. | One definition of "stored" for serving, checking and repair. | `sw/routing.ts`; `routing.test.ts` |
| B9 | The E2E static server sends `Vary: Accept` on every file. E2E 7(c) (a tampered asset on a miss) is added. The worker stores and looks up by URL string, so in Chromium `Vary` never applies to its own entries; `ignoreVary` guards entries stored under a `Request` (for example, by a future change or another writer). A unit test seeds such entries with a different `Accept`, and fails without `ignoreVary`. | §17 A3, stated precisely (PR Council R1: the first wording overstated what E2E proves). | `routing.test.ts`; `tests/e2e/` |
| B10 | `public/icon.svg` redraws the placeholder "AN" as geometric outlines with the same layout. | No font-to-path tooling is available offline; the icon is a placeholder identity (§9). | `public/icon.svg` |
| B11 | In light mode the `stone` `--ring` and `--muted-foreground` tokens are darkened; in dark mode only `--ring` is lightened. | WCAG 2.2 AA: 3:1 for focus indicators and 4.5:1 for muted text (§10). | `styles/main.css`; E2E 10 (axe) |

**Voice & Copy pass (Gemini 4 Neon, on `a488786`).** Applied:
- Final wording for every proposed string, Title Case "Try Again", and a new `notFound.body` line under the not-found title.
- The app line offline now uses a new `readiness.appConnectOffline` ("Connect to the internet to finish saving Alabaster Notes on this device."). COPY.md's Incomplete Setup names the songbook, so it stays on the songbook line only. This changes the §6.3 App line offline column for `installing`, `incomplete` and `error`, and Settings can no longer show the same sentence twice.
- `readiness.appIncomplete` reads "…Try again to save what's missing." and pairs with Try Again (B6); Neon's suggested "Reload to save what's missing" would not have been true for lazy chunks.
- `documentTitle('app.name')` no longer repeats the app name.
- README.md is Neon's text.

**PR Council Round 1 fixes (on `ad185a1`).** All findings were reproduced, fixed, and given a test that fails when the fix is reverted.

| # | Finding (delegate) | Change | Evidence |
| --- | --- | --- | --- |
| R1 | Activation ordered by BUILD_ID, so a same-second (or clock-skewed) build deleted a newer build's staging cache (Sol, Blocker). | Activation deletes only caches whose install attempt started before its own, using this device's attempt IDs; BUILD_ID order is never used. An install succeeds only if its own cache is still published, with its marker, after the marker is written. | `install.test.ts`; E2E 9 (build C shares B's second) |
| R2 | A whole evicted cache could not be repaired; a marker-only eviction was still counted as stored (Neon, Sol). | The resolver re-verifies the marker on every use; `REPAIR_PRECACHE` with no published cache stages a complete fresh attempt. | `routing.test.ts`; E2E 7(d) |
| R3 | Pages loaded outside the worker read "saved"; mid-deploy, Reload could loop (Sol). | New shell state `detached` (Reload, `readiness.appDetached`, proposed for Neon) for a complete same-build worker that does not control the page; a page watching the first install stays `installing` until claimed. Missing files are checked before a build mismatch, so Reload is offered only when the saved shell can launch. | `shell.test.ts`, `readiness-ui.test.ts`; E2E 10, 11, 8 |
| R4 | Tracker races: a registration stranded by `controllerchange`, a late `statechange`, and an older reply overwriting a newer one (Sol). | Separate registration and request generations; only the newest request's reply applies; a controlled page ignores `statechange` echoes; lifecycle events during a repair wait and re-check once. | `shell.test.ts` |
| R5 | Suspend or dispose during a probe still opened or created the database; two managers or a re-entrant subscriber opened twice (Sol). | Attempt epochs: suspend, dispose and `markUnavailable` stale in-flight attempts, abort a pending upgrade and close a late connection. Attempts are serialized per factory and name; listeners are notified only after the in-flight attempt is recorded. | `lifecycle.test.ts` |
| R6 | An empty same-version registry was published as `open`, leaving Settings on "Checking this device…" (Sol). | Before publication the native stores, keys and indexes must match the declaration (`SchemaMismatch` → `unavailable`); a failed library read on an open registry reports `unavailable` with Try Again. | `lifecycle.test.ts` |
| R7 | A CacheStorage error blocked navigation and poisoned later lookups (Sol). | Lookup and resolver errors are misses and are never remembered; activation clean-up errors never stop `clients.claim()`. | `routing.test.ts`, `install.test.ts` |
| R8 | Tests that could not fail: the marker order and unmarked attempts (Opus, Major), permit revocation and the re-run budget (Opus), `ignoreVary` (Sol, Opus), the substituted-bytes E2E (Sol, Opus), the bfcache flag (Opus). | Each now has a test confirmed to fail under the mutation the delegate described. | `install.test.ts`, `lifecycle.test.ts`, `routing.test.ts`, `page-lifecycle.test.ts`; E2E 7(b) |
| R9 | `//example.invalid/library` passed the web manifest check (Sol). | Manifest URLs are resolved and their origin compared (`checkWebManifest`). | `html-checks.test.ts` |
| R10 | Lint bans missed computed members such as `self['skipWaiting']()`, and library creation relied on lint alone (Sol). | Shared selectors in `lint/restrictions.ts` match dot and computed members, with fixture tests; `ManagedDatabase` and `createDexie` refuse create mode for library databases at runtime unless a test passes `TEST_LIBRARY_CREATION`. `UnpermittedOpen` maps to `unavailable` explicitly. | `lint-restrictions.test.ts`, `lifecycle.test.ts` |
| R11 | §7.1 says the plugin fails the build on an over-size file, but a warning option turned the throw off (Opus). | The option is removed: a 6.29 MB file now fails `vite build`; a 3 MB file is precached under the 5 MiB limit. | Manual check, recorded in the PR |
| R12 | `storage.estimate()` was not implemented and persistence had no tests (Opus). | `estimateStorage` is added; both results are kept in the store as information only (no gate, and not shown in A1, which has no approved copy for them). | `storage.test.ts` |
| R13 | The right safe-area inset was ignored at `md` (Opus). | `main` pads `max(…, env(safe-area-inset-right))` on the right at every width, and `env(safe-area-inset-left)` on the left below `md`; from `md` the navigation rail holds the left edge and pads the left inset. | `AppShell.vue` (computed, not device-tested) |

**PR Council Round 2 fixes (on `2f02f8f`; follow-up PR `fix/a1-round2`).** Round 2 scores: Sol 6, Neon 9, Opus 9. Every blocking finding was reproduced, fixed and given a test. Each test was confirmed to fail with the old code restored (negative control) and to pass with the fix.

| # | Finding (delegate) | Change | Evidence |
| --- | --- | --- | --- |
| S1 | Activation still used this device's clock: after the clock moved back, B deleted a later install's staging cache (Sol, Blocker). | Order comes from one `CacheStorage.keys()` snapshot (creation order). The attempt ID only makes names unique. `findPublishedCache` takes the most recently created complete attempt. `isComplete` no longer recreates a deleted cache. | `install.test.ts` (backward clock, equal time, creation order, deleted mid-listing) |
| S2 | A scan holding a deleted cache could report nothing missing (Sol, Major). | A scan that found everything re-resolves the published cache before replying; if it is gone, every entry counts as missing. | `routing.test.ts` |
| S3 | A Try Again that got the same installing worker back lost its `redundant` (Sol, Major). | A worker's listener stays valid while its registration is the tracked one, not per registration generation. | `shell.test.ts` |
| S4 | A repair reply could apply after a different worker took the page (Sol, Major). | A reply counts only if the same worker still serves the page with the same control. A different worker during a repair voids its reply at once and is checked. | `shell.test.ts` |
| S5 | With A's files missing and a normal deployment to B, Try Again could not help and B could not take over (Sol, Major). | New app-line state `superseded`: shown when files are missing and another worker (usually newer, older after a rollback) has finished installing and waits. It has no action. The proposed string `readiness.appSuperseded` asks people to close every window and open the app again. Activation stays browser-default (no `skipWaiting`, still banned by lint), so this is not C1's update prompt. A waiting worker is also watched when its install began before the page attached its listener. **Correction (Round 3):** that watch was not in `67f8508` or `5741641`; restoring a negative-control backup had removed it. It is restored, with a test, in T4. | `shell.test.ts`; E2E 12 (fails with the old tracker: stays `incomplete`) |
| S6 | Suspend released the database queue before the abandoned native open finished; `open()` ran while suspended (Sol, Major). | The guard exposes `settled` and `blocked` for its native request. A stale attempt holds the queue until the request finishes. A resumed attempt waiting behind a blocked open reports `blocked`. `open()` is a no-op while suspended. | `lifecycle.test.ts` |
| S7 | No IndexedDB threw before `app.mount()` (Sol, Major). | Serialization is skipped without a factory, so the probe reports `unavailable` (storage error, Try Again). | `lifecycle.test.ts`, `runtime.test.ts` |
| S8 | A same-version registry with an undeclared unique index or store was published (Sol, Major). | `verifyNativeSchema` requires exactly the declared stores and indexes. | `lifecycle.test.ts` |
| S9 | Minors (Neon, Sol, Opus). | The failed-registry-read wiring now has a test (`runtime.test.ts`). The marker re-verification test now fails if the check is removed. `Dexie['delete'](…)` is banned. Index.html and CSS URL checks resolve like the browser, and an authority naming the placeholder host is refused. README says three E2E builds. E2E 11 asserts `outdated`, then Reload lands on A. Two permit tests were renamed to what they pin. Stale comments were fixed and the unused `isBuildId` removed. | the tests named |

Not changed in Round 2: the activate handler's `.catch` before `clients.claim()` still has no unit test (Opus M2, second half; Minor). Extracting the handler to test it is left as a known gap, to keep this follow-up small.

**Owner resolution (Opus M4, AGENTS.md Document Authority): confirmed by the owner on 2026-12-03 — §18 R1, R3 and S1 amend §17 A1, A2 and A9.** §17 A1 and A2 still describe the old order: builds ordered by timestamp, and only "strictly older builds" deleted. §17 A9 still says a page loaded outside the worker gets `outdated`. The code now follows R1/R3 and S1: device creation order, and `detached`/`superseded`. §17 itself was not edited; this record is the amendment. The owner also set the `readiness.appSuperseded` wording to "Another version…", so it stays true after a rollback.

**PR Council Round 3 fixes (on `5741641`; owner-authorized Round 4).** Round 3 scores: Sol 6, Neon 8, Opus 9. Each blocking finding was reproduced and fixed. Each new test was confirmed to fail when its fix is mutated away in the committed code, then restored with `git checkout`; no file backups were used.

| # | Finding (delegate) | Change | Evidence |
| --- | --- | --- | --- |
| T1 | A rollback worker's activation took a later Try Again repair as its cutoff, deleting a newer install's staging cache (Sol, Blocker). | Completion markers record `reason: install \| repair`. The cutoff is this build's newest complete *install* attempt, because installs are serialized by the registration and repairs are not. With no install attempt left, nothing is deleted. Markers without a reason count as installs. | `install.test.ts` (rollback + repair, repair-only, marker reason) |
| T2 | `superseded` trusted a waiting worker's `installed` state (Sol, Major). | The page asks the waiting worker for its own status. `superseded` requires the waiting worker to report a complete copy of a different build. No reply, missing files, or the same build (a rollback to the serving version) leaves `incomplete` with Try Again. | `shell.test.ts`; E2E 12 |
| T3 | The final rescan accepted any non-null cache (Sol, Major). | The rescan compares the published attempt by name (`publishedCacheName`), and scans a changed attempt once more. The resolver now looks again at once when its remembered cache is gone. | `routing.test.ts` |
| T4 | An update already installing at attach was not watched (Neon, Sol, Major; Opus, Minor). | `#evaluate` watches `registration.installing` and `registration.waiting` before branching. | `shell.test.ts` (no `updatefound`) |
| T5 | After a takeover, Try Again returned the voided repair (Sol, Major; Neon, Suggestion). | A takeover cancels the voided repair's wait at once and releases Try Again. A run's `finally` clears only its own ownership. | `shell.test.ts` |
| T6 | Minors (Sol, Neon, Opus). | Completeness checks use named `CacheStorage.match`, which never creates a cache. The schema check compares against a declaration snapshot taken before the open, so Dexie cannot rename an index first. URL checks resolve against two placeholder origins with the WHATWG parser's own preprocessing. `superseded` is in the exhaustive derive and component tests. The activate step is `activateAndClaim`, with a test that `claim` still runs after a clean-up failure. | the tests named |

Not changed in Round 3, all Minor: a second database manager for the same name does not inherit another manager's `blocked` signal; it waits safely on `opening`. A1 creates one registry per page (Sol; Neon and Opus agree it is not blocking).

