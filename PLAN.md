# PLAN.md — Slice A3: Enrollment + offline bootstrap

| Field | Value |
| --- | --- |
| Slice | A3 — Enrollment + offline bootstrap (Milestone A, P0). One slice, one Draft PR. |
| Branch | `feat/a3-enrollment-bootstrap`, from `main` at `40ed32b` (A1, A2, `[Human Gate] A2` and the deploy-config PR merged) |
| Authority | `PRD.md` v1.2, `AGENTS.md`, `COPY.md`, Council skill. This plan edits none of them. A2's binding amendments (A2 PLAN §17, notably B11) still hold. |
| Revision | 2. Round 1 reviewed rev 1 `ea2226c4…` (Sol 7, Neon 6, Opus 8; all REVISE); dispositions in §14. Round 2 reviewed rev 2 `92067d99…` (Sol 7 REVISE, Neon 9 APPROVE, Opus 9 APPROVE): Plan Gate escalated at the two-round cap; on 2026-12-04 the owner approved §15's amendments C1–C8 as **binding** and authorised the build. |
| Human Gate | **`[Human Gate] A3` — Pending.** Physical iPhone/iPad (iOS/iPadOS 27) Home Screen install, protected asset downloads, account mapping, session expiry, airplane-mode cold launch and the Mac web app (§11). They do not block the code PR. |

## 1. Requirements covered

"Partial" means A3 builds the part listed and the named slice finishes it.

| ID | A3 delivers | Finished by |
| --- | --- | --- |
| AUTH-04 | A local enrollment record per account (profile: internal user ID, library ID, device ID, enrolled time). After a completed bootstrap the app opens offline with no login and no network request in its critical path | Full (physical check: `[Human Gate] A3`) |
| AUTH-05 (partial) | Session expiry never hides or blocks a downloaded songbook. A sign-in line appears only where an online step needs it (finishing enrollment) or, calmly, in Settings; there is no automatic redirect or dialog | C1 (performance mode), C3 (sync) |
| AUTH-10 (partial → client side) | Local data keyed by the server's internal `user.id` (never by email); one library database per library ID; an identity change never writes into another account's database; switching needs explicit confirmation, reaches every open tab, and never deletes the previous account's data | C3 (outbox isolation on push) |
| AUTH-01 / PRD §6.5 (partial) | Protected-asset behaviour proven against a simulated Access front end during real installs, repairs and update checks: sign-in redirects, sign-in pages and block pages are never cached or treated as app files or API data | `[Human Gate] A3` (real Access on devices) |
| OFF-02 (partial) | The full library snapshot is stored in IndexedDB at enrollment; nothing depends on opening a chart online first | B2/C3 |
| OFF-03 (partial) | Cold launch offline after enrollment shows the downloaded songbook and **Ready offline** | B2–C2 (read/search/edit offline) |
| OFF-04 (partial) | A failed or over-quota local write is reported, never shown as saved; library-database errors surface as storage errors, never as "not downloaded" | C2 (backup guidance) |
| OFF-05 (partial) | States: initial download, ready offline, authentication required, sync (bootstrap) error, account mismatch | C3 (pending sync, syncing, conflict) |
| SYN-03 (partial) | Paginated, consistent full snapshot with a server-issued high-water cursor; the cursor is C3's `changes?cursor=` input | C3 |
| SYN-04 (partial) | Stable entity IDs and server revisions stored locally; device registration is idempotent | C3 |
| PRD §6.3 | D1 tables `devices`, `entities`, `sync_changes` (forward-only migration `0001`) | C3 (writes, compaction) |
| PRD §6.4 | `POST /api/devices`, `GET /api/sync/snapshot`; one ordered client mapping for every status in AGENTS.md "HTTP Error Envelope" and for Access/Cloudflare non-JSON responses | C3 (`/api/sync/changes`, `/api/sync/push`, 409 conflicts) |

PRD A3 exit criteria → tests (§9):

| Exit criterion | Covered by |
| --- | --- |
| Mock-auth Playwright enrollment and offline reload | §9.4 E1, E2 |
| Snapshot integrity | §9.2 S1–S10, §9.1 snapshot/commit units, §9.4 E9 |
| Expired-session tests | §9.4 E3b, E4, E5; §9.1 classification |
| Account-switch isolation tests | §9.4 E6, E10 (two tabs); §9.1 decision table |
| No login/error page cached | §9.4 E3a, E3c, E4 cache audits; §9.1 fetch options; §7 build check |

**Not in A3:** `/api/sync/changes`, `/api/sync/push`, outbox processing, conflicts (409), tombstone propagation to existing devices, `devices.last_sync_at` (C3); **online sign-out and remove-device (AUTH-06) → C2**, which owns the backup that must be offered first — recorded in the README and PR risks so C2 picks it up; song list, search, editing (B2/B3); preferences sync; device list UI; choosing among several libraries (P2); performance mode (C1). No P1/P2 features. No R2, KV, Durable Objects or paid services. `wrangler.json` is unchanged.

## 2. Architecture and files

The bootstrap is a client-side orchestrator over three server calls: `GET /api/me` (identity, link), `POST /api/devices` (enrollment record), `GET /api/sync/snapshot` (pages). It downloads every page into memory, validates the whole snapshot and re-checks the identity, and only then creates the library database and writes everything in **one** IndexedDB transaction. Nothing partial is ever persisted, so no recovery path ever deletes local data.

```
drizzle/0001_<name>.sql, drizzle/meta/*            # generated, committed, forward-only
src/shared/
  entities.ts            # ENTITY_TYPES; per-type body schemas (loose: unknown fields kept)
  api/devices.ts         # DeviceRegisterRequestSchema, DeviceResponseSchema
  api/snapshot.ts        # CursorSchema, SnapshotQuerySchema, SnapshotPageSchema, limits
  errors.ts              # + SNAPSHOT_EXPIRED (410)
src/server/
  db/schema.ts           # + devices, entities, syncChanges
  db/snapshot.ts         # D1 batch queries for one page (inside the drizzle-allowed db/ scope)
  db/devices.ts          # register upsert + read
  http/json-body.ts      # readJsonBody(c, schema, maxBytes): content type, streamed byte cap, parse, Zod
  routes/devices.ts      # POST /api/devices
  routes/sync.ts         # GET /api/sync/snapshot
  routes/me.ts           # + navigation answer (303 → /library), §3.4
  app.ts                 # mounts /devices and /sync
src/client/
  api/http.ts            # the only fetch in app code; classify() → ApiOutcome (§4.1)
  api/retry.ts           # backoff with full jitter, Retry-After parsing
  api/endpoints.ts       # getMe, registerDevice, getSnapshotPage (Zod-validated)
  bootstrap/account.ts   # pure decision table (§4.3)
  bootstrap/snapshot.ts  # download + validate all pages (pure over an injected getPage)
  bootstrap/project.ts   # wire item → local record (derived index fields)
  bootstrap/runner.ts    # single-flight runner: triggers, retries, Web Locks, abort, state
  bootstrap/channel.ts   # BroadcastChannel 'alabaster-account': active-profile changes
  bootstrap/device-label.ts
  db/profiles.ts         # Zod-validated profiles + activeUserId; switch transaction
  db/library-status.ts   # library ManagedDatabase state + validated meta.bootstrap → status
  db/bootstrap-commit.ts # create library DB (capability) + one-transaction commit + read-back
  db/library-counts.ts   # songs / drafts (isDraft index) / setlists counts
  db/open.ts, db/factory.ts   # capability forwarded to assertCreationAllowed and createDexie
  readiness/{derive,copy-map,runtime}.ts, stores/readiness.ts   # + library DB, account, bootstrap signals
  stores/account.ts      # transient: profile summary, session, mismatch, progress
  components/AccountSection.vue, SwitchAccountDialog.vue, SavedCount.vue, DownloadProgress.vue
  components/ui/alert-dialog/*                     # shadcn-vue source over existing reka-ui
  copy/en.ts             # + keys (§6) and format(key, params)
tests/  (§9)
docs/device-verification.md                        # [Human Gate] A3 checklist (§11)
docs/cloudflare-access-setup.md                    # steps 13–14 updated for §3.4
```

Boundaries stay as in A1/A2: `src/shared` imports only `zod`; `src/client` never imports `src/server`, `hono`, `jose`, `drizzle-*`, `miniflare`; only `src/client/db/**` imports `dexie` (A1 `noDexieOutsideDb`), so `bootstrap/*` reaches storage only through `db/*` functions; `drizzle-orm` stays inside A2's `SERVER_DATA_FILES` scope (`src/server/db/**`, routes, authz).

## 3. Server

### 3.1 Migration `0001` (Drizzle, generated; IDs lowercase UUIDs, times integer ms, `NOT NULL` unless stated)

| Table | Columns | Constraints and indexes |
| --- | --- | --- |
| `devices` | `user_id` FK → `users.id` `RESTRICT`, `id`, `label`, `created_at`, `updated_at`, `last_sync_at` **nullable** (C3) | PK `(user_id, id)` — device IDs are scoped to their user, so one user's ID can never collide with or reveal another's; `CHECK (length(label) BETWEEN 1 AND 60)` |
| `entities` | `library_id` FK → `libraries.id` `RESTRICT`, `entity_id`, `entity_type`, `revision`, `data` (JSON text), `changed_seq`, `created_at`, `updated_at`, `deleted_at` **nullable** | PK `(library_id, entity_id)`; `CHECK (entity_type IN ('song','arrangement','setlist','setlistEntry','tag','songTag'))`; `CHECK (revision >= 1 AND changed_seq >= 1)`; `CHECK (length(CAST(data AS BLOB)) BETWEEN 2 AND 65536 AND json_valid(data) AND json_type(data) = 'object')` — **UTF-8 bytes**, not characters |
| `sync_changes` | `seq` `INTEGER PRIMARY KEY AUTOINCREMENT`, `library_id` FK → `libraries.id` `RESTRICT`, `entity_type`, `entity_id`, `revision`, `change_type`, `created_at` | index `(library_id, seq)`; `CHECK (change_type IN ('upsert','delete'))`; same `entity_type` check |

- **One generic entity table.** Search and filtering are local (MiniSearch), so the server never queries song fields. Each body is JSON validated by shared Zod where it is written (C3 push) and where it is read (the client, §4.4). B2 adds song fields in `src/shared/entities.ts` without a D1 migration; older clients keep fields they do not know.
- `sync_changes.seq` is the library cursor; `AUTOINCREMENT` keeps it monotonic after C3 compaction. `entities.changed_seq` is the `seq` of an entity's latest change. Every future write (C3) inserts the change row and updates the entity in one D1 batch; A3 writes no content.
- Tombstones (`deleted_at`) are kept for C3; the snapshot excludes them.
- A2 guards: `migration-hashes.json` gains `0001`; the drift check must print the no-change message; `tests/fixtures/d1/upgrade-seed/0001_<name>.sql` puts at least one row in every table (including the three new ones and a tombstoned entity) and a non-NULL value in every column; `check-deploy-config`'s migration rules pass (`CREATE TABLE`/`CREATE INDEX` only). If drizzle-kit's emitted `CHECK` text differs from the above, the generated SQL is kept and the plan's intent is tested in §9.2 M-tests.

### 3.2 `POST /api/devices`

- Passes the A2 `/api` chain: config, cross-site guard (unsafe method → `Sec-Fetch-Site: same-origin` and matching `Origin`), `requireUser` (never links: B11), then the route.
- `readJsonBody`: `Content-Type` must be `application/json` (parameters allowed); a `Content-Length` above 2 KiB is refused before reading; the body is read as a stream and refused as soon as it passes 2 KiB; valid JSON; `DeviceRegisterRequestSchema` = `strictObject({ deviceId: IdSchema, label: string 1–60, no control characters })`. Any failure → `400 VALIDATION_FAILED`.
- `db/devices.ts`, one statement: `INSERT … ON CONFLICT (user_id, id) DO UPDATE SET label = excluded.label, updated_at = excluded.updated_at WHERE devices.label <> excluded.label`, then a read of the row. The user ID comes only from `requireUser`.
- `200 { device: { id, label, registeredAt } }`. Idempotent; writes only on first registration or a changed label. No device cap in A3 (§10).

### 3.3 `GET /api/sync/snapshot?libraryId=<id>[&cursor=<n>&after=<entityId>]`

- `SnapshotQuerySchema`: `libraryId` `IdSchema`; `cursor` and `after` **both present or both absent**; `cursor` `^(0|[1-9][0-9]{0,15})$` and `Number.isSafeInteger`; `after` `IdSchema`; no other parameters. Failure → `400 VALIDATION_FAILED`. Then `requireOwnedLibrary` (A2): missing, deleted or someone else's → `404 LIBRARY_NOT_FOUND`.
- **Page selection happens in SQL, so only the bodies being returned cross the D1 binding.** A candidate window of at most 101 live entity IDs after `after` (or from the start), ordered by `entity_id`, carries a running total of `length(CAST(data AS BLOB))` and a row number — no bodies. The page is the candidates with row number ≤ 100 whose running total ≤ **256 KiB**, plus always the first candidate. Bodies are joined only for those rows. A count of candidates in the same batch tells whether more remain.
- **First page** (no `cursor`), one D1 `batch` (a single implicit transaction): `head = coalesce(max(seq), 0)` for the library; `totals` per `entity_type` (live only); candidate count; page rows.
- **Later pages**, one batch: `head`; candidate count; page rows. `head ≠ cursor` → **`410 SNAPSHOT_EXPIRED`**; `cursor > head` → `400`.
- **Consistency:** every page proves, inside the same transaction as its reads, that the library's change log has not moved since the first page, so all pages describe the library exactly as of `cursor`. In A3 nothing writes content, so restarts happen only in tests.
- **Size:** bodies ≤ 64 KiB each (table check), ≤ 256 KiB per page. `data` is returned as the stored JSON **string**, never parsed on the server (CPU). Escaping as a JSON string at most doubles realistic body text, so a page stays under ~600 KiB; S6 asserts this on a budget-filling, multi-byte, newline-heavy page.
- `200 { libraryId, cursor, totals | null, items: [{ type, id, revision, updatedAt, data }], next }` — `totals` (every type, zeros included) only on the first page; `next` is the last item's ID when more remain, else `null`. An empty library answers `cursor "0"`, zero totals, no items, `next: null`.

### 3.4 `GET /api/me` navigations

For a request with `Sec-Fetch-Mode: navigate` **and** `Sec-Fetch-Dest: document` (and no mismatched `Origin`), `/api/me` answers `303 See Other`, `Location: /library` (fixed path, no parameter: no open redirect), with the A2 API headers, when the outcome is **success** (after resolution and any link exactly as A2 §5.4), `ACCESS_DENIED`, `AUTH_UNAVAILABLE` or `SERVICE_UNAVAILABLE`. The reloaded app then calls `/api/me` itself and shows the right calm line, so an installed app with no address bar is never stranded on raw JSON. Every other request (`fetch`, `curl`, `401`, `500`, `CROSS_SITE_REQUEST`, mismatched `Origin`) keeps A2's JSON. Linking is unchanged; B11 still holds (`/api/me` is the only GET that writes). `tests/worker/api.test.ts` (the dave first-link case at line ~211) changes on purpose: it now expects `303` plus exactly one identity row, and a following `fetch`-shaped request expects A2's JSON. `docs/cloudflare-access-setup.md` steps 13–14 change from "read `user.id` on the JSON page" to "after sign-in you land on Library; Settings → Account shows your account ID".

### 3.5 Errors added

| Code | Status | Meaning |
| --- | --- | --- |
| `SNAPSHOT_EXPIRED` | 410 | The library changed while its snapshot was being read; start again |

## 4. Client

### 4.1 API client (`api/http.ts`, `api/endpoints.ts`)

- The only network call in app code (lint, §7). Every call: same-origin path, `credentials: 'same-origin'`, `redirect: 'manual'`, `cache: 'no-store'`, `Accept: application/json`; `POST` adds `Content-Type: application/json`; 20 s timeout and an external `AbortSignal` (the runner aborts on suspend). It never sends identity headers (lint and build check, §7).
- **`classify()` — ordered; the first matching rule wins:**

| # | Observation | Outcome | Automatic retry |
| --- | --- | --- | --- |
| 1 | Aborted by the app | `aborted` | — |
| 2 | `TypeError`/timeout, `navigator.onLine` false | `offline` | on `online` |
| 3 | `TypeError`/timeout, online | `retry` | bounded |
| 4 | `opaqueredirect` or any 3xx | `auth-required` (Access redirect) | no |
| 5 | `429` or `503`, **any** body or content type (including Cloudflare HTML pages) | `retry`, honouring `Retry-After` | bounded |
| 6 | Other 5xx, any body | `server-error` | no (Try Again) |
| 7 | 2xx not `application/json` | `auth-required` (sign-in page) | no |
| 8 | `401` without our envelope, or envelope `AUTH_REQUIRED` | `auth-required` | no |
| 9 | `403` without our envelope (Access block page) | `blocked` | no |
| 10 | Envelope `ACCESS_DENIED` | `denied` | **never** (only relaunch or Try Again) |
| 11 | Envelope `LIBRARY_NOT_FOUND` | `no-library` | no |
| 12 | Envelope `SNAPSHOT_EXPIRED` | `expired` | restart snapshot (§4.4) |
| 13 | Any other 4xx (including `400`, `422`, `CROSS_SITE_REQUEST`, and `409`, which no A3 route emits; C3 adds conflicts) | `invalid` | no |
| 14 | 2xx JSON failing the endpoint schema | `invalid` | no |
| 15 | 2xx JSON passing the schema | `ok` | — |

- Responses are never written to any cache; the service worker never handles `/api/*` (A1 `RESERVED`).
- `api/retry.ts`: at most 3 attempts per run; delay = full jitter over `min(30 s, 1 s × 2^attempt)`, or `Retry-After` (seconds or HTTP date); a `Retry-After` beyond 60 s ends the run instead of waiting. Clock and random are injected.

### 4.2 Local records and library status

- **Device registry (`alabaster-device`, schema v1 unchanged).** Profiles gain non-indexed fields, validated with Zod on every read (invalid = absent, never rewritten, as A1): `{ userId, libraryId, email, libraryName, deviceId, enrolledAt, deviceRegisteredAt | null, lastActiveAt }`. `userId` and `libraryId` are the server's IDs; `email` is for display only, never a key. `deviceState.activeUserId` (A1) names the active profile. Profile and pointer change in one transaction (`db/profiles.ts`). The unique `&libraryId` index means two profiles can never share a library database.
- **Library database (`alabaster-library-<libraryId>`, schema v1 unchanged).** Records keep A1's shapes; `meta` gains `{ key: 'bootstrap', libraryId, value: { status: 'complete', userId, cursor, totals, completedAt } }`.
- **Creation (`db/bootstrap-commit.ts`).** A new `BOOTSTRAP_LIBRARY_CREATION` capability is accepted by `assertCreationAllowed` (widened parameter) and forwarded by `ManagedDatabase` to **both** its constructor check and `createDexie`. The commit module is the only runtime caller. It runs only after the snapshot validated and `/api/me` was re-checked (§4.5). The create-mode handle is disposed right after commit; the runtime then opens the library `open-existing` as usual.
- **Library status (`db/library-status.ts`).** The active library is a long-lived `open-existing` `ManagedDatabase`, added to `bindPageLifecycle` with the registry and disposed on account switch. Its state feeds readiness directly:
  - `blocked`, `newer-version`, `closed-by-newer-version`, `unavailable` → the **same storage-error reasons and actions as A1** (registry or library, whichever is worse), never `incomplete`; no enrollment runs while a storage error stands;
  - `opening`, `reconnecting`, `suspended` → `unknown` (A1's "Checking this device…");
  - `absent` → `incomplete` when a profile exists (needs download), `absent` when none;
  - `open` + a valid `bootstrap` record whose `libraryId` and `userId` match the profile → `complete`; `open` without one → `incomplete`; a read error while open → `markUnavailable()` (A1 pattern), i.e. storage error.
- Launch does not re-count stores (B2 adds local records); counts are checked once, at commit.

### 4.3 Accounts and isolation

`bootstrap/account.ts`, a pure decision over `(me.user.id, me.libraries, activeProfile, knownProfiles)`:

| Situation | Decision |
| --- | --- |
| No active profile (fresh device, or none active) | Use `me.user`'s known profile if one exists, else create it with `me.libraries[0]` and a new `deviceId`; make it active. No confirmation: nothing on screen is replaced, and other profiles are untouched |
| Active profile's `userId` = `me.user.id` | Continue (its `libraryId` must be in `me.libraries`, else `no-library`) |
| Active profile's `userId` ≠ `me.user.id` | **Mismatch.** Change nothing; keep the active profile's state on screen; offer **Switch** (§4.6) |
| `me.libraries` empty | `no-library` |

- **Switching** runs inside the same `alabaster-enrollment` Web Lock as enrollment. Under the lock it re-reads `activeUserId`; if it already changed, it does nothing. One registry transaction creates or reuses the target profile and moves the pointer. The previous library database is disposed in this tab and is **never deleted or written**. The new account bootstraps into its own database; switching back to a complete profile downloads nothing.
- **Every open tab follows.** After a switch, the tab posts `{ type: 'active-profile-changed' }` on `BroadcastChannel('alabaster-account')`. Every tab (including ones that missed the message) re-reads `activeUserId` on that message, on `visibilitychange` → visible and on persisted `pageshow`, then disposes its old library handle, opens the new one and resets its account signals. Each read carries a profile generation; a result for an older generation is discarded. A run in another tab that started for the old profile finds the pointer changed under the lock and stops without committing.
- Every snapshot item and the commit are checked against the target `libraryId`; the runner re-reads `/api/me` and `activeUserId` immediately before committing and aborts if either changed.

### 4.4 Snapshot download, validation and commit

- `bootstrap/snapshot.ts` pulls pages through an injected `getPage`. Per page: `SnapshotPageSchema`; `libraryId` equals the target; later pages repeat the first `cursor`; item IDs strictly ascend across the snapshot; `next` equals the last item's ID or is `null`; an empty page must be the last. Each `data` is `JSON.parse`d and checked with its type's body schema. Guards: pages ≤ `sum(totals) + 1`; total `data` received ≤ 64 MiB. At the end, counts per type must equal `totals` exactly.
- `expired` (410) restarts from the first page, at most 3 times per run, then the run ends retryable. Any validation failure discards everything in memory and ends the run as `failed`; nothing has been written.
- **Body schemas (`src/shared/entities.ts`).** `z.looseObject`, known fields required and typed, unknown fields kept verbatim, reserved keys (`id`, `libraryId`, `revision`, `updatedAt`, `deletedAt`) rejected. A3's fields mirror A1's records: song `{ title (1–300), language | null, isFavorite, isDraft, isArchived }` (booleans), arrangement `{ songId, name, source }`, setlist `{ name }`, setlistEntry `{ setlistId, position, arrangementId, keyOverride | null, capoOverride | null }`, tag `{ label }`, songTag `{ songId, tagId }`. Dangling references are kept (SET-04: never silently remove an entry).
- `bootstrap/project.ts`: `{ ...body, id, libraryId, revision, updatedAt, deletedAt: null }`, booleans → `0 | 1`, derived index fields (`titleSort`, `normalizedLabel`: NFD, strip combining marks, `toLocaleLowerCase('en')`). Original text never changes.
- **Commit (`db/bootstrap-commit.ts`):** create the library database; one read-write transaction over every entity store, `meta`, `outbox` and `conflicts`: abort unless `meta.bootstrap` is absent and every store is empty; `bulkAdd` each type; re-count each store inside the transaction and abort unless counts equal `totals`; put `meta.bootstrap`. Any error rolls everything back. `QuotaExceededError` (along Dexie's `inner` chain) → `storage-full`; other errors → `failed`. Another tab having committed first → "already complete", not an error. Success is reported only after the transaction completes. A persisted `pagehide` during the commit lets IndexedDB abort or finish the transaction atomically; either way the next launch reads a consistent state.

### 4.5 Runner, triggers and states (`bootstrap/runner.ts`)

- **Single flight**, inside `navigator.locks.request('alabaster-enrollment', …)` when Web Locks exist. Without them the commit precondition still prevents a double write.
- **Enrollment run** (library not complete, no storage error, online): `getMe` → account decision → (if `deviceRegisteredAt` is null) `registerDevice` → download → re-check `getMe` and `activeUserId` → commit (creates the database) → re-read status. Retryable failures retry the run, device registration included.
- **Session check** (library complete, online): `getMe` only, to keep session and mismatch signals current. Never blocks the songbook.
- **Abort:** a persisted `pagehide` or an account switch aborts the run's fetches; an aborted run never commits; `pageshow` re-triggers.
- **Triggers:** launch (after the registry opens), `online`, `visibilitychange` → visible (throttled: enrollment 30 s, session check 5 min), **Try Again**, and the page load after **Sign In**. Nothing runs while `navigator.onLine` is false. `denied` stops automatic runs until relaunch or Try Again. No polling.
- **Signals** (transient Pinia `account` store): `session` ∈ `unknown | checking | signed-in | signed-out | blocked | denied | unreachable | offline`; `bootstrap` ∈ `idle | downloading (received/total) | retry-wait | failed | storage-full | no-library | server-error`; `mismatch` (signed-in email) or `null`; `profile` summary. **Ready offline** keeps its single A1 path: shell `verified` **and** library `complete`.

### 4.6 UI

- **Songbook line** (LibraryGate on Library/Drafts/Setlists, and Settings): one pure, exhaustive `songbookLine(signals, online) → CopyEntry`, first match wins: storage error (A1) → complete → offline (A1 copy) → denied → blocked → mismatch on an incomplete library → signed-out (**Sign In**) → no-library → downloading or retry-wait (progress; no Try Again while an automatic retry is pending) → unreachable after retries (**Try Again**) → server-error (**Try Again**) → storage-full (**Try Again**) → failed (**Try Again**) → A1's not-on-device line. Every `(state, online)` pair maps through `satisfies`.
- **Progress:** `DownloadProgress.vue` renders `readiness.downloading` with a native `<progress>` (`max` = total items, `value` = received; named by the same text), so no bare numbers appear in templates.
- **Content when complete:** LibraryGate shows A1's empty state when the relevant count is 0, otherwise `SavedCount` ("N songs / drafts / setlists are saved on this device"). Counts come from `db/library-counts.ts`: all songs, songs with `isDraft = 1` (index), all setlists. No song list (B2). An empty-state headline never appears when records exist.
- **Settings → Account** (`AccountSection.vue`, above Offline readiness): account email and **account ID** (the internal `user.id`, for the device checklist); then, when the library is complete: signed-out → the signed-out line + **Sign In**; denied → COPY's 403 line + **Try Again**; blocked → COPY's 403 line + **Sign In**; mismatch → the mismatch line + **Switch to …**. Incomplete libraries use the incomplete variants (§6). Nothing here blocks the songbook.
- **Sign In** is a top-level navigation to `/api/me` (outside the service worker). Access signs the user in and returns to `/api/me`, which answers `303 → /library` (§3.4); the reloaded app resumes. Offered only online; never automatic.
- **Switch dialog** (shadcn-vue AlertDialog: focus trapped, Escape cancels, initial focus on Cancel): the complete or incomplete body (§6); if the current profile's outbox is non-empty (impossible in A3, defended anyway) it adds the unsynced line. Confirm runs §4.3's switch.
- All strings through `t()`/`format()`; values are text interpolation, never `v-html`. 44 px targets; axe checks cover the new states.

## 5. Service worker and protected assets

A1 already precaches only manifest URLs, each fetched with `credentials: 'same-origin'` and sha384 `integrity` (install uses `cache: 'default'` or `'reload'` depending on the revisioned key; repairs use `'no-store'`), accepting only `200`, `basic`, not redirected, same-origin final URL and an allowed media type. It never caches a navigation's network response, never answers `/api` or `/cdn-cgi`, and requests the manifest with credentials (`useCredentials`). A3 changes no service-worker code unless a test in §9.4 shows a real gap; any such fix is made in this slice and listed in the PR.

## 6. Copy

New keys in `src/client/copy/en.ts`. **Approved** (verbatim from COPY.md; the catalog test checks them): `readiness.downloading` "Bringing your songs to this device…", `access.denied` "This account hasn’t been invited to Alabaster Notes. Contact the person who invited you." **Proposed** (drafts; Gemini 4 Neon's Voice & Copy pass refines them; the owner approves in the PR):

| Key | Draft |
| --- | --- |
| `enroll.signInToFinish` | Sign in to finish bringing your songbook to this device. |
| `enroll.noLibrary` | This account doesn’t have a songbook yet. Contact the person who invited you. |
| `enroll.unreachable` | Alabaster Notes can’t reach your songbook online right now. Try again in a moment. |
| `enroll.serverError` | Something went wrong on our side while bringing your songbook to this device. Try again in a moment. |
| `enroll.failed` | Your songbook couldn’t be brought to this device, so nothing was saved yet. Try again. |
| `enroll.storageFull` | This device doesn’t have enough free storage for your songbook. Free up some space, then try again. |
| `account.heading`, `account.email`, `account.id` | Account / Signed in to this device as {email} / Account ID: {id} |
| `account.signedOut` | You’re signed out on this device. Your songbook stays saved on this device. *(complete libraries only)* |
| `account.mismatch` | You’re signed in as {current}. The songbook saved on this device belongs to {owner}. |
| `account.mismatchIncomplete` | You’re signed in as {current}. This device started setting up {owner}’s songbook, but it isn’t downloaded yet. |
| `account.switchAction` | Switch to {current} |
| `account.switch.title` | Switch this device to {current}? |
| `account.switch.body` | {owner}’s songbook stays saved on this device and won’t change. To use it again, sign in as {owner} and switch back. |
| `account.switch.bodyIncomplete` | {owner}’s songbook hasn’t been downloaded to this device yet. You can switch back later by signing in as {owner}. |
| `account.switch.unsynced` | {owner} has edits that haven’t synced yet. They stay on this device. |
| `account.switch.confirm`, `action.signIn`, `action.cancel` | Switch Account / Sign In / Cancel |
| `saved.songs.one/.other`, `saved.drafts.one/.other`, `saved.setlists.one/.other` | 1 song is saved on this device. / {count} songs are saved on this device. (same pattern) |

Not used in A3, because each would be untrue before its feature exists: COPY.md's 401 line ("Sign in again to sync your latest changes…", C3), the 429/503 line ("…or export a backup anytime", C2/C3) and the Local Storage Full line ("Export a backup before…", C2). `format(key, params)` fills `{name}` placeholders; a unit test fails on a missing or extra placeholder.

## 7. Lint and build guards

- `no-restricted-syntax` via `lint/restrictions.ts` (fixtures in `lint-restrictions.test.ts`), one reconciled allow-list, all inside `src/client/db/`: the `create-or-open` literal in `factory.ts`, `open.ts`, `device-db.ts`, `bootstrap-commit.ts`; the `BOOTSTRAP_LIBRARY_CREATION` identifier in `factory.ts`, `open.ts`, `bootstrap-commit.ts`. A `Literal` matching `/x-test-identity|cf-access-jwt-assertion|cf-access-authenticated-user-email/i` is banned in `src/client/**` and `src/shared/**`.
- `fetch` in `src/client/**` outside `api/http.ts` and `sw/**` is banned as a bare global (`no-restricted-globals`) **and** as a member (`window.fetch`, `self.fetch`, `globalThis.fetch`, computed forms).
- `scripts/verify-build.ts` fails if any emitted file contains any of the three identity header names (case-insensitive).
- Zod `jitless` (A1) stays on.

## 8. Dependencies and tooling

No new runtime dependency. shadcn-vue's AlertDialog is copied in as source over the existing `reka-ui` 2.12.0. `pnpm-lock.yaml` is expected to stay unchanged; if the source needs a package, it is pinned by A1's 24-hour rule and listed in the PR.

## 9. Tests

### 9.1 Unit and component (Vitest; `fake-indexeddb`, jsdom)

- **Shared schemas:** device, snapshot query (both-or-neither, safe-integer cursor, 16-digit unsafe value rejected), page, each body type (unknown field kept, reserved key rejected, Unicode/Spanish text unchanged).
- **`classify`:** one case per row of §4.1, in order, including HTML `429`/`503` (with `Retry-After`) → retry, HTML `500`/`502` → server-error, `opaqueredirect`, `200 text/html`, non-envelope `401`, HTML `403` → blocked, each envelope code, JSON `409` → invalid, abort, timeout, `TypeError` online/offline. Fetch options asserted (`redirect: 'manual'`, `cache: 'no-store'`, no identity headers).
- **Retry:** delays with injected random/clock; cap of 3; `Retry-After` > 60 s ends the run.
- **Snapshot assembly:** multi-page success; duplicate ID; descending ID; `next` mismatch; empty non-final page; page/byte guards; wrong `libraryId`; cursor change; invalid body; unknown type; totals mismatch; 410 restart then success; 4 × 410 → retryable failure.
- **Commit:** success with read-back counts; injected failure mid-transaction leaves no database content and no `meta.bootstrap`; non-empty store or existing `bootstrap` → refused; `QuotaExceededError` → `storage-full`; second commit → already complete; capability required (create without it throws `CreationForbidden`, including through `ManagedDatabase` and `createDexie`).
- **Library status:** each library `DatabaseState` → its readiness mapping (`unavailable`/`blocked`/`newer-version` → storage error, not `incomplete`, and no run starts); read error while open → storage error; valid/invalid/mismatched `bootstrap` records.
- **Account and tabs:** every row of §4.3; switch writes profile + pointer atomically under the lock; a switch already done by another tab is a no-op; the previous library database is never opened for writing (spy) and keeps its records; channel message, visibility and pageshow re-reads; stale-generation results discarded.
- **Runner:** single flight; triggers and throttles; no run offline or under storage error; `denied` stops automatic runs; identity or pointer change before commit → no commit; persisted `pagehide` aborts fetches and no commit happens.
- **Readiness and copy:** `songbookLine` for every signal combination online/offline (`satisfies`); Ready offline only from `verified` + `complete`; `format` placeholders; approved strings equal COPY.md; complete vs. incomplete variants.
- **Components:** AccountSection states (including account ID); SwitchAccountDialog focus, Escape, confirm/cancel, both bodies; LibraryGate empty state vs. `SavedCount` per view; DownloadProgress accessible name.
- **Lint fixtures** for every rule in §7 (including `window.fetch`, `globalThis['fetch']`); `verify-build` fails on each planted header name.

### 9.2 Worker integration (A2 harness; production and preview bindings)

`tests/fixtures/d1/seed-content.sql` (local only, never in `drizzle/`) generates content with recursive CTEs: judy and alice each get 150 songs (Spanish titles with accents, 20 drafts), 150 arrangements, 3 setlists, 6 entries (one pointing at a missing arrangement), 4 tags, 8 song tags, 5 tombstoned songs, and a matching `sync_changes` row per entity; bob gets 3 songs; one library gets 12 bodies near 60 KiB of multi-byte, newline-heavy text.

- **Devices** D1–D7: create → 200, one row with the caller's `user_id`; same label → 200, `updated_at` unchanged; new label → updated; another user, same `deviceId` → their own row, the first unchanged; wrong content type, malformed JSON, oversized body (with and without `Content-Length`, and with a lying `Content-Length`), extra field, bad UUID, 61-char or control-character label → 400 and no row; cross-site `POST` → 403 `CROSS_SITE_REQUEST`; no JWT → 401; `X-Test-Identity` in production/preview → 401; unlinked identity → 403, nothing written (B11).
- **Snapshot** S1–S10: S1 empty library; S2 judy paged to completion — every live entity once, ascending, no tombstones, totals match, bodies pass the shared schemas, Unicode bytes unchanged; S3 pages ≤ 100 items; S4 the near-60 KiB library pages by the 256 KiB **byte** budget (≥ 1 item each; character count would differ); S5 a single body at the 64 KiB byte limit is allowed, one byte more is refused by D1; S6 the largest page's response stays under 600 KiB; S7 a `sync_changes` row inserted between pages → 410; S8 `cursor` > head → 400; S9 malformed or unsafe `cursor`, `cursor` without `after`, `after` without `cursor`, extra parameter → 400; S10 alice's library as judy, random UUID, deleted library → 404; all with `no-store` and A2 headers; mock header ignored in production/preview.
- **`/api/me` navigation:** navigate/document → 303 `Location: /library`; dave-style fresh user linked once (the updated `api.test.ts` case); disabled user (heidi) and a JWKS outage → 303; `fetch` shape → JSON as before; `401`, `500` and mismatched `Origin` → JSON.
- **Migrations:** `0001` applies after `0000` with the A2 upgrade harness (no existing row or value changes); tables, columns, PKs, FKs and checks as §3.1; D1 rejects a bad `entity_type`, `revision 0`, invalid JSON, a JSON array, data over 64 KiB **bytes**, a 61-char label, a bad `change_type`, an entity for a missing library; re-apply is a no-op; hashes and drift as A2.

### 9.3 Local-mock suite

Gains devices and snapshot happy paths for alice (mock never links or writes identity rows; device writes belong to the resolved user).

### 9.4 E2E (Playwright, Chromium, persistent profiles)

**Access simulator (`tests/e2e/support/access-proxy.ts`).** A loopback Node proxy in front of a real `wrangler dev --local` (mock flags; A2 `startWranglerDev` plus `seed-content.sql`) serving build A. It strips client-sent identity headers, rewrites `Host` and a same-origin `Origin` to the upstream origin (as Cloudflare's edge presents them), and keeps a session: **signed in as `<subject>`** (forwards everything and adds `X-Test-Identity` itself — the app never sends it); **signed out** (every request, including `/sw.js`, the manifest, icons, `/assets/*` and `/api/*`, gets `302` to a separate loopback "Access login" origin); **HTML page** (same-origin `200 text/html` sign-in page); **block** (`403 text/html`); **outage** (`503 text/html` with `Retry-After`). Modes can apply to all paths or to a path set (for example only `/api/*`, or one asset). It logs every request and supports one-shot faults (`503`, `410`). Playwright routing is not used, so service-worker requests are covered.

**Cache audit:** lists every CacheStorage entry and requires each to be either the attempt's completion marker (`/__alabaster/complete`, A1) or a build-A manifest cache key (revisioned keys included) whose stored bytes hash to that entry's integrity; nothing from the login origin, no `/api/*`, no HTML other than build A's `/`. **Request accounting:** browser-side requests are counted from the context (pages and the service worker), not only from the proxy.

- **E1 Enrollment:** fresh profile, signed in as alice → "Bringing your songs to this device…" with progress, then saved counts on Library, Drafts and Setlists; Settings shows **Ready offline**, the email and the account ID; IndexedDB holds exactly the snapshot (counts per store, one Spanish title byte for byte); the profile has `deviceRegisteredAt`; the log shows `/api/me`, one `POST /api/devices` (200) and ≥ 2 snapshot pages.
- **E2 Offline reload:** close; stop the proxy; relaunch the same profile offline → counts and **Ready offline**; the browser attempted **no** `/api/*` request; reload offline → same.
- **E3a Fresh and signed out:** `/library` → redirected to the login origin; no service worker registration, no caches, no IndexedDB databases created by the app.
- **E3b Session expires before enrollment finishes:** signed in for assets but `/api/*` in signed-out mode → the shell installs (`verified`), the songbook line asks to sign in, nothing is written to a library database; then all paths signed out and a relaunch → the cached app still opens with the same line; cache audit passes. **Sign In** → login origin; switch to signed in and continue to `/api/me` → `303` → `/library` → enrollment completes.
- **E3c Signed out during a real install and repair:** first visit signed in; while the worker installs, `/assets/<one chunk>` and the manifest are in signed-out mode, then HTML-page mode → that install fails and nothing is cached (the log shows the targeted requests); clear the fault → the next install completes. Then remove one entry from the published cache, set that asset to signed-out mode and press Try Again in Settings → the repair is refused, the app line stays incomplete, cache audit passes; clear the fault → Try Again repairs it.
- **E4 Session expired after enrollment:** relaunch online in signed-out, HTML-page and block modes in turn → songbook and **Ready offline** unchanged; Settings shows the signed-out line (block mode: the 403 line with Sign In); no automatic navigation; a service-worker update check fails harmlessly (log shows `/sw.js` was requested); cache audit passes each time.
- **E5 HTML interception on `/api` only** during enrollment → sign-in line, nothing cached, nothing written.
- **E6 Account switch:** alice complete; simulator → bob → mismatch line, alice's counts still shown; no snapshot request before confirming; Cancel → nothing changes; confirm → bob enrolls into his own database; alice's database still has every record; back to alice → mismatch → confirm → alice active with **no** snapshot request.
- **E7 Denied:** carol (disabled) → COPY's 403 line with Try Again; offline/online and visibility changes make **no** further `/api/me` requests; Try Again makes exactly one.
- **E8 Retries:** two one-shot `503 Retry-After: 1` on the first snapshot page → completes; outage mode (HTML `503`) → three attempts, then the unreachable line with Try Again (never a sign-in line), no library database.
- **E9 Snapshot restart:** a one-shot `410` on page 2 → restarts and completes with correct counts.
- **E10 Two tabs:** alice complete in tabs 1 and 2; simulator → bob; switch in tab 1 → tab 2 shows bob's state without a reload (channel), then after enrollment both show bob's counts; alice's database unchanged; tab 2 never starts a second snapshot for alice or bob while tab 1 holds the lock.
- **Existing specs, changed on purpose (AGENTS.md Verification Integrity):** `StaticServer` answers `/api/*` with a `401 AUTH_REQUIRED` envelope (a signed-out API) instead of `{"fixture":"reserved"}`; `offline.spec.ts` lines 37/39/60/130 and `updates.spec.ts` line 106 expect A3's line for that state online (`enroll.signInToFinish`) and A1's offline line offline; `offline.spec.ts` line 98 compares reserved requests excluding the app's own `GET /api/me` calls, which are asserted separately. `layout-a11y.spec.ts` adds axe checks for the sign-in, mismatch and dialog states. The A2 API spec is unchanged.

### 9.5 Commands

`pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm test:e2e` on the exact final revision, from a clean `dist/`, `.wrangler/` and `.e2e/`, with real output in the PR.

## 10. Risks

| Risk | Mitigation |
| --- | --- |
| iOS Home Screen apps keep their own cookies and storage, so the installed app may need its own sign-in and enrollment | Supported: enrollment runs wherever the app runs; `[Human Gate] A3` records it |
| Access's sign-in inside a standalone PWA may open an in-app browser and not return | Sign In is a plain top-level navigation to an in-scope URL that ends in `303 → /library`, including on denial and outages; Human Gate records it |
| Snapshot held in memory before the one write | 64 MiB cap (≈ 2.5× PRD §7's 5,000-chart estimate); larger libraries fail safely with Try Again |
| One large IndexedDB transaction on iOS | One `bulkAdd` per store; Human Gate records device behaviour |
| Free-plan Worker CPU and size on snapshot pages | Byte budget enforced in SQL; bodies never parsed on the server; ≤ 256 KiB of bodies per page; S6 bounds the response. Preview libraries are empty in A3, so device measurement waits for C3/Milestone D |
| Snapshot restarts could repeat while another device keeps writing (C3) | Not reachable in A3 (no content writes). C3 design input: build the snapshot from `changed_seq ≤ cursor` plus a catch-up pull |
| Web Locks or BroadcastChannel missing | Commit precondition prevents double writes; visibility/pageshow re-reads still bring tabs in line |
| No device cap | Only invited, active users can register; one write per enrollment; C3 can add a cap with device status |
| AUTH-06 not in any slice row of the PRD | Recorded here, in the README and in the PR as moved to C2 |

## 11. `[Human Gate] A3` — owner checklist (Pending)

Delivered as `docs/device-verification.md` and summarised at the bottom of the PR. Agents do not perform or claim any step. Record device model, OS version, browser, the Access challenge that actually ran, and the result for each step. Start with `unset CLOUDFLARE_ENV`. Every Wrangler command names `-c wrangler.json` and `--env preview` or `--env=""`.

**A. Deploy A3 to preview** (after this PR merges)
1. `wrangler d1 migrations apply DB --remote -c wrangler.json --env preview` → Wrangler names database `alabaster-notes-preview` (`b8396471-f35b-4466-8463-488780dff714`) and applies `0001_*` once.
2. `pnpm build && pnpm check:deploy-config && wrangler deploy -c wrangler.json --env preview` → bindings show `ENVIRONMENT: preview`, that database ID, and no `ALLOW_MOCK_AUTH`.
3. Signed out, `curl -i` `/`, `/sw.js`, `/manifest.webmanifest`, `/apple-touch-icon-180x180.png`, one `/assets/*` file and `/api/sync/snapshot` → an Access redirect or block page every time.

**B. iPhone, then iPad (iOS/iPadOS 27, Safari)**
1. Open the preview URL in Safari and sign in with Google → "Bringing your songs to this device…", then the songbook; Settings → Account shows your email and **account ID** (write it down); Offline readiness shows **Ready offline**.
2. Share → Add to Home Screen → record whether the Alabaster icon and name appear (icons and manifest are protected downloads; a generic icon means the download was refused).
3. Open the installed app. Record whether it asked you to sign in. Expected: it reaches **Ready offline** and Settings shows the **same account ID**.
4. `wrangler d1 execute DB --remote -c wrangler.json --env preview --command "SELECT label, created_at FROM devices"` → record how many rows exist and which step created each (do not assume Safari and the installed app share one).
5. Force-quit the installed app, turn on airplane mode, reopen → the songbook and **Ready offline**, no sign-in; open Library, Drafts, Setlists, Settings.
6. Airplane mode off. In Zero Trust revoke your sessions. Reopen → the songbook still shows; Settings shows the signed-out line; nothing redirects by itself. Force-quit, airplane mode on, reopen → still opens offline. Airplane mode off, tap **Sign In** → record where the sign-in page opens and whether you return to the app; expected: Library, signed in, same account ID.
7. Revoke sessions, sign in with OTP → same account ID; revoke, sign in with your passkey → same account ID. No mismatch line.
8. Second account: invite and provision a second address (A2 checklist steps 4 and 10). In Zero Trust revoke your sessions; reopen the installed app; tap **Sign In**; choose **One-time PIN** and enter the second address (record that OTP ran, not Google) → the mismatch line appears and your songbook stays; **Switch** → the second songbook downloads (its own account ID); revoke, Sign In with your own account, switch back → your songbook returns without a download. Then disable that address (A2 step 20 or 21).

**C. Mac (Safari web app).** Repeat B1, B3 (File → Add to Dock), B5 (Wi-Fi off) and B6.

**D. Production.** After preview passes: B-step commands with `--env=""`; Wrangler must name `alabaster-notes` (`c7ceeb69-6041-4d3e-951f-aab070995c87`) and `ENVIRONMENT: production`; repeat A1–A3 and B1–B7.

A3's code PR is complete with this gate Pending. Milestone D repeats it.

## 12. Delivery

- Branch `feat/a3-enrollment-bootstrap` from `main` `40ed32b`; commits `feat(a3): …` / `fix(a3): …`; no `Co-authored-by` or tool attribution.
- Voice & Copy pass (Gemini 4 Neon): §6 strings, README ("What Slice A3 adds", truthful; AUTH-06 → C2 noted), `docs/device-verification.md`, the `cloudflare-access-setup.md` step 13–14 update, and the PR summary.
- Draft PR, then the PR Council loop. No merge, no deploy, no remote migration by agents.

## 13. Assumptions for owner confirmation

- One library per account on a device: the first library `/api/me` lists. Choosing among several is P2.
- Online sign-out and remove-device (AUTH-06) move to C2 with backup export.
- Browser navigations to `GET /api/me` answer `303 → /library` (§3.4); `curl` still sees JSON.
- Proposed copy in §6 is approved through the PR.

## 14. Round 1 dispositions

| # | Finding (reviewers) | Disposition in rev 2 |
| --- | --- | --- |
| R1-1 | Non-JSON 429/503/5xx (Cloudflare HTML) treated as sign-in; 409 unmapped (Sol M, Neon M, Opus M) | **Accepted.** Ordered `classify()` with status before body shape; HTML block → `blocked`; 409 → `invalid` until C3 (§4.1, §9.1, E8) |
| R1-2 | E3 unreachable on a fresh signed-out profile; E4 does not exercise install/repair; audit rejects the completion marker; E2 counted at the proxy (Sol M, Neon M) | **Accepted.** E3a/E3b/E3c split; faults during a real install and a forced repair; audit allows the marker and revisioned keys; browser-side request counting (§9.4) |
| R1-3 | Account switch does not reach other tabs (Sol M) | **Accepted.** Lock-serialized switch, BroadcastChannel plus visibility/pageshow re-reads, generations, E10 (§4.3) |
| R1-4 | Byte budget reads 101 bodies; `length()` counts characters (Sol M, Opus m) | **Accepted.** Byte-based CHECK and budget, selection in SQL, 256 KiB, S4–S6 (§3.1, §3.3) |
| R1-5 | Library database errors collapsed into `incomplete`; no page lifecycle (Neon M, Opus M) | **Accepted.** Library state joins storage-error derivation; lifecycle-bound handle; suspend aborts the run (§4.2, §4.5) |
| R1-6 | Existing A1/A2 tests would break silently (Neon M, Opus m) | **Accepted.** Each change listed and justified (§3.4, §9.4) |
| R1-7 | `/api/me` navigation errors strand installed apps on JSON (Neon M, Opus m) | **Accepted.** 303 also on denial and outages (§3.4) |
| R1-8 | Untrue copy on incomplete mismatch and signed-out (Neon M, Opus m) | **Accepted.** Complete/incomplete variants; "stays saved"; no-active-profile case needs no prompt (§4.3, §6) |
| R1-9 | Creation before download; capability not forwarded to `createDexie`; Dexie outside `db/` (Sol m, Neon m, Opus m) | **Accepted.** `db/bootstrap-commit.ts`, creation at commit, capability through both calls, reconciled allow-list (§2, §4.2, §7) |
| R1-10 | Snapshot query gaps (Neon m) | **Accepted.** Both-or-neither; safe-integer cursor (§3.3) |
| R1-11 | Lint scope for `src/server/sync/` (Neon m) | **Accepted.** `src/server/db/snapshot.ts` (§2) |
| R1-12 | Progress copy, retry-wait vs Try Again, Drafts count source (Neon m) | **Accepted** (§4.6, §9.2 seed has drafts) |
| R1-13 | §5 cache-mode wording; checklist IDs, `--env=""`, B8 method, compare IDs, offline after expiry, device rows (Sol m, Neon m, Opus m) | **Accepted** (§5, §11). Sol's "measure the largest page on preview": preview libraries are empty in A3, so it is bounded by S6 and deferred to C3/Milestone D |
| R1-14 | `json_type`, all header names in verify-build, `window.fetch`, streamed body cap (Neon s, Opus s) | **Accepted** (§3.1, §3.2, §7) |
| R1-15 | AUTH-06 orphaned; storage-full copy; C3 restart starvation (Opus s) | **Accepted** (§1, §6, §10) |

## 15. Round 2 outcome and owner-approved binding amendments (build)

Round 2 reviewed rev 2 `92067d992b570ca2e6e37f79a33ef25aae2553faa12e94aea82c9832c4546506`: Sol 7/10 REVISE (3 Majors), Neon 9/10 APPROVE, Opus 9/10 APPROVE. The two-round cap is reached, so the Builder stopped before writing code. Every Round 2 finding was triaged as valid; the amendments below would resolve all of them. **On 2026-12-04 the owner approved them as binding and authorised the build** (A2 precedent: A2 PLAN §17). These amendments override the sections they name. The PR Council verifies them in code.

| # | Amendment (source) | Overrides |
| --- | --- | --- |
| C1 | **Tabs converge after commit, and download once.** Under the `alabaster-enrollment` lock, before any network call, the runner re-reads `activeUserId`, the profile and library status (re-opening the library handle) and returns early if complete. After a successful commit the tab posts `{ type: 'library-completed', libraryId }` on `alabaster-account`; peers re-open the library and re-read status and counts. A switching tab posts an abort request so another tab's run stops instead of holding the lock through a long download or retry-wait. E10: tab 2 shows `incomplete` before tab 1 commits, then bob's counts with no reload, focus change or second snapshot; **exactly one** snapshot download for bob across both tabs. (Sol M1, Neon m, Opus m) | §4.3, §4.5, §9.4 E10 |
| C2 | **Every Worker error on a `/api/me` navigation returns to the app.** For navigate + document requests without a mismatched `Origin`, `/api/me` answers `303 → /library` for success and for every error code except `CROSS_SITE_REQUEST`; `fetch`/`curl` keep A2's JSON. Produced in `app.onError` (route `/api/me`, navigation check, allowed code) and in the `/me` route for success, so errors thrown by `requireUser` are covered; `logEvent` still records the real code. Worker tests: navigation receiving a Worker `401` and a `500` → 303. B11 unchanged. (Sol M2, Opus m) | §2, §3.4, §9.2 |
| C3 | **One install fault per test.** E3c runs separate fresh-profile installs, each with exactly one faulted entry (the revisioned manifest in one, a chunk not otherwise requested in another), asserts that the faulted fetch reached the proxy and that no attempt was published; the signed-out repair case stays separate. (Sol M3) | §9.4 E3c |
| C4 | **`blocked` stops automatic runs** like `denied`; only Sign In, Try Again or relaunch run it; E4 block mode asserts no further `/api/me` after online/visibility changes. (Opus m) | §4.5, §9.4 E4 |
| C5 | **Storage Try Again and lifecycle cover the active library.** `retryStorage()` re-opens the active library handle when the registry is open and the library is not; `bindPageLifecycle` receives a delegating suspendable for the current active library; unit test: library `unavailable` → Try Again → recovers. (Neon m) | §4.2, §9.1 |
| C6 | **Account copy describes ownership, not a session.** `account.email` becomes an ownership line ("This device’s songbook: {email}", final wording in the Voice & Copy pass); the account ID sits under a small "For support" detail; complete-library denied/signed-out states lead with "Your songbook stays saved on this device"; Sign In hidden while offline; the Settings songbook line and AccountSection never show the same mismatch notice twice; A3-specific empty-state bodies replace A1 bodies that invite actions A3 lacks; E1 gates one snapshot page so progress is asserted deterministically. (Sol m, Neon m, Opus m/s) | §4.6, §6, §9.4 E1 |
| C7 | **Existing tests and docs changed on purpose, listed in full:** `tests/worker/support/statuses.ts` (+ `SNAPSHOT_EXPIRED`), `tests/worker/migrations.test.ts` exact table list, `offline.spec.ts` lines 37/39/92–98 (`/api` fixture bodies become the 401 envelope; `/cdn-cgi/x` keeps its fixture), `updates.spec.ts` 106, `tests/unit/db/data-rules.test.ts:154` (`readLibraryStatus` replaced), `tests/unit/db/lifecycle.test.ts:338–348` and the `createMode`/`testCreationCapability` lint fixtures (capability widened), `tests/worker/api.test.ts` dave case; `docs/cloudflare-access-setup.md` steps 13–15, 19, 20, 23 rewritten for the 303 (Settings → Account ID and the app's denied line, or `curl` for status codes). Each with a one-line justification in the PR. (Sol m, Neon m, Opus m) | §3.4, §9.4 |
| C8 | **Small corrections:** the empty-`libraries` check is evaluated first (no profile without a library); recovery test — profile present, library database missing → `incomplete`, re-download, no second device row; `cursor > head` checked before `head ≠ cursor`; E9's one-shot fault is the `SNAPSHOT_EXPIRED` JSON envelope; §11 uses `pnpm exec wrangler … --env=preview` / `--env=""`, adds A2's read-only `SELECT 1` target check before applying migrations, and §11 D says "A- and B-step Wrangler commands". (Opus s, Neon s) | §3.3, §4.3, §9, §11 |

## 16. Owner-approved amendment after PR Round 3

| # | Amendment (source) | Overrides |
| --- | --- | --- |
| D1 | **`POST /api/devices` names its songbook.** `DeviceRegisterRequestSchema` requires `libraryId` (`IdSchema`), and the route calls `requireOwnedLibrary` before any write: a library the signed-in user does not own (or that does not exist) is `404 LIBRARY_NOT_FOUND` and nothing is written. The client treats that answer mid-enrollment as a changed identity and goes back to `/api/me` once. Approved by the owner on 2026-12-04 after PR Round 3 (raised by Sol in PR Round 1; Opus asked for explicit owner acknowledgement). | §3.2 request schema |
