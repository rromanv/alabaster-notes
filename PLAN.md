# Implementation Plan — Slice E5: Ukulele & Bass Chord Diagram Adapters (`MUS-11`)

**Status:** Approved (Plan Gate Round 1 passed on frozen hash `822058b992d5`: Claude Opus 5.5 `8/10`, Gemini 4 Neon `9/10`, zero blockers; tidied with minor refinements before coding)
**Slice ID:** `E5` — Ukulele & Bass chord diagram adapters (`MUS-11`)
**Target Branch:** `feat/e5-ukulele-bass-adapters` (from `main` @ `37c74a3` / `v1.5.0`)
**Target Version:** `1.6.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.6.0-preview.<short-sha>`, production tag `v1.6.0` after `[Human Gate] E5` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps, zero sync protocol changes, zero new npm dependencies, zero external CDN/font assets, zero inline `<style>` tags (`style-src 'self'` preserved).

---

## 1. Scope, Requirements & Exclusions

### Owner Scope Update (`PRD.md` Amendment in This PR)
Per explicit owner decision (December 11, 2026), update `PRD.md` (`§2.3`, `§4.5`, `§9` Milestone E & Future expansion) in this PR to:
- Move **`MUS-08`** (algorithmic guitar voicing generator/ranker & favorite shapes) and **`MUS-09`** (harmonic substitutions, inversions & worship/acoustic/simplified/general presets) from P1 / Slice E5 to **P2 (Future expansion)**.
- Scope **Slice E5** strictly to **`MUS-11` (Ukulele & Bass chord diagram adapters)** on top of the shipped `MUS-05`, `MUS-06`, and `MUS-07` instrument-adapter foundation.

### Applicable PRD Requirements (`MUS-11`, `MUS-07`, `MUS-03`, `PRD §4.5`, `§5.2`, `§9`)
1. **Standard-tuning Ukulele chord diagram adapter (`MUS-11`):**
   - Standard re-entrant **GCEA** tuning (`G4=67, C4=60, E4=64, A4=69`, string 4 → string 1).
   - Deterministic open shapes, movable templates, and curated/movable slash shapes covering all 17 `QUALITY_FAMILIES` (`maj`, `m`, `5`, `sus2`, `sus4`, `7`, `maj7`, `m7`, `7sus4`, `6`, `m6`, `add9`, `9`, `m7b5`, `dim`, `dim7`, `aug`) across all 12 pitch classes plus common slash chords (`maj/3`, `maj/5`, `m/b3`, `m/5`, `m/b7`).
   - `supportsCapo: true`: computes fingered `shape = shapeChord(sounding, capo, regionKey)` without mutating canonical source (`MUS-03`).
   - Validates all essential chord tones and permitted optional-5th omissions; for slash chords, strictly enforces `lowestSoundingMidi % 12 === chromaOf(bass)` on re-entrant GCEA pitches; never invents fingerings for unsupported chords/slash inversions (`{ status: 'unavailable', reason: 'noVoicing' | 'notAChord' }`).
2. **Standard-tuning Bass chord diagram adapter (`MUS-11`):**
   - Standard 4-string **EADG** tuning (`E1=28, A1=33, D2=38, G2=43`, string 4 → string 1).
   - Deterministic open shapes, movable templates, and curated/movable slash shapes covering all 17 `QUALITY_FAMILIES` across all 12 pitch classes plus common slash chords (`maj/3`, `maj/5`, `m/b3`, `m/5`, `m/b7`), showing playable 1-note-per-string chord-tone positions anchored on the chord's bass note (`sounding.bass ?? sounding.root`).
   - `supportsCapo: false`: ignores capo and always renders sounding harmony (`MUS-07`).
   - Strictly enforces `lowestSoundingMidi % 12 === chromaOf(bass ?? root)` on **every** returned Bass diagram, highlights the bass/root string distinctly by shape (square) as well as color (matching `PianoChordView` non-color accessibility), and returns `{ status: 'unavailable' }` cleanly for unsupported chords/slash inversions.
3. **Shared light-safe instrument metadata & capo gating (`MUS-07`):**
   - Single source of truth for `INSTRUMENTS = ['guitar', 'ukulele', 'bass', 'piano']`, `InstrumentId`, `isInstrumentId`, and `instrumentSupportsCapo` in `src/client/music/source/instrument-types.ts`, exported from both `@/music/light` and `@/music`.
   - `instrumentSupportsCapo`: `true` for `'guitar'` and `'ukulele'`; `false` for `'bass'` and `'piano'`. Verified against `adapterFor(id).supportsCapo` in unit tests so light screens and the full music engine can never drift.
   - `PREFERENCE_SCHEMAS.instrument` widened to `z.enum(INSTRUMENTS)` (default `'guitar'`). Stored in Dexie `preferences` table per active library (`AUTH-10`), included automatically in `BACKUP_PREFERENCE_KEYS` without bumping Dexie or backup schema versions.
   - Switching to `'bass'` or `'piano'` hides capo controls in Setlist Detail, Performance Key/Capo Dialog, Performance Song Jump, Next Up footer, and Print Options while preserving stored `setlistEntries.capoOverride` untouched in Dexie/D1 (`MUS-07`).
4. **Integrated chord diagram UI & instrument switchers:**
   - Dedicated accessible SVG components: `UkuleleChordDiagram.vue` (4-string `G C E A` labels, dots, open/muted marks, barre, base fret, capo caption, unavailable fallback) and `BassChordDiagram.vue` (4-string `E A D G` labels, distinct square bass-note marker for fretted or open bass, circular upper-tone markers, muted marks, base fret, slash-bass caption, unavailable fallback).
   - Integrated across:
     - **Settings → Preferences** (`SettingsView.vue`): 4-instrument switcher (`Guitar`, `Ukulele`, `Bass`, `Piano`) + updated help text.
     - **Song View & Performance Mode chord popover** (`ChordDiagramPopover.vue` + `chord-selection.ts`): 4-instrument switcher preserving identical popover dimensions (`h-44` diagram container, `min-h-11` buttons), capo-aware header/subtitle logic (`instrumentSupportsCapo(previewInstrument)`), and non-English notation titles + canonical English sounding subtitles.
     - **Performance Mode Key & Capo Dialog** (`PerformanceKeyDialog.vue`): 4-instrument switcher with live capo-field show/hide.
     - **Editor Chord Palette** (`ChordPalette.vue`): 4-instrument switcher rendering Guitar, Ukulele, Bass, or Piano previews for current and candidate chords without mutating canonical ChordPro.
     - **Print Preview** (`PrintView.vue`, `print/layout.ts`, `print/prepare.ts`): 4-instrument selector in Single Chart and Setlist print options, `?instrument=ukulele|bass` URL query round-trip for Safari handoff, and capo gating across Single Chart, Stage Floor Sheet, and Booklet TOC.

### Explicit Exclusions (No Scope Creep)
- **No `MUS-08` or `MUS-09`:** No algorithmic guitar voicing search/ranking, no favorite voicings, no harmonic substitution engine or presets (moved to P2 in `PRD.md`).
- **No alternate tunings / low-G ukulele / 5-string bass / richer piano voicings:** P2 per `MUS-11`.
- **No `{define-ukulele}` / `{define-bass}` custom-chord syntax changes:** Keep E4's 6-string guitar `{define}` parser, Visual editor directive roles, and Source lint unchanged (unrecognized custom chord names cleanly show `diagram.unavailable` on Ukulele, Bass, and Piano).
- **No D1, Drizzle, Worker API, sync, or Dexie schema migrations.**
- **No Spanish UI (`E6`) or OCR (`G1`).**

---

## 2. Architecture & Module Boundaries

### Boundary Preservation
- `src/client/music/source/instrument-types.ts` has **zero** imports (no Tonal, no parser, no browser APIs), preserving `tests/unit/music/light.test.ts`'s import walk and `scripts/bundle-checks.ts`'s `LIGHT_SCREENS` isolation (`LibraryView`, `SetlistDetailView`, `PerformanceView`, `PrintView`, `SettingsView`, `ToolsView`, `SetlistsView`).
- `src/client/music/instruments/ukulele/**` and `src/client/music/instruments/bass/**` import only relative modules inside `src/client/music/`, obeying `eslint.config.ts`'s `musicBoundary` and `music-relative-imports` rules.
- All UI components outside `src/client/music/` import exclusively from `@/music` (full-engine views/components) or `@/music/light` (light views/helpers/preferences/print layout).
- Zero new runtime dependencies; `pnpm notices` / `scripts/verify-build.ts` license checks remain clean.

### File Inventory

| Area | New Files | Modified Files |
| --- | --- | --- |
| Docs & Release | — | `PRD.md`, `PLAN.md`, `package.json` (`1.5.0` → `1.6.0`), `README.md`, `docs/device-verification.md` |
| Light & Full Music Engine | `src/client/music/source/instrument-types.ts`, `src/client/music/instruments/ukulele/voicings.ts`, `src/client/music/instruments/ukulele/adapter.ts`, `src/client/music/instruments/bass/voicings.ts`, `src/client/music/instruments/bass/adapter.ts` | `src/client/music/instruments/types.ts`, `src/client/music/light.ts`, `src/client/music/index.ts` |
| Preferences, Options & Stage/Print State | `src/client/library/instrument-options.ts` | `src/client/db/library/preferences.ts`, `src/client/performance/key-state.ts`, `src/client/performance/chord-selection.ts`, `src/client/print/layout.ts` |
| Diagram Components & Views | `src/client/components/music/UkuleleChordDiagram.vue`, `src/client/components/music/BassChordDiagram.vue` | `src/client/components/music/ChordDiagramPopover.vue`, `src/client/components/editor/ChordPalette.vue`, `src/client/components/performance/PerformanceKeyDialog.vue`, `src/client/views/SettingsView.vue`, `src/client/views/SetlistDetailView.vue`, `src/client/views/PerformanceView.vue`, `src/client/views/PrintView.vue`, `src/client/copy/en.ts` |
| Lean Tests | `tests/unit/music/e5-ukulele-bass.test.ts`, `tests/component/e5-ukulele-bass-ui.test.ts` | `tests/component/e4-notation-directives-ui.test.ts` (update `DiagramMusicApi` mock), `tests/e2e/setlists-performance.spec.ts` (append focused E5 E2E checks) |

---

## 3. Detailed Technical Design

### 3.1 Light-Safe Instrument Metadata (`src/client/music/source/instrument-types.ts` & `src/client/library/instrument-options.ts`)

```ts
export const INSTRUMENTS = ['guitar', 'ukulele', 'bass', 'piano'] as const
export type InstrumentId = (typeof INSTRUMENTS)[number]

export function isInstrumentId(value: unknown): value is InstrumentId {
  return typeof value === 'string' && (INSTRUMENTS as readonly string[]).includes(value)
}

export function instrumentSupportsCapo(instrument: InstrumentId): boolean {
  return instrument === 'guitar' || instrument === 'ukulele'
}
```

- `src/client/music/instruments/types.ts`: `InstrumentAdapter<D>.id: InstrumentId`.
- `src/client/performance/key-state.ts`: re-exports `type InstrumentId` from `@/music`; `adapterFor` switches exhaustively over `'guitar' | 'ukulele' | 'bass' | 'piano'`; `supportsCapoFor(instrument)` delegates to `adapterFor(instrument).supportsCapo`.
- `src/client/library/instrument-options.ts`: exports `INSTRUMENT_LABELS` (`Record<InstrumentId, CopyKey>`) and `INSTRUMENT_OPTIONS` for rendering uniform 4-instrument controls across Settings, Popover, Performance Key Dialog, Chord Palette, and Print Preview.
- `src/client/views/SetlistDetailView.vue` & `src/client/views/PerformanceView.vue`: replace hardcoded `instrument.value.value === 'guitar'` with `instrumentSupportsCapo(instrument.value.value)` imported from `@/music/light`.
- `src/client/print/layout.ts`: `export type PrintInstrumentOption = InstrumentId`; `parseInstrumentParam` uses `isInstrumentId(raw)`.

### 3.2 Ukulele Adapter (`src/client/music/instruments/ukulele/`)

- **Tuning:** `UKULELE_STANDARD_TUNING = [67, 60, 64, 69] as const` (G4, C4, E4, A4).
- **Diagram type (`UkuleleDiagram`):**
  ```ts
  export type UkuleleFrets = readonly [number, number, number, number]

  export interface UkuleleDiagram {
    readonly status: 'ok'
    /** G4–C4–E4–A4 (string 4 → string 1); -1 muted, 0 open, >0 fret above capo. */
    readonly frets: UkuleleFrets
    /** Top fret shown on the 5-row diagram (1 for open-position shapes). */
    readonly baseFret: number
    readonly barre: {
      readonly fret: number
      readonly fromString: number
      readonly toString: number
    } | null
    readonly source: 'open' | 'movable' | 'slash'
    readonly capo: number
    /** The shape actually fingered (after the capo). */
    readonly shape: ChordSymbol
  }
  ```
- **Voicing lookup rules (`ukulele.diagram(sounding, { capo, regionKey })`):**
  1. If `sounding.quality === null` → `{ status: 'unavailable', reason: 'notAChord' }`.
  2. Compute `shape = shapeChord(sounding, capo, regionKey)` (preserving `MUS-03` capo semantics on re-entrant GCEA tuning because capo shifts all 4 strings identically).
  3. Require `shape.quality?.family` (otherwise `{ status: 'unavailable', reason: 'noVoicing' }`).
  4. **Slash chords (`bass !== null && chromaOf(bass) !== chromaOf(root)`):**
     - Check curated `UKULELE_SLASH_SHAPES` first (`F/C [2,0,1,0]`, `G/D [0,2,3,2]`, `A/C# [2,1,0,0]`, `C/E [0,4,0,3]`, `Am/C [2,0,0,0]`, `Em/D [0,2,0,2]`, `Fm/C [1,0,1,3]`).
     - Then check `UKULELE_SLASH_TEMPLATES` (`{ family, bassInterval, anchorPitch, offsets }` for `maj/3` `A/C#`-form `[2,1,0,0]`, `maj/5` `F/C`-form `[2,0,1,0]`, `m/b3` `Am/C`-form `[2,0,0,0]`, `m/5` `Fm/C`-form `[1,0,1,3]`, `m/b7` `Em/D`-form `[0,2,0,2]`), choosing the lowest max-fret position (`<= 15`) verified directly with `lowestPitchClass(frets) === bass` on GCEA MIDI pitches.
     - Any unsupported slash inversion (e.g., `E/C#`, `Bb/C`, `Cmaj7/B`) returns `{ status: 'unavailable', reason: 'noVoicing' }`.
  5. **Non-slash chords:**
     - Check curated `UKULELE_OPEN_SHAPES` first (standard open ukulele grips including `C [0,0,0,3]`, `G [0,2,3,2]`, `D [2,2,2,0]`, `A [2,1,0,0]`, `E [4,4,4,2]`, `F [2,0,1,0]`, `Am [2,0,0,0]`, `Em [0,4,3,2]`, `Dm [2,2,1,0]`, `Gadd9 [2,2,3,2]`, `Fadd9 [0,0,1,0]`, `F9 [0,3,1,0]`, `Bm7b5 [4,2,1,0]`, `Em7b5 [0,2,0,1]`).
     - Otherwise instantiate `UKULELE_MOVABLE_TEMPLATES` (`{ family, anchorPitch, offsets }` with all sounded offsets `>= 0`) covering all 17 `QUALITY_FAMILIES` (`MAX_FRET = 15`, fret span `<= 4`), preferring lowest max fret; compute `barre` from `anchorFret > 0` across contiguous highest-to-lowest sounded strings (stopping before any muted `-99` or negative offset, requiring `>= 2` strings at offset `0`).
- **Re-entrant validation contract:**
  - Non-slash ukulele chords require every essential tone of `family` present and zero tones outside `essential ∪ optional`, span `<= 4`, max fret `<= 15`. (Because GCEA is re-entrant, open shapes such as `G`, `F`, `Am`, `A`, `Bb` naturally place a non-root chord tone on C4 and are NOT constrained to root-lowest.)
  - Slash ukulele chords additionally require `min(soundedMidis) % 12 === chromaOf(bass)` (validated strictly in unit tests).

### 3.3 Bass Adapter (`src/client/music/instruments/bass/`)

- **Tuning:** `BASS_STANDARD_TUNING = [28, 33, 38, 43] as const` (E1, A1, D2, G2).
- **Diagram type (`BassDiagram`):**
  ```ts
  export type BassFrets = readonly [number, number, number, number]

  export interface BassDiagram {
    readonly status: 'ok'
    /** E1–A1–D2–G2 (string 4 → string 1); -1 muted, 0 open, >0 fret. */
    readonly frets: BassFrets
    /** Top fret shown on the 5-row diagram (1 for open-position shapes). */
    readonly baseFret: number
    /** Index (0..3) of the lowest sounding string carrying the bass/root pitch. */
    readonly bassString: 0 | 1 | 2 | 3
    /** Spelled bass note name (`sounding.bass ?? sounding.root`). */
    readonly bassNote: string
    /** Spelled slash bass when it differs in pitch class from the root, else `null`. */
    readonly slashBass: string | null
    readonly source: 'open' | 'movable' | 'slash'
  }
  ```
- **Voicing lookup rules (`bass.diagram(sounding)`):**
  1. `supportsCapo: false` — ignores `context.capo` and always uses `sounding`.
  2. If `sounding.quality === null` → `{ status: 'unavailable', reason: 'notAChord' }`.
  3. Require `sounding.quality.family` (otherwise `{ status: 'unavailable', reason: 'noVoicing' }`).
  4. **Slash chords (`bass !== null && chromaOf(bass) !== chromaOf(root)`):**
     - Check curated `BASS_SLASH_SHAPES` first (`G/B [-1,2,0,0]`, `G/D [-1,5,5,4]`, `D/F# [2,0,0,2]`, `D/A [5,5,4,2]`, `C/E [0,3,2,0]`, `C/G [3,3,2,0]`, `A/C# [-1,4,2,2]`, `Am/G [3,3,2,2]`, `F/C [-1,3,3,2]`, `F/G [3,3,3,2]`).
     - Then check `BASS_SLASH_TEMPLATES` (`{ family, bassInterval, bassString: 0 | 1, offsets }` for `maj/3`, `maj/5`, `maj/2`, `maj/b7`, `maj/7`, `m/b3`, `m/5`, `m/b7`), picking lowest max-fret position (`<= 15`, span `<= 4`) with `lowestPitchClass === bass`.
     - Unsupported slash chords (e.g., `E/C#`, `C/F#`, `Cmaj7/B`) return `{ status: 'unavailable', reason: 'noVoicing' }`.
  5. **Non-slash chords:**
     - Check curated `BASS_OPEN_SHAPES` first (`E [0,2,2,1]`, `Em [0,2,2,0]`, `E7 [0,2,0,1]`, `Em7 [0,2,0,0]`, `G [3,2,0,0]`, `G7 [3,2,3,0]`, `Gmaj7 [3,2,4,0]`, `A [5,4,2,2]`, `Am [5,3,2,2]`, `Am7 [5,3,5,2]`, `A5 [-1,0,2,2]`, `C [-1,3,2,0]`, `Cm [-1,3,1,0]`, `C7 [-1,3,2,3]`, `Cmaj7 [-1,3,2,4]`, `D [-1,5,4,2]`, `Dm [-1,5,3,2]`).
     - Otherwise instantiate `BASS_MOVABLE_TEMPLATES` (`{ family, rootString: 0 | 1, offsets }`) covering all 17 `QUALITY_FAMILIES` across all 12 roots (`MAX_FRET = 15`, span `<= 4`), preferring lowest max fret.
  6. Derive `bassString` directly from the sounded string with minimum MIDI pitch, breaking unison ties toward the lower-indexed (thicker) string (`0..3`, guaranteed `midi % 12 === chromaOf(bass ?? root)`).
  7. Bass diagrams render **no barre** (bassists outline chord tones rather than strumming barres).

### 3.4 Diagram SVG Components (`UkuleleChordDiagram.vue` & `BassChordDiagram.vue`)

Both components match `GuitarChordDiagram.vue`'s exact outer SVG dimensions (`viewBox="0 0 132 130"`, `class="h-36 w-32 stroke-foreground"`) so all 4 instruments occupy the exact same height inside `ChordDiagramPopover`'s `h-44` container:

- **4-string geometry:** `STRING_X = [21, 41, 61, 81]`, `TOP = 24`, `ROW = 17`, `ROWS = 5` (bottom fret at `y = 109`), open-string tuning letters centered under each string at `y = 124` (`text-[9px] fill-muted-foreground`, `aria-hidden="true"` since `<desc>` announces tuning & frets). `Fret N` label at `x = 87` (fits well inside `VIEW_WIDTH = 132`).
- **`UkuleleChordDiagram.vue` (`data-testid="ukulele-diagram"`):**
  - Tuning labels: `G C E A`.
  - Renders dots (`ukulele-dot`), open circles (`ukulele-open`), muted X (`ukulele-muted`), barre pill (`ukulele-barre`), base fret (`ukulele-base-fret`), and optional capo `<figcaption>` (`ukulele-capo`, suppressed when `hideCapoCaption` is true).
  - ARIA: `role="img"`, `:aria-label="format('diagram.ukulele.label', { chord })"`, `<desc>` with strings & optional capo.
- **`BassChordDiagram.vue` (`data-testid="bass-diagram"`):**
  - Tuning labels: `E A D G`.
  - **Distinct bass-note marker (non-color + color cue, matching `PianoChordView`):**
    - Fretted bass string (`string === ok.bassString && fret > 0`): rounded square `<rect width="10" height="10" rx="2" class="fill-primary stroke-none" data-testid="bass-root" />`.
    - Open bass string (`string === ok.bassString && fret === 0`): hollow square `<rect width="8" height="8" rx="1.5" fill="none" stroke-width="1.75" class="stroke-primary" data-testid="bass-root-open" />`.
    - Upper chord-tone strings: filled circles (`bass-dot`, `fill-foreground`) or open circles (`bass-open`), plus muted X (`bass-muted`) and `Fret N` (`bass-base-fret`).
  - Optional `<figcaption data-testid="bass-slash-note">` showing `format('diagram.bass.note', { note: ok.slashBass })` when `ok.slashBass !== null`.
  - ARIA: `role="img"`, `:aria-label="format('diagram.bass.label', { chord })"`, `<desc>` announcing bass note and strings `E, A, D, G`.

### 3.5 Popover, Palette, Settings, Performance & Print Integration

- **`src/client/performance/chord-selection.ts`:**
  - `ChordDiagramSelection` adds `ukuleleDiagram: UkuleleDiagram | Unavailable` and `bassDiagram: BassDiagram | Unavailable`.
  - `DiagramMusicApi` adds `ukulele: InstrumentAdapter<UkuleleDiagram>` and `bass: InstrumentAdapter<BassDiagram>`.
  - `buildChordDiagramSelection` passes `{ capo, regionKey: mark.regionKey }` to `music.ukulele.diagram` and `{ capo: 0, regionKey: mark.regionKey }` to `music.bass.diagram` (and `music.piano.diagram`).
- **`src/client/components/music/ChordDiagramPopover.vue`:**
  - `previewInstrument` typed as `InstrumentId`, validated via `isInstrumentId`.
  - `headerTitle` & `soundingSubtitle` gate on `instrumentSupportsCapo(previewInstrument.value)`:
    - Guitar / Ukulele (`true`): show chart shape `sel.displayText` and `Sounds {chord} · Capo {fret}` when `sel.capo > 0` (or `Sounds {chord}` when non-English notation differs).
    - Bass / Piano (`false`): show sounding chord `sel.soundingDisplayText ?? sel.soundingText ?? sel.displayText` and `Sounds {chord}` only when non-English notation differs (no capo shown).
  - Diagram slot (`h-44`) switches cleanly across `GuitarChordDiagram`, `UkuleleChordDiagram`, `BassChordDiagram`, and `PianoChordView` (`hide-capo-caption` passed to Guitar & Ukulele when `soundingSubtitle !== null`).
  - Bottom `ToggleGroup`: `:spacing="1"`, `class="grid w-full grid-cols-4"` with `min-h-11 px-1.5 text-xs sm:text-sm` buttons (`chord-popover-guitar`, `chord-popover-ukulele`, `chord-popover-bass`, `chord-popover-piano`) — fits 4 short labels in a single compact row inside `w-80` (`~70×44px` touch targets, zero wrap, identical popover dimensions across all 4 tabs).
- **`src/client/components/editor/ChordPalette.vue`:**
  - `instrument` prop & emit widened to `InstrumentId`; renders `INSTRUMENT_OPTIONS` in `<ToggleGroup :spacing="1" class="grid w-full grid-cols-2 sm:grid-cols-4">` (`min-h-11` buttons, `data-testid="palette-instrument-*"`); previews `GuitarChordDiagram`, `UkuleleChordDiagram`, `BassChordDiagram`, or `PianoChordView` for both `current` and `candidate`.
- **`src/client/views/SettingsView.vue`:**
  - Renders `INSTRUMENT_OPTIONS` in `<ToggleGroup :spacing="1" class="grid w-full grid-cols-2 sm:inline-flex sm:w-auto">` (`settings-instrument-guitar|ukulele|bass|piano`), `onInstrumentChange` uses `isInstrumentId`, and updates `settings.instrumentHelp` copy.
- **`src/client/components/performance/PerformanceKeyDialog.vue`:**
  - Uses vertical stack (`flex flex-col gap-2`) with `<ToggleGroup :spacing="1" class="grid w-full grid-cols-2 sm:grid-cols-4">` (`perf-instrument-guitar|ukulele|bass|piano`) so 4 instruments never overflow on 390px iPhone; switching immediately updates `capoApplicable` and toggles `perf-capo-field`.
- **`src/client/views/PrintView.vue`:**
  - Both Single Chart and Setlist print option panels render `INSTRUMENT_OPTIONS` in `<ToggleGroup :spacing="1" class="grid grid-cols-2 sm:inline-flex">` (`print-instrument-guitar|ukulele|bass|piano`); `activeOptionsSummary` reads `t(INSTRUMENT_LABELS[printInstrument.value])`; `safariPrintHref` serializes `?instrument=ukulele|bass` cleanly and omits `?capo=` when `!capoApplicable`.

### 3.6 Copy Additions & Updates (`src/client/copy/en.ts`)
- Add under `// Slice E5: Ukulele & Bass chord diagram adapters`:
  - `'instrument.ukulele': 'Ukulele'`
  - `'instrument.bass': 'Bass'`
  - `'diagram.ukulele.label': '{chord} on ukulele'`
  - `'diagram.ukulele.strings': 'Strings G, C, E, A: {frets}'`
  - `'diagram.bass.label': '{chord} on bass'`
  - `'diagram.bass.strings': 'Bass note {note}. Strings E, A, D, G: {frets}'`
  - `'diagram.bass.note': 'Bass {note}'`
- Update `'settings.instrumentHelp'` to:
  `'Guitar and ukulele show capo controls and fret shapes; bass and piano hide capo and show sounding chords.'`
- Verified against `tests/unit/copy/catalog.test.ts` (zero unused keys, calm plainspoken voice, curly apostrophes, no jargon) and reviewed in the Gemini 4 Neon Voice & Copy Pass.

---

## 4. Lean Test Plan

Following the Lean Testing Rule, keep coverage tight, fast, and consolidated into existing/minimal test files:

1. **Unit tests (`tests/unit/music/e5-ukulele-bass.test.ts`):**
   - Hand-written independent MIDI/pitch-class oracle for **Ukulele** (`[67, 60, 64, 69]`): validates every open shape, every slash shape, all 17 `QUALITY_FAMILIES × 12 roots` (204 chords), barre fret invariants, span `<= 4`, max fret `<= 15`, capo shifting (`Bb` capo 3 → `G` `[0,2,3,2]`), slash-chord lowest-pitch validation (`D/F#`, `G/B`, `F/C`, `G/D`, `C/E`, `A/C#`, `Am/G`), and unavailable chords (`C13`, `Cmaj7#11`, `E/C#`, `Bb/C`, `quality: null`).
   - Hand-written independent MIDI/pitch-class oracle for **Bass** (`[28, 33, 38, 43]`): validates every open shape, every slash shape, all 17 `QUALITY_FAMILIES × 12 roots` (204 chords), **lowest-MIDI === `bass ?? root`** and `bassString` accuracy on every chord, span `<= 4`, max fret `<= 15`, `supportsCapo === false` (capo ignored), slash chords (`D/F#`, `G/B`, `C/E`, `C/G`, `A/C#`, `Am/G`, `F/C`), and unavailable chords (`C13`, `Cmaj7#11`, `E/C#`, `Bb/C`, `quality: null`).
   - Light/full parity: `instrumentSupportsCapo(id) === adapterFor(id).supportsCapo` across `INSTRUMENTS`, `resolvePerformanceDisplay` capo gating for Ukulele vs Bass, `PREFERENCE_SCHEMAS.instrument` + backup round-trip for `'ukulele'` and `'bass'`, and print query parsing (`?instrument=ukulele`, `?instrument=bass`).
2. **Component tests (`tests/component/e5-ukulele-bass-ui.test.ts`):**
   - `UkuleleChordDiagram` (GCEA labels, open/fretted/barre/baseFret/capo/unavailable, ARIA) & `BassChordDiagram` (EADG labels, square bass-note marker for fretted & open bass, upper tones, slash-bass caption, unavailable, ARIA).
   - `ChordDiagramPopover` switching across all 4 instruments with capo > 0 and non-English notation (capo applied on Guitar/Ukulele, sounding harmony on Bass/Piano).
   - `ChordPalette` switching to Ukulele and Bass diagrams in Editor.
   - `SettingsView` + `PerformanceKeyDialog` + `PrintView` instrument selector and capo gating (`ukulele` shows capo, `bass` hides capo).
3. **E2E tests (appended to `tests/e2e/setlists-performance.spec.ts`):**
   - Switch instrument preference to **Ukulele** and **Bass** in Settings; verify capo controls appear for Ukulele and hide for Bass in Setlist Detail & Performance Mode while preserving saved setlist `capoOverride`; tap a chord to verify all 4 popover tabs (including dimension parity and zero axe violations); verify Editor Chord Palette renders Ukulele & Bass diagrams without mutating canonical ChordPro.
4. **Existing test updates:**
   - Update `DiagramMusicApi` mock in `tests/component/e4-notation-directives-ui.test.ts` to include `ukulele` and `bass`.
   - All existing `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm check:deploy-config`, and `pnpm test:e2e` suites must pass with zero regressions.

---

## 5. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Wrong fret, missing chord tone, or incorrect slash-bass pitch in a hand-authored Ukulele/Bass shape | Independent hand-written MIDI/pitch-class oracle in `e5-ukulele-bass.test.ts` exhaustively checks every open shape, slash shape, and all 17 families × 12 roots; any wrong note fails CI. |
| Light-screen bundle regression from importing `supportsCapoFor` from `key-state.ts` | Place `INSTRUMENTS`, `isInstrumentId`, and `instrumentSupportsCapo` in zero-dependency `src/client/music/source/instrument-types.ts` exported via `@/music/light`, enforced by `light.test.ts`, ESLint, and `scripts/bundle-checks.ts`. |
| 4-button `ToggleGroup` overflow or clipped touch targets on 390px iPhone | Use `:spacing="1"` with responsive `grid-cols-2 sm:grid-cols-4` / `grid-cols-2 sm:inline-flex` (and compact `grid-cols-4` in `w-80` popover), `min-h-11` targets, verified via Playwright + axe checks. |
| Switching to Bass/Piano accidentally clearing saved setlist `capoOverride` | `SetlistEntryRow` and `PerformanceView` gate visibility/application on `capoApplicable` without modifying stored `capoOverride`; verified in unit and E2E tests. |
| Re-entrant GCEA ukulele capo math or slash-chord lowest-pitch confusion | Capo shifts all 4 strings uniformly (`shapeChord`), and slash chords explicitly verify `min(soundedMidis) % 12 === chromaOf(bass)` against re-entrant `[67, 60, 64, 69]` pitches. |

---

## 6. Pending `[Human Gate] E5`

After Mini Council approval (`>= 9/10` from both Claude Opus 5.5 and Gemini 4 Neon, zero blockers) and green CI:
- Mark PR ready (`gh pr ready`), document Section P (`[Human Gate] E5`) in `docs/device-verification.md` and the PR description, deploy the PR branch to `preview`, and **stop before merging or deploying to production**.
- **Manual verification items on `preview` (`v1.6.0-preview.<sha>`):**
  - [ ] **P.1 Instrument Preference & Capo Gating (`MUS-07`, `MUS-11`):** Switch **Instrument** across **Guitar**, **Ukulele**, **Bass**, and **Piano** in **Settings → Preferences**; confirm **Guitar** and **Ukulele** show capo controls in Setlist Detail, Performance Mode Key & Capo Dialog, and Print Options, while **Bass** and **Piano** hide capo controls and display sounding chords without deleting saved setlist capo overrides.
  - [ ] **P.2 Ukulele & Bass Diagrams in Chord Popover (`MUS-11`):** In Song View and Performance Mode (including with transposition + capo active and non-English notation), tap common major, minor, 7th, and slash chords (`D/F#`, `G/B`, `Am/G`) and switch across all 4 popover tabs (`Guitar`, `Ukulele`, `Bass`, `Piano`). Confirm `G C E A` / `E A D G` labels, distinct Bass root/bass square marker, capo-aware titles on Guitar/Ukulele vs sounding titles on Bass/Piano, consistent popover sizing, and calm unavailable fallback on unsupported chords (`C13`, `E/C#`).
  - [ ] **P.3 Editor Chord Palette & Canonical Safety (`MUS-07`, `MUS-11`):** In the Chart Editor, switch Chord Palette instrument to **Ukulele** and **Bass**, preview current/candidate chords, insert/replace a chord, and confirm canonical ChordPro remains instrument-independent English.
  - [ ] **P.4 Print Preview & Mobile Ergonomics:** Open Single Chart and Setlist Print Preview, switch to **Ukulele** (capo shown) and **Bass** (capo hidden), and verify zero horizontal overflow and comfortable touch targets on iPhone/iPad across Settings, Popover, Key Dialog, Palette, and Print Options.
