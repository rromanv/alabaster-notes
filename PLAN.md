# Implementation Plan — Slice E7: Catalog Quality Audit, Mobile Source Toolbar, Swipe Customization & Importer Polish

**Status:** Approved (Plan Gate Round 2 passed on frozen hash `c456def902fe`: Claude Opus 5.5 `9/10`, Gemini 4 Neon `9/10`, zero blockers; Round 2 minor notes folded into implementation)
**Slice ID:** `E7` — Catalog quality audit, mobile Source toolbar, swipe customization & importer polish (`PRD §9` Milestone E)
**Target Branch:** `feat/e7-catalog-toolbar-swipe-importer` (from `main` @ `5901767` / `v1.7.0`)
**Target Version:** `1.8.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.8.0-preview.<short-sha>`, production tag `v1.8.0` after `[Human Gate] E7` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps, zero sync protocol changes, zero backup schema version bumps, zero new npm dependencies, zero external CDN/font assets, zero inline `<style>` tags (`style-src 'self'` preserved), zero `v-html` / `innerHTML` / `DOMParser` execution on imported HTML.

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (`PRD §9` Milestone E, `IMP-01`–`04`, `EDT-04`, `EDT-08`, `LIB-02`–`04`, `SET-03`, `E0-04`, `SYN-01`, `SYN-05`, `OFF-03`, `PRD §5.2`, `COPY.md`)

1. **Catalog Quality Audit & Artist/Tag Spelling Unifier:**
   - Dedicated offline screen at `/settings/catalog-audit` (`CatalogAuditView.vue`, lazy-loaded route) linked from a calm **Catalog quality** row inside **Settings** (visible when enrolled / `library.session !== null`). Add `match: ['/settings/']` to the Settings nav item (`src/client/nav/items.ts`) so the Settings tab stays highlighted, and extend `songListOrigin` tracking in `src/client/router/index.ts` to include `catalog-audit` so opening a missing-key/artist song from the audit and tapping **Back** returns to Catalog Audit.
   - Pure light-engine audit (`src/client/library/catalog-audit.ts`, `@/music/light` only — never loads full `parseChart` or Tonal) inspecting the active library:
     - **Inconsistent artist spellings** across all live (non-deleted) songs/arrangements `{artist:}` directives (e.g., `"Hillsong"` vs `"HILLSONG"`, `"Hillsong  United"` vs `"Hillsong United"`, `"Miel San-Marcos"` vs `"Miel San Marcos"`, `"Canción"` vs `"Cancion"`).
     - **Inconsistent tag spellings** across all live (non-deleted) `TagRecord` rows (e.g., `"Worship"` vs `"WORSHIP"`, `"Mid-Tempo"` vs `"Mid Tempo"`).
     - **Missing song details quick-links** (non-archived live songs missing `{key:}` or missing `{artist:}`, linking straight to Song Detail so the musician can review and fill them in).
   - **Atomic Spelling Unifier (`unifyArtistSpelling`, `unifyTagSpelling` in `src/client/db/library/operations.ts`):**
     - Each spelling group suggests a recommended spelling (highest song/usage count, tie-broken by mixed case > diacritics > deterministic sort) and lets the musician pick any observed variant or type a custom spelling before confirming **Unify**.
     - **Artist unification (`unifyArtistSpelling`):** updates matching `{artist:}` directives in place via `updateDirectives` across all affected live arrangements in a single atomic `runWrite` Dexie + outbox transaction, deduplicating if an arrangement already carries the target artist, skipping no-op or validation/byte-limit-exceeding arrangements cleanly (reporting `skippedCount` truthfully in the UI), preserving open sync conflicts (`SYN-05`), and calling `context.touch(song)` once per modified song so MiniSearch re-indexes immediately.
     - **Tag unification (`unifyTagSpelling`):** runs in a single atomic `runWrite` Dexie + outbox transaction over the union of `tagIds` **and** any live library tag whose `normalizedLabel === foldKey(canonical)`. Selects one keeper tag, preserves `localRev` and unknown body fields via spread patching, re-links every live `songTag` from losing tags onto the keeper without duplicates, deletes losing `songTag`s before tombstoning losing `TagRecord`s via `context.remove(...)` (honoring D1's parent/child delete ordering in `claimPushBatch`), and touches all affected live songs so MiniSearch re-indexes immediately. **Post-condition:** at most one live `TagRecord` exists with `normalizedLabel === foldKey(canonical)`, preserving both tag-lookup (`operations.ts:458`) and backup-restore (`archive.ts:583`) uniqueness invariants.
     - **Multi-device MiniSearch parity (`sync-operations.ts`):** extend `touchParentSongIfNeeded` to handle `type === 'tag'` so pulling a renamed tag on a second device also refreshes MiniSearch for every song carrying that tag.

2. **Device-Local Swipe Customization in Settings:**
   - Add a device-local `'ui.swipeActions'` preference (`PreferenceValues` in `src/client/db/library/preferences.ts`, explicitly excluded from `BACKUP_PREFERENCE_KEYS` and never written to `outbox`/D1), parsed leniently slot-by-slot by Zod with safe normalization (`src/client/library/swipe-preferences.ts`, Vue-free) and normalized before `writePreference`.
   - Configure **Swipe right** (Primary, Secondary, Long-swipe) and **Swipe left** (Primary, Secondary, Long-swipe) independently for:
     - **Library & Drafts (`SongRow.vue` / `SongList.vue`):** `favorite`, `addToSetlist`, `addTag`, `archive` (renders Restore on archived songs), `delete` (always routes through destructive `ConfirmDialog`), or `none`.
     - **Setlists (`SetlistsView.vue`):** `perform` (auto-hidden on empty setlists with `entryCount === 0`), `duplicate`, `archive` (Restore when archived), `delete` (always routes through `ConfirmDialog`), or `none`.
   - Defaults reproduce E0's shipped behavior (`Library`: right = Add to Setlist [primary/long] + Favorite [secondary], left = Delete [primary/long] + Archive/Restore [secondary]; `Setlists`: right = Perform [primary/long], left = Delete [primary/long] + Archive/Restore [secondary]).
   - Setting both actions on a side to `none` cleanly disables swipe on that side (`hasStartActions` / `hasEndActions = false`); setting `longSwipe = 'none'` disables long-swipe commit while keeping reveal-and-tap actions working (`fullSwipeStart` / `fullSwipeEnd = false`).
   - Settings UI: a calm **Swipe actions** row inside **Settings → Preferences** (directly below **Foot pedals**, enrolled only) opening `SwipeActionsDialog.vue` with a segmented **Library & Drafts** / **Setlists** switcher, constrained `NativeSelect` controls (`min-h-11`, Secondary disabled when Primary is `none` and omitting Primary's value; Long-swipe restricted to `Off` + currently assigned Primary/Secondary), live summary text, and **Reset to defaults**.

3. **Mobile Source Editor Toolbar & Inline ChordPro Cheat-Sheet:**
   - **Sticky iOS keyboard-preserving quick-insert bar (`SourceToolbar.vue`):**
     - Rendered as a **second row inside `ChartEditorView.vue`'s single existing `sticky top-0 z-10` editor toolbar** when `mode === 'source'`, so the quick-insert bar remains reachable inside the viewport even when editing near the bottom of a long chart on iPhone with the software keyboard open.
     - Horizontally scrollable row (`overflow-x-auto touch-pan-x`, zero page horizontal overflow) with `min-h-11` (`44 px`) chips.
     - Every quick-insert button calls `@pointerdown.prevent` and `@mousedown.prevent` so tapping on iOS Safari/WebKit never blurs CodeMirror's `.cm-content` or dismisses the software keyboard, while executing the insertion on `@click` so horizontal scrolling never misfires and full keyboard (`Tab` + `Enter`/`Space`) accessibility remains intact.
     - Quick-insert actions: `[ ]` (chord brackets — wraps selection or places cursor inside), `/` (slash bass), `#` (sharp / comment), `{ }` (directive braces — wraps selection or places cursor inside), `Verse` (`{start_of_verse}…{end_of_verse}`), `Chorus` (`{start_of_chorus}…{end_of_chorus}`), `Bridge` (`{start_of_bridge}…{end_of_bridge}`), `{c:}` (`{comment: }`), `{soh}` (`{soh}…{eoh}` vocal cue), plus a **Cheat sheet** disclosure toggle (`aria-expanded`, `aria-controls`).
   - **`SourceEditor.insertSnippet(...)` (`src/client/editor/source/create.ts` & `SourceEditor.vue`):**
     - Built on the existing offset-mapping path, respecting `readOnly` / `inert`, normalizing `\n` to the chart's own `eol` (`\r\n`, `\r`, `\n`), guarding leading UTF-8 BOM, handling selection wrap and block line boundaries, and dispatching `changes`, `selection`, and `scrollIntoView: true` in a **single transaction** (`userEvent: 'input.chord'`) so `lineEndingFilter` refusal can never jump the caret and every insert creates one clean undo step in `EditorSession.history` (`EDT-08`).
   - **Non-sticky Inline ChordPro Cheat-Sheet (`SourceCheatSheet.vue`):**
     - Collapsible inline reference card rendered non-sticky above `<SourceEditor>` (collapsed by default, default vertical page scrolling preserved), organized into 4 scannable groups (Chords & cues, Song details, Sections & repeats, Notes & custom shapes), localized in EN & ES, with keyboard-preserving tap-to-insert buttons on each example.

4. **Importer Upgrades:**
   - **`{new_song}` / `{ns}` multi-song split (`src/client/import/split.ts`):**
     - Uses `scanSource` from `@/music/light` so `{new_song}` / `{ns}` directives inside `#` comments or literal blocks (`{sot}`, `{sog}`, `{start_of_textblock}`) are never treated as split points.
     - Splits multi-song inputs across **all three entry paths**: loose files (`readFiles`), non-manifest files inside `.zip` archives (`readFiles`), and pasted text (`ImportView.vue` `onPaste`).
     - Drops empty leading/trailing/consecutive segments (emitting `'empty'` if a file/paste contains only `{new_song}` markers), preserves untouched single-song files byte-for-byte when no split directive exists, and enforces per-segment `fitsLimits(segment)` and cumulative `maxItems` (`MAX_IMPORT_FILES`) slot accounting **after** splitting so one songbook can never exceed the queue cap.
   - **UTF-16 decoding & HTML entity cleanup (`src/client/import/read-files.ts`, `src/client/import/cleanup.ts`, `src/client/import/convert.ts`):**
     - Keep `decodeText(bytes)` strictly UTF-8 (preserving backup & Alabaster setlist bundle invariants).
     - Add `decodeImportText(bytes)` used by loose/non-manifest chart imports and Setlist Helper imports: decodes UTF-16 LE/BE with BOM (`FF FE` / `FE FF`, even byte length, `fatal: true`) and BOM-less UTF-16 text (strict alternating-NUL lane ratio: `>= 80%` `0x00` in one lane and `< 5%` in the other), applying one unified text-safety check (`hasAcceptableControlChars`: zero decoded `\u0000` and `< 2%` disallowed C0 control chars `0x01–0x08, 0x0B, 0x0C, 0x0E–0x1F`) to both BOM and BOM-less paths while continuing to reject legacy binary formats (`.pdf`, `.doc`, random NUL blobs, malformed UTF-8/UTF-16) as `'unreadable'`.
     - Pure, zero-DOM, single-pass `cleanupHtmlEntities(text)` decoding standard XML/HTML named entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&apos;`, `&nbsp;` → `' '`), typographic entities (`&lsquo;`, `&rsquo;`, `&ldquo;`, `&rdquo;`, `&ndash;`, `&mdash;`, `&hellip;`, `&copy;`, `&reg;`, `&trade;`, `&bull;`, `&middot;`), Spanish/Latin accented entities (`&aacute;`–`&uuml;`, `&ntilde;`, `&iquest;`, `&iexcl;`, `&ccedil;` lower/upper), musical entities (`&sharp;`, `&flat;`, `&natur;`), and decimal/hex numeric references (with HTML5 Windows-1252 C1 mapping for `0x80–0x9F`). Numeric references strictly leave all C0 controls (`< 0x20`, including `&#10;` / `&#13;` so line counts never shift), `0x7F`, UTF-16 surrogates, `> 0x10FFFF`, and ChordPro structural brackets `{` (`123`), `}` (`125`), `[` (`91`), `]` (`93`) undecoded so entities can never synthesize ChordPro directives or chords. Single-pass only, zero byte mutation when no entities match, skipped for `charts.json` Alabaster export round-trips (`skipEntityCleanup: true`), and appends `{ line: firstLine, code: 'entitiesCleaned' }` when entities are cleaned.
   - **Setlist Helper CSV / HTML import (`src/client/setlists/setlist-helper.ts` & `SetlistImportDialog.vue`):**
     - Upgrade `SetlistImportDialog.vue` (Setlists → **Import setlist**) to accept both Alabaster `.zip` setlist bundles (existing flow untouched) and Setlist Helper `.csv` / `.html` / `.htm` exports (omitting restrictive `accept` on `<input type="file">` for iOS WebKit reliability and validating file extension in code).
     - Pure, zero-DOM, linear-time parsers (`PRD §6.6`, zero `innerHTML`/`DOMParser`/`v-html`):
       - **RFC 4180 CSV parser** (UTF-8 & UTF-16 via `decodeImportText`, `MAX_FILE_BYTES` = 256 KiB pre-read cap, quoted multiline cells, flexible header matching for `Name`/`Title`/`Song`, `Artist`/`Author`, `Key`, `Tempo`/`BPM`, `Time`/`Time Signature`, `Capo`, `Duration`, `Notes`, `Setlist`, `Lyrics`/`ChordPro`).
       - **Linear O(n) HTML scanner** (no backtracking regexes over 256 KiB; strips `<!-- ... -->`, `<script ...>...</script>`, `<style ...>...</style>` safely including unclosed tags to EOF, turns `<br>`/`<br/>` into `\n`, tokenizes `<h1>`/`<h2>`/`<title>`, `<table>`/`<tr>`/`<th>`/`<td>`, and `<ol>`/`<ul>`/`<li>` **strictly before** calling single-pass `cleanupHtmlEntities` on extracted text).
     - **Library matching, sanitization & atomic commit:**
       - Matches rows against **live** (`deletedAt === null`) records in `LocalImportSnapshot` using `titleKey(title)` (disambiguated by `titleKey(artist)` when multiple live songs share a title), picking the primary live arrangement via `byCreation` (oldest `createdAt`, tie-break lowest `id`).
       - Handles 0-arrangement matched/selected existing songs by planning `{ kind: 'existing' }` song + `{ kind: 'create' }` starter arrangement (`importSetlistBundle` already supports this at `setlist-operations.ts:628-655`).
       - Sanitizes every field before building `SetlistImportCommitPlan` (`fitUtf16` clamped to `LIMITS.*`, invalid `key`/`capo`/`date` coerced to `null`, directive values stripped of `{`, `}`, `\r`, `\n` to pass `isWritableValue`, starter charts verified against `fitsLimits`), deduplicates repeated reused or unmatched songs across `plan.songs`/`plan.arrangements` while keeping every setlist entry in order (capped at `MAX_SETLIST_ENTRIES`), rejects 0-row files cleanly, disables Commit when all preview rows are skipped, and commits atomically via `importSetlistBundle(deps, plan)`.

5. **Bilingual Parity (`src/client/copy/en.ts` & `src/client/copy/es.ts`):**
   - Add every new E7 string 1:1 in `en.ts` and `es.ts` (`proposed`), update `setlist.import.{title,description,chooseFile,reading}` for `.zip`, `.csv`, and `.html` (keeping `setlist.import.error.notZip` active for invalid `.zip` files), include `{line}` in `import.flag.entitiesCleaned`, use plainspoken musician vocabulary (no "HTML entities", "directives", "metadata hygiene", or "canonical" in user-facing UI strings), keep 72 px swipe labels crisp (`Tag` / `Etiquetar`, `Duplicate` / `Duplicar`), and enforce curly typography (`’`, `…`), Spanish `¿…?`, zero `!`/`¡`, and zero unused keys via `catalog.test.ts`.

### Explicit Exclusions
- **Zero D1 migrations, zero Dexie schema version bumps, zero sync/backup schema changes, zero new npm dependencies.**
- **No P1/P2 creep:** no multi-set setlists (`F1`), no revision history or linked translations (`F2`), no OCR/PDF extraction (`G1`), no fuzzy/phonetic artist auto-merging, no silent destructive deletes via swipe.
- **No HTML tag stripping inside ChordPro charts** (only HTML entity cleanup; literal `<...>` text in charts stays untouched and safely escaped by Vue).
- **No changes to `decodeText()` strict UTF-8 contract** used by full backup ZIPs and Alabaster setlist bundles.

---

## 2. Architecture & Module Boundaries

### Layering & Bundle Constraints
- **Light-engine & lazy-JSZip compliance (`scripts/bundle-checks.ts`, `eslint.config.ts`):**
  - `src/client/library/catalog-audit.ts`, `src/client/library/swipe-preferences.ts`, `src/client/import/split.ts`, `src/client/import/cleanup.ts`, and `src/client/setlists/setlist-helper.ts` import **only** `@/music/light`, `@/bootstrap/project`, `src/shared/*`, and pure TS utilities — **zero** `@/music` full parser, **zero** Tonal, **zero** JSZip, **zero** Vue, **zero** Dexie.
  - Add `'CatalogAuditView'` to `LIGHT_SCREENS`, `NO_JSZIP_SCREENS`, and `SCREENS` — and `'SetlistsView'` to `NO_JSZIP_SCREENS` — in `scripts/bundle-checks.ts` so `pnpm build` actively enforces the boundary on the new screen and Setlists view.
  - `SourceToolbar.vue` and `SourceCheatSheet.vue` live under `src/client/components/editor/` and do not import CodeMirror directly; they emit typed snippet actions handled by `ChartEditorView.vue` → `SourceEditor.vue`'s exposed `insertSnippet`.

### File Inventory

| Area | New Files | Modified Files |
| --- | --- | --- |
| Docs & Release | — | `PLAN.md`, `package.json` (`1.7.0` → `1.8.0`), `README.md`, `docs/device-verification.md` |
| Build Guardrails | — | `scripts/bundle-checks.ts` |
| Catalog Audit & Unifier | `src/client/library/catalog-audit.ts`, `src/client/views/CatalogAuditView.vue` | `src/client/db/library/live.ts`, `src/client/db/library/operations.ts`, `src/client/db/library/sync-operations.ts`, `src/client/router/index.ts`, `src/client/nav/items.ts`, `src/client/views/SettingsView.vue` |
| Swipe Customization | `src/client/library/swipe-preferences.ts`, `src/client/components/settings/SwipeActionsDialog.vue` | `src/client/db/library/preferences.ts`, `src/client/components/library/SongRow.vue`, `src/client/components/library/SongList.vue`, `src/client/views/SetlistsView.vue`, `src/client/views/SettingsView.vue` |
| Mobile Source Toolbar | `src/client/components/editor/SourceToolbar.vue`, `src/client/components/editor/SourceCheatSheet.vue` | `src/client/editor/source/create.ts`, `src/client/components/editor/SourceEditor.vue`, `src/client/views/ChartEditorView.vue` |
| Importer Upgrades | `src/client/import/cleanup.ts`, `src/client/import/split.ts`, `src/client/setlists/setlist-helper.ts` | `src/client/import/read-files.ts`, `src/client/import/convert.ts`, `src/client/import/review.ts`, `src/client/components/library/ImportCard.vue`, `src/client/views/ImportView.vue`, `src/client/components/setlists/SetlistImportDialog.vue` |
| Bilingual Copy | — | `src/client/copy/en.ts`, `src/client/copy/es.ts` |
| Lean Tests | `tests/unit/library/catalog-audit.test.ts`, `tests/unit/library/swipe-preferences.test.ts`, `tests/unit/setlists/setlist-helper.test.ts`, `tests/e2e/e7-catalog-toolbar-swipe-importer.spec.ts` | `tests/unit/import/import.test.ts` (UTF-16 expectation update + `{new_song}` & entity corpus) |

---

## 3. Detailed Technical Design

### 3.1 Catalog Quality Audit & Atomic Unifier

#### Spelling Normalization & Audit Snapshot (`src/client/library/catalog-audit.ts`, `src/client/db/library/live.ts`)
- **Reuse `titleKey` (`src/client/bootstrap/project.ts:23`):**
  ```ts
  export function spellingAuditKey(value: string): string {
    const key = titleKey(value)
    return key === '' ? value.trim().toLocaleLowerCase('en') : key
  }
  ```
- **`readCatalogAuditSnapshot(db, libraryId)` (`src/client/db/library/live.ts`):**
  - Single Dexie read transaction returning live (`deletedAt === null && row.libraryId === libraryId`) `songs`, `arrangements`, `tags`, and `songTags`.
  - In `SettingsView.vue`, render a static **Catalog quality** row linking to `/settings/catalog-audit` without scanning arrangements on Settings mount so Settings stays instant even with 5,000 songs.
  - In `CatalogAuditView.vue`, debounce reactive `observe` updates by 150 ms so bulk writes or sync pulls do not rescan thousands of charts mid-burst.
- **`auditCatalog(snapshot)` returns `CatalogAuditReport`:**
  - `artistGroups: readonly ArtistSpellingGroup[]` — groups with `variants.length >= 2`, each holding `{ key, suggested, totalSongs, totalArrangements, variants: readonly { spelling, songCount, arrangementCount }[] }`, sorted by descending `totalSongs` then `suggested`.
  - `tagGroups: readonly TagSpellingGroup[]` — groups with `variants.length >= 2`, each holding `{ key, suggested, totalSongs, tagIds: readonly string[], variants: readonly { tagId, label, songCount }[] }`, sorted by descending `totalSongs` then `suggested`.
  - `missingKey: readonly AuditSongRef[]` — live, non-archived songs with 0 arrangements having a non-null `header.key` (`{ id, title, isDraft }`).
  - `missingArtist: readonly AuditSongRef[]` — live, non-archived songs with 0 arrangements having any `header.artists` entry (`{ id, title, isDraft }`).

#### Atomic Unification Operations (`src/client/db/library/operations.ts`)
- **`patchTag(tag: TagRecord, label: string): TagRecord`** (mirrors `patchSong` at `operations.ts:104-116`):
  ```ts
  function patchTag(tag: TagRecord, label: string): TagRecord {
    const body: EntityBody<'tag'> = { ...bodyOf('tag', tag), label }
    return {
      ...tag,
      ...recordOf('tag', body, {
        id: tag.id,
        libraryId: tag.libraryId,
        revision: tag.revision,
        updatedAt: tag.updatedAt,
        deletedAt: tag.deletedAt,
      }),
    }
  }
  ```
  Preserves `localRev` and any forward-compatible unknown fields on `TagBodySchema` (`z.looseObject`) while updating `label` and `normalizedLabel`.
- **`unifyArtistSpelling(deps, variantSpellings, canonicalRaw): Promise<WriteResult<UnifyArtistResult>>`:**
  - Validates `canonical = canonicalRaw.trim()` (`1..200` chars, `isWritableValue(canonical)`).
  - Builds `variantSet = new Set(variantSpellings.map((s) => s.trim()).filter(Boolean))`. If empty, returns `{ updatedSongCount: 0, updatedArrangementCount: 0, skippedCount: 0 }`.
  - Inside one `runWrite(deps, async (context) => ...)`:
    - Loads all live `songs` and live `arrangements` in `context.libraryId`.
    - For each live arrangement of a live song:
      - Reads `artists = readHeader(arrangement.source).artists`.
      - Finds all indices whose value is in `variantSet`. If none, continues.
      - If `canonical` is not already in `artists`, replaces the first matching index (`setAt`) with `canonical` and queues remaining matching indices for removal (`removeAt` from highest index down to lowest); if `canonical` is already present, queues all matching non-canonical indices for removal from highest down to lowest so duplicate `{artist:}` directives are never introduced.
      - Calls `updateDirectives(arrangement.source, changes)`.
      - If `!updated.ok`, increments `skippedCount` and skips.
      - If `updated.source === arrangement.source`, skips (zero no-op outbox writes).
      - Builds `nextRecord = { ...arrangement, source: updated.source }` and runs the exact validation `flush` enforces (`writes.ts:236-241`): `ENTITY_BODY_SCHEMAS.arrangement.safeParse(bodyOf('arrangement', nextRecord))` and `utf8Bytes(JSON.stringify(parsed.data)) <= MAX_BODY_BYTES` (keeping `src/client/db/` decoupled from `@/import/read-files`). If invalid or oversized, increments `skippedCount` and skips rather than rolling back the transaction.
      - Calls `context.put('arrangement', nextRecord)` and records `arrangement.songId` in `touchedSongIds`.
    - Calls `context.touch(song)` once per song in `touchedSongIds`.
    - Returns `{ updatedSongCount: touchedSongIds.size, updatedArrangementCount, skippedCount }`.
- **`unifyTagSpelling(deps, tagIds, canonicalRaw): Promise<WriteResult<UnifyTagResult>>`:**
  - Validates `canonical = canonicalRaw.trim()` (`1..LIMITS.tag` = 60 chars).
  - Inside one `runWrite(deps, async (context, newId) => ...)`:
    - Computes `canonicalFold = foldKey(canonical)`.
    - Resolves live `TagRecord`s for `tagIds` in `context.libraryId`, and unions them with **every live tag returned by `context.liveBy('tag', 'normalizedLabel', canonicalFold)`** (matching `context.libraryId`) into `mergeSet` (deduplicated by `id`). If `mergeSet.length === 0`, returns `{ updatedSongCount: 0, mergedTagCount: 0, keeperTagId: null }`.
    - Counts live `songTag` links per tag in `mergeSet` via `context.liveBy('songTag', 'tagId', tag.id)`.
    - Picks `keeper` from `mergeSet`:
      1. Exact `label === canonical` (highest live `songTag` count, tie-break lowest `id`),
      2. Else any tag with `normalizedLabel === canonicalFold` (highest live `songTag` count, tie-break lowest `id`),
      3. Else highest live `songTag` count in `mergeSet` (tie-break lowest `id`).
    - All other tags in `mergeSet` form `losers`.
    - Seeds `keeperSongIds: Set<string>` from live `songTag` links on `keeper`.
    - If `keeper.label !== canonical`:
      - Calls `context.put('tag', patchTag(keeper, canonical))`.
      - Adds every live song ID in `keeperSongIds` to `touchedSongIds` so MiniSearch re-indexes the renamed tag.
    - For each `loser` in `losers`:
      - Iterates its live `songTag` links:
        - Calls `context.remove('songTag', link)`.
        - Checks whether `link.songId` is a live song in `context.libraryId`; if live and `!keeperSongIds.has(link.songId)`, creates `{ songId: link.songId, tagId: keeper.id }` via `context.put('songTag', ...)` and adds `link.songId` to `keeperSongIds`.
        - Adds live `link.songId` to `touchedSongIds`.
      - Calls `context.remove('tag', loser)`.
    - Calls `context.touch(song)` once per live song in `touchedSongIds`.
    - **Post-condition:** at most one live `TagRecord` exists with `normalizedLabel === canonicalFold`.
    - Returns `{ updatedSongCount: touchedSongIds.size, mergedTagCount: losers.length, keeperTagId: keeper.id }`.
- **Synced tag-rename MiniSearch refresh (`src/client/db/library/sync-operations.ts:473-489`):**
  - Extend `touchParentSongIfNeeded` so when `type === 'tag'`, it queries `tables.songTags.where('tagId').equals(record.id)` (live links) and bumps `touchRev` on each linked live song.

### 3.2 Device-Local Swipe Customization

#### Model & Normalization (`src/client/library/swipe-preferences.ts`)
```ts
export const LIBRARY_SWIPE_ACTIONS = ['favorite', 'addToSetlist', 'addTag', 'archive', 'delete'] as const
export type LibrarySwipeAction = (typeof LIBRARY_SWIPE_ACTIONS)[number]
export type LibrarySwipeSlot = LibrarySwipeAction | 'none'

export const SETLIST_SWIPE_ACTIONS = ['perform', 'duplicate', 'archive', 'delete'] as const
export type SetlistSwipeAction = (typeof SETLIST_SWIPE_ACTIONS)[number]
export type SetlistSwipeSlot = SetlistSwipeAction | 'none'

export interface SwipeSideConfig<A extends string> {
  readonly primary: A | 'none'
  readonly secondary: A | 'none'
  readonly longSwipe: A | 'none'
}

export interface SwipePreferences {
  readonly library: {
    readonly right: SwipeSideConfig<LibrarySwipeAction>
    readonly left: SwipeSideConfig<LibrarySwipeAction>
  }
  readonly setlists: {
    readonly right: SwipeSideConfig<SetlistSwipeAction>
    readonly left: SwipeSideConfig<SetlistSwipeAction>
  }
}
```
- **Defaults (`DEFAULT_SWIPE_PREFERENCES`):**
  - `library.right`: `{ primary: 'addToSetlist', secondary: 'favorite', longSwipe: 'addToSetlist' }`
  - `library.left`: `{ primary: 'delete', secondary: 'archive', longSwipe: 'delete' }`
  - `setlists.right`: `{ primary: 'perform', secondary: 'none', longSwipe: 'perform' }`
  - `setlists.left`: `{ primary: 'delete', secondary: 'archive', longSwipe: 'delete' }`
- **Lenient parsing & normalization (`normalizeSwipeSide`, `normalizeSwipePreferences`):**
  - Zod schema in `src/client/db/library/preferences.ts` accepts `z.record(z.string(), z.unknown())` and validates each side/slot independently against its allowed action set (falling back to that slot's default rather than discarding the whole preference if one slot is unknown/corrupted, matching `PedalBindingsSchema`), then passes through `normalizeSwipePreferences`.
  - `normalizeSwipeSide`: promotes `secondary` to `primary` when `primary === 'none'`, clears `secondary` if equal to `primary`, and resets `longSwipe` to `'none'` if it matches neither `primary` nor `secondary`.
  - Always call `normalizeSwipePreferences` before `writePreference`.
  - Extend `BACKUP_PREFERENCE_KEYS`'s `satisfies Exclude<PreferenceKey, ...>` union with `'ui.swipeActions'`.
- **Runtime resolution helper (`resolveSwipeSide(side, isAvailable)`):**
  - Filters out unavailable actions per row (e.g., `'perform'` on a setlist with `entryCount === 0`).
  - Returns `{ actions: A[], expandingAction: A | null, collapsingAction: A | null, longSwipeAction: A | null, width: 0 | 84 | 144, hasActions: boolean, fullSwipe: boolean }`:
    - 0 actions → `width: 0`, `hasActions: false`, `fullSwipe: false`.
    - 1 action `[a]` → `width: 84`, `expandingAction: a`, `collapsingAction: null`, `fullSwipe: longSwipe === a`.
    - 2 actions `[primary, secondary]` → `width: 144`; when `longSwipe` matches one of them, that action renders in the `flex-1` expanding slot and the other renders in the collapsing `72 * (1 - progress)` slot (`fullSwipe: true`); when `longSwipe === 'none'`, both render side-by-side (`72 px` / `flex-1`, `fullSwipe: false`).
- **UI & focus ergonomics (`SongRow.vue`, `SongList.vue`, `SetlistsView.vue`, `SwipeActionsDialog.vue`):**
  - Preserve existing `data-testid` attributes (`swipe-favorite`, `swipe-add-to-setlist`, `swipe-archive`, `swipe-restore`, `swipe-delete`, `setlist-swipe-perform`, `setlist-swipe-archive`, `setlist-swipe-restore`, `setlist-swipe-delete`) plus new `swipe-add-tag` and `setlist-swipe-duplicate`.
  - In `SongList.vue`, wire `tagReturnSongId` (mirroring `setlistReturnSongId` at `SongList.vue:316`) so closing `BulkTagDialog` opened from single-row swipe `@add-tag` returns focus to that song row.
  - In `SetlistsView.vue`, handle `'duplicate'` via existing `duplicateSetlist(deps, id, t('setlist.copySuffix'))`.
  - In `SwipeActionsDialog.vue`, disable **Secondary** when **Primary** is `'none'` and exclude Primary's current action from Secondary's options; restrict **Long-swipe** options to `Off` plus currently assigned Primary/Secondary (disabled when both are `'none'`).

### 3.3 Mobile Source Editor Toolbar & Inline Cheat-Sheet

- **CodeMirror insertion API (`src/client/editor/source/create.ts` & `SourceEditor.vue`):**
  - Add `insertSnippet(before: string, after?: string, opts?: { readonly block?: boolean }): void`:
    - Guards `view.state.readOnly`.
    - Reuses `toOffset` / `range(from, to)` offset mapping from `create.ts`.
    - Shifts offset `0` past a leading UTF-8 BOM (`\uFEFF`) when selection is collapsed at `0`.
    - Normalizes `\n` in `before` and `after` to the chart's own `eol`.
    - When `opts?.block === true`, prepends `eol` if the preceding char is not a line break (after BOM) and appends `eol` if the following char is not a line break.
    - Wraps selected text `fullBefore + selected + fullAfter`; places cursor between `fullBefore` and `fullAfter` when selection is empty, or after `fullAfter` when wrapping a non-empty selection.
    - Computes target CodeMirror cursor position in the post-change document (`span.from + cursorDelta` using normalized CodeMirror line-break length `1` per `eol` separator) and dispatches `{ changes, selection: { anchor }, scrollIntoView: true, userEvent: 'input.chord' }` in **one single transaction**, then calls `view.focus()`. If `lineEndingFilter` refuses the transaction, neither text nor selection moves.
- **Sticky toolbar placement (`ChartEditorView.vue`, `SourceToolbar.vue`, `SourceCheatSheet.vue`):**
  - Render `SourceToolbar.vue` as a second row inside `ChartEditorView.vue`'s single existing `sticky top-0 z-10` toolbar when `mode === 'source'`, with `overflow-x-auto touch-pan-x` strictly on the toolbar row so the quick-insert buttons stay inside the viewport while editing any line of a long chart.
  - Every insert button uses `@pointerdown.prevent` + `@mousedown.prevent` + `@click` (`type="button"`, `min-h-11`, `shrink-0`, `:disabled="inert"`).
  - Render `SourceCheatSheet.vue` non-sticky directly above `<SourceEditor>` (collapsed by default, toggled via the toolbar's `aria-expanded` / `aria-controls` button, preserving default vertical page scrolling). Each example row is a keyboard-preserving tap-to-insert `<button type="button">` (`min-h-11`).

### 3.4 Importer Upgrades

1. **UTF-16 decoding & ZIP entry caps (`src/client/import/read-files.ts`):**
   - Keep `decodeText(bytes)` strictly UTF-8 (unchanged for backup & Alabaster setlist bundle ZIPs and `charts.json`-manifest entries).
   - Add shared `hasAcceptableControlChars(text: string): boolean`: returns `false` if `text` contains `\u0000` or if disallowed C0 controls (`0x01–0x08, 0x0B, 0x0C, 0x0E–0x1F`) are `>= 2%` of `text.length`.
   - Add `decodeImportText(bytes: Uint8Array): string | null`:
     - UTF-16 LE BOM (`0xFF 0xFE`): require `bytes.length % 2 === 0`, decode `bytes.subarray(2)` with `TextDecoder('utf-16le', { fatal: true })`, require `hasAcceptableControlChars(text)`.
     - UTF-16 BE BOM (`0xFE 0xFF`): require `bytes.length % 2 === 0`, decode `bytes.subarray(2)` with `TextDecoder('utf-16be', { fatal: true })`, require `hasAcceptableControlChars(text)`.
     - BOM-less UTF-16: only if `bytes.length >= 4 && bytes.length % 2 === 0 && bytes.includes(0)`: check whether one parity lane has `>= 80%` `0x00` and the other has `< 5%` `0x00`, decode with matching endianness (`fatal: true`), require `hasAcceptableControlChars(text)`.
     - Fallback: `decodeText(bytes)` (strict UTF-8).
   - **ZIP entry pre-read cap alignment (`read-files.ts:465, 520, 541`):**
     - Keep `charts.json`-manifest entries at `MAX_SOURCE_BYTES` (line 465), strictly UTF-8 (`decodeText`), and unsplit (exact Alabaster multi-arrangement export round-trip).
     - Raise non-manifest ZIP chart entries (line 520) from `MAX_SOURCE_BYTES` to `MAX_FILE_BYTES` (256 KiB, within `IMPORT_ZIP_MAX_EXPANDED_BYTES` = 20 MiB) and pass `maxEntryBytes: MAX_FILE_BYTES` to `handle.extractSelected` (line 541) so UTF-16 charts and multi-song `{new_song}` songbooks inside ZIPs can be decoded and split before per-song `fitsLimits` checks.

2. **`{new_song}` / `{ns}` multi-song split & slot accounting (`src/client/import/split.ts`, `read-files.ts`, `ImportView.vue`):**
   - `splitMultiSong(text: string): { readonly split: boolean; readonly segments: readonly string[] }`:
     - Calls `scanSource(text)` from `@/music/light`.
     - Identifies split lines where `!scanned.literal`, `scanned.tokens !== null`, and all non-whitespace tokens on the line are one `directive` token whose trimmed directive name (before optional `:`) is `new_song` or `ns` (case-insensitive) with empty value.
     - If 0 split lines exist, returns `{ split: false, segments: [text] }` verbatim.
     - Otherwise slices `scanned.lines` between split lines and drops segments whose trimmed content (ignoring leading BOM) is empty, returning `{ split: true, segments }`.
   - **Per-segment slot accounting (`readFiles` & `ImportView.vue` `onPaste`):**
     - For loose files and non-manifest ZIP entries: decode via `decodeImportText`, run `splitMultiSong(text)`. If `segments.length === 0`, emit `'empty'` rejection. Otherwise iterate `segments` (display name `<name> (#i)` when `split && segments.length > 1`, else `<name>`): check `processed >= maxItems` → emit `'tooMany'` rejection; else check `!fitsLimits(segment)` → emit `'tooLarge'` rejection; else increment `processed += 1` and emit `TextResult`.
     - For `ImportView.vue` `onPaste()`: enforce pre-split `utf8Bytes(pasted.value) <= MAX_FILE_BYTES` (`'tooLarge'` if exceeded), decode/trim check, split via `splitMultiSong`, check per-segment `fitsLimits(segment)` (`'tooLarge'`) and remaining `MAX_IMPORT_FILES - candidates.length` capacity (`'tooMany'`), merge rejections via `mergeRejections`, add valid segments via `addTexts`, and clear `pasted.value` whenever `added > 0`.

3. **HTML entity cleanup (`src/client/import/cleanup.ts`, `convert.ts`, `review.ts`):**
   - `cleanupHtmlEntities(text: string): { readonly text: string; readonly count: number; readonly firstLine: number | null }`:
     - Single-pass regex `/&(?:#(\d{1,7})|#x([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,15}));/g`.
     - Named map: core XML (`amp`, `lt`, `gt`, `quot`, `apos`, `nbsp` → `' '`), typography (`lsquo`, `rsquo`, `ldquo`, `rdquo`, `ndash`, `mdash`, `hellip`, `copy`, `reg`, `trade`, `bull`, `middot`), Spanish/Latin accents (`aacute`–`uuml`, `ntilde`, `iquest`, `iexcl`, `ccedil` lower/upper), musical symbols (`sharp`, `flat`, `natur`).
     - Numeric refs: map HTML5 Windows-1252 C1 (`0x80–0x9F`); leave untouched any code point `< 0x20` (including LF `10` / CR `13`), `0x7F`, surrogates `0xD800–0xDFFF`, `> 0x10FFFF`, and ChordPro structural brackets `{` (`123`), `}` (`125`), `[` (`91`), `]` (`93`).
     - Never double-decodes; returns original `text` untouched when `count === 0`.
   - `convert(text, format, options)` runs `cleanupHtmlEntities` unless `options.skipEntityCleanup === true` (set by `review.ts` for `charts.json` Alabaster export round-trips), appending `{ line: firstLine, code: 'entitiesCleaned' }` when `count > 0` (rendered on `ImportCard.vue` with `{line}`).

4. **Setlist Helper CSV / HTML import (`src/client/setlists/setlist-helper.ts` & `SetlistImportDialog.vue`):**
   - File kind routing in `SetlistImportDialog.vue`:
     - `.zip` → existing `parseSetlistBundleFile(file)` flow (unchanged, preserving `setlist.import.error.notZip` for invalid `.zip` files).
     - `.csv` → `readFileBytes` (`<= MAX_FILE_BYTES`) → `decodeImportText` → `parseSetlistHelperCsv(text, filename)`.
     - `.html` / `.htm` → `readFileBytes` (`<= MAX_FILE_BYTES`) → `decodeImportText` → `parseSetlistHelperHtml(text, filename)`.
     - Other extensions → `setlist.import.error.unsupportedFormat`.
   - **Linear-time HTML parser (`parseSetlistHelperHtml`):**
     - Single linear scan (no backtracking regexes): strips `<!-- ... -->`, `<script ...>...</script>`, and `<style ...>...</style>` (safely advancing to EOF if unclosed), converts `<br>`/`<br/>` to `\n`, extracts heading/title (`<h1>`/`<h2>`/`<title>`) and rows from `<table>` (`<tr>`/`<th>`/`<td>`) or `<ol>`/`<ul>` `<li>` entries **strictly before** calling single-pass `cleanupHtmlEntities` on extracted text cells.
   - **Library matching & sanitization (`previewSetlistHelperImport`, `buildSetlistHelperCommitPlan`):**
     - Filter tombstones (`deletedAt === null`) from `LocalImportSnapshot`; group live arrangements by `songId` sorted by `byCreation` (oldest `createdAt`, tie-break lowest `id`).
     - Extract artists per live song from its live arrangements via `readHeader(arr.source).artists`.
     - Match each parsed row (capped at `MAX_SETLIST_ENTRIES`) by `titleKey(row.title)`, disambiguating multiple title matches by `titleKey(row.artist)` when present.
     - Reject 0-row files with `setlist.import.error.empty`; disable Commit when all preview rows are set to `'skip'`.
     - **Sanitization & deduplication before `importSetlistBundle`:**
       - Clamp `setlistName` (`LIMITS.setlistName`), `title` (`LIMITS.title`), `arrangementName` (`LIMITS.arrangementName`), `notes` (`LIMITS.setlistEntryNotes`) with `fitUtf16`.
       - Coerce invalid `key` (after `isKeyValue` / `normalizeSolfegeKey`) to `null`, invalid `capo` (not int `0..11`) to `null`, invalid `date` (`isRealCalendarDate`) to `null`.
       - Sanitize starter-chart directive values (`{title}`, `{artist}`, `{key}`, `{tempo}`, `{time}`, `{duration}`) by collapsing `\r`/`\n` to `' '` and stripping `{`/`}` so `isWritableValue` always holds; check `fitsLimits(source)` on starter charts (truncating oversized imported lyrics safely to fit).
       - If a matched or user-selected existing song has 0 live arrangements, plan `{ kind: 'existing' }` song + `{ kind: 'create' }` starter arrangement (`importSetlistBundle` attaches it cleanly).
       - Deduplicate repeated reused `(songId, arrangementId)` and repeated unmatched `titleKey(title)` rows across `plan.songs` and `plan.arrangements` so reprises share one song/arrangement while keeping every `PlannedBundleEntry` in order.

---

## 4. Lean Test Plan

Keeping coverage tight, fast, and high-signal per the Lean Testing Rule:

1. **Unit tests — Catalog Audit & Atomic Unifier (`tests/unit/library/catalog-audit.test.ts` — 1 focused file):**
   - `spellingAuditKey` and `auditCatalog` detection of artist casing/whitespace/punctuation/accent variants (`"Hillsong"` vs `"HILLSONG"`, `"Hillsong  United"` vs `"Hillsong United"`, `"Miel San-Marcos"` vs `"Miel San Marcos"`, `"Canción"` vs `"Cancion"`), tag variants, and missing-key/missing-artist lists.
   - Atomic `unifyArtistSpelling` against fake-indexeddb Dexie: single transaction updates arrangements + outbox + touches songs, deduplicates existing canonical artist on an arrangement, skips body-limit-exceeding arrangements cleanly without rolling back, preserves open conflicts, and skips no-op writes.
   - Atomic `unifyTagSpelling` against fake-indexeddb Dexie: preserves `localRev` and unknown body fields, merges outside live tags colliding on `foldKey(canonical)` (verifying the post-condition of at most one live tag per `foldKey(canonical)`), re-links `songTag`s without duplicates, removes old `songTag`s and losing tags in `claimPushBatch`-safe order, touches affected songs, and verifies `touchParentSongIfNeeded` refreshes songs when a synced `tag` rename is pulled.
2. **Unit tests — Swipe Preferences (`tests/unit/library/swipe-preferences.test.ts` — 1 focused file):**
   - Defaults match E0 behavior; lenient Zod schema preserves valid slots when one slot is invalid; `normalizeSwipePreferences` deduplicates primary/secondary, promotes secondary when primary is `'none'`, clears invalid/orphan `longSwipe`; `resolveSwipeSide` handles 0/1/2 actions, disabled long-swipe, and empty-setlist `'perform'` filtering; verifies `'ui.swipeActions'` is excluded from `BACKUP_PREFERENCE_KEYS`.
3. **Unit tests — Importer Corpus (`tests/unit/import/import.test.ts` — extend existing file, + `tests/unit/setlists/setlist-helper.test.ts` — 1 focused file):**
   - Update `import.test.ts:71` where UTF-16 LE was previously rejected (now accepted), keeping malformed UTF-16, embedded-NUL binary, invalid UTF-8, and `.pdf` rejected.
   - Focused `{new_song}` / `{ns}` multi-song split tests (loose file, non-manifest ZIP entry up to 256 KiB, literal-block/comment immunity, empty-only segments, per-segment queue cap, per-segment size cap), UTF-16 LE/BE + BOM-less UTF-16 tests, and single-pass HTML entity cleanup tests (Spanish entities, numeric/C1 refs, LF/CR and `{ } [ ]` preserved undecoded, no double-decode, `charts.json` skip, and zero mutation when clean).
   - `setlist-helper.test.ts`: Setlist Helper CSV (quoted multiline, UTF-16, Solfège key, optional lyrics, repeated reprises) and HTML (table + list layouts, unclosed `<script>`/`<style>` stripping before entity decode, XSS safety) parsing, tombstone filtering, 0-arrangement matched song handling, sanitization clamping, and atomic `importSetlistBundle` commit with key/capo/notes overrides.
4. **Copy catalog parity (`tests/unit/copy/catalog.test.ts` — automatic):**
   - Automatically verifies 1:1 EN/ES key & placeholder parity, calm voice/typography rules, and zero unused keys for every new E7 copy key.
5. **Playwright E2E (`tests/e2e/e7-catalog-toolbar-swipe-importer.spec.ts` — 1 focused spec):**
   - **Mobile Source Editor Toolbar (390×844):** open a long chart in Source mode, focus the last line of `.cm-content`, verify the sticky `SourceToolbar` bounding box remains inside the viewport, attach a `blur` listener on `.cm-content`, tap `[ ]`, `/`, `{c:}`, and a Cheat Sheet example — assert zero `.cm-content` blur events, exact inserted ChordPro text, immediate subsequent typing, and clean Undo.
   - **Swipe Customization in Settings:** open Settings → Swipe actions, customize Library swipe actions and disable long-swipe, reload to verify device-local persistence, verify `SongRow` reflects the custom actions, and reset to defaults.
   - **Catalog Quality Audit & Unifier:** seed songs with `"Hillsong"` / `"HILLSONG"` artists and `"Worship"` / `"WORSHIP"` tags, open Settings → Catalog quality, unify both groups, verify live update and MiniSearch searchability.
   - **Importer Upgrades:** paste a `{new_song}` multi-song block with HTML entities in ImportView and verify 2 reviewed cards with cleaned text; import a Setlist Helper `.csv` or `.html` file in Setlists → Import setlist and verify the created setlist with matched song + key/capo override.
   - Zero horizontal overflow (`scrollWidth <= innerWidth`), `>= 44×44 px` touch targets at 390×844, and axe check on new screens.

---

## 5. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Tag unification leaving duplicate `normalizedLabel` tags (breaking backup restore) or causing `live-children` D1 sync conflicts | Union `tagIds` with `liveBy('tag', 'normalizedLabel', foldKey(canonical))`, preserve `localRev`/unknown fields via `patchTag`, remove all losing `songTag`s before losing `TagRecord`s via `context.remove`; `claimPushBatch` stages parent deletes behind child outbox rows. |
| Renamed tag not refreshing MiniSearch locally or on a second synced device | Touch all linked live songs in `unifyTagSpelling` and extend `touchParentSongIfNeeded` in `sync-operations.ts` for `type === 'tag'`. |
| Unifying an artist duplicating `{artist:}` or throwing `Invalid` on a near-60 KB chart | Deduplicate existing canonical occurrences per arrangement and pre-check `ENTITY_BODY_SCHEMAS.arrangement.safeParse` + `MAX_BODY_BYTES` before `context.put`, cleanly reporting `skippedCount`. |
| Mobile Source toolbar scrolling off-screen on long charts, dismissing the iOS keyboard, or jumping the caret on mixed-EOL refusal | Place `SourceToolbar` inside `ChartEditorView`'s single sticky toolbar; use `@pointerdown.prevent` + `@mousedown.prevent` + `@click` with `touch-pan-x`; dispatch `changes` + `selection` + `scrollIntoView` in one transaction. |
| Multi-song `{new_song}` files breaching queue limits or ZIP entry caps | Raise non-manifest ZIP pre-read caps to `MAX_FILE_BYTES`, enforce per-segment `fitsLimits` and cumulative `maxItems` after splitting in both `readFiles` and `ImportView.onPaste`. |
| UTF-16 support accidentally accepting binary files or HTML entities shifting lines / synthesizing directives | Keep `decodeText` strict UTF-8; enforce one unified control-char ceiling + zero NULs in `decodeImportText`; leave `< 0x20` (CR/LF) and `{ } [ ]` undecoded in `cleanupHtmlEntities`. |
| XSS, ReDoS, or invalid-record rollback from Setlist Helper CSV/HTML imports | Linear O(n) HTML scanner stripping scripts/styles/comments strictly before entity decode (zero DOM execution); sanitize/clamp all fields, handle 0-arrangement matches, and deduplicate reprises before `importSetlistBundle`. |
| Bundle boundary regression (`CatalogAuditView` / `SettingsView` / `SetlistsView` pulling full music engine or JSZip) | Enforce in `scripts/bundle-checks.ts` (`LIGHT_SCREENS`, `NO_JSZIP_SCREENS`, `SCREENS`) verified by `pnpm build`. |

---

## 6. Pending `[Human Gate] E7`

After Mini Council approval (`>= 9/10` from both Claude Opus 5.5 and Gemini 4 Neon, zero blockers) and green CI:
- Mark PR ready (`gh pr ready`), document Section R (`[Human Gate] E7`) in `docs/device-verification.md` and the PR description, deploy the PR branch directly to `preview` (pre-authorized by owner), report the preview URL and bindings, and **stop before merging or deploying to production**.
- **Manual verification items on `preview` (`v1.8.0-preview.<sha>`):**
  - [ ] **R.1 iOS Keyboard-Preserving Source Toolbar & Cheat-Sheet:** Open a long chart in **Source** mode on physical iPhone/iPad (iOS Safari / installed PWA), scroll to the bottom line and focus the editor to open the iOS keyboard. Confirm the sticky quick-insert toolbar remains visible inside the viewport; tap `[ ]`, `/`, `#`, `Verse`, `Chorus`, `{c:}`, `{soh}`, and a **Cheat sheet** example. Confirm the iOS software keyboard stays open without flickering/dismissing, horizontal scrolling never misfires an insert, text inserts at the caret/selection cleanly, and Undo works.
  - [ ] **R.2 Settings Swipe Customization:** Open **Settings → Preferences → Swipe actions**, customize Library & Setlists swipe right, swipe left, and long-swipe (including disabling long-swipe), reload offline, verify touch swipe behavior on Library, Drafts, and Setlists (confirming Delete still prompts for confirmation), and verify Reset to defaults restores E0 defaults.
  - [ ] **R.3 Catalog Quality Audit, Spelling Unifier & Backup Round-Trip:** Open **Settings → Catalog quality** with inconsistent artist/tag casings (e.g., `"Hillsong"` vs `"HILLSONG"`), unify both artists and tags (including typing a custom label), confirm updated songs and tags persist offline, sync cleanly to a second device without conflicts, appear cleanly in search, and export → restore a full ZIP backup cleanly with zero duplicate-tag error.
  - [ ] **R.4 Importer Upgrades & Bilingual Copy:** Import a `{new_song}` multi-song file/paste, a UTF-16 `.txt`/`.cho` chart with HTML entities (`&amp;`, `&#39;`, `&oacute;`), and a Setlist Helper `.csv` and `.html` setlist export (verifying library matching and key/capo overrides). Spot-check all new E7 screens in both **English** and **Español** at 390 px with zero overflow.
