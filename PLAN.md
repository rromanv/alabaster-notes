# PLAN.md — Slice B2: Library + search + text import/export

| Field | Value |
| --- | --- |
| Slice | B2 — Library + search + text import/export (PRD §9, Milestone B) |
| Base | `main` @ `916d960` (A1–A3 and B1 merged) |
| Branch | `feat/b2-library-search-import-export` |
| Revision | 2 + §17 amendments. Round 1 reviewed rev 1 `9d7e5714…` (Sol 6, Opus 7, Neon 7). Round 2 reviewed rev 2 `bf9238b1…` (Sol 7, Neon 9, Opus 7) and escalated; on 2026-12-05 the owner approved AM1–AM20 as binding (§17) and O1's interim line |
| Depends on | A1 Dexie schema and lint boundaries; A3 enrolled library, `AccountRuntime`, switch dialog, record projection; B1 engine (`@/music`) |

## 1. Requirements covered

| PRD ID | What B2 delivers | Later slices |
| --- | --- | --- |
| LIB-01 | Create, view, edit details, duplicate, archive, restore and delete songs; destructive actions confirmed | B3 (chart editing) |
| LIB-02 | Title (only required field), alternate title, artist, composer, language, key, tempo, time, tags, notes, copyright, source reference (§3) | — |
| LIB-03 | Local MiniSearch over title, alternate title, author, lyrics, tags, key, language; case- and accent-insensitive; text displayed unchanged | — |
| LIB-04 | Sort by title or recent edits; filter by favorites, language, tags, status (active / drafts / archived) | — |
| LIB-05 | Several arrangements per song, each with its own ChordPro source; add (duplicate), rename, delete; stable UUIDs | C1 |
| LIB-06 | Draft flag and last-edited time stored and shown; Drafts screen | C1 (drafts excluded from performance lists) |
| IMP-01 | UTF-8 `.chordpro`, `.cho`, `.chopro`, `.crd`, `.txt`, text `.onsong`; multi-file picker and paste; other files reported by name | P1 (OCR) |
| IMP-02 | Chords-over-lyrics and lyrics-only conversion; line breaks kept; ambiguous lines flagged | — |
| IMP-03 | Review before saving: format (overridable), title, key, problems, chart text, duplicates; per chart: skip, new song, or add as arrangement | — |
| IMP-04 | An untouched ChordPro import is stored byte for byte (BOM and CRLF included); conversion never drops a character; no second copy of the original | — |
| BAK-01 | Export any arrangement as UTF-8 ChordPro and plain text with sanitized filenames; batch export of chosen songs as a ZIP of those files | C2 (full backup) |
| EDT-01 (partial) | New songs and drafts created offline (details) | B3 |
| SYN-01 | Entity writes and outbox entries in one Dexie transaction, with current-state checks inside it; failure never reported as saved | C3 (push) |
| SYN-06 (partial) | Deletes are tombstones with outbox delete entries; a write never revives a tombstone | C3 |
| AUTH-10 (client) | Writes and in-memory state are tied to the active library; a switch in any tab stops them; the switch warning counts B2's edits | — |
| OFF-03 (partial) | Read, search, create, edit details, import and export in airplane mode | B3–C2 |
| PRD §6.2, §6.6 | Directive ↔ metadata mapping that agrees with B1; imported text rendered as text only; limits | — |
| B1 §18 A5 | First browser distribution of ChordSheetJS: notices, licence texts and the source offer in Settings → About; release gate L1 (§14) | — |

**Not in B2:** the Tiptap and CodeMirror editors, the chord palette, autosave while typing (B3). Import review has a plain text box for corrections; it isn't an editor. Transposition and capo controls, setlists, performance (C1). Full backup with manifest, restore, sign-out and remove-device (C2). Sync push/pull and conflicts (C3). Tag management screen, related songs (LIB-07, P1). OCR (P1). No new Dexie schema version, no D1 migration, no paid services.

## 2. Architecture and files

```
src/shared/entities.ts                 optional song/arrangement fields (§3.1)
src/shared/mutations.ts                NEW outbox mutation shape and coalescing contract (§4.3)
src/client/music/light.ts              NEW dependency-free sub-entry: readHeader, lyricsOf (§3.4)
src/client/music/source/directives-edit.ts  NEW updateDirectives (§3.3), exported from @/music
src/client/db/library/                 NEW — the only B2 code that imports Dexie (A1 lint boundary)
  writes.ts      runWrite(): lock, identity check, one transaction, preconditions, outbox (§4)
  operations.ts  song/arrangement/tag operations (§4.4)
  live.ts        liveQuery wrappers: song list, song detail, outbox count (§4.5)
  records.ts     recordOf/bodyOf (§3.5)
src/client/library/                    NEW, no Dexie and no engine (lint)
  session.ts     LibrarySession identity; teardown on change (§4.1)
  search.ts      MiniSearch index and row summaries (§5)
  filters.ts     sort/filter, URL query schema (§6.1)
src/client/import/                     NEW lazy chunk; may import @/music
  read-files.ts, detect.ts, convert.ts, review.ts (§7)
src/client/export/                     NEW lazy chunk
  filename.ts, plain-text.ts, download.ts (§8)
src/client/legal/                      NEW notices.generated.ts (generated, committed), gpl-2.0.ts (lazy)
scripts/notices.ts                     NEW writes notices.generated.ts from the build's module graph (§6.4)
src/client/stores/library.ts           NEW session, index status, list query state
src/client/views/                      LibraryView, DraftsView; NEW SongView, SongFormView, ImportView, LicenseView
src/client/components/library/         NEW SongList, SongRow, SearchBar, FilterBar, ConfirmDialog, SaveStatus, TagInput, ExportMenu, ArrangementPicker, ImportCard
src/client/components/LibraryGate.vue  default slot for `content` (§6.1)
src/client/components/SwitchAccountDialog.vue  live outbox count + "Export songs first" (§4.1)
src/client/router/index.ts             + /songs/new, /songs/:songId, /songs/:songId/edit, /import, /settings/licenses/:id
vite.config.ts                         chunk-map plugin writing build/chunks.json outside dist (§9)
scripts/verify-build.ts                bundle placement checks (§9)
```

- **New dependencies** (exact pins, ≥24 h old): `minisearch` 7.2.0 (MIT) and `jszip` 3.10.2 (MIT or GPL-3.0-or-later, used under MIT). UI uses native form controls with Tailwind, and reka-ui (installed) for dialogs and menus, as A3 does.
- **Lint:**
  - A1's `noDexieOutsideDb` stays. All Dexie code lives in `src/client/db/library/`.
  - New rule `library-light`: `src/client/library/**` may import `@/music/light` only. Static or dynamic imports of `@/music` are rejected.
  - B1's `music-entry-only` gains `@/music/light` as a second allowed entry. A test proves `light.ts`'s import graph never reaches `chordsheetjs` or `@tonaljs/*`.
  - SongView, SongFormView, ImportView and `export/plain-text.ts` load the engine with `import('@/music')`.

## 3. Data model and metadata mapping

### 3.1 Shared bodies (`src/shared/entities.ts`)
Bodies stay loose. New fields are **optional** (absent reads as `null`), and their wire limits are wide enough for existing data. Stricter limits live in the form schema.
- **Song:**
  - `alternateTitle?: string (1–300) | null`.
  - `notes?: string (1–60,000) | null`. Bob's A3 seed songs carry ~25,000-character notes; the form caps new input at 5,000.
  - `sourceReference?: string (1–500) | null`.
- **Arrangement:** `createdAt?: integer ≥ 0`. It orders arrangements; when it's absent, arrangements follow the dated ones in `id` order.
- **Every write** checks the arrangement source (≤ 60,000 characters) and the whole body (≤ `MAX_BODY_BYTES`, 65,536 UTF-8 bytes) before the transaction (§4.2).

### 3.2 Where each field lives
| Field | Lives in | Edited by |
| --- | --- | --- |
| Title | Song `title`. Also written into the **edited** arrangement's `{title}` when the musician changes it | Song form; import review (§7.4) |
| Alternate title, notes, source reference, favorite, draft, archived | Song only | Song form, song screen |
| Language | Song `language`. Also written as the edited arrangement's language directive when changed | Song form |
| Tags | `tag` + `songTag` entities (label matched by `foldKey`) | Song form |
| Artist, composer, key, tempo, time, copyright | **Only that arrangement's ChordPro source** | Song form's "Chart details for *{arrangement}*" group |

- **Song-level and arrangement-level fields are separate.** The form shows two groups: song details, and chart details for the selected arrangement. Other arrangements keep their own directives (a Spanish arrangement may have its own `{title}`).
- **The library never stores a second copy of chart fields.** Rows and filters read them from `readHeader` (§3.4), through the in-memory summaries built with the search index (§5).
- **Songs with no arrangement** (Bob's A3 seed songs) are valid:
  - The song screen says the song has no chart yet.
  - Saving chart details creates an arrangement named "Original" (from `en.ts`).
  - Export leaves them out and says so.

### 3.3 `updateDirectives(source, changes)` (engine; agrees with B1 §3.3–§3.4)
- **Changes:** `{ field, op }`.
  - Fields: `title | artist | composer | key | tempo | time | copyright | language`.
  - Ops: `{ set: value }`, `{ setAt: index, value }`, `{ removeAt: index }`, `{ add: value }` (the indexed ops are for repeated fields).
- **Recognised forms:** `{name: v}`, `{name v}`, `{name}` (empty), and `{meta: name v}`. Aliases are `t` (title) and `st` (subtitle, never written). Lines inside literal blocks and selector-qualified directives are never read or touched, exactly as B1 classifies them.
- **Field shapes:**
  - `artist` and `composer` are lists, one entry per occurrence in source order, edited by index.
  - `title`, `tempo`, `time`, `copyright` and `language` edit the **first** occurrence.
  - `key` edits the **first key event** only. Later `{key}` lines are key changes and are never touched.
- **Replace:** only the value span changes. The directive's name, its form (`{meta: key G}` stays `meta`) and every other byte stay as written. An empty `{key}` gains `: value`.
- **Remove:** removes that directive's `{…}` span. If the line is then whitespace only, the whole line goes, including its line ending.
- **Insert:**
  - Where: after the last metadata directive of the **header**. The header is the leading run of metadata directives, `#` comments and blank lines, and it stops before any section, comment, chorus, literal-block or other non-metadata directive and before any lyric. With no header, the line goes in at line 0.
  - Form: `{name: value}` (`{meta: language es}` for language), using the source's line ending.
- **Refuse** (`{ ok: false, reason }`, nothing changed) when:
  - a value has `{`, `}`, `\r` or `\n`;
  - an index doesn't exist;
  - the result would exceed 60,000 characters.
- **Only changed fields are sent.** A value the form doesn't recognise (e.g. `{tempo: 72 bpm}`, `{key: Gb}`) is shown and kept as it is unless the musician edits it.
- **Edit-time validation:** `key` must satisfy `parseKey`. `tempo` is digits (1–400) when typed. `time` matches `^\d{1,2}/\d{1,2}$` when typed.

### 3.4 `@/music/light` (no ChordSheetJS, no Tonal)
- Built on B1's own `lexer.ts`, `lines.ts` and `literalLines`, so B2 doesn't duplicate the scanner.
- **`readHeader(source)`** returns:
  - `title` (first);
  - `artists[]`, `composers[]` and `lyricists[]`;
  - `key` (the first key event, as written);
  - `tempo`, `time`, `copyright` and `language` (first; direct or `meta:` form).
- **`lyricsOf(source)`** returns lyric words. It skips directive lines, `#` comments and literal-block bodies, and strips chord brackets and annotations.
- **Tests:**
  - Hand-authored expected values for each fixture.
  - A parity check against `parseChart(...).metadata` on every B1 fixture and B2 golden (title, artist and composer lists, key text, tempo, time, copyright, language).

### 3.5 Records ↔ bodies (`db/library/records.ts`)
- `recordOf` is A3's `projectItems` projection: `titleSort`, flags 0/1, `normalizedLabel`.
- `bodyOf` strips the envelope (`id`, `libraryId`, `revision`, `updatedAt`, `deletedAt`), the derived fields (`titleSort`, `normalizedLabel`) and the local-only `touchedAt`. It converts flags back to booleans and keeps unknown fields verbatim.
- **`touchedAt` (song records, local-only, never synced):**
  - Set to `now` by every write that changes the song or any of its arrangements or tag links.
  - It is the change token for "Recently edited" and for the search index.
  - Records without it read `updatedAt`. C3 must set it on pull (recorded for C3).

## 4. Local writes

### 4.1 Session and identity
- A `LibrarySession` is `{ userId, libraryId, handle }`. It exists only while the readiness gate is `content` for the active profile.
- **Teardown on change:** any change of profile, library handle or gate tears the session down. That disposes live queries, the search index, row summaries, list state and any import review, all of which are keyed by `libraryId`. A test proves that after a switch, search returns nothing from the previous library.
- **Coordination with the switch:**
  - Every B2 write runs inside `navigator.locks.request('alabaster-account', { mode: 'shared' })`.
  - A3's switch (`AccountRuntime`, the confirm path) takes the same lock in `exclusive` mode around its registry update.
  - Inside the shared lock, before the library transaction, the write re-reads the active profile from the device registry and refuses (`stale`) unless it matches the session and the handle is still `open`. So a switch in another tab either waits for the write to finish or is seen by it.
  - Without Web Locks (old browsers), the same registry re-read happens immediately before the transaction, as the documented fallback (A3 precedent).
- **Switch warning:**
  - `account.outbox` is kept live by a `liveQuery` on the outbox count (`db/library/live.ts`), and the dialog re-reads the count when it opens.
  - With pending edits, the dialog adds an `Export songs first` action. It is a batch ChordPro ZIP (§8.3), labelled as chart files and not a full backup, which arrives in C2.

### 4.2 `runWrite(session, operation, now)`
1. Take the shared lock and re-check identity (§4.1).
2. Open one `rw` transaction over the entity tables the operation names, plus `outbox`.
3. **Inside the transaction:**
   - The operation reads the current records it depends on.
   - It checks its preconditions (§4.4).
   - It builds the new records from **current** state plus its patch.
   - Each body is validated with the shared Zod schema and the byte limit. Anything invalid aborts the transaction as `invalid`.
   - It puts the records and writes outbox entries (§4.3).
4. **Results:** `ok`, `changed` (a precondition failed; nothing written), `invalid`, `stale`, `storage-full` (A3's `isQuotaError`) or `failed`. The UI says *Saved* only after `ok`.
5. **Change kinds:**
   - `put` sets `updatedAt = now` and writes an outbox entry.
   - `delete` sets `deletedAt = now` and `updatedAt = now`, keeps the record, and writes an outbox `delete`.
   - `touch` sets `touchedAt` only, and writes no outbox entry and no `updatedAt` change.

### 4.3 Outbox entries (`src/shared/mutations.ts`)
- **Mutation:** `{ op: 'put', body }` (the full body) or `{ op: 'delete' }`, Zod-validated.
- **Entry:** `{ opId, userId, libraryId, entityType, entityId, baseRevision, mutation, status: 'pending', attempts: 0, createdAt }`, where `baseRevision` is the record's last **server** revision (`null` if never synced).
- **Coalescing inside the transaction:**
  - If a `pending` entry with `attempts === 0` already exists for the same `[entityType+entityId]`, it is updated in place: the mutation becomes the latest one and a new `opId` is assigned, while the original `baseRevision` and `createdAt` are kept.
  - Otherwise a new entry is added.
  - So at most one unsent entry exists per entity, and C3 never sees one edit conflict with an earlier local edit.
  - This contract is documented in `mutations.ts` for C3.

### 4.4 Operations and their preconditions (`db/library/operations.ts`)
| Operation | Preconditions read inside the transaction | Writes |
| --- | --- | --- |
| createSong(fields, draft) | — | Song (`touchedAt`), an "Original" arrangement (`createdAt`) whose source has `{title}` and any chart fields given, and tag links |
| updateSong(songId, token, patch) | Song is live and its `updatedAt` equals the form's `token.song`; if chart fields changed, the arrangement is live and its `updatedAt` equals `token.arrangement` | Song patch (only changed fields); arrangement source through `updateDirectives` (§3.3), run on the **current** source; tag link adds/removes |
| setFlag(songId, flag, value) — favorite, draft, archive, restore | Song live | Song patch applied to the current record (no token, so a toggle never overwrites another tab's edit) |
| duplicateSong(songId) | Song live | New song "{title} (copy)" (suffix from `en.ts`), new ids for every live arrangement and tag link; favorite and archived false, draft kept |
| deleteSong(songId) | Song live | Tombstones for the song, its live arrangements and its live tag links |
| addArrangement(songId, fromId) | Song live; source arrangement live | Copy named "{name} (copy)"; touch song |
| renameArrangement(id, token, name) | Live, token matches | Name (1–120); touch song |
| deleteArrangement(id) | Live; at least one other live arrangement of the song | Tombstone; touch song |
| importBatch(plan) | For each "add as arrangement": target song live | All new songs, arrangements and tag links in **one** transaction (all or nothing) |

- **`changed` result:** the form keeps the musician's input and says the song changed somewhere else. *Load latest* re-reads it; the input stays until they choose.
- **Tags:** labels are trimmed (1–60 characters). The lookup by `normalizedLabel` (live tags only) runs inside the transaction. Removing a link tombstones it, and re-adding creates a new link.

### 4.5 Reads (`db/library/live.ts`)
- **Lists:** `liveQuery` over `songs`, `tags` and `songTags`. These are small, and 5,000 song records are about 1–2 MB.
- **Song screen:** a `liveQuery` of that song, its arrangements and its tags.
- **Outbox:** a `liveQuery` of the outbox count.
- **Filtering:** every read filters `deletedAt === null`. `readLibraryCounts` (A3) gains the same filter.
- **Failures:** A3's handling applies (`markUnavailable` plus storage-error copy with Try Again).

## 5. Search and row summaries (`library/search.ts`, LIB-03)
- **Documents:** one MiniSearch document per live song.

  | Field | Contents | Boost |
  | --- | --- | --- |
  | `title` | Song title | ×3 |
  | `alternateTitle` | Alternate title | ×2 |
  | `authors` | Artists, composers and lyricists from every live arrangement's `readHeader` | ×1.5 |
  | `tags` | Tag labels | ×1.5 |
  | `keys` | Each arrangement's key as written, e.g. `G`, `Em`, `F#` | ×1 |
  | `language` | Code plus English name, e.g. `es spanish` | — |
  | `lyrics` | `lyricsOf` across live arrangements | ×1 |

- **Normalising:** `processTerm` = A3's `foldKey`, so `corazon` finds `Corazón`. Tokens split on anything but letters, digits and `#`, and displayed text is never changed.
- **Query:** AND of terms; the last term matches as a prefix; fuzzy 0.2 for terms of 5+ characters. Score first, then the list's sort.
- **Building:** in slices of at most 8 ms, yielding with `setTimeout(0)`. While building, search matches titles only and shows *Getting search ready…*.
- **Row summaries:** the same pass fills an in-memory `songId → { artist, key, arrangementCount }`. Rows show the title, flags and tags at once, then artist and key once summaries are ready.
- **Incremental updates:**
  - The song-list `liveQuery` compares each song's `touchedAt` (or `updatedAt`) with the indexed value.
  - Changed songs are re-read (arrangements and tags) and re-indexed; removed or tombstoned songs are discarded.
  - Each song's re-index carries a sequence number, so an older read never overwrites a newer one.
  - This covers song-only edits, since every song write sets `touchedAt` (§3.5), and other tabs.
- **Targets (PRD §7):**
  - A Node benchmark: 5,000 synthetic charts of about 5 KB, built from a realistic English/Spanish word list. A typical query must finish in **< 300 ms**, and the build time is recorded (asserted < 20 s in CI).
  - A dom benchmark mounts `SongList` with 5,000 indexed songs and asserts the first matching row is in the DOM within 300 ms of input.
  - The physical device check is in the Human Gate.
- **List paging:** 100 rows at a time with *Show more songs*.

## 6. Screens

### 6.1 Library and Drafts
- **`LibraryGate` change:** it gains a default slot shown in `content`. Library, Drafts, the song screens and Import render inside it, so nothing shows before a session exists, and storage, sign-in and download states keep A3's handling. Setlists keeps `SavedCount` / `EmptyState`.
- **Library (`/library`):**
  - Search, sort (Title A–Z, Recently edited), and filters: Favorites, Language, Tags (all chosen must match), Status (Active, which includes drafts, by default; Drafts; Archived).
  - Rows show title, alternate title, artist, key, tags, Draft badge, favorite toggle (44×44 px) and *Last edited {date}*.
  - Actions: `New Song`, `Import Charts`, `Select` (batch export).
  - *Select all* means every song matching the current filters, not only the rows shown.
  - The query state lives in the URL (Zod; invalid values dropped).
- **Drafts (`/drafts`):** the same list locked to drafts; `Start a Draft` opens `/songs/new?draft=1`.
- **Empty states:** COPY.md verbatim for Library, Drafts and Search. The query is shown as text.

### 6.2 Song screen (`/songs/:songId?arrangement=`)
- **Details:** song details, the chart details of the selected arrangement, tags, notes, Draft / finished, *Last edited*, and the favorite toggle.
- **Arrangements:** a picker when there is more than one.
- **Chart:** shown as written through B1's `ChartView` (no transposition). With no arrangement, the screen says there is no chart yet.
- **Actions:** Edit details, Mark as draft / finished, Duplicate song, Add arrangement, Rename arrangement, Delete arrangement, Export (ChordPro / plain text), Archive / Restore, Delete song.
- **Confirmations:** `ConfirmDialog` (reka-ui AlertDialog: focus trapped, Escape cancels, focus starts on Cancel) for delete song, delete arrangement and archive. The body states what is removed.
- **Unknown or deleted id:** *This song isn’t in your songbook.* with a link to Library, shown only in `content`.

### 6.3 Song form (`/songs/new`, `/songs/:songId/edit`)
- **Song details:**
  - Title (required), alternate title.
  - Language: English, Spanish, Not set, plus any existing other code.
  - Tags, notes (≤ 5,000 characters for new input; longer existing notes are kept and shown), source reference.
  - Save as a draft.
- **Chart details for *{arrangement}*:**
  - Artist and composer lists (add, edit, remove each).
  - Key: 24 keys plus Not set; an existing value off the list is kept as an option.
  - Tempo, time, copyright.
- **Validation:** one Zod schema with errors beside fields; focus moves to the first error. Only changed fields are validated against the strict rules and saved.
- **Save states:**
  - *Saving…* while writing.
  - *Saved* or *Saved on this device* (offline), then back to the song.
  - On failure: COPY.md's *Couldn’t save — tap to retry or export a copy.* with two real actions:
    - **Try Again** re-runs the write.
    - **Export a copy** downloads the unsaved chart (the current source with the form's chart changes applied by `updateDirectives`) as `.chordpro`.
  - Storage full and `changed` have their own lines (§10).
- **Leaving** with unsaved changes asks to confirm (router guard and `beforeunload`).

### 6.4 Settings → About and licences
- **About** shows the version (existing) and *Open-source software*: every package bundled into the client, with its licence, and a link to each licence text.
- **Notices (`legal/notices.generated.ts`):**
  - `scripts/notices.ts` writes it after a production build from `build/chunks.json` (§9): every `node_modules` package that contributes modules to the client output, with its version, `license` field and its LICENSE/NOTICE file text.
  - The generated file is committed.
  - `verify-build` fails when the bundled package set or any licence text differs from the committed file, so it can't drift.
- **ChordSheetJS:**
  - A plain statement that it is licensed under the GNU General Public License, version 2.
  - Its full text at `/settings/licenses/gpl-2.0`. The text comes from a lazy, precached module that matches `node_modules/chordsheetjs/LICENSE` byte for byte (test), so it works offline.
- **Source offer** (GPL-2.0 §3(b) shape; wording through Neon and owner approval, §14):
  - Anyone who received this version may ask the owner for the complete corresponding source code for at least three years.
  - It is provided at no charge beyond the cost of sending it.
  - The screen shows the version and build id that identify the source.

## 7. Import (`/import`)

### 7.1 Reading (`import/read-files.ts`)
- **Inputs:** a multi-file picker (`accept`: the six extensions plus `text/plain`) and a paste box with *Review pasted text*. Paste is one chart.
- **Limits (shown with placeholders, never literal numbers in copy):**
  - At most 100 files.
  - Each file at most 256 KB before reading, from `File.size`.
  - After decoding, at most 60,000 characters, and the arrangement body at most `MAX_BODY_BYTES`.
- **Decoding:** `TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`. A leading BOM is kept in the text, so the stored source re-encodes to the original bytes. CRLF is kept. A UTF-16 BOM, a NUL byte or invalid UTF-8 means the file can't be read as text.
- **Rejections:** each rejected file is listed by name with one reason: type not supported (`.pdf`, `.docx`, `.sbp`, `.onsongarchive` and anything else not on the list), not readable as text, too large, empty, or over the file limit.
- **Safety:** imported content is never executed or rendered as HTML.

### 7.2 Detection (`import/detect.ts`)
1. **By extension:**
   - `.chordpro`, `.cho` and `.chopro` → ChordPro.
   - `.onsong` → OnSong, unless the text has ChordPro directive lines.
   - `.crd` → ChordPro if it has directives or inline chord brackets, else by content.
2. **By content** (`.txt`, `.crd` without directives or brackets, pasted text), in order:
   - Known ChordPro directive lines → ChordPro.
   - An OnSong header block at the top (≥ 1 of `Title:`, `Artist:`, `Key:`, `Tempo:`, `Time:`, `Capo:`, `CCLI:`, `Copyright:`, or the title/artist first lines followed by such a header) → OnSong.
   - Inline brackets where most tokens are chords (`analyzeChord`) → ChordPro.
   - At least one chord line → Chords over lyrics. A chord line has **at least one real chord**; every other token is a chord or a marker (`|`, `/`, `-`, `x2`, `(x2)`, `N.C.`).
   - Otherwise → Lyrics only.
3. **Override:** the review card shows the detected format with a format selector, and changing it re-runs conversion.

### 7.3 Conversion (`import/convert.ts`): never drops a character
- **ChordPro:** the text exactly as read.
- **Chords over lyrics:**
  - A chord line over a lyric line is merged by inserting `[chord]` at its column.
  - Columns count code points, with combining marks given zero width. Insertion runs right to left, and the lyric is padded with spaces past its end.
  - Markers become annotations (`[*x2]`, `[*|]`), so they survive as written text.
  - A chord line not followed by a lyric line becomes an inline chord-only line, keeping the gaps.
- **Section labels:** a line that is only a label (English or Spanish), with an optional number, brackets and colon.
  - Kinds: verse/verso → `verse`; chorus/coro/estribillo/refrain → `chorus`; bridge/puente → `bridge`; pre-chorus/precoro → `prechorus`; intro; outro/final/ending → `outro`; tag; interlude/interludio → `interlude`; instrumental; solo.
  - The label is kept as written, minus brackets and colon: `{start_of_chorus: Coro}`. The section closes before the next label or at the end, with trailing blank lines moved after it.
  - Kinds never contain a hyphen; B1 reads `pre-chorus` as `pre`.
- **OnSong:**
  - Known header lines become directives: `Title`, `Artist`, `Key`, `Tempo`, `Time`, `Copyright`, `Capo` → `{capo}`, `CCLI` → `{meta: ccli …}`.
  - Without `Title:`, the first line is the title and a following non-header line is the artist.
  - Unknown header lines (`Name: value`) stay as written, as comment lines `{c: Name: value}`, and are flagged.
  - Inline `[chords]` stay as written.
- **Titles:**
  - ChordPro: `{title}`, else the filename stem, flagged *Check the title*.
  - Converted text: the first non-empty line when it is ≤ 80 characters, not a label or chord line, and followed by a blank line (it then becomes `{title}`). Otherwise the filename stem, or *Untitled song* for paste, flagged.
- **Flagged for review, kept verbatim:**
  - Tab characters in a chord line.
  - A line where at least half, but not all, tokens are chords.
  - Bracketed text that isn't a chord.
  - Unknown OnSong headers.
  - A chord line whose next line has fewer characters than the chord line's last column (chords padded past the lyric).
- **Output:** converted output starts with its header directives and uses `\n`. Every output is parsed with `parseChart`, and its issues join the review.

### 7.4 Review and commit (`import/review.ts`, `ImportCard`)
- **Each card:**
  - Name, format (with override), title and key fields.
  - Problems with line numbers.
  - *Show chart* (preview via `ChartView`) and *Edit chart text*: a plain `<textarea>` that re-parses on pause. This makes COPY.md's *Some parts of this chart couldn’t be read. Review and correct them before saving.* truthful.
  - Duplicate notice and choice.
- **Byte rules:**
  - An untouched ChordPro chart is saved byte for byte.
  - Editing the title or key in the card changes the song title and applies `updateDirectives` to `{title}` / `{key}`. Only those lines change.
  - Editing the chart text saves that text.
- **Duplicates:**
  - Same chart (SHA-256 of the source equals a live arrangement's) → default **Skip**.
  - Same title (`foldKey`, punctuation removed, spaces collapsed; matches a live song's title or alternate title, archived included, or another card) → default **Import as a new song**, with **Add as an arrangement of “…”** offered (a picker if several match).
- **Choices:** Skip, Import as a new song, Add as an arrangement of an existing song.
- **Options:** "Save as drafts" (off by default).
- **Names:**
  - New songs get one arrangement "Original".
  - An added arrangement is named after the filename stem, or "Imported" (from `en.ts`) for paste, cut to 120 characters.
- **Commit:**
  - `importBatch` writes everything in one transaction.
  - Success: *{count} charts imported.* (singular and plural keys) with links.
  - `changed` (a target song was deleted meanwhile): the affected cards are marked, nothing is saved, and the review stays.
  - Failure: nothing was saved, the review stays, and Try Again is offered.

## 8. Export (BAK-01)

### 8.1 Filenames (`export/filename.ts`)
- **Base name:** `title`, plus ` - {arrangement}` when the song has more than one live arrangement.
- **Cleaning:** NFC normalised; control characters and `<>:"/\|?*` removed; whitespace collapsed; leading and trailing dots and spaces trimmed. Windows reserved names (`CON`, `PRN`, `AUX`, `NUL`, `COM1–9`, `LPT1–9`) get a trailing `_`.
- **Length:** cut to 100 UTF-16 units at a code-point boundary. If nothing is left, use *Untitled song*.
- **Batch:** names are deduplicated case-insensitively with ` (2)`, ` (3)`, and so on.
- **Extensions:** `.chordpro` or `.txt`.

### 8.2 Contents
- **ChordPro:** the source exactly, encoded as UTF-8; a stored BOM stays.
- **Plain text** (`layoutChart` as written):
  - Header: the title, the artist line, then `Key:`, `Tempo:` and `Time:` when present, then a blank line.
  - Sections: the label, or the default name from `en.ts` (`section.*`) when the label is `null`.
  - Lyric lines: a chord row above the lyric. Each chord starts at its anchor's column. When chords would touch, the lyric is padded with spaces at that anchor; lyric characters never change.
  - Comments become plain lines. Tabs and grids are copied verbatim. Unreadable lines are copied as written.
- **Goldens:** hand-written expected files, English and Spanish.

### 8.3 Delivery (`export/download.ts`)
- **Preparing:** the file (or ZIP) is built first, and the button then shows it ready.
  - **Save:** a temporary `<a download>` with an object URL. The URL is revoked 10 s later, or by the next export.
  - **Share…:** a separate tap, offered when `navigator.canShare({ files })` is true, so iOS's user-gesture rule is met.
- **Batch:** *Select*, then songs (or *Select all*, meaning everything matching the filters), then a format. JSZip (lazy) builds `alabaster-charts-YYYY-MM-DD.zip` with each selected song's live arrangements; songs with no chart are listed as left out. The UI says it isn't a backup.
- **Status:** the copy says the file was handed to the browser, never that it was saved (§10).

## 9. Offline, build and bundle
- **Chunk map:**
  - A small Vite plugin writes `build/chunks.json` (outside `dist`) mapping each client output chunk to its module ids.
  - Vite's `build.manifest` is not used: it would put an un-precached file in `dist` and fail A1's manifest check.
  - `build/` is git-ignored.
- **`verify-build` adds:**
  - The entry chunk and its static imports contain no `chordsheetjs`, `@tonaljs/*` or `jszip` modules.
  - The Library route chunk has no engine modules.
  - The engine and JSZip chunks exist and are in the precache manifest with integrity.
  - The committed notices match (§6.4).
- **CSP:** unchanged. No `v-html` or `innerHTML`; text interpolation only. `<a download>` needs no `blob:` source. The E2E CSP collector must report zero violations on the new screens.

## 10. Copy
- **Approved (COPY.md, verbatim):**
  - Library, Drafts and Search empty states with `New Song`, `Import Charts`, `Start a Draft` and `Clear Search`.
  - *Saved*, *Saving…*, *Saved on this device*, *Couldn’t save — tap to retry or export a copy.* (both actions exist, §6.3).
  - The invalid-chart line (correctable in review, §7.4).
  - **Catalog test:** approved strings with placeholders are compared to COPY.md after mapping `{query}` → `[query]` through an explicit table.
- **Removed:**
  - `empty.library.bodyNow`, `empty.drafts.bodyNow`, `saved.songs.*` and `saved.drafts.*`.
  - The A3 tests that assert them are migrated to the real list and empty state: `tests/e2e/enrollment.spec.ts`, `tests/component/account-ui.test.ts` and `tests/component/readiness-ui.test.ts`. Their offline, isolation and switch checks stay unchanged.
  - Setlists keys stay.
- **Proposed** (Neon refines; owner approves in the PR):
  - Library, song screen, form, import, export, About and switch-dialog strings.
  - Counts and limits use placeholders and singular/plural keys.
  - Stored default names ("Original", "(copy)", "Imported") come from `en.ts`.
  - The export status says the file was handed to the browser.
  - The `changed` line: *This song changed in another window. Your edits are still here — load the latest version or keep editing.*
  - **Storage full (owner decision O1, §14):** COPY.md's line tells musicians to export a backup, which arrives in C2. B2 proposes *This device is running low on storage, so this change wasn’t saved. Free up some space or export your songs, then try again.*
- **US spelling** throughout: license, favorite.

## 11. Tests
- **Unit (node):**
  - `@/music/light` (hand-authored expectations and parity with `parseChart`); its graph has no ChordSheetJS or Tonal.
  - `updateDirectives` (hand-authored expected bytes) for:
    - every form (direct, `meta:`, empty `{key}`), repeated authors by index, the first key event only;
    - shared-line removal, header-stop rules (PRD §6.2's chart), literal blocks and selectors untouched;
    - CRLF and refusals.
  - Detection and conversion with hand-written expected outputs:
    - `.onsong` with inline brackets and with chords over lyrics; ChordPro byte-exact with BOM and CRLF;
    - chords over lyrics (accents, NFD marks, padding, chord-only lines, markers, tabs flagged); lyrics-only; Spanish labels; title rules; override.
  - Reading limits.
  - `<script>` / `<img onerror>` content stays text.
  - Filenames.
  - Plain-text goldens.
  - Search: each field, accents, prefix, fuzzy, `F#`, song-only edit after an arrangement edit, out-of-order re-index.
  - Filters and URL schema.
  - The 5,000-song benchmark.
- **DB (fake-indexeddb, two connections where noted):**
  - Atomicity: entity and outbox together, with injected failures on either rolling back both.
  - Coalescing.
  - Stale form token → `changed`; toggle vs. form edit in two connections, with neither lost.
  - Delete in one connection while the other saves the form: no resurrection.
  - Import "add as arrangement" to a song deleted meanwhile: `changed`, nothing written.
  - Last-arrangement delete refused.
  - Tag reuse inside the transaction.
  - Identity: registry switched before the write → `stale`; under Web Locks, the switch waits for an in-flight write.
  - Quota → `storage-full`.
  - Round trips: `bodyOf(recordOf(x))` keeps unknown fields; Bob's seed bodies (long `notes`, no arrangements) stay valid.
  - `readLibraryCounts` ignores tombstones.
- **Component (dom):**
  - Gate slot; list, search, filters, empty states (each approved string), Show more, Select all.
  - Song screen with no arrangement.
  - Confirm dialogs (focus, Escape).
  - Form: only-changed-fields, `changed` with Load latest, both failure actions.
  - Import cards: override, text box, duplicates.
  - Switch dialog: live count after a B2 write, and Export songs first.
  - About notices and license route.
  - The dom search benchmark.
  - axe on every new view.
- **E2E (Playwright, mock-auth enrolled library):**
  - Offline: create a song, reload, see it.
  - Import `.chordpro` (with BOM), chords-over-lyrics `.txt`, `.onsong`, plus a `.pdf` and invalid UTF-8 (rejected). Review, edit one card's text, import. Search finds a song by accent-free lyric.
  - Export ChordPro (download bytes equal the original file's bytes) and plain text; batch ZIP lists the expected files.
  - Archive, restore and delete with confirmation.
  - Two tabs: delete in one, save in the other → `changed`.
  - Switch dialog shows the unsynced line after an edit.
  - Outbox entries match.
  - License route offline. CSP collector clean.
  - A1–A3 suites pass with the migrated assertions.
- **Build:** the §9 checks.
- **Command:** `pnpm verify` (typecheck, lint, format:check, test, build, test:e2e).

## 12. Risks
| Risk | Mitigation |
| --- | --- |
| Index build janks older iPhones | 8 ms slices, title search meanwhile, benchmarks, Human Gate |
| Chords-over-lyrics column drift | Code-point columns with zero-width marks; tabs flagged; preview and text box before saving; nothing dropped |
| Web Locks unavailable | Registry re-read immediately before the transaction (A3 precedent); documented |
| Outbox growth before C3 | Coalescing: at most one unsent entry per entity |
| iOS PWA download behaviour | Separate Share tap; Human Gate |
| Licence compatibility (§14 L1) | Release gate before any deploy; agents never deploy |

## 13. Assumptions (reversible; owner may change in the PR)
- **D1.** Chart fields live only in each arrangement's ChordPro. Title and language live on the song and are written into the edited arrangement when changed (§3.2).
- **D2.** Import defaults: same chart → Skip; same title → Import as a new song.
- **D3.** Batch export is a ZIP of chart files, not a backup.
- **D4.** New songs start with one arrangement named "Original". `New Song` creates a finished song; `Start a Draft` a draft.

## 14. Owner gates (pending; neither blocks the code PR)
- **L1 — Licence compatibility before deploying B2.** B2 is the first slice whose bundle contains ChordSheetJS (GPL-2.0-only). Two facts mean the approved notice-plus-source plan (B1 §18) may not be enough:
  - The bundle also includes Apache-2.0 code (Dexie, among others in the generated notices), which the FSF considers incompatible with GPLv2.
  - A GPL-2.0 §3(b) written offer must be open to any third party, not only invitees.

  Distribution happens only when the owner deploys; agents never deploy (AGENTS.md). The code PR ships the notices, the full licence texts and the offer text. **Before deploying B2, the owner chooses one:**
  - (a) Accept the risk for this private deployment.
  - (b) Obtain a licence exception or permission from the ChordSheetJS author.
  - (c) Reopen the fixed stack to replace ChordSheetJS.

  Not legal advice; the PR states this plainly.
- **O1 — Storage-full copy.** COPY.md's approved line points to a backup that arrives in C2. Approve B2's interim line (§10), or keep COPY.md's.
- **[Human Gate] B2** (physical iPhone or iPad, iOS/iPadOS 27 installed PWA; then Mac Safari web app):
  - [ ] In airplane mode, import two `.chordpro` files and one `.txt` from Files → all three appear in review and import.
  - [ ] Export a song as ChordPro and as plain text, and a batch ZIP → each saves to Files (directly or via Share) and opens with accents intact.
  - [ ] With several hundred songs, search an accent-free lyric word → results without visible lag; typing stays smooth while *Getting search ready…* shows.
  - [ ] Mac: repeat the export and open the files.
  - Record the device, OS and results in the PR.

## 15. Verification
`pnpm verify` on the final SHA. The PR lists the commands run and their results.

## 16. Round 1 dispositions
| # | Finding (who) | Disposition | Where |
| --- | --- | --- | --- |
| R1 | GPL-2.0 vs Apache-2.0, offer to any third party (Sol Blocker, Opus m) | **Accepted as owner release gate L1.** The PR distributes nothing; deploy is owner-only. Notices generated from the build with licence texts; no README claim that the bundle "is GPL-2.0" | §6.4, §14 |
| R2 | Stale writes, tombstone resurrection, import into a deleted song (Sol M, Opus M) | **Accepted.** Preconditions and patches read inside the transaction; form tokens; `changed` result; two-connection tests | §4.2, §4.4, §11 |
| R3 | Switch race and stale outbox warning (Sol M, Opus M, Neon M) | **Accepted.** Shared/exclusive Web Lock with registry re-read; live outbox count; Export songs first | §4.1 |
| R4 | Metadata round trip: `meta:` forms, repeated authors, header insertion, shared-line removal (Sol M, Neon M) | **Accepted.** Rewritten `updateDirectives`; parity with B1 | §3.3, §3.4 |
| R5 | BOM stripped; review edits vs byte-exact (Sol M, Opus m) | **Accepted.** `ignoreBOM: true`; byte rules for review | §7.1, §7.4 |
| R6 | OnSong detected as ChordPro; marker-only chord lines; repeat markers (Sol M, Opus M, Neon M) | **Accepted.** Extension-first detection, OnSong headers before brackets, override, a real chord required, markers as annotations | §7.2, §7.3 |
| R7 | Search misses song-only edits; UI-path timing (Sol M) | **Accepted.** `touchedAt` set by every song write; sequence guard; dom benchmark | §3.5, §5 |
| R8 | Dexie outside `db/`; A3 copy-key tests (Sol M, Neon m) | **Accepted.** `db/library/`; tests migrated | §2, §10 |
| R9 | Row artist/key source (Opus M, Neon m) | **Accepted.** In-memory summaries from the index pass | §5 |
| R10 | Notes cap breaks Bob's seed (Neon M) | **Accepted.** Wire 60,000; form 5,000 for new input | §3.1 |
| R11 | Promised actions that don't exist (Neon M, Sol m) | **Accepted.** Try Again + Export a copy; review text box | §6.3, §7.4 |
| R12 | `touch` contradiction; outbox coalescing (Opus m) | **Accepted** | §4.2, §4.3 |
| R13 | Form rewrites untouched fields; off-list keys (Opus m, Neon m) | **Accepted.** Only changed fields | §3.3, §6.3 |
| R14 | In-memory isolation; route gating (Opus m, Neon m) | **Accepted** | §4.1, §6.1 |
| R15 | Copy: O1, numeric placeholders, stored names, US spelling, plurals (Opus m, Neon m) | **Accepted** | §10, §14 |
| R16 | Notices from the module graph; verify-build method (Opus m) | **Accepted.** Chunk-map plugin outside `dist` | §6.4, §9 |
| R17 | iOS share gesture; revoke timing (Opus m, Sol m) | **Accepted** | §8.3 |
| R18 | Zero-arrangement songs; default section headings; paste names (Neon m) | **Accepted** | §3.2, §7.4, §8.2 |
| R19 | Shared scanner instead of duplicates (Opus s) | **Accepted.** `@/music/light` | §3.4 |
| R20 | Test tightening: hand-written goldens, XSS fixture, concrete flag rules, realistic words, Select all (Opus s) | **Accepted** | §5, §7.3, §11 |

## 17. Plan Gate Round 2: escalated; amendments approved by the owner (2026-12-05)

Round 2 reviewed rev 2 `bf9238b1…0819`: Sol 7/10 REVISE (7 Major), Neon 9/10 APPROVE (Minors only), Opus 7/10 REVISE (2 Major). The two-round cap was reached. On 2026-12-05 the owner approved every amendment below as binding (they override the sections they name) and chose B2's interim storage-full line for O1 (§10, §14). The PR Council verifies them in code.

| # | Amendment (who) | Overrides |
| --- | --- | --- |
| AM1 | **Import never consumes an ambiguous line silently.** An implicit OnSong artist line and a short first line promoted to title become *suggestions* on the card ("Use “…” as the title / artist"). Until accepted, the line stays a lyric and the title comes from the filename. Hand-written goldens cover both cases (Sol M) | §7.3 |
| AM2 | **Review metadata comes from the final chart text.** The card's title, key and language are read with `readHeader` from the current text, re-read after every text-box edit, and the duplicate check re-runs. `{meta: language …}` sets the song language. The title field edits `{title}` when the chart has one, and otherwise sets the song title only. Tests: Spanish import shows under the Spanish filter; duplicates re-checked after a text edit (Sol M) | §3.2, §7.4 |
| AM3 | **Change tokens are counters, not clocks.** Every record gets a local-only `localRev`, incremented inside the transaction on each put, patch or touch. Form tokens compare `localRev`. Songs get a local-only `touchRev`, incremented by any write to the song or its children, which drives the index. `updatedAt`/`touchedAt` are for display only. Tests: two connections with a frozen clock (Sol M) | §3.5, §4.2, §4.4, §5 |
| AM4 | **Search normalises before tokenising**, on both index and query paths: NFC, then `foldKey`, then `♯`→`#`, `♭`→`b`, then split. Index each arrangement's `{title}`/`{subtitle}` in `alternateTitle`, and add `español` as a language term. Tests: NFC/NFD `corazón`, and `F♯` vs `F#`; stored text unchanged (Sol M, Opus m, Neon s) | §5 |
| AM5 | **The switch re-checks under the exclusive lock.** Just before the new profile is activated, the outgoing library's outbox is counted again. If the count differs from what the dialog showed, activation stops, the current account stays active, and the dialog asks again with the new count. The exclusive lock spans `activateProfile` and `#closeLibrary()`. Test: delayed `/api/me` with a save landing meanwhile (Sol M, Neon m) | §4.1 |
| AM6 | **"Export a copy" saves the whole unsaved form.** A pure formatter writes a `.txt` with every song field plus the chart text, with no dependency on `updateDirectives`. If applying chart changes fails, it includes the original chart and lists the chart-field values separately (Sol M) | §6.3 |
| AM7 | **L1 gates every distribution of built assets, preview included.** The offer text covers *any third party*, with a contact pointer. To close L1: an owner-approved compliant basis, a request contact, and the exact commit plus build scripts kept for each distributed build. The Human Gate lists L1 as a prerequisite. The PRD §7 5,000-song device target is stated as **not yet verified on a device in B2**: it is measured in Milestone D, once C2 restore can load a 5,000-song backup (Sol M, Opus m) | §6.4, §14 |
| AM8 | **A storage reconnect doesn't wipe work.** The session is torn down only when `userId` or `libraryId` changes. While the gate is `pending`, mounted content stays: writes return `failed` (Try Again, Export a copy), live queries re-subscribe to the reopened database, and the index is kept. Test: close → reopen during a form edit and during an import review; input survives and the index isn't rebuilt (Opus M) | §4.1, §6.1 |
| AM9 | **`updateDirectives` and the directive writer move to `@/music/light`** (they need only the lexer, `lines` and `literalLines`). Rule: no non-Dexie `await` inside `runWrite`'s transaction, enforced by a test. The Library chunk stays engine-free (Opus M) | §2, §3.3, §4.2 |
| AM10 | **"Load latest" rebases.** It keeps the fields the musician changed, refreshes the others and the token, and flags only fields changed on both sides (Opus m) | §4.4 |
| AM11 | **`updateDirectives` precision.** The header run includes the `metadata`, `key` and `capoHint` kinds. Filling an empty directive handles `{key}`, `{key:}` and `{meta: key}` without doubling the separator. A line-0 insert keeps a leading BOM at offset 0. Each case has a golden (Neon m, Opus m) | §3.3 |
| AM12 | **`importBatch` touches each target song.** Creating the first arrangement for a song with none asserts, inside the transaction, that it still has none (else `changed`) (Neon m) | §4.4 |
| AM13 | **A leading BOM is ignored for format detection and non-ChordPro conversion only.** The text box marks a chart edited only on real input, so opening it doesn't turn CRLF into LF or drop the BOM (Neon m) | §7.2–§7.4 |
| AM14 | **An OnSong body goes through the chords-over-lyrics converter.** Header values containing braces stay as written lines and are flagged (Opus m) | §7.3 |
| AM15 | **Export details.** `#` comment lines are left out of plain text, as `ChartView` does; documented. `{chorus}` recall lines are emitted. Kinds without a `section.*` name get no heading. The title falls back to the song title. Reserved basenames with an embedded extension (`CON.live`) are handled before the extension is added (Sol m, Neon s, Opus s) | §8.1–§8.2 |
| AM16 | **Switch dialog and gate keying.** *Export songs first* with no exportable charts shows a message instead of an empty ZIP. `LibraryGate`'s content slot is keyed by `libraryId` (Neon m) | §4.1, §6.1 |
| AM17 | **`lyricsOf` joins mid-word pieces without a space**, so `A[G]mazing` is searchable as `amazing` (Neon s) | §3.4 |
| AM18 | **Notices cover the service-worker build too.** The chunk map spans both builds, and `verify-build` fails if `sw.js` contains a package missing from the notices (Opus m) | §6.4, §9 |
| AM19 | **Tests.** An offline cold-relaunch E2E covers import, a metadata edit, search and a first-use ZIP export. The jsdom DOM benchmark reports its time and asserts a CI margin (< 1,000 ms); the 300 ms target is the Node benchmark plus the Milestone D device check (Sol m, Opus s) | §5, §11 |
| AM20 | Delete confirmation mentioning setlists is deferred to C1, when setlists exist (Opus s) | — |
