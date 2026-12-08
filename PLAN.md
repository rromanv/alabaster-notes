# Slice C3 — Incremental Sync & Conflict Recovery (`PLAN.md`)

**Revision:** Rev 5 (incorporates Plan Gate Round 1 `AM1`–`AM7`, Round 2 `AM8`–`AM12`, Round 3 `AM13`, and Round 4 `AM14`)  
**Branch:** `feat/c3-incremental-sync` (from `main` @ `6703f79`, `v0.2.0`)  
**Target Version:** `0.3.0` (`package.json`, Settings → About `v0.3.0 (<sha>)` / `v0.3.0-preview.<sha>`, annotated Git tag `v0.3.0` on production deploy)  
**PRD Coverage:** `SYN-01`, `SYN-02`, `SYN-03`, `SYN-04`, `SYN-05`, `SYN-06`, `SYN-07`, `OFF-05`, plus `EDT-08` (sync-conflict recovery & keep both as arrangements), `AUTH-05` & `AUTH-10` (sync auth/account isolation), `PERF-08` (no sync/prompts during performance)  
**Authoritative References:** `PRD.md`, `AGENTS.md`, `COPY.md`

---

## 1. Scope & Explicit Non-Goals

### In Scope
1. **Server Incremental Sync APIs & D1 Migration (`SYN-03`, `SYN-04`, `SYN-05`, `SYN-06`, `PRD §6.3–§6.4`, `AM1`, `AM7`, `AM8`, `AM10`):**
   - Forward-only Drizzle SQL migration (`drizzle/0002_c3_sync.sql`) + seeded upgrade fixture (`tests/fixtures/d1/upgrade-seed/0002_c3_sync.sql`, `AM7`) adding:
     - `applied_operations` table (`PRIMARY KEY (library_id, op_id)`) recording committed operation receipts (`entity_type`, `entity_id`, `revision`, `seq`, `deleted_at`, `created_at`) for strict server-side idempotency.
     - `library_sync_state` table (`PRIMARY KEY (library_id)`) holding BOTH monotonic `head_seq` AND bounded `min_cursor` (`0 <= min_cursor <= head_seq`) so change-log compaction can never drop the high-water mark to `0` (`AM1`).
     - Nullable `op_id TEXT` column on `sync_changes` plus unique index `sync_changes_library_op_unique(library_id, op_id)` (SQLite permits multiple `NULL` rows for legacy/seeded records).
     - Composite index `entities_library_changed_seq_idx(library_id, changed_seq)` for bounded, indexed incremental change pulls.
   - **Shared monotonic head across snapshot & sync (`AM1`):** Both `src/server/db/snapshot.ts` and `src/server/db/sync.ts` compute library head as `max(coalesce((SELECT max(seq) FROM sync_changes WHERE library_id = ?1), 0), coalesce((SELECT head_seq FROM library_sync_state WHERE library_id = ?1), 0))`.
   - **Tombstone & receipt retention policy (`AM1`):**
     - `entities` tombstones are **permanent in MVP** (never purged), so stale devices can never resurrect retired IDs (`SYN-06`).
     - Automatic background compaction/pruning does **not** run in production during C3. Two explicit server helpers (`compactSyncHistory` and `pruneAppliedOperations`) enforce atomic invariants for future operations and integration tests: `compactSyncHistory` clamps `newMin <= head` and preserves `head_seq` in `library_sync_state`; `pruneAppliedOperations` clears `sync_changes.op_id = NULL` in the **same D1 batch** as deleting pruned `applied_operations` rows, strictly preserving the invariant **`sync_changes.op_id IS NOT NULL` ⟺ `(library_id, op_id)` exists in `applied_operations`**.
   - **`POST /api/sync/push`**: authenticates via Cloudflare Access JWT (or dual-gated local mock auth) + `requireOwnedLibrary`, validates outer batch envelope (`1..25` ops, unique `opId`s within request, max `512_000` bytes), processes each operation atomically in a single D1 `batch()` SQLite transaction with optimistic revision preconditions, full parent-child orphan guards across `song`, `setlist`, `tag`, `arrangement`, `setlistEntry`, and `songTag` (`AM10`), explicit `NOT EXISTS (applied_operations)` + `EXISTS (sync_changes)` guards on every mutating statement (`AM8`), and deterministic per-operation SQLite constraint handling (`AM2`), returns mixed per-operation receipts (`accepted`, `already-applied`, `conflict` with authoritative server state + `conflictReason`, or `rejected` with stable error code), and monotonically updates `devices.last_sync_at` (`max(coalesce(last_sync_at, 0), ?now)`).
   - **`GET /api/sync/changes?libraryId=...&cursor=...`** (strictly read-only — zero D1 writes on `GET`, `AM1`): validates query parameters, enforces `requireOwnedLibrary`, reads `head`, `minCursor`, `candidateCount`, and `items` (with `LEFT JOIN sync_changes` for `lastOpId` and stored `data` preserved on `'delete'` items too, `AM2`/`AM3`) inside **ONE single D1 `batch()` read transaction** (`AM1`), rejects forged `cursor > head` (`400 VALIDATION_FAILED`), returns `410 CURSOR_EXPIRED` when `cursor < minCursor`, and returns bounded paginated changes (`CHANGES_PAGE_ITEMS = 100`, `CHANGES_PAGE_BYTES = 262_144`, at least 1 row per page) ordered by `changed_seq ASC`.
   - Stable HTTP error codes in `src/shared/errors.ts`: adds `CONFLICT` (`409`), `CURSOR_EXPIRED` (`410`), `UNPROCESSABLE_ENTITY` (`422`), `RATE_LIMITED` (`429`) alongside all existing codes, with `Retry-After: 30` on `RATE_LIMITED`, `AUTH_UNAVAILABLE`, and `SERVICE_UNAVAILABLE`.

2. **Client Foreground Sync Engine Extending A3 `AccountRuntime` (`SYN-01`–`SYN-07`, `OFF-05`, `AM2`–`AM5`, `AM8`–`AM12`):**
   - **Zero Dexie schema bump:** uses existing `LIBRARY_SCHEMA` v1 stores, persisting sync cursor/schedule/continuation metadata under `meta['sync']` (seeding initial cursor from `meta['bootstrap'].value.cursor`).
   - **Strict ownership, lock & cross-tab Performance Mode gates (`AM4`, `AM11`):**
     - Incremental sync requires exclusive cross-tab coordination (`navigator.locks` / `LOCK_NAME`); if Web Locks are absent, sync fails closed with a calm truthful notice rather than risking duplicate cross-tab `'in-flight'` claims.
     - Preserves lock ordering `LOCK_NAME` (exclusive across tabs for sync) → short-lived `PERFORMING_LOCK` + shared `ACCOUNT_LOCK` ONLY inside individual Dexie commit transactions (never held across `fetch()`, so local editing continues unimpeded).
     - **Race-safe cross-tab Performance gate (`AM11`, `AM13`, `AM14`):** Track a monotonic `#perfEndSeq` counter incremented on every `{ type: 'performance-ended' }` broadcast. Probe `PERFORMING_LOCK` via `tryAcquireExclusiveNamed(PERFORMING_LOCK, async () => true)` (treating `'unavailable'` as allowed so no-Web-Locks A3 session checks keep working; releasing immediately before `fetch()`) prior to **EVERY** individual automatic HTTP request launch — including `/api/me` initial & retry attempts inside `#meWithRetry`, each `POST /api/sync/push` batch, each `GET /api/sync/changes` page, and each `GET /api/sync/snapshot` page inside `downloadSnapshot` — and wrap **EVERY** short response-commit transaction (`applyPushReceipts`, `applyPullPage`, `reconcileFullSnapshot`) inside `tryAcquireExclusiveNamed(PERFORMING_LOCK, ...)` rechecking abort, `!resuming`, and `checkIdentity` inside the lock! Every probe and commit wrapper captures `seenPerfEnd = this.#perfEndSeq` **before** awaiting the lock; whenever a probe or commit returns `'busy'`, it aborts cleanly without mutating Dexie, marks `#deferredTrigger = 'outbox-changed'` (and `pullIncomplete = true` if pull had remaining pages), and if `this.#perfEndSeq !== seenPerfEnd` (meaning `performance-ended` arrived while the async lock check was in flight!) immediately replays the deferred trigger instead of missing the exit event.
     - Automatic sync triggers pause while `SwitchAccountDialog`, `RemoveLocalDataDialog`, or `BackupRestoreDialog` is open.
     - All automatic sync triggers (`launch`, `online`, `visible`, `pageshow`, `outbox-changed`, `retry-timer`, `sync-continuation`) are in `PERFORMANCE_SUPPRESSED`; entering `/perform/*` cancels pending debounce/retry timers immediately and defers sync until Performance Mode exits.
   - **Strict head-op outbox, ambiguous-send protection, & post-pruning replay (`AM2`, `AM8`, `AM9`):**
     - Only the lowest-`seq` (head) row for an entity is eligible for push; any `'failed'` head row or open conflict blocks the entire entity; unsent (`attempts === 0`) parent `'delete'` ops wait until all child ops (`arrangement`, `setlistEntry`, `songTag`) settle and block if any child conflicts (already-attempted `attempts >= 1` parent rows are never blocked by the parent hold so the unknown-outcome pull barrier can never deadlock, `AM10`).
     - Batch rows are marked `'in-flight'` (`attempts += 1`, preserving `opId`) BEFORE `fetch()`. Entire receipt responses are validated against the claimed batch before mutating Dexie; late receipts for no-longer-claimed rows are no-ops.
     - On `'accepted'` / `'already-applied'`: updates `record.revision` WITHOUT incrementing `localRev` (so `ChartEditorView` never falsely pauses autosave while typing during an upload) and rebases ONLY unsent (`status === 'pending' && attempts === 0`) follow-up rows whose `baseRevision === op.baseRevision`.
     - **Post-pruning replay fallback (`AM8`):** compares the server body against the **immutable body sent with `op` (`op.mutation.body`)** (never the current local record!), settling ONLY `op` through the normal acknowledgement path and rebasing any unsent follow-up edit `B` cleanly.
     - **Unknown-outcome pull barrier (`AM2`):** Never run pull or full-snapshot reconciliation while any pushable outbox row has `attempts >= 1` and no receipt; additionally match `ChangeItem.lastOpId` against local outbox `opId`s so dropped responses or mid-push aborts never create false self-conflicts.
     - **Deterministic `Discard` reload (`AM9`, `AM13`):** For local-only (`baseRevision === null`) rejected items, **Delete Local Copy** tombstones the unaccepted item (cascading children via `song` → `arrangement`+`songTag`, `setlist` → `setlistEntry`, `tag` → `songTag`) and deletes **ALL** outbox rows for that entity (and cascade-tombstoned children) so no already-queued follow-up edit can recreate it on the server. For previously synced (`baseRevision !== null`) rejected items, **Discard & Reload Latest** deletes **ALL** currently queued outbox rows for `(entityType, entityId)` (clearly stated in `ConfirmDialog`) and records the key in `meta['sync'].discardedKeys` + `resyncRequired = true`; push holds any subsequent edit to `discardedKeys` until `reconcileFullSnapshot` either force-replaces at equal revision (checking parent-child guards before tombstoning an absent key!) or, if a brand-new edit was queued *after* Discard, advances BOTH `localRec.revision` and that edit's `baseRevision` to the snapshot revision.
   - **Full parent/child conflict preservation, atomic child cleanup & live preconditions (`AM3`, `AM10`):**
     - Keeps conflicting outbox rows (`status: 'failed', lastErrorCode: 'CONFLICT'`) until explicit resolution (`AGENTS.md`), ensuring `SwitchAccountDialog` and `RemoveLocalDataDialog` always warn about unsynced/conflicted edits.
     - Never auto-drops a pending delete or auto-resolves a conflict on pull/snapshot without an explicit receipt (`lastOpId` match or push receipt).
     - Both `writes.ts` and `backup-operations.ts` refresh `conflict.local` (and `exportFullBackup` prefers live local bodies for open conflicts); `ConflictReviewDialog` compares/resolves against the LIVE local record with strict optimistic preconditions (`expectedLocalRev`, `expectedLocalDeleted`, `expectedRemoteRevision` → `{ kind: 'changed' }`).
     - Covers all 6 entity types (`song`, `arrangement`, `setlist`, `setlistEntry`, `tag`, `songTag`) across live-vs-live, local-edit-vs-remote-delete, local-delete-vs-remote-edit, `parent-deleted`, and `live-children` without ever creating invisible orphans or resurrecting tombstones.
     - **Atomic child cleanup (`AM10`):** **Save as New** and **Keep Deleted** on a parent conflict atomically clean up the original dependent children, their outbox entries, and their open conflicts in the same Dexie transaction; **`live-children`** conflicts offer **Keep Song/Setlist/Tag** (restoring the parent live so the musician sees the newly synced children before deciding to delete!) rather than a looping single-entity delete.
     - Always stores valid portable body objects in both `conflict.local` and `conflict.remote` plus optional `localDeleted`/`remoteDeleted` metadata in C2 `backup.json#openConflicts` (noting clearly that ZIP backups archive open conflicts for inspection while C2 restore applies live songbook items).
   - **Exhaustive HTTP error, `Retry-After`, validation stop, and budget continuation (`AM5`, `AM12`):**
     - Persisted `meta['sync'].nextRetryAt` is written on ANY `429`/`503` (including `#sessionCheck` `/api/me` retries/exhaustion!, `AM13`), checked **before** any automatic session (`#sessionCheck`) or sync request, and disables manual **Sync Now** until the `Retry-After` window elapses (`AM12`, with a one-shot UI timer in `SyncSection.vue` re-enabling **Sync Now** once `Date.now() >= nextRetryAt`), pausing immediately when `Retry-After > 60s` (`src/client/api/retry.ts:18`).
     - Whole-request `400`/`422` persists failed/validation stop (zero automatic retries); unexpected whole-request `409` releases the claimed batch as retryable WITHOUT acknowledging ops and respects the unknown-outcome pull barrier (never pulling while attempted ops remain unsettled!), surfacing `'error'` with **Try Again** (`AM12`); `401`/Access redirect enters auth-required; `403 ACCESS_DENIED` stops retries; non-envelope `403` enters blocked; `404 LIBRARY_NOT_FOUND` triggers `#sessionCheck` for mismatch/no-library; `410 CURSOR_EXPIRED` (distinct from `410 SNAPSHOT_EXPIRED`) triggers full-snapshot reconciliation.
     - Hitting push/pull cycle caps sets `pullIncomplete = true` (when `hasMore === true`), omits updating `lastSyncedAt`, prevents `'up-to-date'` status (`AM12`), and schedules a gated `'sync-continuation'`.

3. **Explicit `OFF-05` Sync Status & Conflict Recovery UI (`OFF-05`, `SYN-02`, `SYN-05`, `EDT-08`, `COPY.md`, `AM6`, `AM12`):**
   - Exhaustive 14-state `SyncStatus` precedence table in `src/client/sync/state.ts` guaranteeing strict Truthful Reassurance (`COPY.md:14–21`).
   - **Settings → Sync (`SyncSection.vue`, shown when `library.session !== null`):** truthful `OFF-05` status, `Last synced`, registered device label (exposed via `ProfileSummary`), **Sync Now** button, **Review Conflicts** CTA, and rejected-operation recovery list (Edit item link, `#backup-heading` focusable jump link with `tabindex="-1"`, Retry, and Discard behind an accessible `ConfirmDialog`). Gated with `:inert="readiness.resuming"`.
   - **Non-disruptive Conflict Banner & lazy `ConflictReviewDialog.vue`:** strictly suppressed in Performance Mode (`!isPerformance`, auto-closed on route transition, zero sync `LiveRegion` announcements during performance), gated on `readiness.resuming` (keeping Cancel/Done/Escape interactive), suppresses `AppShell`'s conflict banner on `SongView` whenever every open conflict belongs to that song, resets `account.conflictDialogOpen = false` on chunk-load error, and restores focus after resolving the last conflict.

4. **SemVer `0.3.0`, Bundle Hygiene & Docs:**
   - Bump `package.json` to `0.3.0` (Settings → About `v0.3.0 (<sha>)`).
   - Extract `fitArrangementNameForBody` into `src/client/db/library/fit-name.ts` so `sync-operations.ts` stays free of C2 backup schemas; add `src/client/sync/**/*.ts` to ESLint `app/client-light-engine`; wrap lazy `ConflictReviewDialog.vue` with `isChunkLoadError` → `readiness.reportChunkFailure()`.
   - Update `README.md` (document `0002_c3_sync.sql`, first-sync upgrade backup recommendation, and sync behavior) and add Section H to `docs/device-verification.md` (Milestone D physical multi-device checks + first-sync backup note).

### Explicit Non-Goals (Out of Scope for C3)
- User-visible revision history timeline (`EDT-10`, P1), OCR/scanning, Bluetooth page turners, Spanish UI, shared libraries (`P1`/`P2`).
- Background Sync API (`SyncManager`) or WebSockets/SSE push (`SYN-02` / `$0` no-DO constraint).
- Syncing device-local `preferences` (remain local per `PRD §6.3`; C2 backups carry portable preferences).
- Automatic background D1 compaction/pruning in production or automatic remote schema push.
- Physical iPhone/iPad/Mac multi-device verification → **Milestone D `[Human Gate]`** (documented in `docs/device-verification.md` §H).

---

## 2. Database & API Contracts

### 2.1 Server D1 Schema Additions (`src/server/db/schema.ts`, `drizzle/0002_c3_sync.sql`, `tests/fixtures/d1/upgrade-seed/0002_c3_sync.sql`)
All changes are strictly additive (`CREATE TABLE`, `ALTER TABLE ... ADD COLUMN`, `CREATE INDEX` / `CREATE UNIQUE INDEX`) and comply with `scripts/check-migrations.ts`, `scripts/check-deploy-config.ts`, and `tests/worker/upgrade.test.ts`:

1. **`sync_changes`** (existing table):
   - `ALTER TABLE sync_changes ADD COLUMN op_id text;`
   - `CREATE UNIQUE INDEX sync_changes_library_op_unique ON sync_changes (library_id, op_id);` (permits multiple legacy `NULL` rows per library while enforcing uniqueness for non-null `(library_id, op_id)`).
2. **`entities`** (existing table):
   - `CREATE INDEX entities_library_changed_seq_idx ON entities (library_id, changed_seq);`
3. **`applied_operations`** (new table):
   - `library_id TEXT NOT NULL REFERENCES libraries(id) ON DELETE RESTRICT`
   - `op_id TEXT NOT NULL`
   - `entity_type TEXT NOT NULL` (`CHECK IN ('song','arrangement','setlist','setlistEntry','tag','songTag')`)
   - `entity_id TEXT NOT NULL`
   - `revision INTEGER NOT NULL` (`>= 0`; `0` represents an idempotent no-op delete of a never-synced `baseRevision: null` entity)
   - `seq INTEGER NOT NULL` (`>= 0`)
   - `deleted_at INTEGER` (nullable)
   - `created_at INTEGER NOT NULL`
   - `PRIMARY KEY (library_id, op_id)`
   - `INDEX applied_operations_library_created_idx (library_id, created_at)`
4. **`library_sync_state`** (new table):
   - `library_id TEXT PRIMARY KEY REFERENCES libraries(id) ON DELETE RESTRICT`
   - `head_seq INTEGER NOT NULL DEFAULT 0` (`CHECK (head_seq >= 0)`)
   - `min_cursor INTEGER NOT NULL DEFAULT 0` (`CHECK (min_cursor >= 0 AND min_cursor <= head_seq)`)
   - `updated_at INTEGER NOT NULL`
5. **Seeded upgrade fixture (`tests/fixtures/d1/upgrade-seed/0002_c3_sync.sql`, `AM7`):**
   - Inserts valid non-`NULL` rows into `applied_operations`, `library_sync_state`, and `sync_changes` (with non-`NULL` `op_id`) alongside `0001_a3_enrollment.sql`'s existing multiple `NULL` `op_id` rows to prove forward-only migration safety.

### 2.2 Shared Zod Contracts (`src/shared/api/sync.ts` & `src/shared/errors.ts`)
- **Error codes added to `src/shared/errors.ts`:** `CONFLICT` (`409`), `CURSOR_EXPIRED` (`410`), `UNPROCESSABLE_ENTITY` (`422`), `RATE_LIMITED` (`429`). `src/server/http/errors.ts` sets `Retry-After: 30` on `RATE_LIMITED`, `AUTH_UNAVAILABLE`, and `SERVICE_UNAVAILABLE`.
- **Bounds (`src/shared/api/sync.ts`):**
  - `PUSH_MAX_OPERATIONS = 25` (each per-op `batch()` counts as 1 invocation query against D1's 50-query invocation cap).
  - `PUSH_MAX_REQUEST_BYTES = 512_000` (client targets `<= 262_144` bytes per batch, min 1 op; shrinks to `<= 5` ops on consecutive `503`s to stay within Worker CPU limits).
  - `CHANGES_PAGE_ITEMS = 100`, `CHANGES_PAGE_BYTES = 262_144`.
- **`POST /api/sync/push`:**
  - Request (`PushRequestSchema`): `{ libraryId: IdSchema, deviceId: IdSchema, operations: z.array(PushOperationSchema).min(1).max(25) }` with unique `opId`s within the request (duplicate `opId`s inside one request → `400 VALIDATION_FAILED`). Per-operation `mutation.body` schema + exact serialized UTF-8 byte length (`2..65_536`) validation runs per op so one bad op returns a per-operation `'rejected'` receipt without aborting valid sibling ops in a mixed batch.
  - Response (`PushResponseSchema`, HTTP `200`):
    ```ts
    {
      libraryId: IdSchema,
      serverTime: z.number().int().nonnegative(),
      head: CursorSchema,
      receipts: z.array(PushReceiptSchema) // exact 1:1 order with request operations
    }
    ```
    where `PushReceiptSchema` is a discriminated union on `status`:
    - `accepted`: `{ opId, status: 'accepted', entityType, entityId, revision: number | null, seq: CursorSchema | null, updatedAt: number, deletedAt: number | null }`
    - `already-applied`: `{ opId, status: 'already-applied', entityType, entityId, revision: number | null, seq: CursorSchema | null, deletedAt: number | null }`
    - `conflict`: `{ opId, status: 'conflict', entityType, entityId, conflictReason: z.enum(['revision-mismatch', 'deleted', 'live-children', 'parent-deleted']), serverRevision: number | null, serverUpdatedAt: number, serverDeletedAt: number | null, serverData: string }` (`serverRevision` is `null` when a brand-new child fails `parent-deleted` and has no existing child row on the server, `AM10`!)
    - `rejected`: `{ opId, status: 'rejected', entityType, entityId, code: z.enum(['VALIDATION_FAILED', 'NOT_FOUND', 'UNPROCESSABLE_ENTITY']) }`
- **`GET /api/sync/changes` (strictly read-only):**
  - Query (`ChangesQuerySchema`): `{ libraryId: IdSchema, cursor: CursorSchema }` (repeated query params rejected via `singleValues`).
  - Errors: `400 VALIDATION_FAILED` (bad query or `cursor > head`), `404 LIBRARY_NOT_FOUND`, `410 CURSOR_EXPIRED` (`cursor < minCursor`).
  - Response (`ChangesResponseSchema`, HTTP `200`):
    ```ts
    {
      libraryId: IdSchema,
      cursor: CursorSchema,      // lastItem.seq when hasMore === true, else head (all read in one D1 batch)
      head: CursorSchema,
      hasMore: z.boolean(),
      items: z.array(ChangeItemSchema)
    }
    ```
    where `ChangeItemSchema` is `{ type: EntityType, id: IdSchema, revision: number, seq: CursorSchema, updatedAt: number, deletedAt: number | null, changeType: 'upsert' | 'delete', data: string, lastOpId: IdSchema | null }` (`data` always carries the stored valid JSON body object, including for tombstones).

### 2.3 Atomic D1 Push, Pull & Retention Execution (`src/server/db/sync.ts`)
1. **Atomic Single-Batch Push Per Operation (`AM1`, `AM2`, `AM8`, `AM10`):**
   - **Pre-batch per-op validation:** For `'put'`, validate `mutation.body` via `ENTITY_BODY_SCHEMAS[entityType]`, serialize once (`const serialized = JSON.stringify(parsed.data)`), verify `utf8Bytes(serialized)` is `2..65_536`. On failure, immediately emit `{ status: 'rejected', code: 'VALIDATION_FAILED' }`.
   - **Explicit multi-statement transaction guard (`AM8`):** Because `pruneAppliedOperations` clears `sync_changes.op_id = NULL` atomically with deleting `applied_operations`, a `sync_changes` row with `op_id = ?opId` exists **if and only if** either (a) `(library_id, op_id)` already exists in `applied_operations`, OR (b) Stmt 1 just inserted it in this exact batch transaction! Therefore, **EVERY** mutating case (Create, Update, Delete) places **BOTH** `AND NOT EXISTS (SELECT 1 FROM applied_operations WHERE library_id = ?1 AND op_id = ?opId)` AND `AND EXISTS (SELECT 1 FROM sync_changes WHERE library_id = ?1 AND op_id = ?opId)` on **BOTH Stmt 2 (`entities` insert/update) AND Stmt 3 (`library_sync_state` upsert)**, and runs Stmt 4 (`INSERT INTO applied_operations ... FROM sync_changes WHERE library_id = ?1 AND op_id = ?opId AND NOT EXISTS (applied_operations)`) LAST among mutations!
   - **Full parent-child guards (`AM10`):**
     - **Child `'put'` (`arrangement` → `songId` [`song`], `setlistEntry` → `setlistId` [`setlist`], `songTag` → `songId` [`song`] & `tagId` [`tag`]):** Stmt 1 requires the referenced parent(s) to exist live with matching entity type (`EXISTS (SELECT 1 FROM entities p WHERE p.library_id = ?1 AND p.entity_id = ?parentId AND p.entity_type = ?parentType AND p.deleted_at IS NULL)`). Precedence on failure (`AM13`, `AM14`): `already-applied` → `parent-deleted` (parent row exists with matching type and `deleted_at IS NOT NULL`, returning `serverRevision = existingChild?.revision ?? null`, `serverDeletedAt = existingChild?.deletedAt ?? parent.deletedAt`, `serverUpdatedAt = existingChild?.updatedAt ?? parent.updatedAt`, `serverData = existingChild?.data ?? serialized`) → `rejected` (`NOT_FOUND` when referenced parent does not exist on server) → `deleted` (child itself tombstoned) → `revision-mismatch`.
     - **Parent `'delete'`:**
       - `song` delete requires `AND NOT EXISTS (SELECT 1 FROM entities c WHERE c.library_id = ?1 AND c.entity_type IN ('arrangement', 'songTag') AND c.deleted_at IS NULL AND json_extract(c.data, '$.songId') = ?entityId)`.
       - `setlist` delete requires `AND NOT EXISTS (SELECT 1 FROM entities c WHERE c.library_id = ?1 AND c.entity_type = 'setlistEntry' AND c.deleted_at IS NULL AND json_extract(c.data, '$.setlistId') = ?entityId)`.
       - `tag` delete requires `AND NOT EXISTS (SELECT 1 FROM entities c WHERE c.library_id = ?1 AND c.entity_type = 'songTag' AND c.deleted_at IS NULL AND json_extract(c.data, '$.tagId') = ?entityId)`.
       - If any live child exists, Stmt 1 inserts 0 rows and returns `'conflict'` with `conflictReason: 'live-children'` and the parent's authoritative live row!
   - **4 Operation Cases (each 1 `d1Db.batch()`):**
     - **Create (`put`, `baseRevision: null`):**
       - Stmt 1: `INSERT INTO sync_changes (..., revision=1, change_type='upsert', op_id=?opId) SELECT ... WHERE NOT EXISTS (applied_operations) AND NOT EXISTS (entities) AND <parent-live> RETURNING seq`
       - Stmt 2: `INSERT INTO entities (...) SELECT ..., sc.seq, ... FROM sync_changes sc WHERE sc.library_id=?1 AND sc.op_id=?opId AND NOT EXISTS (applied_operations) AND NOT EXISTS (entities)`
       - Stmt 3: `INSERT INTO library_sync_state (library_id, head_seq, min_cursor, updated_at) SELECT ?1, sc.seq, 0, ?now FROM sync_changes sc WHERE sc.library_id=?1 AND sc.op_id=?opId AND NOT EXISTS (applied_operations) ON CONFLICT(library_id) DO UPDATE SET head_seq = max(head_seq, excluded.head_seq), updated_at = max(updated_at, excluded.updated_at)`
       - Stmt 4: `INSERT INTO applied_operations (...) SELECT ..., 1, sc.seq, NULL, ?now FROM sync_changes sc WHERE sc.library_id=?1 AND sc.op_id=?opId AND NOT EXISTS (applied_operations)`
       - Stmt 5–6: read `applied_operations`, `entities` (and parent row if child).
     - **Update (`put`, `baseRevision: R >= 1`):**
       - Stmt 1: conditional `INSERT INTO sync_changes (..., rev=R+1, 'upsert', op_id)` guarded by `NOT EXISTS (applied_operations)` AND `EXISTS (entities WHERE entity_type=? AND revision=R AND deleted_at IS NULL)` AND `<parent-live>` `RETURNING seq`.
       - Stmt 2: `UPDATE entities SET revision=R+1, data=?serialized, changed_seq=(SELECT seq FROM sync_changes WHERE library_id=?1 AND op_id=?opId), updated_at=?now WHERE library_id=?1 AND entity_id=?entityId AND entity_type=?entityType AND revision=R AND deleted_at IS NULL AND NOT EXISTS (applied_operations) AND EXISTS (sync_changes WHERE op_id=?opId)`.
       - Stmt 3: `library_sync_state` upsert guarded by `EXISTS (sync_changes WHERE op_id)` AND `NOT EXISTS (applied_operations)`.
       - Stmt 4: `INSERT INTO applied_operations` guarded by `EXISTS (sync_changes WHERE op_id)` AND `NOT EXISTS (applied_operations)`.
       - Stmt 5–6: read `applied_operations`, `entities` (and tombstoned parent if child).
     - **Delete (`delete`, `baseRevision: null`):**
       - Conditional `INSERT INTO applied_operations (revision=0, seq=0, deleted_at=?now)` guarded by `NOT EXISTS (applied_operations)` AND `NOT EXISTS (entities)`; read `applied_operations` & `entities`. If existing entity is tombstoned with matching `entityType` → record idempotent receipt (`'accepted'`); if live → `'conflict'` (`'revision-mismatch'`).
     - **Delete (`delete`, `baseRevision: R >= 1`):**
       - Stmt 1: conditional `INSERT INTO sync_changes (..., rev=R+1, 'delete', op_id)` guarded by `NOT EXISTS (applied_operations)` AND `EXISTS (entities WHERE entity_type=? AND revision=R AND deleted_at IS NULL)` AND `<no-live-children>` `RETURNING seq`.
       - Stmt 2: `UPDATE entities SET revision=R+1, changed_seq=(SELECT seq FROM sync_changes WHERE library_id=?1 AND op_id=?opId), updated_at=?now, deleted_at=?now WHERE library_id=?1 AND entity_id=?entityId AND entity_type=?entityType AND revision=R AND deleted_at IS NULL AND NOT EXISTS (applied_operations) AND EXISTS (sync_changes WHERE op_id=?opId)`.
       - Stmt 3: `library_sync_state` upsert guarded by `EXISTS (sync_changes WHERE op_id)` AND `NOT EXISTS (applied_operations)`.
       - Stmt 4a: `INSERT INTO applied_operations` from `sync_changes` (for newly deleted live row) guarded by `NOT EXISTS (applied_operations)`.
       - Stmt 4b: `INSERT INTO applied_operations` copying `(e.revision, e.changed_seq, e.deleted_at)` from `entities e` WHERE `e.library_id=?1 AND e.entity_id=?entityId AND e.entity_type=?entityType AND e.deleted_at IS NOT NULL AND NOT EXISTS (applied_operations)` (idempotent delete-on-tombstone convergence without mutating `entities` or `sync_changes`!).
       - Stmt 5–6: read `applied_operations`, `entities`, and live-child existence flag.
   - **Replay binding (`AM1`):** Pre-existing `applied_operations` row returns `'already-applied'` ONLY when `row.entityType === op.entityType && row.entityId === op.entityId`; else `'rejected'` (`VALIDATION_FAILED`).
   - **Constraint error isolation (`AM2`):** Catch deterministic SQLite constraint errors (`SQLITE_CONSTRAINT*`) per op → `{ status: 'rejected', code: 'UNPROCESSABLE_ENTITY' }`.
   - **Post-batch device & head batch:** Monotonic `UPDATE devices SET last_sync_at = max(coalesce(last_sync_at, 0), ?now), updated_at = max(updated_at, ?now) WHERE user_id = ?userId AND id = ?deviceId` (only when >= 1 op was `accepted` or `already-applied`) + `HEAD_SQL`.
2. **Atomic Single-Batch Pull (`GET /api/sync/changes`, `AM1`):**
   - Runs 4 read-only statements in ONE `d1Db.batch(...)`: `HEAD_SQL`, `MIN_CURSOR_SQL`, `COUNT_SQL` (`LIMIT 101`), and `PAGE_SQL` (windowed byte/item cap + `LEFT JOIN sync_changes sc ON sc.seq = e.changed_seq` selecting `sc.op_id AS lastOpId` and `e.data AS data`).
   - `cursor > head` → `400 VALIDATION_FAILED`; `cursor < minCursor` → `410 CURSOR_EXPIRED`.
   - `hasMore = candidateCount > items.length`; `nextCursor = hasMore ? String(items.at(-1)!.seq) : String(head)`.
3. **Retention & Compaction Helpers (`src/server/db/sync.ts`, `AM1`):**
   - `compactSyncHistory(db, libraryId, requestedMinCursor, now)`: single D1 batch clamping `effectiveMin = min(requestedMinCursor, currentHead)`, upserting `library_sync_state` (`head_seq = max(head_seq, currentHead)`, `min_cursor = max(min_cursor, effectiveMin)`), deleting `sync_changes WHERE library_id = ?1 AND seq < ?effectiveMin` and matching `applied_operations WHERE library_id = ?1 AND seq > 0 AND seq < ?effectiveMin`.
   - `pruneAppliedOperations(db, libraryId, olderThanMs)`: single D1 batch running `UPDATE sync_changes SET op_id = NULL WHERE library_id = ?1 AND op_id IN (SELECT op_id FROM applied_operations WHERE library_id = ?1 AND created_at < ?2)` AND `DELETE FROM applied_operations WHERE library_id = ?1 AND created_at < ?2`.

---

## 3. Client Architecture, Sync Engine & Conflict Recovery

### 3.1 HTTP Error Classification (`src/client/api/http.ts`, `src/client/api/endpoints.ts`, `AM5`)
- Extend `ApiOutcome<T>` with `{ readonly kind: 'conflict' }` (HTTP `409`), `{ readonly kind: 'validation' }` (HTTP `400`/`422`), and `{ readonly kind: 'cursor-expired' }` (HTTP `410` with `code === 'CURSOR_EXPIRED'`, keeping `'expired'` exclusively for `410 SNAPSHOT_EXPIRED`).
- Preserve all existing classifications (`opaqueredirect`/3xx/2xx non-JSON/`401` → `'auth-required'`, `403 ACCESS_DENIED` → `'denied'`, `403` non-envelope → `'blocked'`, `404 LIBRARY_NOT_FOUND` → `'no-library'`, `429`/`503` → `'retry'` with `Retry-After`, `>= 500` → `'server-error'`, network → `'offline'`/`'retry'`, abort → `'aborted'`).
- Add `pushSyncBatch(http, body, signal)` and `getSyncChanges(http, query, signal)` to `src/client/api/endpoints.ts`.

### 3.2 Client Local Sync Storage (`src/client/db/library/sync-operations.ts`, `fit-name.ts`, `writes.ts`, `backup-operations.ts`, `AM2`, `AM3`, `AM8`–`AM10`)
- Extract `fitArrangementNameForBody` & `draftFitsArrangementBody` into `src/client/db/library/fit-name.ts` (re-exported by `src/client/backup/schema.ts`).
- **Additive optional fields on `ConflictRecord` (`src/client/db/records.ts`):** `localDeleted?: boolean`, `remoteDeleted?: boolean`, `remoteRevision?: number | null`, `remoteUpdatedAt?: number`, `remoteDeletedAt?: number | null`, `localUpdatedAt?: number`, `conflictReason?: 'revision-mismatch' | 'deleted' | 'live-children' | 'parent-deleted'`.
- **Backup fidelity (`AM3`, `AM10`):** Add optional `localDeleted?: boolean` and `remoteDeleted?: boolean` to `BackupOpenConflictSchema` (`src/client/backup/schema.ts`), and have `exportFullBackup` (`src/client/backup/archive.ts`) prefer the current live local record body (falling back to `conflict.local`) when projecting open conflicts. Both `writes.ts` and `backup-operations.ts` also refresh `conflict.local`, `localDeleted`, and `localUpdatedAt` whenever they mutate an entity that has an `'open'` conflict.
- **`meta['sync']` (`SyncMetaRecordSchema`):**
  ```ts
  {
    key: 'sync',
    libraryId: IdSchema,
    value: {
      userId: IdSchema,
      cursor: CursorSchema,
      lastSyncedAt: number | null,
      lastAttemptAt: number | null,
      consecutiveFailures: number,
      nextRetryAt: number | null,     // persisted Retry-After / backoff floor enforced across ALL triggers
      resyncRequired: boolean,        // set on Discard of a previously synced rejected op
      discardedKeys: string[],        // `${entityType}:${entityId}` keys awaiting equal-revision snapshot reload (AM9)
      pullIncomplete: boolean,        // true when pull hit page cap with hasMore === true or failed mid-pull (AM12)
    }
  }
  ```
- **Atomic operations in `src/client/db/library/sync-operations.ts` (all under shared `ACCOUNT_LOCK` + `checkIdentity`, and response commits wrapped in `PERFORMING_LOCK` per `AM11`):**
  1. `hasUnsettledAttemptedOutbox(access, session)` (`AM2`): true iff any non-failed outbox row for `session` has `attempts >= 1`.
  2. `claimPushBatch(access, session, maxOps, maxBytes, now)`:
     - Reads all outbox rows for `session`, all open conflicts, `meta['sync'].discardedKeys`, and entity records needed to map every child outbox op (`arrangement`, `setlistEntry`, `songTag`, including already-tombstoned children!) to its parent ID (`songId`, `setlistId`, `tagId`).
     - Resets stale `'in-flight'` rows (safe because `LOCK_NAME` guarantees single-tab exclusion and sync fails closed without Web Locks).
     - Enforces **strict head-op-only** per `(entityType, entityId)`: only the lowest-`seq` row is eligible; if that head row is `'failed'`, the entity has an open conflict, or the entity is in `discardedKeys` awaiting snapshot reload (`AM9`), skip the entire entity.
     - Enforces **staged parent-child barriers (`AM10`, `AM13`)**: (a) never claim an **unsent (`attempts === 0`)** `'delete'` for a `song`, `setlist`, or `tag` while any child (`arrangement`, `setlistEntry`, `songTag`) referencing that parent has ANY outbox row or open conflict (already-attempted `attempts >= 1` parent rows remain claimable so the pull barrier never deadlocks); and (b) never claim an **unsent (`attempts === 0`)** child `'put'` while its parent's create (`baseRevision === null`) is still unsettled or failed in `outbox`.
     - Verifies `row.userId === session.userId && row.libraryId === session.libraryId` on every claimed row (`AUTH-10`).
     - Marks up to `maxOps` (`<= maxBytes`, min 1 op) as `status: 'in-flight'`, `attempts += 1`, `lastAttemptAt = now`.
  3. `releasePushBatch(access, session, claimedSeqs, mode, errorCode, nextAttemptAt)`:
     - `mode === 'retryable'`: reverts still-`'in-flight'` rows back to `status = 'pending'` (keeping `attempts >= 1` and exact `opId`), recording `lastErrorCode` and `nextAttemptAt`.
     - `mode === 'failed'` (whole-request `400`/`422`): marks still-`'in-flight'` rows `status = 'failed'`, `lastErrorCode = errorCode` so no later automatic trigger resends them (`AM5`).
  4. `applyPushReceipts(access, session, claimed, receipts, now)`:
     - Pre-validates entire `receipts` array against `claimed` BEFORE opening Dexie tx; returns `{ kind: 'invalid' }` on mismatch without mutating Dexie.
     - Inside one atomic Dexie tx across all 6 entity tables + `outbox` + `conflicts`:
       - Verifies each claimed row still exists with `(seq, opId, status === 'in-flight')` (late receipt is a no-op).
       - `'accepted'` / `'already-applied'`: deletes the claimed row; updates `record.revision = receipt.revision` WITHOUT incrementing `localRev`; rebases ONLY unsent (`status === 'pending' && attempts === 0`) follow-up rows for `(entityType, entityId)` whose `baseRevision === op.baseRevision` to `receipt.revision`.
       - `'conflict'`:
         - **Post-pruning identical-content fallback (`AM8`, `AM13`):** normalize `op.mutation.body` through `ENTITY_BODY_SCHEMAS[type]` before comparing; if `op.attempts >= 1 && op.mutation.op === 'put' && receipt.conflictReason === 'revision-mismatch' && receipt.serverDeletedAt === null && canonicalJsonEqual(normalizedOpBody, parsedServerBody)` → settle ONLY `op` through the normal `'already-applied'` acknowledgement path (delete `op`, update `record.revision = receipt.serverRevision` without touching newer local edits or `localRev`, rebase any unsent follow-up row `B` cleanly)!
         - Otherwise: mark all outbox rows for `(entityType, entityId)` `status = 'failed', lastErrorCode = 'CONFLICT'`; upsert `'open'` `ConflictRecord` with live local portable body (`localDeleted`), authoritative `remote` portable body (`remoteDeleted`, `remoteRevision`, `remoteUpdatedAt`, `remoteDeletedAt`, `conflictReason`).
       - `'rejected'`: mark claimed row `status = 'failed', lastErrorCode = receipt.code`, preserving local entity and outbox row.
  5. `applyPullPage(access, session, page, now)`:
     - Pre-validates every `ChangeItem.data` against `ENTITY_BODY_SCHEMAS[item.type]` + `MAX_BODY_BYTES` BEFORE opening Dexie tx (on failure, stops cleanly without advancing cursor!).
     - Inside one atomic Dexie tx across all 6 entity tables + `outbox` + `conflicts` + `meta`:
       - **Own-op echo match (`AM2`):** if `item.lastOpId !== null` matches a local outbox entry's `opId` → settle that op like `'already-applied'`.
       - **Parent tombstone guard (`AM10`):** if `item.changeType === 'delete'` for a `song`, `setlist`, OR `tag` AND any live local child (`arrangement`, `setlistEntry`, `songTag`) referencing that parent has unsynced local outbox rows or an open conflict → do NOT silently tombstone the parent; upsert `'open'` `ConflictRecord` on the parent (`remoteDeleted: true, remoteRevision: item.revision, remoteDeletedAt: item.deletedAt, local: bodyOf(parent), remote: parsedData`), mark those child outbox rows `status = 'failed', lastErrorCode = 'CONFLICT'`, and ensure a single `'failed'`/`'CONFLICT'` outbox row exists for the parent!
       - **No local outbox and no open conflict:** apply remote upsert or tombstone when `item.revision > (localRec?.revision ?? 0)`, bumping `localRev` and touching affected live parent songs (`touchRev`/`touchedAt` — including every live song linked to a renamed `tag` or changed `songTag`).
       - **Local outbox or open conflict exists:** NEVER auto-drop pending deletes or auto-resolve conflicts (`AM3` Rule C3!). If `item.revision <= earliestBaseRev`, skip; else mark entity's outbox row(s) `status = 'failed', lastErrorCode = 'CONFLICT'` and upsert `'open'` `ConflictRecord` with live local body + authoritative `parsedData`.
       - Advance `meta['sync'].value.cursor = page.cursor` and update `pullIncomplete = page.hasMore`.
  6. `reconcileFullSnapshot(access, session, snapshot, now)`:
     - Runs on `410 CURSOR_EXPIRED` or when `meta['sync'].value.resyncRequired === true`.
     - One atomic Dexie tx applying every live snapshot item:
       - **Discarded equal-revision reload (`AM9`, `AM13`):** if `key` is in `meta['sync'].value.discardedKeys`:
         - If present in snapshot and NO edit was queued after Discard → **force-replace** local record with the snapshot item even at equal `revision` (bumping `localRev` + parent song `touchRev`).
         - If present in snapshot and a NEW edit WAS queued *after* Discard → preserve that newer local edit, and advance BOTH `localRec.revision = snapshotItem.revision` AND the queued outbox row's `baseRevision = snapshotItem.revision` (so any subsequent edit also inherits the reconciled base!).
         - If absent from snapshot → run the **exact same parent-child guard** (`song` → live `arrangement`s/`songTag`s with unsynced work/open conflicts; `setlist` → live `setlistEntry`s; `tag` → live `songTag`s) BEFORE tombstoning! If a live dependent child has unsynced work/conflicts, open a parent `remoteDeleted: true` conflict instead of tombstoning; else if a newer post-Discard edit exists on the key, open a `remoteDeleted: true` conflict; else tombstone locally cleanly (`deletedAt = now`, bump `localRev` + parent `touchRev`)!
       - For all other snapshot items: apply via the same conflict-safe rules as `applyPullPage`.
       - For every live local entity absent from the snapshot (and not already handled via `discardedKeys`):
         - `revision === null` (including attempted creates) → keep live and keep outbox row so the follow-up push settles it explicitly!
         - `revision !== null`, NO outbox/conflict, and no live local children with unsynced edits → tombstone locally (`deletedAt = now`, bump `localRev` + parent song `touchRev`).
         - `revision !== null` with unsynced `'put'` or live child edits → preserve as `'open'` conflict (`remoteDeleted: true, remoteRevision: null, remote: bodyOf(localRec)`), marking outbox `'failed'`/`'CONFLICT'`.
         - `revision !== null` with pending `'delete'` → keep pending delete so push receives an explicit server receipt.
     - Updates `meta['sync'].value`: `cursor = snapshot.cursor`, `resyncRequired = false`, `discardedKeys = []`, `pullIncomplete = false`.
  7. `resolveConflict(access, session, input, now, newId)` (`AM3`, `AM10`):
     - Verifies live preconditions (`conflict.status === 'open'`, `localRevOf(localRec) === input.expectedLocalRev`, `(localRec?.deletedAt !== null) === input.expectedLocalDeleted`, `conflict.remoteRevision === input.expectedRemoteRevision`), returning `{ kind: 'changed' }` on mismatch so the dialog reloads and asks the user to review again.
     - Consumes **ALL** outbox rows for `(entityType, entityId)` in the same atomic tx.
     - **Atomic child cleanup on parent resolutions (`AM10`):**
       - **`'keep-both'` / Save as New** on `song` (clones live `arrangement`s + `songTag`s), `setlist` (clones live `setlistEntry`s in order with overrides), or `tag` (clones live `songTag`s): applies `remote` (or tombstone) to original parent ID, creates brand-new UUID copies for parent + children with fresh `'pending'` create outbox ops (`baseRevision: null`), AND atomically tombstones original dependent child rows (when `remoteDeleted`), resolves any open conflicts on those original children, and deletes all outbox rows for both the original parent AND those original children!
       - **`'keep-remote'` / Keep Deleted** on a `remoteDeleted` parent (`song`, `setlist`, `tag`): atomically tombstones the original parent AND all its local dependent children, resolves open conflicts on both parent and children, and deletes all outbox rows for both parent and children!
       - **`'live-children'` conflict (`conflictReason === 'live-children'`):** offers **Keep Song/Setlist/Tag** (`'keep-remote'`, restoring the parent live and triggering pull to surface the remote children!) rather than a looping single-entity `'delete-anyway'`.
       - **`'keep-local'`**: only when `!conflict.remoteDeleted && conflict.conflictReason !== 'parent-deleted' && conflict.conflictReason !== 'live-children'`; enqueues one clean `'pending'` op with `baseRevision = conflict.remoteRevision`.
       - **`arrangement` / `setlistEntry` / `songTag` `'keep-both'`**: live parent → new child UUID (`fitArrangementNameForBody` for arrangements); deleted parent song on `arrangement` → new `song` UUID + new `arrangement` UUID!
  8. `retryFailedOutbox(access, session, seq)` & `discardFailedOutbox(access, session, seq, now)` (`AM9`, `AM13`):
     - `retryFailedOutbox`: resets a non-conflict failed row back to `status = 'pending', attempts = 0, opId = newId()`.
     - `discardFailedOutbox`: deletes **ALL** currently queued outbox rows for `(op.entityType, op.entityId)` (both the failed row and any already-queued follow-up edits built on its rejected content); if `op.baseRevision === null` (local-only rejected creation), tombstones the local record AND cascades to dependent live children (`song` → `arrangement`+`songTag`, `setlist` → `setlistEntry`, `tag` → `songTag`, deleting their outbox rows too so no child or follow-up edit can recreate it); if `op.baseRevision !== null` (previously synced), adds `${op.entityType}:${op.entityId}` to `meta['sync'].discardedKeys` and sets `resyncRequired = true` so immediate/next sync force-reloads authoritative server state cleanly!

### 3.3 Extending `AccountRuntime` & Foreground Sync Scheduling (`src/client/bootstrap/runner.ts`, `src/client/sync/state.ts`, `AM4`, `AM5`, `AM11`, `AM12`)
- **Triggers:** `'launch' | 'online' | 'visible' | 'pageshow' | 'try-again' | 'storage-retry' | 'switch' | 'manual-sync' | 'outbox-changed' | 'retry-timer' | 'sync-continuation'`.
- **Priority pending-resume queue (`#resume`):** `'manual-sync'` > `'pageshow'`/`'online'` > `'sync-continuation'`/`'outbox-changed'`/`'retry-timer'`.
- **Separate sync visibility throttle:** `SYNC_VISIBLE_THROTTLE_MS = 30_000` (bypassed when `pendingCount > 0 || resyncRequired || pullIncomplete`), independent of `/api/me`'s 5-minute `SESSION_THROTTLE_MS`.
- **Cross-tab Performance exit wake-up (`AM11`, `AM14`):** `ACCOUNT_CHANNEL` adds `{ type: 'performance-ended' }`, broadcast when `PerformanceView` exits. Receiving `'performance-ended'` increments `this.#perfEndSeq += 1` and immediately wakes any pending `#deferredTrigger`. Every async `PERFORMING_LOCK` probe or commit wrap captures `seenPerfEnd = this.#perfEndSeq` before awaiting the lock; if the lock returns `'busy'`, after recording `#deferredTrigger = 'outbox-changed'` (and `pullIncomplete = true` when applicable), it checks `if (this.#perfEndSeq !== seenPerfEnd)` and replays the deferred trigger immediately so an exit event arriving mid-probe or mid-commit can never be lost!
- **Sync Cycle inside `#run(signal, trigger)` when `library === 'complete'`:**
  1. Abort immediately if `this.#pageResuming`, `this.#performanceActive`, or `this.#autoSyncPaused && trigger !== 'manual-sync'`.
  2. **Check `meta['sync'].nextRetryAt` FIRST (before `#sessionCheck` and before any sync request!, `AM12`, `AM13`):** if `nextRetryAt !== null && now < nextRetryAt`, reschedule retry timer if remaining `<= 60s` or keep `syncError = 'paused'` and return without making ANY network request! Both **Sync Now** and **Try Again** respect `nextRetryAt` (disabled during cooldown with the reactive one-shot UI timer; update `src/client/api/retry.ts:4` comment accordingly).
  3. **Per-request `PERFORMING_LOCK` gate for automatic requests (`AM11`, `AM13`, `AM14`):** define `probePerforming(): Promise<'ok' | 'busy'>` wrapping `tryAcquireExclusiveNamed(PERFORMING_LOCK, async () => true)` (mapping `'acquired'` and `'unavailable'` → `'ok'`, only `'busy'` → `'busy'`, releasing immediately without holding across `fetch()`) and capturing `seenPerfEnd = this.#perfEndSeq` before awaiting. Invoke it immediately BEFORE **every** automatic HTTP request launch (each `/api/me` attempt & retry inside `#meWithRetry`, each `POST /api/sync/push` batch, each `GET /api/sync/changes` page, and each `GET /api/sync/snapshot` page inside `downloadSnapshot`). If any probe returns `'busy'`, stop immediately, record `#deferredTrigger = 'outbox-changed'` (plus `pullIncomplete = true` if pull had not finished), and replay immediately if `this.#perfEndSeq !== seenPerfEnd`!
  4. On session triggers (`launch`, `online`, `visible` past 5m, `pageshow`, `try-again`, `storage-retry`, `manual-sync`) or when `session !== 'signed-in'`, run `#sessionCheck(signal)`; if `#meWithRetry` hits `429`/`503` (with `Retry-After` or exhaustion), persist `meta['sync'].nextRetryAt` (`now + retryAfterMs` or backoff deadline) BEFORE returning (`AM13`), so no sibling tab or trigger retries early! Stop if `session !== 'signed-in' || mismatch !== null`.
  5. **Web Locks fail-closed check for incremental sync (`AM4`, `AM13`):** checked AFTER `#sessionCheck` so existing A3 session/enrollment checks without Web Locks stay 100% intact; if `this.#deps.locks === undefined`, set `syncError = 'locks-unavailable'` and return without touching `'in-flight'` rows!
  6. Ensure device registered (`profile.deviceRegisteredAt !== null`, calling `registerDevice` if null).
  7. Set `state.syncing = true`.
     - **Push loop** (up to `MAX_PUSH_ROUNDS_PER_CYCLE = 20`, shrinking batch size to `5` after a `503`): `claimPushBatch` → per-request `PERFORMING_LOCK` probe → `pushSyncBatch` → wrap `applyPushReceipts` inside `PERFORMING_LOCK` (rechecking abort, `!resuming`, `checkIdentity` inside lock; if `'busy'`, release `'in-flight'` rows retryably and set `#deferredTrigger = 'outbox-changed'`!). Stop immediately on any push error (persisting `nextRetryAt` on `429`/`503`; unexpected whole-request `409` releases `'in-flight'` rows retryably and surfaces `syncError = 'server'` without pulling while attempted ops remain unsettled, `AM12`).
     - **Pull / Full-resync loop** (only when zero unsettled attempted ops remain and push did not hit budget cap; up to `MAX_PULL_PAGES_PER_CYCLE = 50`): if `resyncRequired`, run `downloadSnapshot` (with per-page `PERFORMING_LOCK` probe) + identity recheck + `reconcileFullSnapshot` wrapped in `PERFORMING_LOCK`; else loop per-page `PERFORMING_LOCK` probe → `getSyncChanges` → `applyPullPage` wrapped in `PERFORMING_LOCK` (on `410 CURSOR_EXPIRED`, run `downloadSnapshot` + identity recheck + `reconcileFullSnapshot` wrapped in `PERFORMING_LOCK`). If any pull or snapshot commit returns `'busy'`, mark `pullIncomplete = true` (if not finished) and set `#deferredTrigger = 'outbox-changed'` so `performance-ended` wakes and finishes it!
     - **Post-reconcile push pass** if reconcile left pushable pending ops.
     - **Completion check (`AM12`):** ONLY when zero errors occurred AND zero pushable pending ops remain AND `!hasMore` AND `!resyncRequired` AND `!pullIncomplete`: write `lastSyncedAt = now, consecutiveFailures = 0, nextRetryAt = null, pullIncomplete = false` into `meta['sync']` and broadcast `{ type: 'sync-completed', libraryId }` on `ACCOUNT_CHANNEL`. If push/pull cap was hit with remaining work, keep `pullIncomplete = true` (when `hasMore`), do NOT update `lastSyncedAt`, and schedule `'sync-continuation'` (`250ms` yield)!
- **MiniSearch smooth re-indexing (`src/client/stores/library.ts`):** Yield to the browser (`SLICE_MS = 8`) inside `reindex()` during large sync/resync batches.

### 3.4 Exhaustive `OFF-05` State Machine & Copy Catalog (`src/client/sync/state.ts`, `src/client/copy/en.ts`, `AM6`, `AM12`)
- **`SyncStatus` precedence (top wins — never promises eventual sync when blocked/denied/storage-full/mismatch, and never shows up-to-date while `pullIncomplete` is true!):**
  1. `'storage-error'` (`readiness.libraryStorage !== null || readiness.database !== 'open'`)
  2. `'storage-full'` (`syncError === 'storage-full'`)
  3. `'denied'` (`account.session === 'denied'`)
  4. `'blocked'` (`account.session === 'blocked'`)
  5. `'mismatch'` (`account.mismatch !== null`)
  6. `'auth-required'` (`account.session === 'signed-out'`)
  7. `'conflict'` (`openConflicts.length > 0` — always reviewable offline too!)
  8. `'syncing'` (`account.syncing === true`)
  9. `'paused'` (`syncError === 'paused' || account.session === 'unreachable' || (nextRetryAt !== null && now < nextRetryAt)`)
  10. `'error'` (`syncError === 'validation' || syncError === 'server' || syncError === 'locks-unavailable' || failedNonConflictCount > 0`)
  11. `'offline'` (`!readiness.online`)
  12. `'pending'` (`pendingCount > 0 || resyncRequired || pullIncomplete`)
  13. `'up-to-date'` (`lastSyncedAt !== null && account.session === 'signed-in'`)
  14. `'idle'` (before first C3 sync completes)
- **Approved `COPY.md` strings (added to `approved` in `src/client/copy/en.ts`, reusing existing `access.denied`; adding `title: '[Song Title]'` to `COPY_PLACEHOLDERS` in `tests/unit/copy/catalog.test.ts`):**
  - `storage.full`: *This device is running low on storage. Export a backup before making more changes.*
  - `sync.upToDate`: *All changes are up to date.*
  - `sync.offline`: *Working offline. Saved edits stay on this device and will sync when you’re back online.*
  - `sync.authRequired`: *Sign in again to sync your latest changes. You can keep reading and editing offline in the meantime.*
  - `sync.paused`: *Sync is paused for now. You can keep working on this device or export a backup anytime.*
  - `sync.conflict.headline`: *Two versions of “{title}” exist.*
  - `sync.conflict.body`: *This song was also edited on another device while you were offline. Both versions have been kept—choose which one to keep, or save both as separate arrangements.* (used strictly for a single live arrangement conflict whose parent song is live!)
  - `action.compareVersions`: *Compare Versions*
  - `action.keepBothArrangements`: *Keep Both as Arrangements*
- **Proposed `COPY.md`-voiced strings (in `proposed` in `src/client/copy/en.ts`):**
  - Entity/delete conflict variants (`sync.conflict.songBody`, `sync.conflict.entityBody`, `sync.conflict.remoteDeletedHeadline` / `Body`, `sync.conflict.localDeletedHeadline` / `Body`, `sync.conflict.liveChildrenHeadline` / `Body`, `sync.conflict.multipleHeadline` / `Body`, `sync.conflict.parentDeletedNote`).
  - Sync section & status strings (`sync.heading`, `sync.syncing`, `sync.pending.one` / `other`, `sync.pullingMore`, `sync.lastSynced`, `sync.neverSynced`, `sync.device`, `sync.error.server`, `sync.error.validation`, `sync.error.locksUnavailable`, `sync.rejected.heading`, `sync.rejected.discardTitle`, `sync.rejected.discardBodySynced`, `sync.rejected.discardBodyLocal`).
  - Resolution actions & timestamps (`action.syncNow`, `action.reviewConflicts`, `action.keepThisDevice`, `action.keepOtherDevice`, `action.keepSong`, `action.keepSetlist`, `action.keepTag`, `action.keepBothSongs`, `action.keepBothSetlists`, `action.saveAsNewSong`, `action.saveAsNewSetlist`, `action.reAddToSetlist`, `action.saveAsNewTag`, `action.keepTagOnSong`, `action.removeTagFromSong`, `action.keepDeleted`, `action.deleteAnyway`, `action.deleteLocalCopy`, `action.discardAndReload`, `sync.conflict.thisDevice`, `sync.conflict.otherDevice`, `sync.conflict.editedAt`, `sync.conflict.deletedOnOther`, `sync.conflict.deletedOnThis`, `sync.conflict.stepCount`, `sync.conflict.changedRetry`, `sync.conflict.resolved`, `sync.conflict.copySuffix`).
- **UI Components & Accessibility (`AM4`, `AM6`, `AM12`, `AM13`):**
  - **`SyncSection.vue` (in `SettingsView.vue`, `v-if="library.session !== null"`):** `:inert="readiness.resuming"`, disables **Sync Now** when offline, syncing, resuming, or within `nextRetryAt` cooldown (scheduling a cleaned-up one-shot timer at `nextRetryAt` so **Sync Now** re-enables reactively even when `Retry-After > 60s`), always shows **Review Conflicts** whenever `openConflicts.length > 0` even under a higher-precedence status (`'storage-error'` through `'auth-required'`, disabling only when `readiness.resuming` or `readiness.database !== 'open'`), coordinates with `AccountSection.vue` to avoid duplicate denied/mismatch copy, links to `#backup-heading` (`tabindex="-1"` on `<h2 id="backup-heading">` in `BackupSection.vue`), and uses `ConfirmDialog` for discarding rejected ops.
  - **`AppShell.vue`:** strictly when `!isPerformance`, shows calm `role="status"` conflict banner (suppressed on `SongView` whenever *every* open conflict belongs to the viewed song!) and quiet auth-required/paused banner (suppressed on `/settings`), all buttons `:disabled="readiness.resuming"` (and `Sign In` gated on `readiness.online`), plus busy lock + error feedback on quick **Keep Both as Arrangements**. Lazy-loads `ConflictReviewDialog.vue` via `defineAsyncComponent` wrapped with `isChunkLoadError` → `account.conflictDialogOpen = false; readiness.reportChunkFailure()`, gated by `v-if="account.conflictDialogOpen && !isPerformance"`, auto-closing on Performance Mode entry or `account.profile` change.
  - **`SongView.vue`:** inline conflict notice above song header when this song or any of its arrangements has an open conflict, gated on `readiness.resuming`.
  - **`ConflictReviewDialog.vue`:** orders parent conflicts (`song`, `setlist`, `tag`) before child conflicts (`arrangement`, `setlistEntry`, `songTag`) so resolving a deleted parent cleans up its children first, renders `grid-cols-1 md:grid-cols-2`, `max-h-[90dvh] overflow-y-auto`, `wrap-anywhere whitespace-pre-wrap`, `min-h-11` targets, highlighted differing fields/lines, localized timestamps, `focusedConflictId` stepping, dismiss blocked only while `resolving` (Cancel/Done/Escape stay interactive during `readiness.resuming`!), and focus restoration to `h1`/`#main` after resolving the last conflict.

---

## 4. Verification & Lean Testing Plan

1. **Server, Migration & D1 Concurrency Tests (`tests/worker/sync.test.ts`, `tests/worker/upgrade.test.ts`):**
   - `0000 → 0001 → 0002` upgrade test with legacy `NULL` `op_id`s + `tests/fixtures/d1/upgrade-seed/0002_c3_sync.sql`, plus `pnpm check:migrations` and `pnpm check:deploy-config`.
   - Fail-closed auth/authz (`401`, `403`, `404 LIBRARY_NOT_FOUND` cross-user isolation).
   - Full CRUD + tombstone lifecycle across all 6 entity types; monotonic `devices.last_sync_at` on push and strictly read-only `GET /api/sync/changes`.
   - Simultaneous same-base & same-`opId` concurrent pushes, late-statement batch rollback atomicity, mixed batch receipts (`accepted` + `already-applied` + `conflict` + `rejected`), per-op constraint error isolation (`UNPROCESSABLE_ENTITY`).
   - Full parent/child guards: `song` delete (`arrangement` + `songTag`), `setlist` delete (`setlistEntry`), `tag` delete (`songTag`) → `conflict ('live-children')`; child put under tombstoned parent → `conflict ('parent-deleted', serverRevision: null for brand-new child)`; child put with missing parent → `rejected ('NOT_FOUND')`.
   - `compactSyncHistory` (clamped `min_cursor <= head`, non-regressing `head_seq`, `410 CURSOR_EXPIRED`, inter-page write consistency) and `pruneAppliedOperations` (clears `sync_changes.op_id = NULL` atomically, replay after pruning does not hit UNIQUE index).

2. **Client Sync Engine & Contract Matrix Tests (`tests/unit/sync/sync.test.ts`):**
   - Two-device offline create/edit/delete propagation without duplication.
   - Typing while push is in flight (unsent follow-up rebases cleanly; `localRev` untouched on ack; attempted op never leapfrogged or rebased; post-pruning replay compares `op.mutation.body` and rebases newer unsent edit `B`).
   - Dropped response / mid-push abort followed by pull (no false self-conflict via unsettled-op barrier + `lastOpId` match).
   - Parent/child hazards (a)–(c) including `songTag`s, `live-children` resolution (no looping delete), atomic child cleanup on **Save as New** and **Keep Deleted**, and zero invisible orphans.
   - Conflict resolution across all 6 entity types & live/remoteDeleted/localDeleted cases, post-conflict edit & C2 restore preconditions (`changed` → re-review), C2 `exportFullBackup` exporting both live AND tombstone conflicts cleanly, and `SwitchAccountDialog` / `RemoveLocalDataDialog` warning when only failed/conflicted rows remain.
   - `Discard` equal-revision reload (`discardedKeys` force-replacing at equal revision without overwriting a newer queued edit or pushing it on an unreconciled base).
   - `410 CURSOR_EXPIRED` full-snapshot reconciliation preserving pending/attempted creates, tombstoning removed synced records, and surfacing edited-vs-deleted conflicts without resetting IndexedDB.
   - Complete HTTP error & lifecycle matrix (`401`/Access redirect, `403` denied vs blocked, `400`/`422` persisted validation stop, `409` barrier-respecting release, `429`/`503` persisted `Retry-After` checked before `#sessionCheck` & blocking `Sync Now`, `QuotaExceededError` → `'storage-full'`, Web Locks fail-closed, budget-cap `pullIncomplete` + `'sync-continuation'`, cross-tab `PERFORMING_LOCK` per-request probe & commit wrap + `'performance-ended'` wake-up including exit arriving mid-probe/mid-commit via `#perfEndSeq`).

3. **Component UI, Copy & Bundle Tests (`tests/component/sync-ui.test.ts`, `tests/unit/copy/catalog.test.ts`, `tests/unit/build/bundle-checks.test.ts`):**
   - Exhaustive `OFF-05` state rendering in `SyncSection.vue` (including `pullIncomplete`, `nextRetryAt` cooldown, offline + denied/storage-full/mismatch never promising eventual sync, `readiness.resuming` gating, and `ConfirmDialog` for Discard).
   - `ConflictReviewDialog.vue`, `AppShell.vue`, and `SongView.vue`: Performance Mode hides banners & auto-closes dialog; BFCache `readiness.resuming` gates actions while keeping Cancel/Done/Escape interactive; live-vs-live + delete conflict copy & resolution actions work cleanly.
   - `catalog.test.ts` validates all new `approved` keys verbatim against `COPY.md`; `bundle-checks.test.ts` confirms entry/light screens stay free of JSZip, MiniSearch, editors, and full music engine.

4. **Playwright Multi-Client E2E Tests (`tests/e2e/sync.spec.ts`):**
   - Two isolated browser contexts (Device A & Device B, same user) against real local Wrangler D1 + mock auth proxy:
     - Offline CRUD + delete propagation between Device A and Device B without duplication (including MiniSearch search & setlists).
     - Concurrent offline arrangement edits → Device B sees `COPY.md` conflict banner → **Compare Versions** → **Keep Both as Arrangements** → both arrangements survive and sync back to Device A.
     - Simulated `401` expiry & `429`/`503` quota outage with offline edits → local work preserved, zero sync requests in Performance Mode, clean recovery once restored.
     - Light + dark `axe` accessibility checks on Settings → Sync and open `ConflictReviewDialog`.

---

## 5. Planned File Inventory

- **Migrations, Fixtures & Server:** `drizzle/0002_c3_sync.sql` (+ `drizzle/meta/`), `tests/fixtures/d1/upgrade-seed/0002_c3_sync.sql`, `src/server/db/schema.ts`, `src/server/db/snapshot.ts`, `src/server/db/sync.ts`, `src/server/routes/sync.ts`, `src/server/http/errors.ts`.
- **Shared Contracts:** `src/shared/errors.ts`, `src/shared/api/sync.ts`.
- **Client Sync & Storage:** `src/client/api/http.ts`, `src/client/api/endpoints.ts`, `src/client/db/records.ts`, `src/client/db/library/fit-name.ts`, `src/client/db/library/writes.ts`, `src/client/db/library/backup-operations.ts`, `src/client/db/library/sync-operations.ts`, `src/client/db/library/live.ts`, `src/client/backup/schema.ts`, `src/client/backup/archive.ts`, `src/client/sync/state.ts`, `src/client/bootstrap/channel.ts`, `src/client/bootstrap/runner.ts`, `src/client/readiness/runtime.ts`, `src/client/stores/account.ts`, `src/client/stores/library.ts`.
- **UI, Copy & Config:** `package.json` (`0.3.0`), `eslint.config.ts`, `src/client/performance/performing-lock.ts`, `src/client/copy/en.ts`, `src/client/components/NoticeContent.vue`, `src/client/components/backup/BackupSection.vue`, `src/client/components/sync/SyncSection.vue`, `src/client/components/sync/ConflictReviewDialog.vue`, `src/client/layouts/AppShell.vue`, `src/client/views/PerformanceView.vue`, `src/client/views/SettingsView.vue`, `src/client/views/SongView.vue`, `README.md`, `docs/device-verification.md`.
- **Tests:** `tests/worker/sync.test.ts`, `tests/unit/sync/sync.test.ts`, `tests/component/sync-ui.test.ts`, `tests/unit/copy/catalog.test.ts`, `tests/e2e/sync.spec.ts` (+ `tests/e2e/support/access-proxy.ts`).

---

## 6. Deployment & `[Human Gate]` Notes
- **D1 migration before production Worker deploy:** `drizzle/0002_c3_sync.sql` MUST be applied to the remote D1 database (`pnpm exec wrangler d1 migrations apply alabaster-notes --remote`) before deploying the `v0.3.0` Worker.
- **First-sync upgrade guidance:** Devices carrying offline edits accumulated since A3/B2/B3/C1/C2 should export a full backup from **Settings → Backup & Restore** before their first online sync after upgrading to `v0.3.0` (documented in `README.md` and `docs/device-verification.md` §H).
- **`[Human Gate]` (Milestone D):** Multi-device physical iPhone/iPad/Mac sync, expired Cloudflare Access session during pending edits, and conflict resolution in installed PWAs are documented in `docs/device-verification.md` §H and deferred to Milestone D per `PRD.md` §9–§10.

---

## 7. Plan Gate Round 5 Consolidated Amendment (`AM15` — Approved by Owner)

At Plan Gate Round 5, Gemini 4 Neon (`PASS 9.9/10`, 0 blocking) and Claude Opus 5.5 (`PASS 9.5/10`, 0 blocking) approved `PLAN.md` Rev 5, and OpenAI GPT 6.2 Sol raised 1 final timing clarification (`AM15a`). Owner approved `AM15a`–`AM15c` as binding and authorized Phase 2 implementation:

| ID | Source | Binding Implementation Requirement |
| --- | --- | --- |
| `AM15a` | Sol R5 blocker & Opus R5 NB #1 | `PerformingLock.release()` returns a `Promise<void>` settling only after the underlying `navigator.locks.request(PERFORMING_LOCK, { mode: 'shared' }, ...)` promise settles and the shared lock is genuinely released. Broadcast `{ type: 'performance-ended' }` on `ACCOUNT_CHANNEL` strictly after that promise resolves. Add a delayed-release race test in `tests/unit/sync/sync.test.ts` verifying deferred sync resumes without another trigger. |
| `AM15b` | Opus R5 NB #2 | Host the reactive `retryCoolingDown` state and cleaned-up one-shot `nextRetryAt` timer in `useAccountStore`, scoping the `Try Again` cooldown disable strictly to when `readiness.library === 'complete' && account.retryCoolingDown` (leaving A3 enrollment/denied `Try Again` flows unaffected). |
| `AM15c` | Neon R5 NB | Disable **Review Conflicts** in `SyncSection.vue` when `readiness.resuming || readiness.database !== 'open' || readiness.libraryStorage !== null`. |
