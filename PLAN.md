# Slice C2 Implementation Plan — Backup, Restore & Local Device Removal (`v0.2.0`)

**Revision:** Rev 5 (incorporates Round 1 `AM1`–`AM8`, Round 2 `AM9`–`AM13`, Round 3 `AM14`–`AM15`, and Round 4 lock-restoration/inactive-recovery/Replace-precondition refinements `AM16`)  
**Branch:** `feat/c2-backup-restore` (from `main` @ `2e17822`, `v0.1.0`)  
**Target Version:** `0.2.0` (`package.json`, Settings → About `v0.2.0 (<sha>)` / `v0.2.0-preview.<sha>`, annotated Git tag `v0.2.0` on production deploy)  
**PRD Coverage:** `BAK-01` (preserved), `BAK-02`, `BAK-03`, `BAK-04`, `BAK-05`, `AUTH-06`  
**Authoritative References:** `PRD.md`, `AGENTS.md`, `COPY.md`

---

## 1. Scope & Explicit Non-Goals

### In Scope
1. **Full Library Backup ZIP Export (`BAK-02`, `BAK-05`):**
   - Export the active user's entire local library offline or online as a portable `.zip` archive (`alabaster-backup-YYYY-MM-DD.zip`) containing:
     - `backup.json` (`format: "alabaster-backup"`, `schemaVersion: 1`, `exportedAt`, `appVersion`, explicit portable projections of songs, arrangements, setlists, setlist entries, tags, songTags, portable device preferences, portable body projections of open conflicts, and unresolved local edits metadata).
     - Individual human-readable UTF-8 `.chordpro` files under `charts/` (using `@/export/filename`'s `sanitizeFilename`, `arrangementBase`, `uniqueNames`) so unzipping outside the app yields clean ChordPro files.
     - Individual UTF-8 `.chordpro` files under `drafts/` for any owner-scoped unresolved local edits (`recoveriesOfOwner(owner)` plus any open unsaved editor for `owner` via `OpenEditor.draftSnapshot?()`). If an unresolved draft exceeds `MAX_BACKUP_CHART_BYTES`, export fails cleanly with `BackupError('tooLarge', ...)` rather than silently omitting user work.
   - **Strict privacy boundary (`AM5`):** Export ONLY explicit portable entity/conflict-body/preference projections (never opaque `unknown` blobs or arbitrary nested extension objects). Canonical ChordPro text and authored fields remain verbatim; zero credentials, session tokens, cookies, `userId`, `libraryId`, `email`, `deviceId`, or internal outbox/revision metadata appear anywhere in the ZIP.
   - Consistent point-in-time read under shared `ACCOUNT_LOCK` + `checkIdentity(access, session)` in one read-only Dexie transaction.
   - Display `COPY.md`'s Backup Reminder in **Settings → Backup & Restore** (`Keep a copy that’s always yours.`, external storage guidance for Files / iCloud Drive, and truthful `Last backup: <date>` / `No backup exported yet`). Persist `backup.lastExportedAt` locally in `preferences` (zero outbox row, excluded from exported backup preferences) **only** after an observable browser download/share handoff (`ExportPanel` `handed` event; never on prepare or cancelled share, never claiming verified external-drive storage), written directly via non-optimistic `writePreference()` bound to the originating session (`AM6`).
2. **Full Library Backup Validation, Preview & Transactional Restore (`BAK-03`, `BAK-04`):**
   - Reuse and symmetrically parameterize Slice C1's hardened ZIP reader AND writer (`src/client/archive/zip.ts`, `AM2`, `AM11`) with full-library backup limits (`maxArchiveBytes: 32 MB`, `maxEntries: 10_000`, `maxExpandedBytes: 64 MB`, `maxManifestBytes: 16 MB`, `maxChartBytes: MAX_BODY_BYTES` [65,536 bytes — admitting every valid persisted chart]), while keeping C1 setlist bundle defaults (`10 MB / 250 entries / 20 MB`) and existing positional-number `buildHardenedZipBlob` compatibility unchanged.
   - Strict validation before any write: full binary ZIP preflight, format detection (rejecting setlist bundles with a redirect to Setlists, and rejecting `schemaVersion > 1` with a dedicated newer-version error), strict Zod validation, unique IDs & normalized tag labels, full referential integrity, no unreferenced smuggled files, and `ENTITY_BODY_SCHEMAS` + `MAX_BODY_BYTES` validation.
   - Preview dialog before committing:
     - **Merge into current songbook (default, non-destructive, `AM4`, `AM15`):** treats each setlist + its ordered entries as one cohesive unit (never splicing individual backup entries into a live setlist), reuses identical live items, deduplicates tags by `normalizedLabel` and song-tag links by `(songId, mappedTagId)`, never silently overwrites conflicts (default: **Keep existing & add copies**; options: **Keep existing only** or **Replace existing**), skips tombstoned child links/arrangements under live parents, allocates fresh UUIDs whenever a backup entry ID in `replace-existing` or a top-level song/setlist/tag collides with a local tombstone (never resurrecting tombstones), resolves `missing: true` entries against the **surviving state of the selected restore mode** (`link-existing` if that arrangement + parent song survive live, else `keep-missing` retaining UUID + snapshot names for `SET-04` resolution — matching preview and commit preconditions identically!), and lets the user opt into restoring display/instrument preferences and importing unresolved edits as separate drafts.
     - **Replace current songbook (explicit opt-in when local library is non-empty, `AM4`):** previews exact counts of items to be removed and restored, warns about unsynced edits, offers an inline **Export Backup First** panel (`AGENTS.md`, wired with `@handed`), and soft-deletes every live local row across all 6 tables whose ID is not in the post-remapping target set (emitting proper tombstones + outbox `'delete'` mutations; never resetting IndexedDB).
     - **Fresh empty install (`BAK-04`):** restores all songs, arrangements, metadata, tags, songTags, setlists, and setlist entries in one atomic transaction with **exact original IDs**, song counts, text, metadata, arrangement references, and setlist order intact.
   - **Single atomic Dexie transaction (`AM3`, `AM4`):** all entity writes, outbox rows, AND selected preferences commit (or roll back) together inside ONE `db.transaction('rw', [...entityTables, tables.outbox, tables.preferences])`, preserving existing `revision`, `localRev`, and `touchRev` on in-place updates, calling `context.touch(liveSong)` when attaching children to unchanged songs, and verifying all touched/reused live records and target preconditions bidirectionally before writing. Any failure (`QuotaExceededError`, validation error, stale preview, account switch) leaves the existing library and preferences 100% unchanged (`COPY.md`: *"This backup couldn’t be restored. Your existing library hasn’t changed."*).
3. **Separate Online Sign-Out & Local Device Removal (`AUTH-06`, `AM1`, `AM7`, `AM9`, `AM14`):**
   - Keep **Sign Out** (online session only) strictly separate from **Remove Local Data** (destructive local erasure) in **Settings → Account** per `COPY.md`.
   - **Sign Out (Online Session Only):** confirms local library stays on this device unless removed, leaves IndexedDB/profile/outbox untouched, dynamically checks `readiness.online`, and navigates top-level to `/cdn-cgi/access/logout`. Hidden/disabled when `account.session === 'signed-out'`.
   - **Remove Local Data (Destructive):** explicit confirmation dialog (`RemoveLocalDataDialog.vue`) covering all three states (`outbox > 0` / unsaved work → verbatim `COPY.md` unsynced warning + **Export Backup First**; `outbox === 0` & clean → calm distinct destructive confirmation + optional **Export Backup First**; `outbox === null` unreadable storage → **Try Again**, refusing blind removal).
   - **Hard Cross-Tab Peer-Exclusion Fence (`AM14`):** Every tab holding an open session on `libraryId` holds a shared Web Lock **`alabaster-open:${libraryId}`** (exported via one helper `openLibraryLockName(libraryId)`). Clean tabs release it on `pagehide` and reacquire + recheck active ownership on `pageshow` before editors/forms accept input; **dirty tabs (any unsaved editor, dirty form, or owner recovery) NEVER release `alabaster-open:${libraryId}` across suspension**. Before touching `profiles` or `pendingLibraryDeletions`, `removeLocalData()` releases only the initiating tab's own consented shared hold and probes **exclusive** `alabaster-open:${libraryId}` (`{ mode: 'exclusive', ifAvailable: true }`). If any peer tab is open, suspended with dirty work, or attempting an edit (or if exclusive single-tab proof is unavailable without Web Locks), removal refuses immediately (`'other-tabs-open'`) **without changing `profiles`, `activeUserId`, or `pendingLibraryDeletions`** — never relying on a timeout as consent! Once exclusive `alabaster-open:${libraryId}` is held, no peer tab can have or accept unconfirmed edits; removal commits durable intent (`commitRemovalIntent`) BEFORE calling `deleteDatabase`, enforces non-reentrant lock ownership (`AM9`), refuses while any tab holds `alabaster-performing`, supports offline-capable **Retry Removal**, and transitions live tabs cleanly to **Sign In**.
4. **SemVer `0.2.0` & Docs:**
   - Bump `package.json` to `0.2.0` (exposed in Settings → About as `v0.2.0 (<sha>)` / `v0.2.0-preview.<sha>`).
   - Update `README.md` and add section G to `docs/device-verification.md` (Milestone D physical iOS/iPadOS/Mac checks).
   - Preserve `BAK-01` (single-arrangement ChordPro & plain text export).

### Explicit Non-Goals (Out of Scope for C2)
- Incremental cloud sync push/pull and sync-conflict resolution UI (`SYN-01`–`SYN-07`, `OFF-05`) → **Slice C3 (`0.3.0`)**.
- Print / PDF export (`BAK-06`, P1), OCR/import scanning, shared libraries → **Post-MVP**.
- Replacing `SwitchAccountDialog.vue`'s existing B2/B3 flow or bumping Dexie schema versions (zero Dexie schema version bump needed).
- Physical iOS/iPadOS 27 hardware verification → **Milestone D** (`[Human Gate]`, not blocking C2 merge/deploy).

---

## 2. Architecture & Data Contracts

### 2.1 Zero Dexie Schema Bump
- **Library DB (`alabaster-library-<libraryId>`, schema v1):** uses existing stores `songs`, `arrangements`, `setlists`, `setlistEntries`, `tags`, `songTags`, `preferences`, `outbox`, `conflicts`, `meta`.
  - Add preference key `'backup.lastExportedAt': number | null` (default `null`, validated non-negative safe integer or `null`, zero outbox entry, excluded from `BACKUP_PREFERENCE_KEYS`).
- **Device Registry (`alabaster-device`, schema v1):** uses existing `profiles` and `deviceState` stores (widen `deviceTables.deviceState` value type in `src/client/db/records.ts`).
  - Validated `deviceState` records (read defensively via Zod in `src/client/db/profiles.ts`):
    - `{ key: 'enrollmentPaused', paused: boolean }` — set `true` on local device removal; cleared only on explicit `async signIn()` or explicit account-line `'try-again'` (never on `'storage-retry'`, and only when `pendingLibraryDeletions` is empty).
    - `{ key: 'pendingLibraryDeletions', libraryIds: string[] }` — durable intent list persisted **before** issuing `deleteDatabase` (`AM1`), cleared only after native `deleteDatabase` succeeds.

### 2.2 Portable Full Backup Format (`src/client/backup/schema.ts`, `v1`, `AM5`, `AM13`)
```json
{
  "format": "alabaster-backup",
  "schemaVersion": 1,
  "exportedAt": "2026-12-07T18:00:00.000Z",
  "appVersion": "0.2.0",
  "songs": [
    {
      "id": "<uuid>",
      "title": "Amazing Grace",
      "alternateTitle": null,
      "language": "en",
      "notes": null,
      "sourceReference": null,
      "isFavorite": false,
      "isDraft": false,
      "isArchived": false,
      "updatedAt": 1767225600000
    }
  ],
  "arrangements": [
    {
      "id": "<uuid>",
      "songId": "<uuid>",
      "name": "Original",
      "chart": "charts/Amazing Grace.chordpro",
      "createdAt": 1767225600000,
      "updatedAt": 1767225600000
    }
  ],
  "setlists": [
    {
      "id": "<uuid>",
      "name": "Sunday Morning",
      "date": "2026-12-20",
      "notes": null,
      "isArchived": false,
      "updatedAt": 1767225600000
    }
  ],
  "setlistEntries": [
    {
      "id": "<uuid>",
      "setlistId": "<uuid>",
      "position": 0,
      "arrangementId": "<uuid>",
      "missing": false,
      "keyOverride": "A",
      "capoOverride": 2,
      "notes": null,
      "arrangementName": "Original",
      "songTitle": "Amazing Grace",
      "updatedAt": 1767225600000
    }
  ],
  "tags": [
    { "id": "<uuid>", "label": "Worship", "updatedAt": 1767225600000 }
  ],
  "songTags": [
    { "id": "<uuid>", "songId": "<uuid>", "tagId": "<uuid>", "updatedAt": 1767225600000 }
  ],
  "preferences": {
    "instrument": "guitar",
    "editor.mode": "visual",
    "perf.fontSize": 18,
    "perf.lineSpacing": "normal",
    "perf.chordColor": "default",
    "perf.contrast": "standard",
    "perf.theme": "system",
    "perf.display": "chordsAndLyrics",
    "perf.scrollSpeed": 3,
    "perf.swipeNav": true
  },
  "unresolvedEdits": [
    {
      "id": "<uuid>",
      "kind": "recovery",
      "songId": "<uuid>",
      "songTitle": "Amazing Grace",
      "arrangementId": "<uuid-or-null>",
      "draft": "drafts/Amazing Grace (draft).chordpro"
    }
  ],
  "openConflicts": [
    {
      "id": "<uuid>",
      "entityType": "arrangement",
      "entityId": "<uuid>",
      "createdAt": 1767225600000,
      "local": { "songId": "<uuid>", "name": "Original", "source": "{title: Amazing Grace}\n..." },
      "remote": { "songId": "<uuid>", "name": "Original", "source": "{title: Amazing Grace}\n..." }
    }
  ]
}
```
- **Explicit portable projections only (`AM5`, `AM13`):**
  - Export uses strict non-loose Zod `.object(...)` portable serializers for every entity row in `songs`, `arrangements` (`createdAt` optional/nullable because A3 snapshots omit it), `setlists`, `setlistEntries`, `tags`, and `songTags`. Unknown/arbitrary nested objects and envelope/account keys (`libraryId`, `userId`, `email`, `deviceId`, `revision`, `localRev`, `touchRev`, `touchedAt`, `deletedAt`, `token`, `cookie`) are never serialized.
  - `openConflicts` exports only rows where `status === 'open' && libraryId === session.libraryId`, projecting each `local` and `remote` side strictly through non-loose portable **entity-body** schemas (matching `src/shared/entities.ts` known fields, e.g., `source` for arrangement bodies, never `chart` and never unknown/envelope keys; rows whose sides fail strict body projection are skipped rather than leaking opaque data). On C2 restore, `openConflicts` are preserved in the portable archive for inspection and skipped on commit (conflict resolution UI arrives in Slice C3).
  - `preferences` exports only `BACKUP_PREFERENCE_KEYS` (`instrument`, `editor.mode`, `perf.*`), never `backup.lastExportedAt`; on import, `preferences` is validated per-key so unknown preference keys from newer builds are safely ignored without failing the restore.
  - `unresolvedEdits` exports owner-scoped in-memory recoveries (`recoveriesOfOwner(owner)`) and any open unsaved editor for `owner` (`OpenEditor.draftSnapshot?()`, implemented on `ChartEditorView.vue`) via `snapshotUnresolvedDrafts(owner)` as portable UTF-8 `.chordpro` files under `drafts/` (zero cross-account leakage; fails cleanly with `BackupError('tooLarge', ...)` if any draft exceeds `MAX_BACKUP_CHART_BYTES`).
  - Manifest `schemaVersion` check: if `format === 'alabaster-backup'` and `schemaVersion > 1`, throw `BackupError('unsupportedVersion', ...)` so the UI explains the backup came from a newer version of Alabaster Notes.

### 2.3 Hardened Archive & Symmetric Limits (`src/client/archive/zip.ts`, `src/client/backup/archive.ts`, `AM2`, `AM11`)
- Parameterize `buildHardenedZipBlob(files, limits)` in `src/client/archive/zip.ts` to accept `number | ZipWriteLimits` (`{ maxArchiveBytes?, maxEntries?, maxExpandedBytes? }`), preserving C1 defaults (`10 MB`, `250`, `20 MB`) and existing `src/client/setlists/bundle.ts:270` positional call compatibility.
- Define symmetric full-backup limits sized to admit every valid persisted chart (`AM11`):
  ```ts
  export const BACKUP_ZIP_LIMITS = {
    maxArchiveBytes: 32 * 1024 * 1024,
    maxEntries: 10_000,
    maxExpandedBytes: 64 * 1024 * 1024,
  } as const
  export const MAX_BACKUP_MANIFEST_BYTES = 16 * 1024 * 1024
  export const MAX_BACKUP_CHART_BYTES = MAX_BODY_BYTES // 65,536 bytes: admits every valid persisted arrangement
  ```
- Enforce identical limits symmetrically on export AND streaming extraction: `backup.json` ≤ `16 MB`; every `charts/*.chordpro` and `drafts/*.chordpro` ≤ `MAX_BACKUP_CHART_BYTES` (65,536 bytes, plus `source.length <= LIMITS.chartSource` and `utf8Bytes(JSON.stringify(body)) <= MAX_BODY_BYTES`).
- Segment-based safe path validation (`charts/*.chordpro`, `drafts/*.chordpro`, no `\`, no control chars, no empty/`.`/`..` segments; interior dots like `Come... Thou Fount.chordpro` valid).
- Reject archives with unreferenced non-directory files (anything other than `backup.json`, referenced `charts/*.chordpro`, and referenced `drafts/*.chordpro`; ignores directory entries; Finder-rezipped metadata like `__MACOSX/` or `.DS_Store` is rejected cleanly with no partial commit).
- Detect `setlist.json` without `backup.json` → `BackupError('setlistBundle', ...)` with clear copy pointing to **Setlists**.

### 2.4 Restore Preview, Cohesive Merge/Replace & Atomic Commit (`src/client/backup/plan.ts`, `src/client/db/library/backup-operations.ts`, `AM3`, `AM4`, `AM12`, `AM15`)
- **Snapshot (`readBackupRestoreSnapshot(db)` in `src/client/db/library/live.ts`):** reads all live and tombstoned rows across all 6 entity tables + their `localRev`s + current `preferences` in one read-only Dexie transaction (shared by export and restore preview).
- **Cohesive Merge Mode (`mode: 'merge'`, default):**
  - **Tags:** match live local tag by `id` OR `normalizedLabel` (`foldKey`). If matched live, reuse its ID; if backup `id` collides with a local tombstone, allocate a fresh UUID.
  - **Songs:**
    - Absent locally → add with exact original `id` (fresh UUID if tombstoned locally).
    - Live local song with same `id` & identical portable body → `reuse` (unchanged).
    - Live local song with same `id` & differing portable body (shown clearly in preview, including metadata/flag diffs) → conflict choice:
      - `'keep-both'` (default): keep live local song untouched; import backup song + its arrangements + its songTags under fresh UUIDs (`"<title> (from backup)"`).
      - `'keep-existing'`: keep live local song metadata; still attach brand-new backup arrangements and deduplicated songTags (calling `context.touch(liveSong)` so MiniSearch re-indexes).
      - `'replace-existing'`: update live local song in place (preserving `revision`, `localRev`, and `touchRev`).
  - **Arrangements:**
    - Under a cloned/new song → create with fresh UUID (or exact original ID when parent song kept its original ID and arrangement ID is absent/untombstoned).
    - Under an existing live song:
      - Live arrangement with same `id` & same `songId`: identical `name` + `source` → `reuse`; differing `name`/`source` → conflict choice (`'keep-both'` adds `"<name> (from backup)"` with fresh UUID + `context.touch(liveSong)`; `'keep-existing'` skips; `'replace-existing'` updates in place preserving `revision` and `localRev`).
      - Collides with a **local tombstone** under a live song → **skip** (never resurrect deleted child under live parent).
      - Collides with a live arrangement on a *different* song → allocate fresh UUID under this song (`context.touch(liveSong)`).
  - **SongTags:** deduplicate strictly on `(mappedSongId, mappedTagId)` against live local `songTags`. If the backup link's `id` collides with a local tombstone under a live song, skip. Call `context.touch(liveSong)` when attaching new links to an unchanged live song.
  - **Setlists & SetlistEntries (merged strictly as a cohesive unit, `AM4`, `AM12`, `AM15`):**
    - **Target arrangement resolution (`AM15` — matching C1's `link-existing` / `keep-missing` distinction):** Treat `entry.missing: true` as a fact about the backup, not an instruction to force missingness. Resolve every restored entry against the **surviving state of the selected restore mode**:
      - If the backup arrangement was mapped to a surviving/created arrangement ID → link to that ID (`link-existing` / newly created).
      - Else if the entry's `arrangementId` and its parent song will survive live in the destination after the selected restore mode (e.g. `missing: true` in backup, or skipped by `keep-existing`, while that UUID is live locally in Merge mode) → link to that surviving live arrangement ID (`link-existing`) and verify both arrangement and parent song are still live at commit!
      - Else (arrangement absent, tombstoned, or soft-deleted in Replace mode) → retain the `arrangementId` and preserved `arrangementName`/`songTitle` snapshots (`keep-missing`, rendering via `SET-04` missing-arrangement resolution) and verify the target is still absent/deleted at commit!
    - Compare setlist body AND its ordered list of resolved entries (`position`, resolved `arrangementId`, `keyOverride`, `capoOverride`, `notes`, `arrangementName`, `songTitle`).
    - If live local setlist has same `id` and both setlist fields AND ordered entries match identically → `reuse` (unchanged).
    - If live local setlist has same `id` and ANY field, entry, or position differs → one setlist-level conflict choice:
      - `'keep-both'` (default): keep existing live setlist and its entries untouched; create `"<name> (from backup)"` with fresh setlist & entry UUIDs and positions `0..n-1`.
      - `'keep-existing'`: skip backup setlist and all its entries.
      - `'replace-existing'`: update setlist metadata in place (preserving `revision` and `localRev`), soft-delete local entries not retained, and write backup entries with normalized positions `0..n-1`. If any backup entry ID collides with an existing local tombstone or belongs to another setlist, allocate a **fresh UUID** rather than overwriting the tombstone; surviving live entry IDs on the same setlist update in place preserving `revision` and `localRev`.
    - If absent locally → add with exact original setlist & entry IDs (allocating fresh UUIDs if colliding with local tombstones) and normalized positions `0..n-1`.
  - **Unresolved edits (opt-in, default checked when present):** imported inside the same atomic transaction as new draft songs (if song absent) or `"<title> (backup draft)"` arrangements on the mapped song (never overwriting any live arrangement; calling `context.touch(liveSong)` when attached to a live song).
- **Replace Mode (`mode: 'replace'`, explicit opt-in when local library is non-empty, `AM4`):**
  - Compute the complete **post-remapping target ID sets** across all 6 tables (remapping any backup ID that collides with an existing local tombstone or different-parent entity to a fresh UUID, so tombstones are never resurrected and children never orphan).
  - Soft-delete (`context.remove`) **every** live local row across all 6 tables whose `id` is NOT in that post-remapping target ID set (emitting proper tombstones + outbox `'delete'` mutations).
  - Upsert/update every target row in place (preserving `existing.revision`, `localRev: localRevOf(existing)`, and `touchRev: touchRevOf(existing)` on surviving live IDs; `revision: null` on new IDs).
  - On a **fresh empty install (`BAK-04`)**, zero live rows and zero tombstones exist → 100% of original UUIDs, text, metadata, tags, songTags, arrangement references, and setlist order restore verbatim.
- **Single Atomic Transaction & Bidirectional Stale-Preview Verification (`AM3`, `AM4`, `AM15`):**
  - `restoreBackup(deps, plan)` runs inside ONE Dexie `db.transaction('rw', [...entityTables, tables.outbox, tables.preferences])` under shared `ACCOUNT_LOCK` + `checkIdentity(access, session)` (validating every body with `ENTITY_BODY_SCHEMAS` and `MAX_BODY_BYTES`, bumping `localRev` and `touchRev`, coalescing outbox entries identically to `runWrite`, and writing selected portable preferences atomically with zero outbox rows).
  - **Preconditions verified inside the transaction before ANY write:**
    1. Every reused or `link-existing` live entity (parent song, arrangement referenced by any restored setlist entry, tag, setlist) is still live at its exact previewed `localRev`.
    2. Every `keep-missing` arrangement target matches its exact previewed state: in Merge mode, the arrangement and its parent song are not both live (absent or tombstoned); in Replace mode, the target is either already absent/tombstoned OR currently live at its previewed `localRev` and included in this Replace plan's soft-delete set (so the committed Replace leaves it missing, `AM16`).
    3. Live ID sets and `localRev`s match for all touched/referenced tables (and all 6 tables in Replace mode, plus live `tags` `normalizedLabel` set in Merge mode).
    4. Any mismatch aborts with `{ kind: 'changed' }` (zero rows written), refreshing the preview cleanly.
  - Strip manifest-only keys (`chart`, `missing`, `id`, `updatedAt`) before `recordOf()`; on `QuotaExceededError` or any failure, Dexie rolls back entities, outbox, AND preferences atomically.

### 2.5 Separate Online Sign-Out & Durable-Intent-First Local Device Removal (`AUTH-06`, `AM1`, `AM9`, `AM14`)
- **Lint-confined deletion module (`src/client/db/delete-library.ts`):**
  - ONLY module in `src/client/` granted `restrictedSyntax('deleteDatabase')` in `eslint.config.ts` (verified in `tests/unit/build/lint-restrictions.test.ts`).
  - Uses raw `deps.indexedDB.deleteDatabase(name)` (never `createGuardedFactory`), asserting `name.startsWith(LIBRARY_DB_PREFIX)` (never deletes `alabaster-device`).
  - Returns `{ outcome: 'deleted' | 'blocked' | 'failed', lateDeleted?: Promise<boolean> }` (`3_000ms` `blockedTimeoutMs` on `onblocked`; `lateDeleted` resolves `true` if a queued delete finishes later so `clearPendingLibraryDeletion` cleans up).
- **Device registry helpers (`src/client/db/profiles.ts`):**
  - `readEnrollmentPaused(db)` / `setEnrollmentPaused(db, paused)`
  - `readPendingLibraryDeletions(db)` / `clearPendingLibraryDeletion(db, libraryId)`
  - `commitRemovalIntent(db, userId, libraryId)`: ONE atomic `alabaster-device` transaction verifying `profiles[userId]?.libraryId === libraryId`, deleting `profiles[userId]`, setting `activeUserId = null` (only if matching `userId`), setting `enrollmentPaused = true`, and adding `libraryId` to `pendingLibraryDeletions`.
  - `activateProfile(...)` returns a discriminated union `'activated' | 'stale-active' | 'pending-deletion'` (updated at both `#enrollOnce` and `#activateFor` call sites!).
- **Hard Cross-Tab Peer-Exclusion Lock (`src/client/db/library/open-lock.ts`, `AM14`, `AM16`):**
  - One shared constant helper `openLibraryLockName(libraryId)` returning `alabaster-open:${libraryId}`.
  - `LibraryOpenLock` (managed by `AccountRuntime`, synced with `unsaved.ts` recovery changes):
    - Whenever a tab opens an active library session (`libraryId`), it acquires a **shared** Web Lock on `openLibraryLockName(libraryId)` BEFORE publishing `library.session` / allowing editors or forms to become writable.
    - **Inactive-owner recovery coverage (`AM16`):** Whenever a tab holds in-memory `recoveries` for any library `R` (even if the tab later switched to a different active library `Y`), it ALSO holds a shared Web Lock on `openLibraryLockName(R)` until all recoveries for `R` are resolved or forgotten, and NEVER releases recovery-backed locks on `pagehide`.
    - On `pagehide`: for the active library, if the tab has **no** dirty work (`unsavedEditors().length === 0 && !hasDirtyForms() && recoveriesOfOwner(owner).length === 0`), it releases the active library's shared lock for BFCache eligibility; on `pageshow`, `runtime.ts` re-acquires the shared lock (waiting behind any exclusive removal) and confirms active ownership via `refresh()` BEFORE resuming `account.library` or allowing editors/forms to accept input.
    - If the tab **HAS** dirty work for the active library, it **KEEPS** `alabaster-open:${libraryId}` held across suspension so a suspended dirty peer can NEVER be erased unseen.
  - **Exclusive Peer-Exclusion Gate inside `removeLocalData()` (`AM14`, `AM16`):**
    - When `navigator.locks` is unavailable (cannot prove peer tabs cannot have or accept unconfirmed edits): **refuse removal immediately with `'locks-unavailable'` without modifying `profiles`, `activeUserId`, or `pendingLibraryDeletions`** (never treat a timeout as consent, and never tell the user to close tabs when Web Locks are unsupported).
    - When `navigator.locks` is available:
      1. Initiating tab temporarily releases only its own consented shared `alabaster-open:${libraryId}` hold (keeping `beginConfirmedSwitch()` editor hold active so its own tab remains inert).
      2. Initiating tab requests **exclusive** `openLibraryLockName(libraryId)` with `{ mode: 'exclusive', ifAvailable: true }`.
      3. If unavailable (`lock === null` — meaning ANY other tab is open on `libraryId`, suspended with dirty work, or holding an inactive-owner recovery for `libraryId`): re-acquire the initiating tab's shared hold and return `'other-tabs-open'` **without touching `profiles`, `activeUserId`, or `pendingLibraryDeletions`**.
      4. **Unconditional shared-hold restoration on pre-commit exits (`AM16`):** Wrap steps after releasing the initiating tab's shared hold in `try / finally`: if `removeLocalData()` exits for ANY reason before `commitRemovalIntent` commits (`'other-tabs-open'`, `'performing'`, `'ask-again'`, `'unreadable'`, profile mismatch, or error), keep editors inert until the initiating tab reacquires its shared `alabaster-open:${libraryId}` hold (plus recovery-backed holds) and rechecks ownership via `refresh()`.
      5. Once exclusive `alabaster-open:${libraryId}` is held and all preconditions pass: hold **exclusive** `alabaster-open:${libraryId}` across `commitRemovalIntent`, `library-removal-started`, and `deleteLibraryDatabase`. No peer tab can have unconfirmed edits or inactive recoveries, and any peer tab opening or resuming waits on shared `alabaster-open:${libraryId}` and sees the cleared profile on `refresh()` before ever becoming writable.
- **Outbox change token (`readOutboxToken(db)` in `src/client/db/library/live.ts`):** returns `{ count: number; token: string }` (canonical `(seq, opId)` list across pending outbox rows) so even a coalesced edit to an existing outbox row changes the token and triggers `'ask-again'`.
- **Strict Lock Ownership & Non-Reentrancy (`AM9`):**
  - Extend `LockLike` in `runner.ts` and `runtime.ts` to support `{ mode?: 'exclusive' | 'shared'; ifAvailable?: boolean }` and nullable `lock` callback argument.
  - Distinguish `'storage-retry'` (from `retryStorage()`, which does NOT clear `enrollmentPaused`) from explicit account-line `'try-again'` (which clears `enrollmentPaused` only when `pendingLibraryDeletions` is empty); pass `trigger` into `#run(signal, trigger)`.
  - **`refresh()` is strictly lock-free:** reads `profiles`, `activeUserId`, `enrollmentPaused`, and `pendingLibraryDeletions` from `alabaster-device`. Sets `pendingDeletion = pendingLibraryDeletions.length > 0`, clears any local reopen fence for IDs no longer in `pendingLibraryDeletions`, refuses to open any `libraryId` in `pendingLibraryDeletions`, and when `profile === null && enrollmentPaused && !pendingDeletion` sets `session = 'signed-out'`, `bootstrap = 'idle'`, `mismatch = null` so live tabs immediately display **Sign In**.
  - **`drainPendingDeletions()` (offline-capable):** owns `LOCK_NAME` + exclusive `ACCOUNT_LOCK` and is called ONLY from **unlocked** entrypoints (`runtime.ts` `onDatabase('open')` before `refresh()`, `runtime.ts` `onVisible` before `refresh()`, `retryPendingRemovals()`, and `async signIn()`). Short-circuits immediately without acquiring locks when `readPendingLibraryDeletions(registry)` is empty. Never deletes any `libraryId` referenced by a live profile; clears `libraryId` from `pendingLibraryDeletions` ONLY on `'deleted'` (and attaches cleanup to `lateDeleted` if `'blocked'`); NEVER clears `enrollmentPaused` and NEVER starts `#enroll()`.
  - **`#run(signal, trigger)` (already holds `LOCK_NAME`):** after `await this.refresh()` and `#performanceActive` check:
    1. If `pendingLibraryDeletions` is non-empty → set `bootstrap = 'idle'`, `pendingDeletion = true`, and **return** (never enters `#enroll()`).
    2. If `activeUserId === null && enrollmentPaused === true`: for any trigger other than explicit `'try-again'`, set `session = 'signed-out'`, `bootstrap = 'idle'`, and **return** BEFORE `#enroll()`. Explicit `'try-again'` clears `enrollmentPaused` only after verifying `pendingLibraryDeletions` is empty.
  - **`#enrollOnce(signal)`:** if `pendingLibraryDeletions.includes(profile.libraryId)` or `activateProfile` returns `'pending-deletion'` → sets `bootstrap = 'idle'`, `pendingDeletion = true`, and returns `done` cleanly.
  - **`AccountRuntime.removeLocalData(shownOutboxCount, shownOutboxToken, shownFrom, shownLibrary, stillAsShown)`:**
    1. Aborts in-flight auto runs (`abort-requested` + `this.#abort?.abort()`).
    2. Acquires `LOCK_NAME`, exclusive `ACCOUNT_LOCK`, non-blocking exclusive `PERFORMING_LOCK` (`ifAvailable: true`; returns `'performing'` if busy or `this.#performanceActive`), AND exclusive `openLibraryLockName(libraryId)` (`AM14`, `AM16`; returns `'locks-unavailable'` if Web Locks missing or `'other-tabs-open'` if busy, restoring the initiating tab's shared hold on every pre-commit exit without modifying any registry state).
    3. Re-verifies active profile matches `shownFrom`/`shownLibrary`, fresh `readOutboxToken(db)` matches `shownOutboxToken` (else `'ask-again'` / `'unreadable'`), and `stillAsShown()` holds (covering open editors + `recoveriesOfOwner(owner)` + `hasDirtyForms()`).
    4. **Commits durable removal intent FIRST** via `commitRemovalIntent(registry, userId, libraryId)`.
    5. Broadcasts `{ type: 'library-removal-started', userId, libraryId }`, closes local `#library`, wipes `forgetOwner({ userId, libraryId })`.
    6. Calls `deleteLibraryDatabase(deps.indexedDb, libraryId)`:
       - `'deleted'` → clears `pendingLibraryDeletions`, broadcasts `{ type: 'active-profile-changed' }`, refreshes state (`profile = null`, `session = 'signed-out'`, `bootstrap = 'idle'`, `pendingDeletion = false`), returns `'removed'`.
       - `'blocked'` → attaches `lateDeleted` cleanup, broadcasts `{ type: 'active-profile-changed' }`, refreshes state (`pendingDeletion = true`), returns `'blocked'`.
       - `'failed'` → broadcasts `{ type: 'active-profile-changed' }`, refreshes state (`pendingDeletion = true`), returns `'failed'`.
  - **`AccountRuntime.signIn()` (`async Promise<void>`):** runs `drainPendingDeletions()` (stopping cleanly if still pending), `await`s `setEnrollmentPaused(registry, false)`, then navigates to `/api/me`.
  - **`AccountRuntime.signOut()`:** leaves IndexedDB, active profile, and outbox 100% untouched; navigates top-level to `/cdn-cgi/access/logout`.

---

## 3. UI, Accessibility & Bundle Hygiene (`AM6`, `AM7`, `AM8`)

1. **`ExportPanel.vue` (`AM6`):**
   - Add optional `ownerKey?: string | null` and `errorCopy?: string` props, plus `handed` emit (fired inside `onSave()` and inside `onShare()` only when `shareFile()` returns `true` — never on cancellation).
   - Watch `ownerKey` to call `reset()` immediately whenever the active account/library changes, and verify `ownerKey` still matches the key captured at `onPrepare()` before executing `onSave()` / `onShare()` or emitting `handed`.
2. **`BackupSection.vue` (mounted in `SettingsView.vue` when `library.session !== null`):**
   - Verbatim `COPY.md` Backup Reminder (`Keep a copy that’s always yours.`, Files / iCloud Drive guidance, truthful `Last backup: <date>` or `No backup exported yet`).
   - `ExportPanel` (**Export Full Backup**) wired to `exportFullBackup()` with `ownerKey` and `COPY.md` `errorCopy` (*"Your backup couldn’t be created. Try again before removing this device."*). On `@handed`, writes `'backup.lastExportedAt'` directly via non-optimistic `writePreference(access, originSession, ...)` so `Last backup:` updates only after confirmed persistence of the handoff timestamp.
   - Keeps a persistent `<LiveRegion>` mounted in `BackupSection.vue` announcing `COPY.md` *"Your backup has been restored."* after dialog close, and resets `exportPanel` after restore.
3. **`BackupRestoreDialog.vue`:**
   - File picker (`.zip`, disabled while reading or committing, generation-guarded, clears `input.value` on select).
   - Preview summary showing exact counts (`songs`, `arrangements`, `setlists`, `tags`, conflicts, and optional `unresolved edits`) + backup export date, dynamically updating when toggling between **Merge** and **Replace**.
   - Mode selector (`ToggleGroup type="single" variant="filter"`, guarding against empty deselection; **Replace Songbook** shown only when local library is non-empty).
   - When **Replace Songbook** is selected: displays explicit destructive warning with local item & unsynced edit counts + inline **Export Backup First** `ExportPanel` (wired with `ownerKey` and `@handed`) + destructive confirm button styling.
   - In **Merge** mode when conflicts exist: `<NativeSelect>` (mobile-safe at 375px) for conflict strategy (**Keep existing & add copies** / **Keep existing only** / **Replace existing**).
   - Checkboxes (`min-h-11` touch-target rows): **Restore display & instrument preferences** (default checked on empty library, unchecked on merge) and (when present) **Import unresolved edits as drafts**.
   - Blocks Escape/overlay dismissal while committing; emits `restored` on `ok`; displays `COPY.md` *"This backup couldn’t be restored. Your existing library hasn’t changed."* on rejection/rollback (or specific hints for Setlist Bundles and newer backup versions).
4. **`AccountSection.vue`, `SignOutDialog.vue`, `RemoveLocalDataDialog.vue`, `copy-map.ts`, `use-songbook-notices.ts`, `NoticeContent.vue` & `SettingsView.vue` (`AM7`):**
   - Separate `min-h-11` **Sign Out** (hidden/disabled when `account.session === 'signed-out'`) and **Remove Local Data** (destructive) actions in `AccountSection.vue`.
   - `SignOutDialog.vue`: `COPY.md` online-only sign-out copy, dynamically checking `readiness.online` before navigating to `/cdn-cgi/access/logout`.
   - `RemoveLocalDataDialog.vue`:
     - Uses `beginConfirmedSwitch()` editor hold during removal, `await nextTick()` before `hold.release()` on `'removed'`, plain `<Button variant="destructive">` (not auto-closing `AlertDialogAction`), blocks Escape/outside dismissal while removing, and renders non-`'removed'` outcomes (`'performing'`, `'other-tabs-open'`, `'locks-unavailable'`, `'blocked'`, `'failed'`, `'ask-again'`, `'unreadable'`) inline in `role="alert"` (with distinct copy for `'locks-unavailable'` vs `'other-tabs-open'`, and specific oversized-draft export guidance pointing to **Export a Copy**).
     - Explicit three-state copy (`outbox > 0`/unsaved/recoveries/dirty forms → verbatim `COPY.md` unsynced warning + **Export Backup First** wired with `@handed` + per-editor **Export a Copy**; `outbox === 0` & clean → distinct calm destructive confirmation + optional **Export Backup First** when `library.session !== null`; `outbox === null` → unreadable warning + **Try Again**).
     - If removal returns `'blocked'` or `'failed'` (after `commitRemovalIntent` cleared `account.profile`), switches the dialog primary action to **Retry Removal** (`account.retryPendingRemovals()`).
   - `copy-map.ts` / `use-songbook-notices.ts` / `NoticeContent.vue`: check `account.pendingDeletion` BEFORE the `if (library === 'complete' || !online)` short-circuit so offline **Retry Removal** renders in `songbook-line` without duplicating a second notice in `SettingsView.vue`.
   - `SettingsView.vue`: hosts persistent post-removal confirmation `<LiveRegion>` outside `AccountSection`.
5. **Bundle & Lint Enforcement (`AM8`):**
   - `eslint.config.ts`: allow `deleteDatabase` strictly in `src/client/db/delete-library.ts`; add `src/client/backup/**/*.ts` to `app/client-light-engine`.
   - `scripts/bundle-checks.ts`: add `SettingsView` to `LIGHT_SCREENS` & `SCREENS`, AND add explicit `NO_JSZIP_SCREENS = ['SettingsView']` check verifying `JSZip` is NOT in `SettingsView`'s static closure while staying in its precached lazy chunk.

---

## 4. Lean Testing & Verification Plan

1. **Unit — Backup Export, Validation, Restore & Security (`tests/unit/backup/backup.test.ts`):**
   - Full library export (`BAK-02`) covering songs, arrangements + portable UTF-8 `.chordpro` files (including a near-65 KiB valid saved chart), setlists + order + overrides + missing entries, tags + songTags, validated device preferences (excluding `backup.lastExportedAt`), owner-scoped unresolved drafts, and strict portable body-projected open conflicts; asserts **zero credentials/tokens/`userId`/`libraryId`/`email`/`deviceId`** anywhere in manifest or ZIP bytes.
   - **>250-chart round-trip (`AM2`):** exports and restores 260 charts into a fresh empty library, proving full-library limits work past C1's 250-entry cap while C1 setlist bundle defaults remain 250.
   - Fresh-install restore (`BAK-04`): verifies exact song/arrangement/setlist/entry/tag/songTag counts, exact original UUIDs, ChordPro text, metadata, arrangement references, setlist order, transactional preferences, and outbox creation.
   - Merge vs. Replace & conflict integrity (`BAK-03`, `AM4`, `AM15`, `AM16`): tests cohesive **reordered setlist + removed entry** merge (`keep-both`, `keep-existing`, `replace-existing` with tombstoned entry ID fresh-UUID allocation), `missing: true` entry linking when destination has UUID live in Merge vs staying missing when absent or soft-deleted in Replace mode (explicitly testing Replace mode where a `missing: true` entry's UUID is currently live locally and scheduled for soft-deletion), child-tombstone non-resurrection under live parents, top-level tombstone fresh-UUID remapping, tag `normalizedLabel` + `songTag` deduplication, `localRev`/`revision`/`touchRev` preservation on in-place updates, `touchRev` bump on attached children, Replace soft-deletion across all 6 tables, and bidirectional stale-preview rejection (including deleted reused arrangement target).
   - Malformed / unsafe / rollback cases (`BAK-03`): rejects non-ZIP, oversized archive, path traversal, symlinks, encrypted entries, CRC-32 mismatch, smuggled extra files, setlist bundle uploaded as full backup, `schemaVersion > 1`, broken foreign key, and simulated `QuotaExceededError` mid-restore proving atomic rollback of entities, outbox, AND selected preferences.
2. **Unit — Local Device Removal & Sign-Out (`tests/unit/bootstrap/remove-local.test.ts`):**
   - `removeLocalData` acquires exclusive `alabaster-open:${libraryId}` before committing durable removal intent, deletes ONLY the active user's library DB and profile (leaving another user's profile and DB untouched), sets `enrollmentPaused = true` so subsequent automatic `launch`/`visible`/`online` runs do NOT re-enroll (and `'storage-retry'` never clears `enrollmentPaused`), clears `enrollmentPaused` on `async signIn()`, wipes owner-only `recoveries`, catches coalesced outbox edits via `readOutboxToken` (`ask-again`, verifying the initiating tab reacquires its shared `alabaster-open:${libraryId}` hold on pre-commit abort), refuses `'performing'` when another tab holds `alabaster-performing` and `'locks-unavailable'` when Web Locks are absent, verifies **(a) an existing silent/suspended dirty peer or inactive-owner recovery peer makes removal refuse `'other-tabs-open'` with zero registry mutations**, verifies **(b) a peer tab arriving or attempting its first edit after exclusive grant waits behind `alabaster-open:${libraryId}` and sees the cleared profile without ever becoming writable** (`AM14`, `AM16`), and tests **blocked removal → blocked re-enroll → offline `drainPendingDeletions()` → re-enroll → subsequent drain never deletes the newly enrolled library** (`AM1`, `AM9`).
   - `signOut` navigates to `/cdn-cgi/access/logout` while leaving IndexedDB, active profile, and outbox untouched.
3. **Component — Backup UI, Truthful `Last backup` & `AUTH-06` Dialogs (`tests/component/backup-auth-ui.test.ts`):**
   - `BackupSection` renders `COPY.md` reminder + `No backup exported yet`, does NOT update on prepare or cancelled share, updates `Last backup: <date>` only after confirmed `writePreference()` on `@handed`, and invalidates prepared ZIP on `ownerKey` change.
   - `AccountSection`, `SignOutDialog`, and `RemoveLocalDataDialog` render all three removal states truthfully (`outbox > 0` verbatim `COPY.md` warning + **Export Backup First** + failure copy, `outbox === 0` clean destructive prompt, `outbox === null` unreadable + **Try Again**; post-`'blocked'` switches to **Retry Removal**) and keep online sign-out separate from local removal.
4. **Playwright E2E (`tests/e2e/backup-restore.spec.ts` — 2 consolidated end-to-end journeys):**
   - **Test 1 (`BAK-02`–`BAK-05` offline round-trip + invalid archive rejection + axe):** Enroll Alice, create a custom keyed song with tags and a setlist with overrides/order, go offline, export a full backup ZIP from Settings → Backup & Restore, verify `Last backup:` updates truthfully, verify malformed & setlist-bundle ZIPs reject without changing library; enroll a fresh empty profile online then go offline, restore Alice's backup offline, and verify exact song/arrangement/tag/setlist counts, text, metadata, arrangement references, and setlist order + zero serious axe violations.
   - **Test 2 (`AUTH-06` Sign Out vs Remove Local Data + `v0.2.0` About visibility):** Verify `v0.2.0 (<sha>)` in Settings → About; click **Sign Out** online → confirm mock Access logs out while Alice's local library stays readable offline; re-sign in, make an offline edit (`outbox > 0`), open **Remove Local Data** → verify unsynced warning & **Export Backup First** → confirm removal → verify Alice's library DB is deleted, online reload stays signed-out without silently re-downloading, and zero serious axe violations.
5. **Build / Lint / Copy Tests:** Update `tests/unit/copy/catalog.test.ts`, `tests/unit/build/lint-restrictions.test.ts`, and `tests/unit/build/bundle-checks.test.ts`.
6. **Full Verification Suite:** `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm check:deploy-config`, `pnpm test:e2e`.

---

## 5. Planned File Changes

- **Modified:**
  - `package.json` (`0.1.0` → `0.2.0`)
  - `eslint.config.ts` (allow `deleteDatabase` strictly in `src/client/db/delete-library.ts`; add `src/client/backup/**/*.ts` to `app/client-light-engine`)
  - `lint/restrictions.ts` (update `deleteDatabase` restriction message to name `src/client/db/delete-library.ts`)
  - `scripts/bundle-checks.ts` (add `SettingsView` to `LIGHT_SCREENS`, `SCREENS`, and `NO_JSZIP_SCREENS`)
  - `src/client/archive/zip.ts` (parameterize `buildHardenedZipBlob` with `number | ZipWriteLimits`, keeping C1 defaults)
  - `src/client/db/factory.ts` (update comment noting explicit user-confirmed library deletion is confined to `delete-library.ts`)
  - `src/client/db/records.ts` (widen `deviceTables.deviceState` record union for `enrollmentPaused` and `pendingLibraryDeletions`)
  - `src/client/db/library/preferences.ts` (`backup.lastExportedAt` preference + `BACKUP_PREFERENCE_KEYS`)
  - `src/client/db/library/live.ts` (`readBackupRestoreSnapshot`, `readFullBackupSnapshot`, `readOutboxToken`)
  - `src/client/db/profiles.ts` (`readEnrollmentPaused`, `setEnrollmentPaused`, `readPendingLibraryDeletions`, `clearPendingLibraryDeletion`, `commitRemovalIntent`, `activateProfile` discriminated result)
  - `src/client/bootstrap/channel.ts` (`library-removal-started` message)
  - `src/client/bootstrap/runner.ts` (extended `LockLike`, `LibraryOpenLock` integration, `signOut`, `async signIn`, lock-free `refresh()`, unlocked `drainPendingDeletions()`, `#run(signal, trigger)` `enrollmentPaused` / `pendingDeletion` / `'storage-retry'` gate, `removeLocalData`, cross-tab handlers)
  - `src/client/readiness/runtime.ts`, `src/client/readiness/copy-map.ts`, `src/client/readiness/use-songbook-notices.ts`, `src/client/components/NoticeContent.vue`, `src/client/stores/account.ts` (wire extended locks, `signOut`, `async signIn`, `removeLocalData`, `retryPendingRemovals`, `'storage-retry'`, offline `pendingDeletion` notice)
  - `src/client/editor/unsaved.ts`, `src/client/views/ChartEditorView.vue` (`OpenEditor.draftSnapshot?()`, `recoveriesOfOwner`, `snapshotUnresolvedDrafts`, `forgetOwner`)
  - `src/client/components/library/ExportPanel.vue` (`ownerKey` binding/invalidation, `errorCopy`, `handed` emit)
  - `src/client/components/AccountSection.vue` (separate **Sign Out** and **Remove Local Data** controls)
  - `src/client/views/SettingsView.vue` (mount `BackupSection`, `SignOutDialog`, `RemoveLocalDataDialog`, persistent post-removal `<LiveRegion>`)
  - `src/client/copy/en.ts` (centralized `COPY.md` approved + proposed C2 strings)
  - `tests/e2e/support/access-proxy.ts` (handle `/cdn-cgi/access/logout`)
  - `tests/unit/copy/catalog.test.ts`, `tests/unit/build/lint-restrictions.test.ts`, `tests/unit/build/bundle-checks.test.ts`
  - `README.md`, `docs/device-verification.md` (add Slice C2 docs & section G physical-device checklist)
- **Added:**
  - `src/client/db/delete-library.ts` (lint-confined raw `indexedDB.deleteDatabase` wrapper with `blockedTimeoutMs` & `lateDeleted`)
  - `src/client/db/library/open-lock.ts` (`openLibraryLockName(libraryId)` + `LibraryOpenLock` shared/exclusive cross-tab session & dirty-suspension guard)
  - `src/client/backup/schema.ts` (strict portable Zod schemas, `BACKUP_ZIP_LIMITS`, `MAX_BACKUP_CHART_BYTES`, `BackupError`)
  - `src/client/backup/archive.ts` (`exportFullBackup`, `parseBackupBytes`, `parseBackupFile`)
  - `src/client/backup/plan.ts` (`previewBackupRestore`, `buildBackupRestorePlan`)
  - `src/client/db/library/backup-operations.ts` (`restoreBackup` single atomic Dexie transaction covering entities, outbox, and selected preferences)
  - `src/client/components/backup/BackupSection.vue`
  - `src/client/components/backup/BackupRestoreDialog.vue`
  - `src/client/components/SignOutDialog.vue`
  - `src/client/components/RemoveLocalDataDialog.vue`
  - `tests/unit/backup/backup.test.ts`
  - `tests/unit/bootstrap/remove-local.test.ts`
  - `tests/component/backup-auth-ui.test.ts`
  - `tests/e2e/backup-restore.spec.ts`
