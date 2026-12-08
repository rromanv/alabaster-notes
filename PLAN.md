# Slice C1 — Setlists + performance

| Field | Value |
| --- | --- |
| Slice | C1 (`PRD.md` §9 Milestone C, version 1.3) |
| Release Version | `0.1.0` (`v0.1.0` annotated tag & production deploy — explicitly authorized by owner in the Milestone C autonomous run instructions when Council passes with green CI and no `[Human Gate]` blocks) |
| Revision | 3 (Plan Gate Round 3 — owner authorized up to 5 plan rounds for this iteration; integrates Round 2 `AM1–AM7` directly into §§2–7; see §9–§10) |
| Branch | `feat/c1-setlists-performance`, cut from `main` at `984d8ad` |
| PRD IDs | `SET-01`–`SET-05`, `PERF-01`–`PERF-08`, plus `MUS-07` capo-visibility completion & owner-directed SemVer visibility |
| Builds on | A1/A3 PWA shell & Dexie v1 tables (`setlists`, `setlistEntries`, `preferences`), B1/B1.1 music engine (`parseChart`, `layoutChart`, `transposeSource`, `guitar`/`piano` adapters, `@/music/light`), B2 library & export/import helpers, B3 preferences, unsaved-editor registry & mobile UI patterns |
| Exit criteria (`PRD.md` C1 row) | Offline setlist and performance E2E tests, original arrangement unchanged, simulated wake-lock failure and visibility handling |
| `[Human Gate]` | None required for C1 PR merge/deploy. Physical iOS/iPadOS 27 hardware verification (real Screen Wake Lock, swipe, auto-scroll, safe areas) remains **Pending** under Milestone D (`PRD.md` §9, §10) and is documented in `docs/device-verification.md` §F; Playwright simulation does not satisfy it. |

---

## 1. Requirements & Scope

| ID | What C1 delivers | Out of scope / deferred |
| --- | --- | --- |
| `SET-01` | Create, rename/edit details (optional calendar date + notes), duplicate (deep-copying live entries), archive/restore, and delete (confirmed, tombstoning setlist + entries) setlists completely offline. | Rehearsal/service templates (`SET-06`, P1). |
| `SET-02` | Add, remove, and reorder entries in a setlist; the same song (or arrangement) may appear more than once; touch-accessible Move Up/Down buttons alongside pointer drag-and-drop; song picker excludes drafts and archived songs by default with an explicit toggle to include drafts (`LIB-06`). | — |
| `SET-03` | Each entry references a specific arrangement and supports independent sounding key override, capo override (shown only when the active instrument adapter reports `supportsCapo === true`, `MUS-07`), and optional performance notes, with `COPY.md`'s approved override note. | Pinned revision per entry (`SET-06`, P1). |
| `SET-04` | Deleting or archiving a song/arrangement never removes setlist entries. Missing entries display `COPY.md`'s approved notice (`setlist.missingArrangement`) with explicit **Pick Another Arrangement** and **Remove from Setlist** actions. Archived entries show an explicit archived notice with **Restore Song**, **Pick Another Arrangement**, and **Remove from Setlist** actions. | — |
| `SET-05` | Offline export/import of portable `.zip` setlist bundles containing versioned `setlist.json` (strictly typed manifest with stable IDs, songs, arrangements, entries, overrides, notes) and individual UTF-8 `.chordpro` files under `charts/`. Raw Central + Local Header preflight, `0x7075` parity check, and cancellable streaming decompression with incremental CRC-32 enforce all limits before allocation; identical limits gate export; preview validates all dependencies bidirectionally inside `runWrite()` and never overwrites local records or resurrects tombstones. | Full-library backup/restore (`C2`). |
| `PERF-01` | Distraction-free full-viewport performance routes (`/perform/song/:songId?arrangement=<id>` and `/perform/setlist/:setlistId?entry=<entryId>`) hiding desktop sidebar and mobile tab bar, removing `<main>` shell padding, respecting `env(safe-area-inset-*)`, and using ≥ 44×44 px touch targets. | — |
| `PERF-02` | Render charts using B1's `layoutChart` + `ChartView`, keeping chords bound above lyric anchors with word-boundary wrapping across all display sizes. | — |
| `PERF-03` | Adjustable font size (`14–32 px`, step `2`), line spacing (`compact`/`normal`/`relaxed`), chord color (`default`/`accent`/`high-contrast`), contrast (`standard`/`high`), performance theme (`system`/`light`/`dark`), and display mode (`chordsAndLyrics`/`lyricsOnly`), persisted locally per library in Dexie `preferences` (non-synced, zero outbox entries, debounced with local-state hold on rapid adjustments). Theme and contrast attributes apply to `document.documentElement` while performing so portaled dialogs and safe areas match. | — |
| `PERF-04` | Large touch Previous/Next song buttons, on-screen Page Up/Page Down scroll controls, setlist song-jump dialog, optional horizontal swipe navigation (enabled by default, toggleable in display settings, ignoring interactive targets and horizontally scrollable elements such as `<pre>` tab blocks), and guarded desktop keyboard shortcuts (`ArrowLeft`/`ArrowRight`, `PageUp`/`PageDown`). | Bluetooth HID pedal config (`PERF-10`, P1); annotations / section-jump (`PERF-09`, P1). |
| `PERF-05` | `AutoScroller` with adjustable speed (`1–10`, saved locally), Start/Pause, Reset to top, sub-pixel accumulator, automatic pause at chart bottom, immediate pause on deliberate manual scrolling (`wheel`, touch scroll, pointer drag, scroll keys, and on-screen Page Up/Down buttons), and automatic pause on entry change, route leave, or `visibilitychange` (`hidden`). | — |
| `PERF-06` | `WakeLockController` requesting `navigator.wakeLock.request('screen')` while performing, releasing cleanly on exit (including late-resolving requests), reacquiring on `visibilitychange` (`visible`) when supported, and displaying `COPY.md`'s approved non-disruptive `role="status"` banner if unsupported or rejected. | Physical iOS/iPadOS 27 hardware verification (Milestone D `[Human Gate]`). |
| `PERF-07` | Change sounding key (mode-filtered key picker + `-1`/`+1` semitone steps) and capo (gated on `adapter.supportsCapo`) during performance without mutating canonical arrangement `source`. Optional explicit **Save as New Arrangement** saves sounding transposition only via `transposeSource()` + `addArrangementFrom()` (with exhaustive refusal copy). Optional explicit **Apply to Setlist Entry** when performing from a setlist with a known key. | — |
| `PERF-08` | Performance-route isolation initialized synchronously before `startReadiness()` so cold entry, direct URL reloads, in-flight session-check retries, storage retries, and automatic `online`/`visible`/`pageshow` triggers never issue `/api/*` requests during performance. `PerformanceView` mounts no `LibraryGate` or `SwitchAccountDialog`. Outside performance mode, surface `COPY.md`'s approved **Update Ready** `role="status"` banner; **Refresh** flushes and locks open editors inert, checks dirty forms, uses a shared/exclusive Web Lock (`alabaster-performing`) + fail-safe window-message fallback to block activation if any tab is performing (including via in-app `pushState`), and re-verifies worker identity, route, and unsaved state before reloading. | Incremental foreground sync (`C3`). |
| `MUS-07` & SemVer Visibility | Expose `Instrument` (`Guitar` / `Piano`) preference in Settings (`SettingsView.vue`) and Performance key controls; gate capo controls strictly on `adapter.supportsCapo`. Owner-directed SemVer visibility: keep `package.json` at `0.1.0` for C1, inject `__GIT_SHA__` and explicit validated `__DEPLOY_CHANNEL__` (`DEPLOY_CHANNEL=production|preview`, default `production`), show `v0.1.0 (<sha>)` or `v0.1.0-preview.<sha>` in Settings → About (`app-version`) alongside `Build` (`app-build`), and update deploy docs accordingly. | Bump to `0.2.0` (C2) and `0.3.0` (C3). |

**Exclusions (Strict):** No full-library ZIP backup/restore (C2), no incremental push/pull sync or server/D1/Worker changes (C3), no new npm dependencies (zero license additions), no Dexie schema version bump (reuses existing v1 stores), no P1/P2 features.

---

## 2. Data Model & Schema Compatibility

### 2.1 Shared Helpers & Zod Schemas (`src/shared/date.ts`, `src/shared/limits.ts`, `src/shared/entities.ts`)

- **`src/shared/date.ts` (new, runtime-neutral):** pure `isRealCalendarDate(value: string): boolean` checking `YYYY-MM-DD` with explicit Gregorian month lengths and leap-year arithmetic (`(y % 4 === 0 && y % 100 !== 0) || y % 400 === 0`), zero `Date.parse` quirks.
- **`LIMITS` (`src/shared/limits.ts`):** add `setlistNotes: 10_000` and `entryNotes: 2_000`.
- **Additive optional fields (backward-compatible with A3 snapshots and older clients):**
  - `SetlistBodySchema`: existing `name`, plus optional `date` (`isRealCalendarDate`, nullable), `notes` (`Text(LIMITS.setlistNotes)`, nullable), `isArchived` (`z.boolean()`, absent reads `false`).
  - `SetlistEntryBodySchema`: existing `setlistId`, `position`, `arrangementId`, `keyOverride`, `capoOverride`, plus optional `notes` (`Text(LIMITS.entryNotes)`, nullable), `arrangementName` (`Text(LIMITS.arrangementName)`, nullable), `songTitle` (`Text(LIMITS.title)`, nullable).

### 2.2 Local Dexie Records, Writes & Preferences (`src/client/db/`)

- **Zero Dexie schema bump (`LIBRARY_SCHEMA` stays v1):** `setlists`, `setlistEntries`, and `preferences` already have all required indexes.
- `SetlistRecord` & `SetlistEntryRecord` (`src/client/db/records.ts`): add matching optional fields (`isArchived?: boolean` directly on `SetlistRecord`, preserving lossless `bodyOf`/`recordOf`/`projectItems` projection).
- **Atomic Setlist Writes (`src/client/db/library/setlist-operations.ts`):** every mutation uses `runWrite()` (shared `ACCOUNT_LOCK`, active-profile check, Zod + `MAX_BODY_BYTES` validation, atomic entity + outbox write/coalescing):
  - `createSetlist`, `updateSetlist` (`localRev` check), `setSetlistArchived`, `duplicateSetlist` (clones setlist with `isArchived: false` + ordered live entries with fresh UUIDs), `deleteSetlist` (tombstones setlist + all live entries).
  - `addSetlistEntry` (verifies live setlist + live arrangement + live song; appends at `maxPosition + 1`; allows duplicate songs/arrangements; snapshots `arrangementName` & `songTitle`).
  - `updateSetlistEntry` (`localRev` check; validates `keyOverride` with `isKeyValue` from `@/music/light` and `capoOverride` in `0..11`; when `arrangementId` changes, verifies new arrangement + song are live and refreshes snapshots).
  - `removeSetlistEntry` (tombstones entry and normalizes remaining live entries' `position` to `0..n-1`, updating only changed positions).
  - `reorderSetlistEntries(deps, { setlistId, expectedOrder, orderedIds })`: inside `runWrite`, verifies current live order (sorted by `position`, tie-broken by `id`) matches `expectedOrder` element-for-element AND `orderedIds` is an exact permutation — prevents silently undoing another tab's reorder (`AGENTS.md`); writes only entries whose `position` changed.
  - `importSetlistBundle(deps, plan)`: atomic single-transaction commit verifying every previewed dependency (see §3.3).
- **Live Queries (`src/client/db/library/live.ts`):**
  - `readSetlists(db)`: live setlists + live entry counts per setlist.
  - `readSetlistDetail(setlistId)`: live setlist + ordered live entries (`position`, tie-broken by `id`) + resolution per entry (`'ok' | 'archived' | 'missing'`), arrangement & song records (including tombstoned metadata), and live sibling arrangements per song.
  - **Missing arrangement name precedence (`SET-04`):** (1) live or tombstoned `arrangements.get(entry.arrangementId)?.name`, (2) stored `entry.arrangementName`, (3) fallback copy `t('setlist.unnamedArrangement')`.
- **Performance Preferences (`src/client/db/library/preferences.ts` & `src/client/library/use-preference.ts`):**
  - Extend `PreferenceValues`, `SCHEMAS`, `PREFERENCE_DEFAULTS` (per-library, non-synced, zero outbox entries):
    - `'perf.fontSize'`: even int `14..32` (`14, 16, 18, 20, 22, 24, 26, 28, 30, 32`, default `18`)
    - `'perf.lineSpacing'`: `'compact' | 'normal' | 'relaxed'` (default `'normal'`)
    - `'perf.chordColor'`: `'default' | 'accent' | 'high-contrast'` (default `'default'`)
    - `'perf.contrast'`: `'standard' | 'high'` (default `'standard'`)
    - `'perf.theme'`: `'system' | 'light' | 'dark'` (default `'system'`)
    - `'perf.display'`: `'chordsAndLyrics' | 'lyricsOnly'` (default `'chordsAndLyrics'`)
    - `'perf.scrollSpeed'`: int `1..10` (default `3`)
    - `'perf.swipeNav'`: boolean (default `true`)
  - `usePreference` supports an optional `debounceMs` (`250 ms` for rapid font-size / scroll-speed controls): while a debounce timer is armed, tracks the pending local value so unrelated `liveQuery` emissions cannot snap controls back, and flushes using the captured `LibrarySession` on unmount (`AM6`).

---

## 3. Hardened ZIP Archive Layer & Setlist Bundle (`SET-05`)

### 3.1 Reusable Hardened ZIP Reader (`src/client/archive/zip.ts` — shared groundwork for C2)

Constants: `MAX_ZIP_BYTES = 10 * 1024 * 1024` (10 MB), `MAX_ZIP_ENTRIES = 250`, `MAX_EXPANDED_BYTES = 20 * 1024 * 1024` (20 MB), `MAX_MANIFEST_BYTES = 1024 * 1024` (1 MB), per-chart byte limit `MAX_SOURCE_BYTES` (`64_512`).

1. **Raw Central + Local Header Preflight (BEFORE calling `JSZip.loadAsync` — `AM3`):**
   - Check `.zip` filename extension and `file.size <= MAX_ZIP_BYTES` before reading bytes.
   - Parse the raw `Uint8Array` End of Central Directory (`0x06054b50`), Central Directory headers (`0x02014b50`), AND each member's corresponding Local File Header (`0x04034b50` at `localHeaderOffset`) directly (deterministic binary scan; zero extra dependencies):
     - Reject truncated/corrupt archives, multi-disk archives, ZIP64 sentinels (`0xffff` / `0xffffffff`), and any member count `> MAX_ZIP_ENTRIES`.
     - Reject any member with GP bit 0 set (encrypted) or Unix external attribute symlink mode (`((extAttr >>> 16) & 0o170000) === 0o120000`).
     - Require byte-for-byte identical raw filename bytes between Central Directory and Local File Header. Parse extra fields in BOTH headers and reject any Info-ZIP Unicode Path extra field (`0x7075`) that is malformed or whose decoded path differs from the raw UTF-8 filename (eliminating JSZip 3.10.2 `zipEntry.js` local-header / `0x7075` differentials).
     - Decode every raw member name with strict UTF-8 (`TextDecoder('utf-8', { fatal: true })`); reject empty names, leading `/`, `\`, `..` path segments, Windows drive prefixes (`^[A-Za-z]:`), NUL/control characters (`[\u0000-\u001f\u007f]`), AND any duplicate raw or normalized path (across both files and directory entries) before JSZip can strip or overwrite them.
     - Reject declared uncompressed sizes exceeding per-entry (`MAX_MANIFEST_BYTES` / `MAX_SOURCE_BYTES`) or `MAX_EXPANDED_BYTES` cumulative limits; record each member's Central Directory `crc32`.
2. **Bounded Streaming Decompression with Incremental CRC-32 (through lazy `jszip` — `AM3`):**
   - Load with `JSZip.loadAsync(bytes, { checkCRC32: false })` (never eager CRC buffer allocation).
   - Assert exact post-load member parity: every non-directory member in `zip.files` matches an expected preflight `rawName`, has `entry.name === rawName`, and has `unsafeOriginalName === undefined || unsafeOriginalName === rawName` (rejecting any JSZip normalization rewrite or silent overwrite).
   - Extract each needed file via `entry.internalStream('uint8array')` (wrapped behind a narrow strict-TS interface, zero `any`), counting actual streamed bytes per file and cumulatively AND updating a standard table-driven IEEE CRC-32 incrementally per chunk. If any chunk pushes a file or the archive total over its cap (forged header / ZIP bomb), immediately call `stream.pause()` and reject without retaining memory; at stream end, assert computed CRC-32 equals the Central Directory `crc32` (catching same-length silent corruption on both stored and deflated members!).

### 3.2 Versioned `setlist.json` Manifest Schema (`src/client/setlists/bundle.ts`)

```ts
{
  format: 'alabaster-setlist',
  schemaVersion: 1,
  exportedAt: string, // ISO-8601
  setlist: {
    id: Id,
    name: string,        // 1..120
    date: string | null, // real YYYY-MM-DD or null
    notes: string | null,// 1..10_000 or null
    isArchived: boolean,
  },
  songs: [{
    id: Id,
    title: string,
    alternateTitle: string | null,
    language: string | null,
    notes: string | null,
    sourceReference: string | null,
    isDraft: boolean,    // preserved on import; newly imported songs always start isArchived: false
  }],
  arrangements: [{
    id: Id,
    songId: Id,          // must exist in `songs`
    name: string,
    chart: string,       // exact relative path `charts/<file>.chordpro`, unique per arrangement
  }],
  entries: [{
    id: Id,
    position: number,    // non-negative int
    arrangementId: Id,   // references `arrangements` when missing === false
    missing: boolean,    // true => arrangement was missing at export (SET-04 preserved)
    keyOverride: string | null, // validated with `isKeyValue` when non-null
    capoOverride: number | null,// 0..11 or null
    notes: string | null,
    arrangementName: string | null,
    songTitle: string | null,
  }],
}
```

- **Strict manifest cross-checks:** reject duplicate IDs within `songs`, `arrangements`, or `entries`; reject any `arrangement.songId` missing from `songs`; reject `missing: false` entries pointing outside `arrangements` or `missing: true` entries pointing inside `arrangements`; require 1:1 exact match between non-directory ZIP members and `{ 'setlist.json', ...arrangements.map(a => a.chart) }`; validate every chart with `fitsLimits(text)` (`<= LIMITS.chartSource` chars and `<= MAX_SOURCE_BYTES` UTF-8 bytes) and check `MAX_BODY_BYTES` for every planned entity body during preview.
- **Export symmetry (`exportSetlistBundle`):** applies the exact same limits (`<= 250` files, `setlist.json <= 1 MB`, total uncompressed `<= 20 MB`, generated `.zip <= 10 MB`) before offering Save/Share; reports missing entries left without chart files and clearly labels the export as a **setlist bundle** (not a full library backup, `COPY.md` Truthful Reassurance).

### 3.3 Non-Destructive Import Preview & Transactional Verification (`AM4`)

- `planSetlistImport(bundle, localSnapshot)` classifies every bundled arrangement, song, and missing entry:
  - Live local `arrangement.id` + same live `songId` + identical `source` → `reuse` (captures `expectedLocalRev`, `expectedSource`, `expectedSongId`).
  - Live local `arrangement.id` + same live `songId` + different `source` → default **Import as new arrangement** (`import-as-new`, fresh UUID under that song; never overwrites local edit), with per-item toggle to **Use existing local arrangement** (`use-existing`, captures `expectedLocalRev`, `expectedSource`, `expectedSongId`).
  - Live local `song.id`, and bundled `arrangement.id` is absent → `attach-to-song` preserving `arrangement.id` (captures `songExpectedLocalRev` and requires `arrangement.id` absent in DB).
  - Live local `arrangement.id` under a *different* `songId`, OR tombstoned `arrangement.id` under a live `songId` → attach under resolved song with a **fresh arrangement UUID** (never overwrites, never resurrects tombstone).
  - Absent or tombstoned `song.id` / `setlist.id` / `entry.id` → create fresh records; preserve bundle UUIDs ONLY when absent from IndexedDB (`get(type, id) === undefined`), otherwise remap cleanly to fresh UUIDs; if `setlist.id` already exists (live or tombstoned), label the copy clearly (`"{name} (imported)"`, fitUtf16 to 120).
  - `missing: true` entries: if `entry.arrangementId` currently exists live (with live parent song) locally, classify as `link-existing` (capturing `expectedLocalRev`, `expectedSongId`); otherwise classify as `keep-missing` (preserving `entry.arrangementId` and `arrangementName`/`songTitle` for `SET-04` resolution).
- **Bidirectional Stale-Preview Commit Verification inside `importSetlistBundle` (`runWrite`):**
  - Re-verifies every `reuse`/`use-existing` arrangement is still live under `expectedSongId` with exact `expectedLocalRev` and `expectedSource`, every `attach-to-song` target is still live with `songExpectedLocalRev`, every preserved bundle UUID is still absent (`get(type, id) === undefined`), AND every `missing: true` entry in BOTH directions (still live with `expectedLocalRev`/`expectedSongId` for `link-existing`, or still absent/tombstoned for `keep-missing`).
  - If any precondition changed in another tab while preview was open, rolls back with `{ kind: 'changed' }`, re-runs `planSetlistImport`, and prompts the musician to review the updated preview.

---

## 4. Performance Mode Architecture (`PERF-01`–`PERF-08`, `src/client/performance/`)

- **Routes & Navigation (`src/client/router/index.ts`, `src/client/nav/items.ts`):**
  - `/setlists` (`setlists`, `SetlistsView.vue`)
  - `/setlists/:setlistId` (`setlist`, `SetlistDetailView.vue`) — `nav/items.ts` adds `match: ['/setlists/']`.
  - `/perform/song/:songId` (`perform-song`, `PerformanceView.vue`, `meta: { performance: true, titleKey: 'perform.title' }`, accepts `?arrangement=<id>` carried from `SongView`).
  - `/perform/setlist/:setlistId` (`perform-setlist`, `PerformanceView.vue`, `meta: { performance: true, titleKey: 'perform.title' }`, accepts `?entry=<entryId>` updated via `router.replace` on Prev/Next/Jump; keyed on `entryId` so duplicate song entries stay independent and reset session overrides/auto-scroll).
  - Add **Perform** button on `SongView.vue`, **Start Performance** + per-entry perform jump on `SetlistDetailView.vue` (disabled on empty setlists), and **Instrument** (`Guitar` / `Piano`) toggle in `SettingsView.vue`.
  - Remove legacy A3 placeholder `SavedCount.vue`, `empty.setlists.bodyNow`, `saved.setlists.*`, and `LibraryGate` count-mode props.
- **Missing, Archived, Empty & Outdated States in `PerformanceView` (`SET-04`, `AM7`):**
  - Archived setlist entry: stays playable offline with a calm subtle archived badge.
  - Missing setlist entry: displays `COPY.md`'s approved `setlist.missingArrangement` notice in place, keeping Previous/Next, Song Jump, and a **Back to Setlist** link active.
  - Empty setlist, missing setlist/song, or song with no chart: calm message with Back link to Setlists/Library.
  - Incomplete local library or storage error on direct `/perform/*` visit: calm message with Back to Library link — **never** mounts `LibraryGate` or `SwitchAccountDialog`.
  - Outdated window (`readiness.shell === 'outdated'` after another non-performing tab activated a newer build): if loading the lazy performance/music chunk fails or shell is outdated on entry, surface the existing `readiness.appOutdated` notice with **Reload** rather than a raw chunk error (`AM7`).
- **Full-Viewport Layout, CSP-Safe Styling & Document-Root Theme (`AppShell.vue`, `ChartView.vue`, `main.css` — `AM6`):**
  - `AppShell.vue` hides sidebar and bottom tab bar and drops `<main>`'s default padding when `route.meta.performance === true`, while preserving `<main id="main" tabindex="-1">` and `PerformanceView`'s `<h1 tabindex="-1">` for route focus and landmarks.
  - `PerformanceView.vue` applies `data-perf-theme` (`system|light|dark`) and `data-perf-contrast` (`standard|high`) to `document.documentElement` while mounted and clears them on unmount/route leave, so portaled `<DialogPortal>` modals (Display Settings, Key/Capo, Song Jump, Save as New Arrangement) and iOS safe-area edges inherit the active performance theme and contrast.
  - Zero inline `style="..."` attributes (`scripts/csp.ts` `style-src 'self'`). Discrete `data-perf-font="14..32"`, `data-perf-spacing="compact|normal|relaxed"`, and `data-perf-chord-color="default|accent|high-contrast"` rules live **unlayered after `@theme`** in `src/client/styles/main.css` (preserving `tests/unit/build/styles.test.ts:37-38`), driving `ChartView` via CSS custom properties (`--perf-font-size`, `--perf-line-height`, `--perf-chord-color`, `--perf-section-gap`) so Tailwind v4 `@layer utilities` (`text-base`, `leading-relaxed`, `text-primary`) never override them, with verified WCAG AA (≥ 4.5:1) and high-contrast (≥ 7:1) OKLCH tokens across all light/dark combinations.
- **Lazy Music Engine (`bundle-checks.ts`):**
  - `PerformanceView.vue` lazily imports `@/music` (`parseChart`, `layoutChart`, `transposeSource`, `parseKey`, `formatKey`, `guitar`, `piano`).
  - `SetlistsView.vue`, `SetlistDetailView.vue`, and `src/client/setlists/**` use `@/music/light` only (enforced by ESLint `app/client-light-engine` and `scripts/bundle-checks.ts`).
- **Key, Capo & Save Semantics (`src/client/performance/key-state.ts`, `PERF-07`, `MUS-07`):**
  - Instrument adapter lookup `adapterFor(instrument)` (`guitar` vs `piano`): capo controls and capo shape-shifting render/apply ONLY when `adapter.supportsCapo === true`; hidden and effective capo `0` when `supportsCapo === false` without mutating stored `capoOverride`.
  - Effective capo = `adapter.supportsCapo ? (sessionCapo ?? entryCapoOverride ?? 0) : 0` (the chart's `{capo}` directive remains a hint only per B1 A1).
  - Key resolution:
    - Chart with opening key + matching mode override/session key → `{ toKey }`.
    - Stored `keyOverride` whose mode no longer matches an edited chart's `{key}` → falls back to semitone distance between tonics with a calm notice (never throws `modeMismatch`).
    - Keyless chart (`opening === null`) → treats any stored `keyOverride` as `0` base offset (never throws `noKey`), permits `-1`/`+1` semitone steps, and disables **Apply to Setlist Entry** (since `keyOverride` stores a named key).
  - **Save as New Arrangement** saves sounding transposition only (via `transposeSource()` + `addArrangementFrom()`); disabled with clear explanation when sounding transposition is `0` semitones (capo-only overrides do not rewrite chart source). Exhaustively maps every `TransposeSourceRefusal` (`satisfies Record<TransposeSourceRefusal, CopyKey>`).
- **Controllers:**
  - `src/client/performance/auto-scroll.ts` (`AutoScroller`): rAF loop with clamped `dt`, fractional pixel carry, speed `1–10`, auto-pause on chart bottom / `visibilitychange` (`hidden`) / `entryId` change / route leave / deliberate manual scroll (`wheel`, touch scroll, pointer scrollbar drag, scroll keys, AND on-screen Page Up/Down buttons).
  - `src/client/performance/wake-lock.ts` (`WakeLockController`): acquires `navigator.wakeLock.request('screen')`, releases on exit (immediately releasing late-resolving sentinels), reacquires on `visibilitychange` → `'visible'`, reports `'unavailable'` when unsupported or rejected (`COPY.md` `role="status"` banner).
  - `src/client/performance/swipe.ts`: horizontal touch swipe (`>= 72 px`, horizontal dominance `> 1.7x`, ignores multi-touch, interactive controls, and gestures starting inside a horizontally scrollable ancestor such as `<pre>` tab blocks), gated by `'perf.swipeNav'`.
  - Desktop shortcuts (`ArrowLeft`/`ArrowRight`, `PageUp`/`PageDown`): ignored when `event.defaultPrevented`, modifier keys (`Alt`/`Ctrl`/`Meta`) are held, any dialog is open, or focus is inside an editable/interactive control (`input`, `textarea`, `select`, `[contenteditable]`, `[role="slider"]`).

---

## 5. Non-Disruptive Updates & Performance Isolation (`PERF-08`, `AM1`, `AM2`, `AM5`)

- **Synchronous Initial Route Detection & Scoped `AccountRuntime` Suppression (`AM5`):**
  - `src/client/main.ts` computes `initialPerformance = router.resolve(window.location.pathname).meta.performance === true` BEFORE calling `startReadiness(...)` and passes it into `AccountRuntime`.
  - `router.beforeResolve` sets `performanceActive` before `PerformanceView` mounts, and `router.afterEach` (even when `failure !== undefined`) + `router.onError` always re-sync `setPerformanceActive(router.currentRoute.value.meta.performance === true)` so a failed/cancelled navigation never strands the flag.
  - While `performanceActive === true`:
    - `AccountRuntime.run(...)` suppresses `'launch'`, `'online'`, `'visible'`, and `'pageshow'` (never calls `/api/*`).
    - `retryStorage()` in `src/client/readiness/runtime.ts` recovers local IndexedDB (`registry.open()` + `account.retryLibrary()`) and skips/defers `account.run('try-again')` while `performanceActive === true`.
    - `AccountRuntime` tracks `#currentRunKind: 'session-check' | 'enroll' | 'switch' | null`; entering `setPerformanceActive(true)` ONLY aborts an active `'session-check'` run (clearing pending auto-resumes and queuing a single deferred check for exit), never aborting a confirmed account switch.
- **Web-Lock Multi-Tab Performance Guard (`AM1`):**
  - Every tab on a `/perform/*` route (including in-app `pushState` navigation) acquires and holds a **shared** Web Lock named `'alabaster-performing'` (`src/client/performance/performing-lock.ts`) until it leaves `/perform/*`, unmounts, or suspends (`pagehide`).
  - When Web Locks are unavailable, each window listens on `navigator.serviceWorker` `message` events for `CHECK_PERFORMING` (`nonce`) and replies `{ type: PERFORMING_STATUS, nonce, performing: isPerformanceRoute() }` on the supplied `MessagePort`.
- **Safe User-Triggered Updates (`src/client/pwa/protocol.ts`, `src/client/sw/sw.ts`, `src/client/pwa/apply-update.ts` — `AM1`, `AM2`, `AM6`):**
  - Keep `ShellTracker` strictly read-only: expose `updateReady: boolean`, `waitingBuildId: string | null`, and `waitingWorker(): ServiceWorker | null` (true only when `registration.waiting?.state === 'installed'` confirms `total > 0 && missing === 0 && other.buildId !== this.#options.buildId`); also re-evaluate and clear `updateReady` when a waiting worker becomes `'redundant'`. `ShellState` remains unchanged (`verified`).
  - `src/client/pwa/apply-update.ts` owns **Refresh** activation:
    1. **Account-switch & unsaved-work guard (`AM2`):** if a confirmed account switch is running, stop without activating. Otherwise flush all open editors (`flushAll()` via `src/client/editor/unsaved.ts`), check `unsavedEditors().length === 0 && !hasDirtyForms()` (registered by `SongFormView` and setlist edit forms), then acquire an inert hold (`beginUpdateHold()` calling `setInert(true)` on open editors) and re-verify `unsavedEditors().length === 0 && !hasDirtyForms()` once inert. If anything remains unsaved or in conflict, release the hold, keep the banner, and show *"Save or export your changes, then refresh."*
    2. **Multi-tab performance guard (`AM1`):** request `navigator.locks.request('alabaster-performing', { mode: 'exclusive', ifAvailable: true }, ...)`. If `lock === null`, another tab holds the shared performing lock — release the inert hold immediately without posting `APPLY_UPDATE` and show *"Finish performance in your other window, then refresh."*
    3. **Waiting-worker verification (`src/client/sw/sw.ts`, `AM1`, `AM6`):** while holding the exclusive lock (bounded by a `3_000 ms` timeout), post `APPLY_UPDATE` (`nonce`, `buildId`) specifically to the verified `waiting` worker. In `src/client/sw/sw.ts` (ESLint `files: ['src/client/sw/sw.ts']` `restrictedSyntax('fetchCall', 'skipWaiting')` block placed *after* `app/service-worker`; no helper named `skipWaiting`), the worker verifies `event.origin === origin`, `WindowClient`, `request.buildId === ctx.buildId`, complete precache (`total > 0 && missing === 0`), AND checks for performing tabs:
       - When `self.navigator.locks?.query` is available: refuses (`{ ok: false, reason: 'performing' }`) if any held lock matches `name === 'alabaster-performing' && mode === 'shared'` (ignoring the initiating tab's own `'exclusive'` lock!).
       - Fallback when Web Locks is absent: queries `self.clients.matchAll({ type: 'window', includeUncontrolled: true })`, messages each same-origin window other than `event.source` with `CHECK_PERFORMING` (`500 ms` timeout), and fails safe (refuses as `'performing'`) if any window replies `performing: true` or times out.
       - Otherwise replies `{ type: UPDATE_APPLIED, nonce, ok: true }` and wraps `self.skipWaiting()` inside `event.waitUntil(...)`.
    4. **Safe reload (`AM1`, `AM2`):** arms a one-shot `controllerchange` listener bound to that exact verified `waiting` worker before posting `APPLY_UPDATE`. On `controllerchange`, verifies `navigator.serviceWorker.controller === expectedWorker && !isPerformanceRoute() && unsavedEditors().length === 0 && !hasDirtyForms()` before calling `reloadApp()`. On `{ ok: false }`, timeout, or failed pre-reload check, disarms listener, releases inert hold & exclusive lock, and never reloads.
  - `AppShell.vue` renders `COPY.md`'s approved **Update Ready** `Alert` (`role="status"`) with **Refresh** and **Later** (dismissal keyed by `waitingBuildId`) **only when `readiness.updateReady && !isPerformance`**.

---

## 6. Copy, SemVer Visibility, Build Guards & Docs

- **Approved `COPY.md` keys added to `approved` (`src/client/copy/en.ts`):** `empty.setlists.body`, `action.createSetlist`, `setlist.overrideNote`, `perform.wakeLockUnavailable`, `update.ready`, `setlist.missingArrangement` (adding `name: '[Name]'` to `COPY_PLACEHOLDERS` in `tests/unit/copy/catalog.test.ts`). Add proposed key `settings.build: 'Build'` plus calm proposed setlist/performance strings reviewed in Gemini 4 Neon's Voice & Copy pass.
- **SemVer & Build Visibility (`vite.config.ts`, `vitest.config.ts`, `src/client/build-constants.d.ts`, `SettingsView.vue`):**
  - `package.json` stays `0.1.0` for C1.
  - `vite.config.ts` defines `__GIT_SHA__` (`GIT_SHA || WORKERS_CI_COMMIT_SHA || GITHUB_SHA`, validated hex sliced to 7 chars, falling back to `git rev-parse --short=7 HEAD`, else `'unknown'`) and `__DEPLOY_CHANNEL__` from explicit `DEPLOY_CHANNEL` (`'production' | 'preview'`, defaulting to `'production'`; invalid values throw).
  - `SettingsView.vue` displays `v0.1.0 (<sha>)` (production) or `v0.1.0-preview.<sha>` (preview) in `data-testid="app-version"` and `__BUILD_ID__` in `data-testid="app-build"`.
  - Update preview build commands in `docs/device-verification.md` and `docs/cloudflare-access-setup.md` to `DEPLOY_CHANNEL=preview pnpm build`, add §F (Slice C1 Milestone D pending hardware checklist) to `docs/device-verification.md`, and update `README.md`.
- **Lint & Bundle Guards:**
  - Add `'src/client/setlists/**/*.ts'` to `app/client-light-engine` in `eslint.config.ts`.
  - Add `SetlistsView`, `SetlistDetailView`, and `PerformanceView` checks to `scripts/bundle-checks.ts` and update `tests/unit/build/bundle-checks.test.ts`.

---

## 7. Lean Test Plan

1. **Unit / Integration (`tests/unit/`):**
   - `tests/unit/setlists/setlists.test.ts`: `isRealCalendarDate` (leap years, impossible dates), setlist CRUD/archive/duplicate/delete cascading tombstones, outbox atomicity, duplicate song entries, reorder `expectedOrder` conflict + permutation check, `SET-04` missing/archived status & name precedence, `SET-05` bundle export/import round-trip, export limit guard, non-destructive conflict resolution, bidirectional stale-preview commit rollback (including missing-entry resolution flips & ID collisions), tombstone non-resurrection, raw ZIP Central + Local Header preflight, `0x7075` guard, streaming byte caps & incremental CRC-32 mismatch rejection (oversized, >250 entries, path traversal, duplicate normalized paths, symlinks, encrypted, forged headers, bad UTF-8, bad schema), and `PERF-03` preferences validation with zero outbox writes.
   - `tests/unit/performance/controllers.test.ts`: `AutoScroller` (speed, fractional carry, bottom pause, manual wheel/touch/key/PageUpDown pause, visibility pause, reset), `WakeLockController` (acquire, release, late-resolution race, visibility reacquire, failure/unsupported fallback), `key-state` (`adapter.supportsCapo` gating, keyless chart handling, mode-mismatch semitone fallback, capo-only save semantics, `transposeSource` refusal map), and `SwipeHandler` (threshold, horizontally scrollable `<pre>` exclusion, interactive target exclusion).
   - Extend existing `tests/unit/sw/`, `tests/unit/readiness/`, `tests/unit/bootstrap/` tests for `APPLY_UPDATE` (origin/`WindowClient`/cache completeness/shared Web Lock `'alabaster-performing'` check + window-message fallback), `ShellTracker.updateReady` + `redundant` clearing, `applyWaitingUpdate` unsaved-work + inert-hold + pre-reload recheck + multi-tab lock refusal, `AccountRuntime` cold-launch + scoped session-check abort + `retryStorage` suppression, and SemVer version formatting (production vs preview).
2. **Component (`tests/component/`):**
   - `tests/component/setlists-performance-ui.test.ts`: Setlists list/empty state, Setlist detail entry overrides & `SET-04` missing/archived UI, Settings `Instrument` toggle & About version/build display, PerformanceView display/key/capo/auto-scroll/wake-lock UI, Update Ready banner suppressed in Performance Mode, shown outside, and blocked on unsaved editor/form changes.
   - Update `tests/component/account-ui.test.ts` and `tests/component/readiness-ui.test.ts` for `LibraryGate` cleanup and Settings version/build rows.
3. **Playwright E2E (`tests/e2e/`):**
   - `tests/e2e/setlists-performance.spec.ts` (split into focused `test()` blocks):
     - Offline setlist CRUD, duplicate/archive, duplicate song entries with distinct overrides, reorder, canonical arrangement unchanged, `SET-05` ZIP export + offline import, `SET-04` missing/archived resolution.
     - Offline Performance Mode: direct `/perform/setlist/:id?entry=...` launch + zero non-SW/API network requests (including while entering during a pending session retry), Prev/Next + Page Up/Down + swipe, display preferences persisted across reload (including dark/high-contrast theme applied to open dialogs), auto-scroll start/pause/manual-pause/reset, transpose/capo + explicit Save as New Arrangement, simulated Wake Lock failure + `visibilitychange` reacquisition, and axe-core checks in light + dark themes (including an open dialog).
     - Multi-tab Update Ready: suppressed in Performance Mode; Tab 2 enters Performance via in-app **Start Performance** (`pushState`) → Tab 1 clicks **Refresh** and activation is refused → Tab 2 clicks **Back** → Tab 1 clicks **Refresh** and activates/reloads cleanly; Settings → About shows `v0.1.0 (<sha>)` and build ID.
   - Update `tests/e2e/enrollment.spec.ts`, `tests/e2e/updates.spec.ts`, and `tests/e2e/eviction.spec.ts` for real Setlists count and `app-build` testid.

---

## 8. Key Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Malicious/oversized `.zip` bypasses JSZip normalization or explodes memory | Raw Central + Local Header preflight, `0x7075` parity check, post-load member parity, cancellable `internalStream` byte caps, and incremental CRC-32 verification; export enforces identical caps. |
| Refresh on Update Ready discards unsaved edits or breaks another performing tab | Flush editors, hold open editors inert, check dirty forms, guard via shared/exclusive `'alabaster-performing'` Web Lock + fail-safe window-message fallback, and recheck controller, route, and unsaved state before reloading. |
| Cold entry, storage retry, or in-flight retry leaks `/api/me` during performance | Synchronously initialize `performanceActive` from `router.resolve(location.pathname)` before `startReadiness()`; sync on router errors; skip `try-again` in `retryStorage()` while performing; abort only `'session-check'` runs on entry; never mount `LibraryGate`/`SwitchAccountDialog` in `PerformanceView`. |
| Portaled dialogs ignore dark/high-contrast performance theme or Tailwind/CSP conflicts | Set `data-perf-theme`/`data-perf-contrast` on `document.documentElement`; place unlayered CSS custom-property rules after `@theme` with zero inline `style="..."`. |
| Cross-tab stale preview or reorder silently overwrites edits | Transactional `localRev`/`source`/`expectedOrder`/ID-absence & bidirectional missing-entry checks inside `runWrite()`. |

---

## 9. Round 1 Council Resolution Summary (Rev 1 `0b84a216…` → Rev 2 `69d4a011…`)

- Sol (`6/10`), Neon (`7/10`), Opus (`7/10`) findings resolved: reusable `src/client/archive/zip.ts` preflight + streaming caps, pinned `setlist.json` schema + transactional stale-preview checks, `expectedOrder` reorder check, synchronous cold-launch/in-flight/dialog `PERF-08` isolation, `document.documentElement` theming + CSP-safe CSS after `@theme`, unsaved editor/form guard on Refresh, `DEPLOY_CHANNEL` explicit preview flag, `MUS-07` Settings instrument toggle & `adapter.supportsCapo`, `?arrangement=`/`?entry=` route params, `isRealCalendarDate`, missing-name precedence, `<pre>` swipe/keyboard guards, `ShellTracker` read-only separation (`apply-update.ts`), `docs/device-verification.md` §F, and `README.md`.

## 10. Round 2 Council Resolution Summary (Rev 2 `69d4a011…` → Rev 3, `AM1–AM7`)

- **`AM1` (Sol Major #1, Neon Major #1, Opus Major #1):** Replaced broken `clients.matchAll({ includeUncontrolled: false })` / `Client.url` check with shared/exclusive `'alabaster-performing'` Web Lock (worker checks `mode === 'shared'` only so the initiating tab's exclusive lock never self-blocks) plus fail-safe `includeUncontrolled: true` window-message fallback, and in-app navigation in two-tab E2E (§5, §7).
- **`AM2` (Sol Major #2, Opus Minor #1):** Added `beginUpdateHold()` inert editor hold through activation and pre-reload recheck of unsaved editors/forms (§5).
- **`AM3` (Sol Major #3, Opus Minor #4, Opus s2):** Added Local File Header (`0x04034b50`) byte parity, `0x7075` Unicode Path rejection/parity, post-load `entry.name`/`unsafeOriginalName` parity, and incremental streaming IEEE CRC-32 verification (§3.1).
- **`AM4` (Sol Major #4, Opus Minor #5):** Added bidirectional missing-entry verification (`link-existing` vs `keep-missing`) inside `runWrite()` and explicit fresh-UUID handling for colliding/tombstoned `arrangement.id` (§3.3).
- **`AM5` (Sol Minor, Neon Minor #1–#2, Opus Minor #2–#3):** Guarded `retryStorage()` `try-again`, synced `performanceActive` on `router.afterEach` failures and `router.onError`, and scoped `#abort` strictly to `'session-check'` runs (§5).
- **`AM6` (Neon Suggestions #1–#3):** Unlayered CSS custom-property rules after `@theme` for `ChartView`, `sw.ts` ESLint override ordered after `app/service-worker`, and pending-value hold during `usePreference` `250 ms` debounce (§2.2, §4, §5).
- **`AM7` (Opus Suggestion s1):** Clean `outdated` + **Reload** fallback if a stale non-performing window later navigates into `/perform/*` (§4).
