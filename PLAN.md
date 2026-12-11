# Slice E3 Implementation Plan — Print & PDF Export (`BAK-06`)

**Status:** Draft (Plan Gate Round 2 — incorporates all Round 1 findings from Claude Opus 5.5 & Gemini 4 Neon)
**Slice ID:** `E3` — Print & PDF export (`BAK-06`)
**Target Branch:** `feat/e3-print-pdf-export` (from `main` @ `c58272b`)
**Target Version:** `1.4.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.4.0-preview.<short-sha>`, production tag `v1.4.0` after `[Human Gate] E3` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps, zero new npm dependencies (zero PDF generation libraries), zero external CDN/font assets, zero inline `<style>` tags (`style-src 'self'` preserved).

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (PRD v1.4, §4.9 `BAK-06`, §9 Milestone E)
- **Primary Slice E3 deliverables (`BAK-06`):**
  1. **Pure CSS `@media print` printing & browser Save-to-PDF (zero PDF runtime library):**
     - Dedicated same-origin bundled stylesheet `src/client/styles/print.css` imported from `src/client/main.ts` right after `./styles/main.css` (precached automatically by Workbox per `OFF-01`; `src/client/styles/main.css` remains completely untouched).
     - Defines **one complete paper-ink token contract** using explicit 3-number `oklch(L C H)` literals covering **every** semantic token used by `ChartView.vue`, print sheets, and Performance Mode (including derived `--section-*-surface`/`--section-*-border`/`--section-*-bg`/`--key-pill`, `--card-foreground`, `--raised`, `--accent`/`--accent-foreground`, and `--perf-chord-*`). Applied on `[data-print-paper]` (screen preview) and on `body, [data-print-paper]` inside unlayered `@media print` (plus `html` light background / `color-scheme: light`), completely sidestepping `html[data-perf-contrast='high'][data-perf-theme='system'][data-theme='dark']` specificity conflicts.
     - Uses Tailwind's **`print:hidden`** consistently on screen-only chrome (`AppShell` skip link, `sidebar`, `tab-bar`, global banners, `RecoveryNotice`, and `PrintView`'s toolbar), plus targeted `@media print` hiding for Performance Mode stage bars (`[data-testid='perf-header']`, `[data-testid='perf-timing-strip']`, `[data-testid='perf-audio-fallback']`, `[data-testid='wake-lock-banner']`, `[data-testid='perf-footer']`). Never hides generic `<button>` elements so tappable `<button data-chord-button>` chords remain intact if a user presses `Cmd+P` directly on `SongView` or `PerformanceView`.
     - Uses block-level layout (`display: block` on `[data-print-paper] [data-testid='chart']` on both screen and print) with `margin-bottom` spacing and `break-inside: avoid` on lyric lines and section cards so multi-page charts and 2-column layouts never clip or drop column 2 in Safari/WebKit or Chromium.
     - Universal `@page { margin: 12mm; }` without hardcoding `size: letter` or `size: A4`, so both US Letter and ISO A4 printers/PDF exports work naturally.
  2. **Layout 1 — Single Transposed Chart (`/songs/:songId/print`):**
     - Entry point: **Song View → More song actions → Export → Print / Save PDF**.
     - Screen-only Print Preview toolbar (`print:hidden`) with non-destructive print options:
       - Arrangement selector (when song has > 1 arrangement, initialized from `?arrangement=`).
       - Sounding Key selector (when chart has `{key}`) + `−1` / `+1` half-step buttons (for keyless charts, hides the key dropdown and shows only `−1` / `+1`, matching `PerformanceKeyDialog.vue`; never mutates canonical arrangement in Dexie per `MUS-02` / `PERF-07`).
       - Print Instrument selector (`Guitar` | `Piano`, initialized from library `instrument` preference, local to preview without overwriting saved preference) and Capo selector (`0–11`, shown only when `supportsCapo` is true per `MUS-07`).
       - Display toggle (`Chords & lyrics` | `Lyrics only`), Columns (`1 column` | `2 columns` — screen preview switches to 2 columns at `>= 768px` to keep 390 px phones overflow-free while `@media print` always prints 2 columns), and Text size (`Compact` | `Standard` | `Large`, targeting `[data-print-size='...'] [data-testid='chart']` directly to override `ChartView`'s `text-base`).
     - Crisp WYSIWYG light-paper sheet header (`<h2>` title, alternate title, artists/composers, arrangement label when useful, effective sounding key, capo + guitar shape key when applicable, BPM/tempo, meter, duration) + `<ChartView :interactive-chords="false" />` (chart notices surfaced calmly in the screen toolbar and hidden on physical paper) + optional copyright attribution footer (`LIB-02`, PRD §6.6).
     - Reactive `document.title` via `@vueuse/core`'s `useTitle` + `documentTitleFor` (e.g., `Grace Alone (G · Capo 2) · Alabaster Notes`, or `Grace Alone (Capo 2) · Alabaster Notes` on keyless charts) so Save-as-PDF proposes a clean filename.
  3. **Layout 2 — Setlist Stage Floor Sheet (`/setlists/:setlistId/print?mode=floor`):**
     - Entry point: **Setlist Detail → More actions → Print Stage Floor Sheet** (and layout tab inside Setlist Print Preview).
     - Large-print, high-contrast stage sheet designed for standing-distance legibility: **1 page per set** for all standard worship/rehearsal sets (up to `MAX_FLOOR_UNITS_PER_PAGE = 15` weighted units, sized to fit cleanly within US Letter's `255.4 mm` printable height at `12 mm` margins).
     - Pure deterministic calculation (`buildFloorSheetPages`) supporting an optional `sets` array (defaulting to a single set containing all entries today, ready for Slice F1's multi-set model with zero schema changes):
       - Explicitly budgets optional `setlist.notes` (`SETLIST_NOTES_UNITS = 1.5` on page 1 when shown and non-empty, clamped to 2 lines in CSS) and per-entry rehearsal cues (`CUE_UNIT_WEIGHT = 0.45`, clamped to 1 line in CSS) so long user text (up to `2,000` / `10,000` chars in `limits.ts`) can never overflow the calculated vertical budget.
       - Selects adaptive typography density tier (`xl` / `lg` / `md` / `sm`) per page so 1–15 unit sets print on **1 single large-print page**; if a flat setlist exceeds `15` weighted units (before Slice F1 adds persisted multi-set splits), splits evenly into balanced continuation pages (`Page 1 of 2`, `Page 2 of 2`) with a calm toolbar note rather than clipping songs off the bottom of paper. *(Explicit Plan Gate note: this balanced overflow fallback preserves legibility for oversized flat setlists until Slice F1 introduces user-authored named sets.)*
     - Displays bold track numbers, song titles, effective keys (computed through the exact same `resolvePerformanceDisplay` path as the Chart Booklet, with guitar capo & shape key when applicable and zero capo for piano per `MUS-07`), optional BPM/tempo & duration, optional cues, setlist date, and truthful runtime total (`summarizeSetlistDuration`). Preserves archived and missing entries truthfully (`SET-04`).
  4. **Layout 3 — Setlist Chart Booklet (`/setlists/:setlistId/print?mode=booklet`):**
     - Entry point: **Setlist Detail → More actions → Print Chart Booklet** (and layout tab inside Setlist Print Preview).
     - **Page 1 — Table of Contents (toggleable, default ON):** setlist title (`<h2>`), optional date, optional notes, truthful full/partial runtime total, and an ordered `<table>` (wrapped in `overflow-x-auto print:overflow-visible` for 390 px screen fit) listing every entry (`#`, title + arrangement/status, effective sounding key + guitar capo/shape key, BPM/tempo, duration, optional cue). Uses truthful entry numbers `#1..#N` matching each chart's running header (never guesses physical page numbers).
     - **Subsequent pages — One Transposed Chart Per Page:** every printable chart begins on a new page via `.print-page-break` (`break-before: page; page-break-before: always;`), keyed strictly on the **filtered `chartPages` index** (`includeToc || chartIndex > 0`) — never the raw entry index — and never puts `break-after: page` on the last chart (zero blank leading or trailing pages even when entry #1 is missing and TOC is toggled off).
     - Each chart page shows a running booklet header (`Setlist Name · #N of Total`), `<h2>` title, artists, arrangement, effective key, guitar capo + shape key, tempo/meter, duration, entry cue/notes, transposed `<ChartView :interactive-chords="false" />`, and optional copyright footer. Missing entries (`SET-04`) stay listed in the TOC with their original `#N` and emit no blank chart page, with a calm toolbar notice.
     - Supports print-session Instrument (`Guitar` | `Piano`), Display (`Chords & lyrics` | `Lyrics only`), Columns (`1` | `2`), Text size (`Compact` | `Standard` | `Large`), and `Include table of contents`. Disables **Print / Save PDF** when nothing printable exists (e.g., all entries missing with TOC off).
  5. **Lean automated coverage:**
     - Print-layout calculation unit tests (floor sheet unit budget/invariants/tiers/notes-and-cue clamping/multi-set/overflow, booklet TOC & single key-resolution parity with floor sheet, filtered `chartPages` break logic when entry #1 is missing, single-chart transposition/keyless+capo/title, paper-ink OKLab WCAG AA contrast >= 4.5:1 & `print.css` structural checks).
     - Component integration tests verifying routed flows, computed font size changes on `[data-testid='chart']`, `document.title`, `window.print()`, and untouched Dexie records.
     - Offline Playwright `@media print` rendering tests (Chromium + WebKit) + Chromium `page.pdf({ format: 'Letter' })` physical page-count verification (proving 1-page Stage Floor Sheet and exact `1 + charts` / `charts` Booklet page counts with zero blank pages), plus dark-mode ink check, 390/820/1280 px zero-overflow sweep, and axe accessibility.
     - Zero PDF generation dependency check verifying `package.json`, `pnpm-lock.yaml`, and `src/client/legal/notices.generated.ts` contain zero PDF generation libraries.
- **Preserved P0 / E0–E2 invariants:** `OFF-01`–`OFF-05`, `AUTH-10` (`LibraryGate` + `songbookKey`), `SET-04`, `MUS-02`, `MUS-07`, `PERF-07`, `LIGHT_SCREENS` lazy bundle isolation, strict CSP (`style-src 'self'`), 44×44 touch targets on screen controls, zero horizontal overflow at 390/820/1280 px, and WCAG 2.2 AA contrast across all 8 app/performance theme contexts plus paper-ink tokens.

### Explicit Exclusions (No Scope Creep)
- Zero PDF generation libraries (`jspdf`, `pdfmake`, `pdf-lib`, `html2pdf.js`, `html2canvas`, `pdfkit`, `@react-pdf/renderer`).
- No persisted multi-set data model or Dexie/D1 schema migrations (Slice F1).
- No Nashville/Roman/Solfège notation switching or `{define}`/`{chorus}` expansion (Slice E4).
- No chord-diagram sheets or Ukulele/Bass adapters (Slice E5).
- No Spanish UI strings (Slice E6).
- No changes to Performance Mode's header, timing strip, or dialogs.

---

## 2. Architecture & Module Boundaries

All existing boundaries in `AGENTS.md`, `eslint.config.ts`, `lint/shared-imports.ts`, `scripts/bundle-checks.ts`, and `tests/unit/build/mvp-boundaries.test.ts` remain intact:
- **Bundle & ESLint isolation:**
  - `SongView` and `SetlistDetailView` only navigate to `/songs/:songId/print` or `/setlists/:setlistId/print` via Vue Router — zero new static imports in existing screens.
  - `PrintView.vue` is a lazy-loaded route (`() => import('@/views/PrintView.vue')`) registered in both `LIGHT_SCREENS` and `SCREENS` in `scripts/bundle-checks.ts` (and `tests/unit/build/bundle-checks.test.ts`).
  - `src/client/print/layout.ts` is added to the `app/client-light-engine` glob in `eslint.config.ts`, guaranteeing at lint time that it uses `@/music/light` only.
  - `src/client/print/prepare.ts` (outside `app/client-light-engine`) imports `@/music` and `@/performance/key-state` and is loaded dynamically by `PrintView.vue` via `await import('@/print/prepare')` with `isChunkLoadError` → `readiness.reportChunkFailure()`. `PrintView`'s static closure carries zero parser, Tonal, JSZip, or editor code, while the lazy music chunk remains precached offline.
- **Stylesheet separation:**
  - `src/client/styles/print.css` holds `@layer components` screen-preview layout rules, unlayered chart size/block overrides, `@page`, and unlayered `@media print` rules; imported in `src/client/main.ts` after `./styles/main.css`.
  - `src/client/styles/main.css` stays untouched (preserving all `sliceBetween` markers in `tests/unit/build/styles.test.ts`).
  - Zero inline `<style>` tags, zero `color-mix(in oklch`, zero foreign `url()`/`@import`.
- **Copy & lint integrity:**
  - All new UI strings live in `proposed` inside `src/client/copy/en.ts` under `// Slice E3: Print & PDF export (BAK-06)` following `COPY.md` (curly apostrophes `’`, real ellipsis `…`, calm platform-neutral wording, single consistent `'Print / Save PDF'` label, never claiming `"PDF saved"` after `window.print()`, zero bare strings in templates, zero `v-html`).
  - Strict TypeScript (`strictTypeChecked`, zero `any`, zero `console.*`).

### Planned File Changes

| Area | New Files | Modified Files |
| --- | --- | --- |
| Pure print layout & music preparation | `src/client/print/layout.ts`, `src/client/print/prepare.ts` | — |
| Print preview view & sheets | `src/client/views/PrintView.vue`, `src/client/components/print/PrintChartSheet.vue`, `src/client/components/print/StageFloorSheet.vue`, `src/client/components/print/SetlistBookletSheet.vue` | — |
| Print CSS & app wiring | `src/client/styles/print.css` | `src/client/main.ts`, `src/client/router/index.ts`, `src/client/layouts/AppShell.vue`, `src/client/views/SongView.vue`, `src/client/views/SetlistDetailView.vue` |
| Lint, bundle & dependency guardrails | — | `eslint.config.ts`, `scripts/bundle-checks.ts`, `tests/unit/build/bundle-checks.test.ts`, `tests/unit/build/mvp-boundaries.test.ts` |
| Copy, version, docs & lean tests | `tests/unit/print/e3-print-layout.test.ts`, `tests/component/e3-print-ui.test.ts` | `package.json` (`1.4.0`), `src/client/copy/en.ts`, `README.md`, `docs/device-verification.md` (Section N), `tests/e2e/setlists-performance.spec.ts` |

---

## 3. Detailed Design

### 3.1 Pure Print Layout Calculations (`src/client/print/layout.ts`, `@/music/light` only)

- **Types:**
  - `PrintTextSize = 'compact' | 'standard' | 'large'`
  - `PrintColumns = 1 | 2`
  - `PrintDisplay = 'chordsAndLyrics' | 'lyricsOnly'`
  - `SetlistPrintMode = 'floor' | 'booklet'`
  - `FloorDensityTier = 'xl' | 'lg' | 'md' | 'sm'`
  - `FloorSheetRow`: `{ position, entryId, title, arrangementName, status, effectiveKey, effectiveCapo, shapeKey, tempo, tempoIsBpm, time, durationLabel, cue }`
  - `FloorSheetSetInput`: `{ name: string; notes?: string | null; rows: readonly FloorSheetRow[] }`
  - `FloorSheetPage`: `{ setName: string; setNotes: string | null; pageInSet: number; totalPagesInSet: number; tier: FloorDensityTier; weightedUnits: number; rows: readonly FloorSheetRow[] }`
- **Stage Floor Sheet Pagination & Tier Scaling (`buildFloorSheetPages`):**
  - Constants: `MAX_FLOOR_UNITS_PER_PAGE = 15`, `CUE_UNIT_WEIGHT = 0.45`, `SETLIST_NOTES_UNITS = 1.5`.
  - Options: `{ includeCues: boolean; includeNotes: boolean }`.
  - Each row costs `1 + (includeCues && row.cue !== null ? CUE_UNIT_WEIGHT : 0)` units (cues are clamped to 1 single line in `StageFloorSheet.vue`, and setlist notes are clamped to 2 lines so actual rendered height always stays within budget).
  - Page 1 of a set reserves `notesUnits = includeNotes && set.notes ? SETLIST_NOTES_UNITS : 0` (notes print on page 1 of a set only).
  - For each set in `sets`:
    - If `notesUnits + sum(rowUnits) <= MAX_FLOOR_UNITS_PER_PAGE`, emits **1 single page** for that set (`pageInSet = 1, totalPagesInSet = 1`).
    - Otherwise splits rows greedily/balanced across `pageCount = Math.ceil((notesUnits + sum(rowUnits)) / MAX_FLOOR_UNITS_PER_PAGE)` pages while enforcing the hard invariant `page.weightedUnits <= MAX_FLOOR_UNITS_PER_PAGE` on every page.
  - Selects `FloorDensityTier` from each page's `weightedUnits` (`u`):
    - `u <= 5` → `'xl'` (`24pt` title, `20pt` key badge, `10pt` vertical row padding)
    - `u <= 9` → `'lg'` (`19pt` title, `16pt` key badge, `7pt` vertical row padding)
    - `u <= 12` → `'md'` (`15.5pt` title, `13.5pt` key badge, `5pt` vertical row padding)
    - `u > 12` (up to `15`) → `'sm'` (`12.5pt` title, `11.5pt` key badge, `3.5pt` vertical row padding — 15 rows + header ≈ `665 pt < 724 pt` US Letter printable height).
- **Document Title & Key/Capo Helpers:**
  - `formatPrintKeySummary(soundingKey, capo, shapeKey)`:
    - Both present & `capo > 0` with `shapeKey` → `G · Capo 2 (F)`
    - `soundingKey` present & `capo > 0` without `shapeKey` → `G · Capo 2`
    - `soundingKey === null && capo > 0` → `Capo 2`
    - `soundingKey` present & `capo === 0` → `G`
    - Neither → `null`
  - `buildSinglePrintTitle(songTitle, soundingKey, capo)` → uses `documentTitleFor(...)` from `@/copy/en`: e.g. `Grace Alone (G · Capo 2) · Alabaster Notes`, `Grace Alone (Capo 2) · Alabaster Notes`, or `Grace Alone · Alabaster Notes`.
  - `buildSetlistPrintTitle(setlistName, mode)` → uses `documentTitleFor(...)`: `{setlistName} — {Stage Floor Sheet | Chart Booklet} · Alabaster Notes`.
  - `parseSinglePrintQuery(query)` / `parseSetlistPrintMode(query)` → strict validation of URL query params (`arrangement`, `key`, `capo`, `show`, `mode`), defaulting safely on invalid values.

### 3.2 Full-Engine Print Preparation (`src/client/print/prepare.ts`, dynamically imported)

- Imports `@/music` (`parseChart`, `layoutChart`, `formatKey`, `parseKey`, `shapeKey`) and `@/performance/key-state` (`resolvePerformanceDisplay`, `keysForMode`, `supportsCapoFor`).
- **Memoized parsing (`createChartParseCache`):** caches `ParsedChart` by `${arrangement.id}\0${arrangement.source}` so toggling print controls avoids redundant re-parsing.
- **Single Canonical Key/Capo Resolution (`resolveEntryPrintMeta`):**
  - Shared helper used by **both** `prepareSetlistFloorRows` and `prepareSetlistBooklet` so Floor Sheet effective key/capo/shape key ALWAYS equals Booklet TOC and Booklet chart page key/capo/shape key (including overrides, keyless charts, and mode-mismatch fallbacks!).
  - Parses each non-missing arrangement via `cache.parse(arrangement)`, resolves display via `resolvePerformanceDisplay`, and computes `effectiveKey`, `effectiveCapo` (gated on `supportsCapoFor(instrument)`), `shapeKey`, `tempo`/`tempoIsBpm` (`parseTempoBpm`), `time`, `durationLabel` (`parseDurationSeconds`/`formatDuration`), and `cue` (`entry.notes?.trim() || null`).
- **`prepareSingleChartPrint(input)`:**
  - Resolves display via `resolvePerformanceDisplay` and computes `layout = layoutChart(parsed, resolved.options)`.
  - Returns clean header metadata (`title`, `alternateTitle`, `artists`, `composers`, `arrangementName`, `soundingKeyLabel`, `openingKeyLabel`, `effectiveCapo`, `capoApplicable`, `shapeKeyLabel`, `tempo`, `tempoIsBpm`, `time`, `durationLabel`, `copyright`, `availableKeys`, `soundingSemitones`, `notices`, `layout`).
- **`prepareSetlistFloorRows(entries, instrument, fallbackArrangementName, cache)`:**
  - Uses `resolveEntryPrintMeta` (no body `layoutChart` needed when on Floor Sheet tab) to emit `FloorSheetRow[]` in exact 1-based setlist order, preserving `archived` and `missing` statuses truthfully (`SET-04`).
- **`prepareSetlistBooklet(entries, options, cache)`:**
  - Uses `resolveEntryPrintMeta` + `layoutChart(parsed, resolved.options)` to emit:
    - `tocRows: readonly FloorSheetRow[]` (every entry in exact 1-based setlist order, including `archived` and `missing`).
    - `chartPages: readonly BookletChartPage[]` (one transposed chart per non-missing entry, retaining original 1-based `position` and `totalEntries`).
    - `durationSummary = summarizeSetlistDuration(entries)` and `missingCount`.
  - Never mutates any `ArrangementRecord` or `SetlistEntryRecord`.

### 3.3 Routes, Shell & Entry Points

- **Router (`src/client/router/index.ts`):**
  - Extend `RouteMeta` with `print?: boolean`.
  - Add two lazy routes pointing to `() => import('@/views/PrintView.vue')`:
    - `/songs/:songId/print` (`name: 'song-print'`, `meta: { titleKey: 'print.title', print: true }`)
    - `/setlists/:setlistId/print` (`name: 'setlist-print'`, `meta: { titleKey: 'print.title', print: true }`)
- **AppShell (`src/client/layouts/AppShell.vue`):**
  - Hide mobile bottom tab bar when `route.meta.print === true` (`hideTabBar`).
  - Add `print:hidden` directly to all screen-only shell chrome: skip link (`a[href='#main']`), `sidebar`, `tab-bar`, `update-ready-banner`, `sync-conflict-banner`, `sync-auth-banner`, `sync-paused-banner`, and `RecoveryNotice`.
- **SongView (`src/client/views/SongView.vue`):**
  - Add **Print / Save PDF** (`data-testid="song-print"`) to the `Export` group of `song-menu`, navigating via `router.replace({ name: 'song-print', params: { songId: song.id }, query: selectedId ? { arrangement: selectedId } : {} })`.
- **SetlistDetailView (`src/client/views/SetlistDetailView.vue`):**
  - Add Print & Export items cleanly to `setlist-menu`:
    - **Print Stage Floor Sheet** (`data-testid="setlist-print-floor"`, `:disabled="entries.length === 0"`) → `router.replace({ name: 'setlist-print', params: { setlistId: setlist.id }, query: { mode: 'floor' } })`
    - **Print Chart Booklet** (`data-testid="setlist-print-booklet"`, `:disabled="entries.length === 0"`) → `router.replace({ name: 'setlist-print', params: { setlistId: setlist.id }, query: { mode: 'booklet' } })`
    - **Export Setlist Bundle** (unchanged).

### 3.4 Print Preview UI & Printable Sheets

- **`src/client/views/PrintView.vue`:**
  - Wrapped in `<LibraryGate>`; handles loading, chunk failure recovery, not-found song/setlist, empty arrangements/entries, and offline operation.
  - **Heading hierarchy & route focus:** renders the single page `<h1>` inside the screen-only toolbar (`print:hidden`), wired to `useRouteHeading` so `router.afterEach` focus management works cleanly. All sheet/TOC titles render as `<h2>`, nesting `ChartView`'s section `<h3>` headings cleanly (`h1 → h2 → h3`).
  - **URL state policy:**
    - Back `<RouterLink replace>` preserves `?arrangement=` when returning to `SongView`.
    - Setlist mode tab (`Stage Floor Sheet` | `Chart Booklet`) syncs `?mode=floor|booklet` via `router.replace`.
    - Ephemeral print controls (`key`, `capo`, `instrument`, `display`, `columns`, `textSize`, toggles) stay in local component state (initialized from URL query on mount when present).
    - `document.title` updates reactively via `@vueuse/core`'s `useTitle`.
  - **Screen-only top bar (`class="print:hidden"`, `data-testid="print-toolbar"`):**
    - Back link (`min-h-11`), `<h1>` title, platform-neutral calm helper text (*"Use your browser’s print dialog to print or save a PDF."*), non-destructive reassurance (*"Changes here are for printing only. Your saved arrangement stays untouched."*), and primary **Print / Save PDF** button (`data-testid="print-trigger"`, `min-h-11`, calls `window.print()` with safe guard; disabled whenever nothing printable is ready — loading, not-found, empty song/setlist, or Booklet with TOC off and zero printable charts). Never displays a `"PDF saved"` claim after `window.print()`.
    - Responsive option controls (`>= 44×44 px` touch targets, zero overflow across 390/820/1280 px):
      - Single Chart: Arrangement (if > 1), Sounding Key (`NativeSelect` when keyed + `−`/`+` half-step buttons), Instrument (`Guitar` | `Piano`), Capo (`NativeSelect`, Guitar only), Display (`Chords & lyrics` | `Lyrics only`), Columns (`1 column` | `2 columns`), Text size (`Compact` | `Standard` | `Large`), Reset button when changed, plus any active `ChartView` notices shown calmly on screen.
      - Setlist: Mode switcher (`Stage Floor Sheet` | `Chart Booklet`), Instrument (`Guitar` | `Piano`);
        - Floor Sheet options: `Show tempo & duration`, `Show cues`, `Show setlist notes` (when notes exist), plus calm multi-page split note if `pages.length > 1`.
        - Booklet options: Display (`Chords & lyrics` | `Lyrics only`), Columns (`1 column` | `2 columns`), Text size (`Compact` | `Standard` | `Large`), `Include table of contents`, plus calm missing-entries notice (`SET-04`) or empty-booklet hint (`print.bookletNothingToPrint`).
  - **WYSIWYG Paper Preview (`data-print-paper`):**
    - Centered light paper container (`max-w-[8.5in]`) using the complete paper-ink token block so Dark Mode users preview true black-on-white ink.
- **`src/client/components/print/PrintChartSheet.vue`:**
  - Shared printable chart sheet used for Single Transposed Chart and each Booklet chart page.
  - Renders optional running booklet header (`Setlist · #N of Total`), `<h2>` title, alternate title, artists/composers, arrangement subtitle, metadata strip (effective key + capo/shape, tempo/meter, duration), optional entry cue callout, `<ChartView :layout="layout" :interactive-chords="false" />`, and optional copyright footer.
- **`src/client/components/print/StageFloorSheet.vue`:**
  - Renders `pages: readonly FloorSheetPage[]`, applying `.print-page-break` on `pageIndex > 0` (zero trailing blank page) and `data-floor-tier="xl|lg|md|sm"`.
  - Uses `min-w-0 wrap-anywhere` on titles, `line-clamp-1` on entry cues, and `line-clamp-2` on setlist notes; screen preview uses responsive sizing below `640px` while `@media print` and `>= 640px` apply the full standing-distance `pt` tier scales.
- **`src/client/components/print/SetlistBookletSheet.vue`:**
  - Renders optional TOC page (`data-testid="booklet-toc"`, semantic `<table>` inside `overflow-x-auto print:overflow-visible` with `#`, `Song`, `Key`, `Tempo`, `Length` columns, archived/missing badges, truthful runtime total) followed by `PrintChartSheet` for each item in `chartPages`, applying `.print-page-break` when **`includeToc || chartIndex > 0`** (filtered `chartPages` index).

### 3.5 Pure CSS Print Rules (`src/client/styles/print.css`)

- **Complete Paper-Ink Token Contract (explicit 3-number `oklch(L C H)` literals, all `>= 4.5:1` AA verified in unit tests):**
  - Every semantic token used by `ChartView.vue`, print sheets, and Performance Mode is redeclared explicitly as a 3-number `oklch(...)` literal (never relying on inherited `color-mix()` from `html`):
    - Surfaces: `--background: oklch(1 0 0)`, `--card: oklch(1 0 0)`, `--raised: oklch(0.955 0 0)`, `--muted: oklch(0.955 0 0)`, `--secondary: oklch(0.955 0 0)`, `--accent: oklch(0.945 0.012 70)`, `--key-pill: oklch(0.955 0.014 55)`, `--section-chorus-bg: oklch(0.945 0.02 42)`, `--section-chorus-surface: oklch(1 0 0)`, `--section-bridge-bg: oklch(0.95 0.022 75)`, `--section-bridge-surface: oklch(1 0 0)`, `--section-verse-bg: oklch(0.95 0 0)`.
    - Ink & borders: `--foreground: oklch(0.18 0 0)`, `--card-foreground: oklch(0.18 0 0)`, `--secondary-foreground: oklch(0.18 0 0)`, `--accent-foreground: oklch(0.18 0 0)`, `--muted-foreground: oklch(0.38 0 0)`, `--primary: oklch(0.42 0.13 40)`, `--primary-foreground: oklch(1 0 0)`, `--chord: oklch(0.38 0.12 42)`, `--key-pill-fg: oklch(0.35 0.11 42)`, `--bridge: oklch(0.72 0.12 78)`, `--bridge-text: oklch(0.4 0.1 70)`, `--section-chorus-fg: oklch(0.38 0.13 40)`, `--section-chorus-border: oklch(0.72 0 0)`, `--section-bridge-fg: oklch(0.38 0.1 70)`, `--section-bridge-border: oklch(0.72 0 0)`, `--section-verse-fg: oklch(0.3 0 0)`, `--border: oklch(0.78 0 0)`, `--perf-chord-default: oklch(0.18 0 0)`, `--perf-chord-accent: oklch(0.38 0.12 42)`, `--perf-chord-contrast: oklch(0.3 0.15 255)`, `--perf-chord-color: oklch(0.38 0.12 42)`.
- **Cascade Layer Organization:**
  - `@layer components`: screen paper preview chrome (`[data-print-paper]` token block + explicit `color: var(--foreground); background-color: var(--background);`), Stage Floor Sheet responsive screen tiers, and Booklet TOC table styling.
  - **Unlayered chart overrides (wins over Tailwind `@layer utilities` `text-base` and `flex` on `<article data-testid="chart">`):**
    - `[data-print-paper] [data-testid='chart']`: `display: block;` with section `margin-bottom` (never `margin-top`, so 2-column top edges align flush).
    - `[data-print-paper] [data-testid='chart-notice']`: `display: none;` (surfaced on screen in `PrintView` toolbar instead of cluttering physical paper).
    - `[data-print-size='compact'|'standard'|'large'] [data-testid='chart']`: explicit `font-size` (`9.5pt` / `11pt` / `13pt`) and matched `line-height` (`1.35` / `1.45` / `1.55`).
    - `[data-print-columns='2'] [data-testid='chart']`: `column-count: 2; column-gap: 6mm;` inside `@media (min-width: 768px)` on screen and unconditionally inside `@media print`.
  - **Unlayered `@page` & `@media print`:**
    - `@page { margin: 12mm; }` (no hardcoded paper size).
    - `html { color-scheme: light !important; background: oklch(1 0 0) !important; color: oklch(0.18 0 0) !important; }`.
    - `body, [data-print-paper]` redeclares the complete paper-ink token block with `background: oklch(1 0 0) !important; color: oklch(0.18 0 0) !important;` (inherits to all descendants regardless of `html[data-perf-contrast='high'][data-perf-theme='dark']` specificity!).
    - Hides Performance Mode stage bars (`[data-testid='perf-header']`, `[data-testid='perf-timing-strip']`, `[data-testid='perf-audio-fallback']`, `[data-testid='wake-lock-banner']`, `[data-testid='perf-footer']`) while leaving `<button data-chord-button>` visible for direct `Cmd+P`.
    - Unlocks shell & scroll containers (`[data-testid='app-shell']`, `main#main`, `[data-testid='performance-view']`, `[data-testid='perf-scroll-area']`) → `display: block; height: auto; min-height: 0; overflow: visible; padding: 0; margin: 0;`.
    - Strips `[data-print-paper]` box shadow/border/outer padding so sheets fill `@page` cleanly.
    - Applies full standing-distance `pt` scales for `[data-floor-tier='xl'|'lg'|'md'|'sm']` inside `@media print`.
    - Wraps `<pre>` blocks safely (`white-space: pre-wrap; overflow-wrap: anywhere; overflow: visible;`).
    - Pagination rules:
      - `.print-page-break { break-before: page; page-break-before: always; }`
      - `[data-testid='chart-section-card']`, `[data-testid='chart-lyrics']`, `[data-testid='floor-sheet-row']`, `[data-testid='booklet-toc-row']` → `break-inside: avoid; page-break-inside: avoid;`
      - `h2, h3` → `break-after: avoid; page-break-after: avoid;`
      - Selective `print-color-adjust: exact; -webkit-print-color-adjust: exact;` on section badges and key pills while keeping page backgrounds pure white.

---

## 4. Lean Test Plan & Verification

Following `AGENTS.md` and the **Lean Testing Rule**:
1. **Unit tests (`tests/unit/print/e3-print-layout.test.ts`):**
   - Stage Floor Sheet calculation: empty setlist, small/medium/dense single-set tiers (`xl`/`lg`/`md`/`sm`), setlist notes budget (`SETLIST_NOTES_UNITS`), cue-weighted overflow pagination asserting invariant `page.weightedUnits <= MAX_FLOOR_UNITS_PER_PAGE`, multi-set input (`sets` → 1 page per set), missing/archived entry preservation (`SET-04`), guitar capo vs. piano capo suppression (`MUS-07`).
   - Unified key/capo preparation (`prepare.ts`): Floor Sheet effective key === Booklet TOC key === Booklet chart key across overrides, keyless charts, and mode mismatches; guitar shape key vs. piano capo suppression; BPM (`72` vs `"Slow"` vs `null`); duration & partial runtime summary; missing entry #1 with TOC off produces `chartIndex === 0` (no leading `.print-page-break`); canonical `ArrangementRecord.source` unchanged (`MUS-02`).
   - Document title builders (`documentTitleFor`, including keyless + capo) & query validation.
   - `src/client/styles/print.css` contract + OKLab WCAG AA (`>= 4.5:1`) contrast assertions across every paper-ink token pair, verifying `@page`, `@media print`, unlayered `[data-print-size]` chart targeting, `break-before: page`, `break-inside: avoid`, and zero `color-mix(in oklch`.
2. **Zero PDF generation dependency guardrail (`tests/unit/build/mvp-boundaries.test.ts`):**
   - Keep `pdfjs-dist` in the existing P1/OCR bucket (`FORBIDDEN_PACKAGES`) and add a separate `FORBIDDEN_PDF_GENERATION_PACKAGES` check (`jspdf`, `pdfmake`, `pdf-lib`, `html2pdf.js`, `html2canvas`, `pdfkit`, `@react-pdf/renderer`) verified against `package.json`, `pnpm-lock.yaml`, and `src/client/legal/notices.generated.ts`.
3. **Component integration tests (`tests/component/e3-print-ui.test.ts`):**
   - Routed `SongView → PrintView` flow: arrangement selection, key transposition, keyless half-step mode, guitar capo + shape key, piano hides capo, text-size toggle updates `[data-print-size]` and computed styling, `document.title` updates reactively, `window.print()` invoked, Back preserves `?arrangement=`, Dexie arrangement untouched.
   - Routed `SetlistDetailView → PrintView` flow: Stage Floor Sheet rendering & cue/notes/timing toggles, switching to Chart Booklet syncs `?mode=booklet`, TOC lists effective keys/BPM/durations/missing entry, `.print-page-break` uses filtered `chartPages` index (no blank page 1 when entry #1 is missing and TOC is off), Print disabled when TOC off + all entries missing, `window.print()` invoked.
4. **Offline Playwright `@media print` E2E test (consolidated into `tests/e2e/setlists-performance.spec.ts`):**
   - Enrolls online, switches completely offline, activates Dark Mode (`data-theme="dark"`):
   - Opens Single Transposed Chart from Song View, transposes key + sets guitar capo, switches to `page.emulateMedia({ media: 'print' })`, verifies screen chrome (`sidebar`, `tab-bar`, `print-toolbar`) is hidden (`display: none`), chart & transposed chords render in dark ink on pure white background with zero horizontal overflow, and `Print / Save PDF` calls `window.print()`. Restores screen media and verifies `seriousAxeViolations` + zero horizontal overflow across 390 / 820 / 1280 px (including 2-column mode selected on 390 px!).
   - Opens Setlist Stage Floor Sheet and Chart Booklet offline under `page.emulateMedia({ media: 'print' })`, verifies large-print Floor Sheet (hidden chrome, effective keys/BPM, fits within US Letter height) and Chart Booklet (TOC with effective keys, BPM, durations, missing entry + one chart per page with computed `break-before: page` / `page-break-before: always`).
   - On Chromium (`browserName === 'chromium'`), calls Playwright's built-in `page.pdf({ format: 'Letter', printBackground: true })` (zero new dependencies) and asserts exact physical PDF page counts (`1` page for the standard Stage Floor Sheet, `1 + printableCharts` pages for Booklet with TOC, and `printableCharts` pages with TOC off — proving zero blank leading/trailing pages).
5. **Required verification commands before Council PR Review:**
   - `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm check:deploy-config`, `pnpm test:e2e`, and `impeccable detect --json --changed`.

---

## 5. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Dark Mode / High-Contrast Dark Mode specificity leaves dark cards or pale gold text on white paper | Redeclare all semantic & derived tokens as explicit 3-number `oklch(...)` literals on `[data-print-paper]` and on `body, [data-print-paper]` inside unlayered `@media print`, verified by OKLab contrast unit tests (`>= 4.5:1`). |
| `ChartView`'s `text-base` or `flex` overrides print size / 2-column layout | Target `[data-print-paper] [data-testid='chart']` and `[data-print-size='...'] [data-testid='chart']` directly in unlayered `print.css` with `display: block`. |
| Dense Stage Floor Sheet or long cues/notes spill onto page 2 on US Letter | Budget `SETLIST_NOTES_UNITS = 1.5` and `CUE_UNIT_WEIGHT = 0.45` within `MAX_FLOOR_UNITS_PER_PAGE = 15`, clamp notes/cues in CSS, tighten `md`/`sm` tiers, and verify actual 1-page Letter output via Chromium `page.pdf()`. |
| Blank leading or trailing page in Chart Booklet | Apply `.print-page-break` (`break-before: page`) strictly via filtered `chartPages` index (`includeToc || chartIndex > 0`); never use `break-after: page`. |
| `window.print()` behavior in installed iOS/iPadOS standalone PWA | Platform-neutral helper copy (*"Use your browser’s print dialog to print or save a PDF."*) and explicit physical-device check in `[Human Gate] E3` (including Share → Print if standalone PWA restricts `window.print()`). |
| Hardcoded `@page { size: letter }` clips A4 users or vice versa | Omit fixed `size` in `@page`; use universal `margin: 12mm`. |

---

## 6. Pending `[Human Gate] E3` — Manual Print & Save-to-PDF Device Check

Matches Sections L & M in `docs/device-verification.md` (added as **Section N**). After Mini Council approval and green CI, deploy the PR branch to **preview** (`v1.4.0-preview.<short-sha>`) and pause for owner verification (do **not** merge or deploy to production):
- [ ] **N.1 Single Transposed Chart & Dark-to-Light Ink Fidelity** (macOS Safari + physical iPhone/iPad Safari & installed Home Screen PWA): enable **Dark Mode** (and spot-check direct `Cmd+P` from Performance **High Contrast Dark**); open **Song View → More song actions → Print / Save PDF**, transpose key, set Guitar capo, test **1 column / 2 columns** and **Compact / Standard / Large**, switch to **Piano** (confirm capo hides), and export via macOS **Save as PDF** and iOS/iPadOS **Print → Share → Save to Files**. Confirm suggested filename, crisp black-on-white ink, anchored chords, zero clipped lines, and untouched canonical arrangement.
- [ ] **N.2 Setlist Stage Floor Sheet (1 Page per Set):** print / Save-to-PDF both a typical 5–10 song setlist and a dense 12–15 song setlist (with notes/cues toggled on) on US Letter or A4; confirm it lands cleanly on **1 standing-distance page** with bold track numbers, titles, effective keys/capo, tempo, durations, and cues—and confirm an oversized marathon set (20+ songs) splits evenly (`Page 1 of 2`) without clipping.
- [ ] **N.3 Setlist Chart Booklet (TOC, Pagination & Missing Entries):** print / Save-to-PDF a multi-song setlist with key/capo overrides and at least one archived or missing entry. Confirm Page 1 **Table of Contents** matches each chart's effective key/capo, BPM, duration, and truthful runtime total; every chart starts on a fresh page with matching `Setlist · #N of Total` header; missing entries stay in the TOC with no blank chart pages; and **zero blank leading or trailing pages** appear with TOC ON or TOC OFF.
- [ ] **N.4 Offline Print & Responsive Preview Fit:** enable **Airplane Mode** on iPhone/iPad (installed Home Screen PWA), verify all three layouts load and preview with zero horizontal overflow at 390 px portrait and iPad sizes, comfortable 44×44 touch targets, and working native Print / Share → Print PDF export offline.
