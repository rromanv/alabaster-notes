# Slice E4 Implementation Plan — Notation Systems & ChordPro Directives (`MUS-10`, `EDT-11`)

**Status:** Draft (Plan Gate Round 2 — incorporates all Round 1 findings from Gemini 4 Neon & Claude Opus 5.5)
**Slice ID:** `E4` — Notation systems & ChordPro directives (`MUS-10`, `EDT-11`)
**Target Branch:** `feat/e4-notation-directives` (from `main` @ `8240d31`)
**Target Version:** `1.5.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.5.0-preview.<short-sha>`, production tag `v1.5.0` after `[Human Gate] E4` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps, zero new npm dependencies, zero external CDN/font assets, zero inline `<style>` tags (`style-src 'self'` preserved).

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (PRD v1.4, §4.4 `EDT-11`, §4.5 `MUS-10`, §9 Milestone E)
1. **Device-local display notation switcher (`MUS-10`):**
   - Five display notation systems:
     - `english` — **English** (`C D E`, canonical default)
     - `solfege` — **Solfège** (`Do Re Mi Fa Sol La Si`)
     - `german` — **German** (`H` for `B` natural, `B` for `Bb`)
     - `nashville` — **Nashville** (`1 4 5`, tonic-centered major/minor scale-degree context)
     - `roman` — **Roman** (`I IV V`, tonic-centered major/minor case & quality context)
   - Stored in the active library's Dexie `preferences` table under key `'notation'` (default `'english'`, isolated per library per `AUTH-10`, included in `BACKUP_PREFERENCE_KEYS` as an optional portable preference so older backups safely default to `'english'`, zero D1 schema or sync changes).
   - **Canonical English storage invariant:** switching display notation is strictly a read/layout projection and **never** mutates canonical ChordPro source in Dexie, Visual/Source editors, or `setlistEntries.keyOverride`.
   - **Canonical vs. Display Key Separation (Round 2):** Keep canonical English `soundingKeyLabel` / `openingKeyLabel` strictly for `setlistEntries.keyOverride` persistence, `<NativeSelect>` option values, and URL `key` query params; introduce separate display-formatted key strings (`soundingKeyDisplay` / `shapeKeyDisplay` via `formatKeyInNotation` / light-engine `formatKeyLabelInNotation`) for UI badges (`SongView` key pill, `PerformanceView` `keySummaryBadge` & `NextUpInfo` footer, and Print headers / Stage Floor Sheet / Booklet TOC).
   - Accessible from:
     - **Settings → Preferences** (`SettingsView.vue`, when signed in)
     - **Song View** (`SongView.vue`, compact switcher beside the arrangement selector)
     - **Performance Mode → Display Dialog** (`PerformanceDisplayDialog.vue`)
     - **Print Preview** (`PrintView.vue`, initialized from saved preference with print-session-only override, serialized into `notation` query param so iOS standalone PWA Safari handoff preserves it)
     - **Chart Editor → Preview** (`ChartEditorView.vue`, honors saved notation in Preview while Visual/Source edit canonical English)
   - **Explicit handling of unsupported notation (`MUS-10`):**
     - Keyless or invalid-key charts in `nashville` or `roman` mode keep chords readable in English and emit a calm `notationNeedsKey` notice.
     - Unrecognized chord qualities (`quality === null`) in `roman` mode (where major/minor casing cannot be determined reliably) stay in English and emit a `notationUnsupportedQuality` notice.
     - Non-chord bracketed text (`[Chorus]`, `[x2]`) and charts whose source chords were written in Solfège (`solfegeChords` issue, e.g., `[Do] [Sol] [Lam]`) remain as written, surface `keptAsWritten`, and receive the dotted underline whenever `layout.changed || layout.notation !== 'english'`.
     - Tapping any converted chord in Song View or Performance Mode still opens its Guitar/Piano chord diagram from canonical `sounding` harmony, showing notation-consistent titles for both Guitar and Piano plus canonical sounding subtitles whenever the title differs from canonical English or capo is active.
2. **Solfège key import normalization (PRD §9 Slice E4):**
   - Pure, dependency-free `normalizeSolfegeKey(raw)` in `src/client/music/source/key-grammar.ts` (exported via `@/music/light` and `@/music`) normalizes Latin/Solfège key names (`Do`, `Re`, `Mi`, `Fa`, `Sol`, `La`, `Si`, including `#`/`b`/`♯`/`♭`, Spanish spelled accidentals like `Si bemol` / `Fa sostenido menor`, and major/minor suffixes `m`, `min`, `minor`, `-`, `menor`, `maj`, `major`, `M`, `mayor`) to canonical English (`Sol` → `G`, `Lam` / `La menor` → `Am`, `Sib` / `Si♭` / `Si bemol` → `Bb`, `Fa#m` / `Fa sostenido menor` → `F#m`, `Do#m` → `C#m`, `Re mayor` → `D`, etc.) while rejecting non-key words (`Solitude`, `Dominant`, `of my heart`).
   - Applied during import for:
     - **OnSong `Key:` headers** (`src/client/import/detect.ts` `normalizeOnSongKeyValue` + `src/client/import/convert.ts`), including bracketed `Key: [Sol]` and `Key: [Lam]`.
     - **ChordPro `{key: ...}` / `{meta: key ...}` directives** (`src/client/import/convert.ts` when `format === 'chordpro'`), rewriting only the directive value span to canonical English when the value is a valid Solfège key (preserving all other bytes, BOM, and line endings verbatim) and emitting a transparent `'keyNormalized'` import-review flag (`ImportCard.vue`) so normalization is never silent. Charts with English or missing keys remain byte-for-byte unchanged with zero new flags.
3. **`{define}` custom chord shapes (`EDT-11`):**
   - Pure parser `src/client/music/instruments/guitar/define.ts` parses standard 6-string ChordPro `{define: <name> [base-fret <N>] frets <f1>.. <f6> [fingers <g1>.. <g6>]}` directives—and SongBook's legacy positional form `{define: <name> <base-fret> <f1>.. <f6>}`—directly from `ParsedChart.directives` (keeping `ParsedChart` shape and all 20 frozen B1.1 oracle fixtures 100% intact).
   - Selector policy: honors `{define: ...}` (`selector === null`) and `{define-guitar: ...}` (`selector.toLowerCase() === 'guitar'`); silently ignores other instrument selectors (`{define-ukulele: ...}`, `{define-piano: ...}`) without flagging them as malformed.
   - Follows ChordPro spec: `base-fret` defaults to `1` (`base-fret 0` normalizes to `1`; rejects `< 0` or `> 20`); `x`/`X`/`-`/`-1` = muted (`-1`); `0` = open string (`0`, even when `base-fret > 1`); positive relative fret `k >= 1` maps to absolute fret `baseFret + (k - 1)` when `base-fret` is explicit, or direct fret when `base-fret` is omitted (auto-lifting `baseFret = minPositiveFret` if `maxFret > 5`). Enforces strict 5-row SVG fretboard bounds: for every fretted string (`fret > 0`), `fret >= baseFret && fret <= baseFret + 4` and `fret <= 24` (rejecting out-of-bounds shapes cleanly without clipping).
   - Later `{define}` directives for the same chord override earlier ones.
   - Integrated into `guitar.diagram(sounding, { capo, regionKey, customChords })`: matches the fingered `shape` chord semantically by `(chromaOf(root), chromaOf(bass), quality.intervals)` when recognized (so `GM7`/`Gmaj7`/`GΔ7` and `F#`/`Gb` match enharmonically), falling back to ASCII-normalized exact string match when `quality === null` (supporting custom/unusual suffixes). Overrides built-in voicings with `source: 'custom'` and falls back to built-in shapes when no custom definition matches.
   - Wired cleanly by callers (`SongView`, `PerformanceView`, `ChordPalette.vue`) via `extractChordDefinitions(parsed)` (keeping `layout-chart.ts` 100% instrument-agnostic per `AGENTS.md`). `GuitarChordDiagram.vue` displays a subtle `'Custom shape'` caption (`ChordDiagramPopover.vue` uses `min-h-36` instead of `h-36 overflow-hidden` so captions never clip).
   - Malformed `{define}` directives surface a calm inline warning in Source mode via `chartProblems` (`src/client/editor/source/lint.ts`, widening `ChartProblem['code']` to `ChartIssue['code'] | 'invalidDefine'`).
4. **`{chorus}` recall expansion (`EDT-11`):**
   - In `layoutChart`, whenever a `{start_of_chorus}…{end_of_chorus}` (`{soc}…{eoc}`) section closes with non-spacer content, record its laid-out lines and label as `lastChorus`.
   - When a standalone `{chorus}` or `{chorus: Custom Label}` directive line appears **outside any open section** (`line.section === null`) and `lastChorus !== null`, emit a full chorus `LayoutBlock` (`kind: 'chorus'`, `label: directive.value || lastChorus.label`, `recalled: true`, `lines: lastChorus.lines`) instead of a stub line.
   - Bounded by `MAX_CHORUS_RECALLS = 32`; falls back cleanly to `{ kind: 'chorusRecall', label }` when no preceding chorus exists (preserving `directives-unknown.chordpro`), when inside any open section (preventing self-recursion inside a chorus and preventing splitting a Verse card into two duplicate-headed cards), or above the recall cap.
   - Expanded chorus chords honor active transposition, capo, display mode, and notation, remain tappable for diagrams, appear in `SongMapRibbon` / Performance sections drawer, print cleanly in `PrintView`, and export in `plainText`, while canonical ChordPro keeps the single `{chorus}` directive untouched.
5. **Pre-lyric `{comment}` setup banner (`EDT-11`):**
   - Move pure, dependency-free `parseCommentSectionHeading` (and `SECTION_COMMENT_RE`) into `src/client/music/source/section-heading.ts` (re-exported from `@/music/light`, `@/music`, and `src/client/library/section-map.ts`) so `layout-chart.ts` satisfies the `src/client/music/**` ESLint import boundary.
   - In `layoutChart`, consecutive leading `{comment}` / `{c}` / `{ci}` / `{cb}` / `{highlight}` directives appearing strictly before any lyric, section, literal, unreadable, or `parseCommentSectionHeading` line are grouped into a leading `LayoutBlock` with `kind: null, label: null, setup: true` (using a dedicated `setup: true` flag rather than `kind: 'setup'` so it never collides with a user-authored `{start_of_setup}` section).
   - `ChartView.vue` renders `block.setup === true` as `<aside data-testid="chart-setup-banner">` using existing AA-verified tokens (`border-border`, `bg-raised`, `border-l-2 border-bridge`), omitted from `SongMapRibbon` (`sectionHeading` returns `null`), styled in `src/client/styles/print.css` with matching block margins / `break-inside: avoid`, measured accurately by `estimatePrintBlockHeightPt`, and preserved cleanly in `plainText` export.
6. **`{soh}…{eoh}` vocal cues (`EDT-11`):**
   - Register `soh` → `start_of_harmony` and `eoh` → `end_of_harmony` in `parse/tag.ts` (`SHORT_FORMS`), `parse/directives.ts` (`ALIASES`), and `import/detect.ts` (`DIRECTIVE_NAMES`).
   - **Standalone vs. inline SongBook compatibility (Round 2):**
     - In `directives.ts`, selector-qualified `{soh-Female}` / `{eoh-Female}` (`selector !== null`) classify as `{ kind: 'kept', known: true }` (never opening/closing sections).
     - In `parse-chart.ts`, `start_of_harmony` / `end_of_harmony` act as vocal-cue block delimiters **only when the directive stands alone on its line** (`view.onlyTags && view.tags.length === 1` with whitespace-only surroundings). Inline pairs on a lyric line (e.g., `[G]Sing {soh}(Louder){eoh} now`, multiple pairs on one line, or `{soh #00FF00}Green{eoh}`) stay `kind: 'kept'` directives inside `lyricTokens` and **never** push `ChartSection` rows or emit `sectionMismatch`; `layoutChart` preserves their inner lyric text cleanly (optionally tagging segments between inline `{soh}…{eoh}` with `highlighted: true` for subtle inline emphasis).
     - Standalone `{soh #00FF00}` hex color values (`/^#[0-9a-f]{3,8}$/i`) are treated as `label: null` instead of rendering `#00FF00` as a badge heading.
   - **Top-level standalone `{soh}…{eoh}`:** parsed as a `ChartSection` (`kind: 'harmony'`), rendered as a vocal-cue section card (`data-testid="chart-section-card"` + `data-section="harmony"`, inheriting all print card rules cleanly), supported in `SectionsPanel` and `SongMapRibbon` (`Voc` chip).
   - **Nested standalone `{soh}…{eoh}` inside Verse/Chorus/Bridge:** tracked via `openHarmony` in `parseChart` without closing the enclosing parent section or triggering false `sectionMismatch` warnings (unclosed/mismatched standalone `{soh}`/`{eoh}` still emit `sectionMismatch`). Laid out as `{ kind: 'vocalCue', label, lines }` inside the enclosing section's `LayoutBlock` (with `closeBlock()` flushing any unclosed nested `vocalCue` buffer so lyrics are never dropped) and rendered as an indented callout (`data-testid="chart-vocal-cue"`) via a small shared `ChartLyricLine.vue` component so chords inside vocal cues stay tappable, transposed, and notation-converted.
7. **Visual / Source editor round-trip safety (`EDT-11`):**
   - In `src/client/editor/visual/project.ts`:
     - `{define: ...}` (`selector === null` or `selector.toLowerCase() === 'guitar'`) maps to `{ role: 'meta', label: null, kind: 'define' }` (`hasCustom` stays `false`) so charts with custom chord shapes open directly in Visual mode without triggering the unsupported-directive warning.
     - `{chorus}` maps to `{ role: 'note', label: null, kind: 'chorusRecall' }` (`hasCustom = false`).
     - Pre-lyric `{comment}` continues mapping to `{ role: 'note', label: null, kind: null }` (`hasCustom = false`).
     - Top-level standalone `{soh}…{eoh}` maps to `sectionStart` / `sectionEnd` (`kind: 'harmony'`, inner lines editable `lyric` blocks).
     - Nested standalone `{soh}…{eoh}` inside another section maps to `{ role: 'note', label: null, kind: 'vocalCue' }` — keeping `label: null` so it never trips `isCommentSection` in `guard.ts`, `section-cards.ts`, or `views.ts`, keeping the enclosing section card unbroken and inner vocal-cue lyrics editable.
   - `views.ts` adds `harmony: 'section.harmony'` to `HEADINGS` and checks `kind` (`'define'` → `Custom chord`, `'chorusRecall'` → `Chorus recall`, `'vocalCue'` → `Vocal cue`) when `label === null` to render descriptive titles on locked blocks while keeping raw source bytes visible and immutable.
   - All new directives round-trip **byte-for-byte** (`blocksText(project(src)) === src`) across Visual ↔ Source mode switches.

### Explicit Exclusions (No Scope Creep)
- No algorithmic guitar voicing generator/ranker, chord substitutions, or Ukulele/Bass adapters (Slice E5).
- No Spanish UI translation catalog (`es.ts`) or app-language switcher (Slice E6).
- No `{new_song}` multi-song importer split or mobile Source quick-insert bar (Slice E7).
- No D1 or Dexie schema version migrations (Milestone F).
- No OCR / PDF text extraction (Milestone G).
- No Solfège-to-English *chord body* rewriting during import (canonical English storage + Solfège **key** import normalization + explicit handling of unsupported notation).

---

## 2. Architecture & Module Boundaries

All existing boundaries in `AGENTS.md`, `eslint.config.ts`, `lint/boundaries.ts`, `scripts/bundle-checks.ts`, `tests/unit/build/styles.test.ts`, and `tests/unit/music/parse-oracle.test.ts` remain intact:
- **ESLint & light-bundle isolation:**
  - `src/client/music/source/notation-types.ts` (zero imports): `NOTATION_SYSTEMS`, `NotationSystem`, `formatKeyLabelInNotation(englishKey, notation)`.
  - `src/client/music/source/section-heading.ts` (zero imports): `SECTION_COMMENT_RE`, `parseCommentSectionHeading`.
  - `src/client/music/source/key-grammar.ts` (zero imports): `KEY_VALUE`, `isKeyValue`, `normalizeSolfegeKey`.
  - `src/client/music/light.ts` exports `NOTATION_SYSTEMS`, `NotationSystem`, `formatKeyLabelInNotation`, `parseCommentSectionHeading`, `normalizeSolfegeKey`, and `scanSource` (zero parser or Tonal reach).
  - `src/client/music/index.ts` exports `NOTATION_SYSTEMS`, `NotationSystem`, `formatKeyLabelInNotation`, `formatChordInNotation`, `formatKeyInNotation`, `NotationFormatResult`, `parseCommentSectionHeading`, `normalizeSolfegeKey`, `parseDefineDirective`, `extractChordDefinitions`, `analyzeChordForCustom`, `CustomChordDefinition`, `ParseDefineResult`.
  - `ChartView.vue` and `ChartLyricLine.vue` keep `@/music` imports strictly `import type` so `PerformanceView` and `PrintView` remain in `LIGHT_SCREENS` with zero static heavy-engine imports.
  - `layout-chart.ts` stays 100% instrument-agnostic (never imports from `instruments/guitar/`).
- **Frozen parser oracle preserved:** `ParsedChart` top-level shape and all 20 frozen `tests/fixtures/chordpro/parsed/*.json` snapshots remain untouched.
- **Stylesheet & Print contract preserved:** `src/client/styles/main.css` stays untouched; `src/client/styles/print.css` adds layout/pagination rules strictly outside the 40-token OKLCH blocks tested by `styles.test.ts`.
- **Copy & lint integrity:** All new UI strings live in `proposed` inside `src/client/copy/en.ts` under `// Slice E4: Notation systems & ChordPro directives (MUS-10, EDT-11)` following `COPY.md` (curly apostrophes `’`, real ellipsis `…`, calm plainspoken tone, zero bare strings in templates, zero `v-html`, strict TypeScript, zero `any`).

### Planned File Changes

| Area | New Files | Modified Files |
| --- | --- | --- |
| Light music primitives (`@/music/light`) | `src/client/music/source/notation-types.ts`, `src/client/music/source/section-heading.ts` | `src/client/music/source/key-grammar.ts`, `src/client/music/light.ts` |
| Full music engine (`@/music`) | `src/client/music/theory/notation.ts`, `src/client/music/instruments/guitar/define.ts` | `src/client/music/index.ts`, `src/client/music/parse/tag.ts`, `src/client/music/parse/directives.ts`, `src/client/music/parse/parse-chart.ts`, `src/client/music/layout/layout-chart.ts`, `src/client/music/instruments/types.ts`, `src/client/music/instruments/guitar/adapter.ts` |
| Import, export, section-map & print logic | — | `src/client/import/detect.ts`, `src/client/import/convert.ts`, `src/client/components/library/ImportCard.vue`, `src/client/export/plain-text.ts`, `src/client/library/section-map.ts`, `src/client/print/layout.ts`, `src/client/print/prepare.ts`, `src/client/styles/print.css` |
| Preferences, Next-Up & chord selection | — | `src/client/db/library/preferences.ts`, `src/client/performance/next-up.ts`, `src/client/performance/chord-selection.ts` |
| Visual & Source editor round-trip + lint | — | `src/client/editor/visual/project.ts`, `src/client/editor/visual/views.ts`, `src/client/editor/source/lint.ts` |
| UI components & views | `src/client/components/music/ChartLyricLine.vue` | `src/client/components/music/ChartView.vue`, `src/client/components/music/GuitarChordDiagram.vue`, `src/client/components/music/ChordDiagramPopover.vue`, `src/client/components/editor/ChordPalette.vue`, `src/client/components/performance/PerformanceDisplayDialog.vue`, `src/client/views/SettingsView.vue`, `src/client/views/SongView.vue`, `src/client/views/PerformanceView.vue`, `src/client/views/PrintView.vue`, `src/client/views/ChartEditorView.vue` |
| Copy, version, docs & lean tests | `tests/unit/music/e4-notation-directives.test.ts`, `tests/component/e4-notation-directives-ui.test.ts` | `package.json` (`1.5.0`), `src/client/copy/en.ts`, `README.md`, `docs/device-verification.md` (Section O), `tests/e2e/editor.spec.ts`, `tests/e2e/setlists-performance.spec.ts` |

---

## 3. Detailed Technical Design

### 3.1 Notation Formatting (`src/client/music/theory/notation.ts` & `source/notation-types.ts`)

```ts
export interface NotationFormatResult {
  readonly text: string
  readonly fallback: 'none' | 'needsKey' | 'unsupportedQuality'
}
export function formatChordInNotation(
  sounding: ChordSymbol,
  shape: ChordSymbol | null,
  regionKey: MusicKey | null,
  notation: NotationSystem,
  options?: { readonly unchanged?: boolean },
): NotationFormatResult
export function formatKeyInNotation(key: MusicKey, notation: NotationSystem): string
export function formatKeyLabelInNotation(englishKey: string, notation: NotationSystem): string
```

- **Pitch-name systems (`english`, `solfege`, `german`)** format `shown = shape ?? sounding` (so guitar capo shows the fingered shape):
  - `english`: returns `sounding.raw` verbatim when `unchanged`, else `chordText(shown, shown.root, shown.bass)`.
  - `solfege`: maps `C→Do, D→Re, E→Mi, F→Fa, G→Sol, A→La, B→Si` on both root and slash bass, preserving accidental style (`#`/`b` or `♯`/`♭`) and exact suffix/slash separator (`D/F#` → `Re/Fa#`, `Bbmaj7` → `Sibmaj7`, `F♯m7` → `Fa♯m7`).
  - `german`: maps `B→H`, `Bb→B`, `B#→H#`, `Bbb→Bb` (preserving Unicode style `H♯` / `B`) on both root and slash bass; all other letters stay unchanged (`G/B` → `G/H`, `Bm7` → `Hm7`, `F/Bb` → `F/B`).
- **Key-relative systems (`nashville`, `roman`)** compute scale degrees from `(sounding, regionKey)` (mathematically invariant under capo):
  - If `regionKey === null`, returns `{ text: chordText(shown, shown.root, shown.bass), fallback: 'needsKey' }`.
  - **Degree resolution (all 12 major & 12 minor keys):**
    - Semitone offset `delta = (chromaOf(note) - chromaOf(regionKey.tonic) + 12) % 12`.
    - Major key diatonic table: `{ 0: '1', 2: '2', 4: '3', 5: '4', 7: '5', 9: '6', 11: '7' }`.
    - Minor key tonic-centered diatonic/harmonic/melodic table (parallel-major interval reference, documented clearly in `README.md`): `{ 0: '1', 2: '2', 3: 'b3', 5: '4', 7: '5', 8: 'b6', 9: '6', 10: 'b7', 11: '7' }`.
    - Diatonic pitch classes ALWAYS resolve directly to their clean scale degree (preventing `#3` when a chart in `Gb` writes `B` instead of `Cb`, or `b1` when a chart in `F#` writes `F` instead of `E#`).
    - Non-diatonic chromatic semitones inspect the 7-letter diatonic step from `regionKey.tonic` compared against the **parallel-major** scale semitones `[0, 2, 4, 5, 7, 9, 11]` (so `C#` = semitone `4` in `A minor` cleanly resolves to `3`, not `#3`, and `#4` vs `b5` distinguishes `C#` vs `Db` in `G major`), falling back to canonical chromatic degrees (`1, b2, 2, b3, 3, 4, #4, 5, b6, 6, b7, 7`) if `|accidentalDelta| > 1`.
  - **Nashville formatting:**
    - Degree + suffix + optional `/${bassDegree}` (e.g. in `G major`: `G`→`1`, `Am`→`2m`, `Bm7`→`3m7`, `C`→`4`, `D/F#`→`5/7`, `Em`→`6m`, `F#dim`→`7dim`; in `A minor`: `Am`→`1m`, `Bdim`→`2dim`, `C`→`b3`, `Dm`→`4m`, `Em`→`5m`, `E`→`5`, `F`→`b6`, `G`→`b7`).
    - Leading numeric tokens on the suffix (`7`, `9`, `11`, `13`, `6`, `6/9`, `5`, `2`, `4`) render with Unicode superscripts (`5⁷`, `1⁷/3`, `4⁶/⁹`, `5⁷sus4`, `1⁵`) to eliminate digit collision (`57` / `17/3`), while letter-prefixed suffixes (`2m7`, `1maj7`, `4add9`, `5sus4`) stay plain.
  - **Roman numeral formatting (Round 2 slash-bass fix):**
    - If `sounding.quality === null`, returns `{ text: chordText(shown, shown.root, shown.bass), fallback: 'unsupportedQuality' }`.
    - Classifies chord quality from `sounding.quality.intervals`:
      - Half-diminished (`3m` + `5d` + `7m`): lowercase numeral + `ø7` → `F#m7b5` in `G` = `viiø7`.
      - Diminished 7th (`3m` + `5d` + `7d`): lowercase numeral + `°7` → `F#dim7` in `G` = `vii°7`.
      - Diminished triad (`3m` + `5d`): lowercase numeral + `°` → `F#dim` in `G` = `vii°`, `Bdim` in `Am` = `ii°`.
      - Minor (`3m`, no `5d`): lowercase numeral + suffix with leading minor token (`m`/`min`/`mi`/`-`) stripped → `Am` in `G` = `ii`, `Am7` = `ii7`, `Em9` = `vi9`, `Am` in `Am` = `i`, `Dm7` in `Am` = `iv7`.
      - Augmented (`3M` + `5A`): uppercase numeral + `+` (preserving extensions) → `Caug` in `C` = `I+`, `Caug7` = `I+7`.
      - Major / dominant / sus / power: uppercase numeral + suffix (stripping bare redundant `'maj'` only) → `G` = `I`, `Gmaj7` = `Imaj7`, `D7` = `V7`, `Dsus4` = `Vsus4`, `Cadd9` = `IVadd9`, `C` in `Am` = `bIII`, `F` in `Am` = `bVI`, `G` in `Am` = `bVII`, `E7` in `Am` = `V7`.
    - **Slash bass in Roman uses Arabic scale degrees (`1..7` with `b`/`#`)** so inversions are never misread as secondary dominants (`V/VII`): `D/F#` in `G` → `V/7`, `G/B` → `I/3`, `C/E` → `IV/6`, `Am/G` in `Am` → `i/b7`. When the chord suffix before `/` ends in a digit (e.g., `D7/F#`), that trailing extension digit uses Unicode superscript (`V⁷/7`) so it never collides visually with `/7`.
  - **Key display formatting (`formatKeyInNotation` / `formatKeyLabelInNotation`):**
    - `english`: `G`, `Bbm`, `F#m`.
    - `solfege`: `Sol`, `Sibm`, `Fa#m`.
    - `german`: `G`, `Bm`, `H`, `Hm`.
    - `nashville` / `roman`: English tonic pitch (`G`, `Em`, `Bb`) because the musician must know which pitch equals `1` / `I`.

### 3.2 Solfège Key Import Normalization (`key-grammar.ts`, `detect.ts`, `convert.ts`, `ImportCard.vue`)

- `normalizeSolfegeKey(raw: string): string | null`:
  - Accepts Solfège syllables `Do`, `Re`, `Mi`, `Fa`, `Sol`, `La`, `Si` (case-insensitive) + optional accidental (`#`, `b`, `♯`, `♭`, or Spanish `sostenido` / `bemol`) + optional mode suffix (`m`, `min`, `minor`, `menor`, `-` for minor; `maj`, `major`, `mayor`, uppercase `M` for major). Strictly full-string anchored so words like `Solitude` or `Dominant` return `null`.
  - Returns canonical ASCII English key (`G`, `Am`, `Bb`, `F#m`, `C#m`, `Eb`, `Bbm`, etc.) or `null`.
- `normalizeOnSongKeyValue(raw: string)` checks `KEY_VALUE` first, then `normalizeSolfegeKey(candidate)`.
- In `convert(text, 'chordpro')`: uses `scanSource(text)` (exported from `@/music/light`) to inspect `field === 'key'` directives (skipping literal blocks and `#` comments). Whenever a key value fails `KEY_VALUE` and matches `normalizeSolfegeKey`, rewrites ONLY `[valueStart, valueEnd]` in reverse offset order and pushes `{ line: field.line + 1, code: 'keyNormalized' }` (mapped in `ImportCard.vue` to `t('import.flag.keyNormalized')`). Charts without Solfège keys return `text` byte-for-byte untouched with zero new flags.

### 3.3 `{define}` Custom Chord Definitions (`instruments/guitar/define.ts`)

```ts
export interface CustomChordDefinition {
  readonly name: string
  readonly normalizedName: string
  readonly semantic: {
    readonly rootChroma: number
    readonly bassChroma: number | null
    readonly intervalsKey: string | null
  } | null
  readonly frets: Frets
  readonly baseFret: number
  readonly fingers: readonly number[] | null
  readonly line: number
}
export type ParseDefineResult =
  | { readonly ok: true; readonly definition: CustomChordDefinition }
  | { readonly ok: false; readonly reason: 'syntax' | 'strings' | 'frets' | 'span' }
```

- Accepts standard ChordPro `{define: <name> [base-fret <N>] frets <f1>.. <f6> [fingers <g1>.. <g6>]}` and SongBook positional `{define: <name> <base-fret> <f1>.. <f6>}`.
- `extractChordDefinitions(parsed)` reads directives where `name === 'define'` and `selector === null || selector.toLowerCase() === 'guitar'` (silently ignoring non-guitar selectors like `define-ukulele`). Later valid definitions for the same chord override earlier ones.
- Bounds validation: `base-fret 0` normalizes to `1`; rejects `baseFret < 0 || baseFret > 20`; for every fretted string (`fret > 0`), requires `fret >= baseFret && fret <= baseFret + 4 && fret <= 24`.
- `InstrumentContext` adds optional `readonly customChords?: readonly CustomChordDefinition[]`; `GuitarDiagram.source` widens to `'open' | 'movable' | 'slash' | 'custom'`.
- `guitar.diagram(sounding, { capo, regionKey, customChords })`:
  - Computes `shape = shapeChord(sounding, capo, regionKey)` and checks `customChords` BEFORE `sounding.quality === null` rejection:
    1. Semantic match when both `shape.quality !== null` and `def.semantic?.intervalsKey !== null`: compares `rootChroma`, `bassChroma`, and `intervalsKey` (so `GM7`/`Gmaj7`/`GΔ7` and `F#`/`Gb` match).
    2. Canonical ASCII string match (`${shape.root}${toAscii(shape.suffix)}${shape.bass ? '/' + shape.bass : ''}`) for custom/unrecognized qualities.
  - Returns `{ status: 'ok', frets, baseFret, barre: null, source: 'custom', capo, shape }`, or falls back to built-in `lookup(shape)`.
- Export `analyzeChordForCustom(name, customChords)` (or check `analyzeToken` inside `ChordPalette.vue` via a helper on `@/music`) so custom `{define}` chords with non-standard qualities preview in `ChordPalette.vue`.

### 3.4 `{chorus}` Expansion, Setup Banner & `{soh}…{eoh}` (`parse-chart.ts`, `layout-chart.ts`, `ChartView.vue`, `ChartLyricLine.vue`)

- **`parse-chart.ts`:**
  - `tag.ts` & `directives.ts`: `soh` → `start_of_harmony`, `eoh` → `end_of_harmony`; selector-qualified `{soh-*}` / `{eoh-*}` classify as `{ kind: 'kept', known: true }`.
  - `addDirective` receives `standalone: boolean` (`view.onlyTags && view.tags.length === 1` with whitespace-only surroundings). `start_of_harmony` / `end_of_harmony` open/close sections or `openHarmony` **only when `standalone === true`**; inline occurrences on lyric lines stay `kind: 'kept'` directives inside `lyricTokens` and never touch `sections`, `openSection`, or `openHarmony`.
  - Standalone `{soh #rrggbb}` strips hex-color values (`/^#[0-9a-f]{3,8}$/i`) to `label: null`.
  - Standalone nested `{soh}…{eoh}` inside an open non-harmony section toggles `builder.openHarmony` without closing `builder.openSection`; invalid nesting/unclosed nested `{soh}` emits `sectionMismatch`.
- **`layout-chart.ts`** (pure, instrument-agnostic):
  - `DisplayOptions` adds `readonly notation?: NotationSystem`.
  - `LayoutBlock` adds optional `readonly recalled?: boolean` and `readonly setup?: boolean`.
  - `Segment` adds optional `readonly highlighted?: boolean` (for inline `{soh}…{eoh}` highlight spans on lyric lines).
  - `LayoutLine` adds `| { readonly kind: 'vocalCue'; readonly label: string | null; readonly lines: readonly LayoutLine[] }`.
  - `ChartLayout` adds `readonly notation: NotationSystem`.
  - `ChartNotice` adds `'notationNeedsKey' | 'notationUnsupportedQuality'`.
  - **Pre-lyric setup banner:** Leading standalone comment directives strictly before any body line (lyric, section, literal, unreadable, or `parseCommentSectionHeading`) emit `{ kind: null, label: null, setup: true, lines }`.
  - **`{chorus}` recall expansion:** Only expands standalone `{chorus}` / `{chorus: Label}` outside any section (`line.section === null`) when `lastChorus !== null` and `recallCount < 32`, emitting `{ kind: 'chorus', label, recalled: true, lines: lastChorus.lines }`. Inside a section or with no prior chorus, emits `{ kind: 'chorusRecall', label }`.
  - **Nested `{soh}…{eoh}`:** Inside a non-harmony section, buffers lines between standalone `{soh}` and `{eoh}` into `{ kind: 'vocalCue', label, lines }`, flushing any unclosed buffer inside `closeBlock()` so no lyrics are ever dropped.
- **`ChartView.vue` & `ChartLyricLine.vue`** (strictly `import type` from `@/music`):
  - `ChartLyricLine.vue` renders lyric items, chord buttons/spans (with dotted underline on `asWritten` when `layout.changed || layout.notation !== 'english'`), and subtle inline highlight styling when `segment.highlighted === true`.
  - `ChartView.vue` renders `block.setup === true` as `<aside data-testid="chart-setup-banner">`, top-level `block.kind === 'harmony'` as a vocal-cue card keeping `data-testid="chart-section-card"` and `data-section="harmony"`, nested `line.kind === 'vocalCue'` as `<aside data-testid="chart-vocal-cue">` reusing `<ChartLyricLine>`, and recalled chorus cards with `data-recalled="true"`.
  - `src/client/styles/print.css` styles `> aside` / `[data-testid='chart-setup-banner']` and `[data-testid='chart-vocal-cue']` with inter-block margins, print padding, and `break-inside: avoid` (strictly outside the 40-token OKLCH blocks verified by `styles.test.ts`).
  - `src/client/print/layout.ts` extends `PrintLineLike` with optional `lines`/`label` and recursively sums nested `vocalCue` heights in `estimatePrintBlockHeightPt`, plus adds optional `notation` to `parseSinglePrintQuery` / `buildSinglePrintQuery` and `parseSetlistPrintQuery` / `buildSetlistPrintQuery`.

### 3.5 Visual / Source Editor Round-Trip (`project.ts`, `views.ts`, `lint.ts`)

- `project.ts`:
  - `roleOf`: `{define}` (`selector === null || selector.toLowerCase() === 'guitar'`) returns `'meta'` (non-custom, `hasCustom = false`).
  - `keptLine`: returns `{ role: 'meta', label: null, kind: 'define' }` for `{define}`, `{ role: 'note', label: null, kind: 'chorusRecall' }` for `{chorus}`, and `{ role: 'note', label: null, kind: 'vocalCue' }` for nested standalone `{soh}`/`{eoh}` inside non-harmony sections (`label: null` prevents tripping `isCommentSection` in `guard.ts`, `section-cards.ts`, and `views.ts`). Top-level standalone `{soh}`/`{eoh}` remain `sectionStart`/`sectionEnd` with `kind: 'harmony'`.
- `views.ts`:
  - `HEADINGS` adds `harmony: 'section.harmony'`.
  - `keptView` maps `kind === 'define'` → `t('editor.role.define')`, `kind === 'chorusRecall'` → `t('editor.role.chorusRecall')`, and `kind === 'vocalCue'` → `t('section.harmony')` when `label === null`, while keeping raw bytes visible and immutable.
- `lint.ts`:
  - Widen `ChartProblem['code']` to `ChartIssue['code'] | 'invalidDefine'` and emit `'warning'` diagnostics for `extractChordDefinitions(parsed).invalid` using `t('lint.invalidDefine')`.

### 3.6 UI Surfaces, Popover & Voice (`COPY.md`)

- **Settings (`SettingsView.vue`):** **Chord notation** row (`<NativeSelect data-testid="settings-notation" class="min-h-11 sm:w-56">`) disabled while `readiness.resuming`.
- **Song View (`SongView.vue`):** Caches `parsedChart` and computes `layout` + `customChords` reactively; displays `song-notation` `<NativeSelect>` in a responsive wrapping flex row (`min-h-11` targets at `390px`, disabled while `readiness.resuming`); formats `song-key-pill` via light `formatKeyLabelInNotation` (falling back seamlessly before lazy `@/music` loads); closes `activeChord` when notation changes.
- **Performance Mode (`PerformanceView.vue`, `PerformanceDisplayDialog.vue`, `next-up.ts`):** Adds `Chord notation` `<NativeSelect data-testid="perf-notation">` in Display Dialog; separates canonical `soundingKeyLabel` (for `PerformanceKeyDialog` select & `onApplyToSetlist`) from display-formatted `soundingKeyDisplay` / `shapeKeyDisplay` and `NextUpInfo` key badge; passes `customChords` to `buildChordDiagramSelection`; closes `activeChord` when notation changes.
- **Chord Diagram Popover (`ChordDiagramPopover.vue` & `chord-selection.ts`):**
  - Replaces `h-36 overflow-hidden` on diagram wrapper with `min-h-36` so `Custom shape` and capo captions never clip.
  - `ChordDiagramSelection` carries `displayText` (guitar/chart notation), `soundingDisplayText` (sounding chord in active notation), and canonical English `soundingText`: Piano tab displays `soundingDisplayText ?? displayText` with `Sounds {chord}` subtitle when canonical `soundingText` differs; Guitar tab displays `displayText` with `Sounds {chord} · Capo {fret}` (capo > 0) or `Sounds {chord}` (when `displayText !== soundingText`).
- **Print Preview (`PrintView.vue`, `print/prepare.ts`, `print/layout.ts`):** Adds print-session `Notation` `<NativeSelect data-testid="print-notation">` initialized from URL `?notation=` or saved `'notation'` preference, serialized into `safariPrintHref` for iOS standalone PWA handoff; keeps canonical English `soundingKeyLabel` for key select / query params while formatting printed badges, Floor Sheet keys, and Booklet TOC keys via `soundingKeyDisplay` / `shapeKeyDisplay`; handles `notationNeedsKey` and `notationUnsupportedQuality` in `PrintView.vue` notices.
- **Chart Editor (`ChartEditorView.vue` & `ChordPalette.vue`):** Preview renders with active `'notation'` preference while Visual/Source keep canonical English; `ChordPalette.vue` passes `extractChordDefinitions(parsed).definitions` to `guitar.diagram` (and supports custom-defined non-standard qualities).
- **Approved `COPY.md` voice strings (`src/client/copy/en.ts`):**
  - `settings.notation`: `'Chord notation'`
  - `settings.notationHelp`: `'Choose how chords appear on your charts. Your saved charts always stay in English.'`
  - `chart.setupBanner`: `'Notes'`
  - `section.harmony`: `'Vocal cue'`
  - `diagram.guitar.customShape`: `'Custom shape'`
  - `diagram.popover.soundingOnly`: `'Sounds {chord}'`
  - `chart.notationNeedsKey`: `'Add a key to view chords in {notation}. Chords are shown in English for now.'`
  - `chart.notationUnsupportedQuality`: `'Some chords can’t be shown as Roman numerals, so they stay in English.'`
  - `lint.invalidDefine`: `'This custom chord definition can’t be read. Check the fret numbers.'`
  - `import.flag.keyNormalized`: `'A Solfège key was converted to English so transposition and notation switching work.'`

---

## 4. Lean Test Plan

1. **Unit tests (`tests/unit/music/e4-notation-directives.test.ts` — 1 consolidated file):**
   - All 12 major + 12 minor keys across `english`, `solfege`, `german`, `nashville`, and `roman`, including enharmonics (`Gb`/`F#`/`Cb`/`E#`, minor chromatic `C#` in `Am` → `3`), Roman Arabic slash bass (`V/7`, `I/3`, `V⁷/7`, `i/b7`), Nashville superscripted leading digits (`5⁷`, `1⁷/3`, `4⁶/⁹`), capo invariance, and explicit fallbacks (`notationNeedsKey`, `notationUnsupportedQuality`, `keptAsWritten` on solfège-written charts & bracket words).
   - Solfège key import normalization (OnSong `Key: Sol`, `Key: [Lam]`, `Key: Si bemol`, `Key: Fa sostenido menor`, ChordPro `{key: Sol}` + `'keyNormalized'` flag, negative guards like `Key: Solitude`, byte-for-byte preservation on English ChordPro).
   - `{define}` parsing (standard `base-fret`/`frets`/`fingers`, `base-fret 0` → `1`, SongBook positional form, `-guitar` vs ignored `-ukulele` selector, override precedence, strict 5-row SVG bounds `fret <= baseFret + 4`), enharmonic/quality-interval matching in `guitar.diagram` (`source: 'custom'`), and `chartProblems` `'invalidDefine'` warning.
   - `{chorus}` recall expansion (basic recall, custom label, transposed/notated/capo recall, fallback when no prior chorus or inside an open section, 32-recall cap).
   - Pre-lyric `{comment}` setup banner (`setup: true`, exclusion of `{c: Verse 1}` section headings & mid-song comments, non-collision with `{start_of_setup}`, Song Map omission).
   - `{soh}…{eoh}` standalone top-level section, standalone nested vocal cue (including unclosed flush), hex-color `{soh #00FF00}`, selector `{soh-Female}`, and SongBook multi-pair inline line (`[G]Sing {soh}(Louder){eoh} {soh #00FF00}now{eoh}`).
   - Visual/Source projection & round-trip (`blocksText(project(src)) === src`, `hasCustom === false`, locked titles for `{define}`/`{chorus}`/nested `{soh}`, `readSections` non-malformed), print query `notation` round-trip, and `estimatePrintBlockHeightPt` for `vocalCue`.
   - Preference schema validation (`'notation'` in `PREFERENCE_SCHEMAS` / `PREFERENCE_DEFAULTS` / `BACKUP_PREFERENCE_KEYS`) and `buildNextUpInfo` notation formatting.
2. **Component tests (`tests/component/e4-notation-directives-ui.test.ts` — 1 consolidated file):**
   - `ChartView` renders setup banner, expanded `{chorus}`, top-level & nested `{soh}…{eoh}`, inline `{soh}` highlight, dotted underline under non-English notation, and `notationNeedsKey` / `notationUnsupportedQuality` notices.
   - `GuitarChordDiagram` & `ChordDiagramPopover` render unclipped `{define}` `Custom shape` caption and Guitar/Piano notation titles & sounding subtitles.
   - `SettingsView`, `SongView`, `PerformanceDisplayDialog`, and `PrintView` notation switchers persist/apply cleanly without mutating canonical Dexie arrangement source or `keyOverride`.
3. **Playwright E2E tests (appended to existing `tests/e2e/editor.spec.ts` and `tests/e2e/setlists-performance.spec.ts`):**
   - Switch notation across English → Solfège → German → Nashville → Roman on Song View & Performance Mode, verify live chord updates, untouched canonical source, `{define}` custom chord popover diagram, expanded `{chorus}`, setup banner, and `{soh}…{eoh}` vocal cues.
   - Visual ↔ Source round-trip in Editor with `{define}`, `{chorus}`, pre-lyric `{comment}`, and `{soh}…{eoh}` without spurious unsupported-directive fallback.
4. **Existing test impact check:**
   - All 20 frozen `parse-oracle.test.ts` snapshots remain unchanged and passing.
   - `directives-unknown.chordpro` starts with lyrics on line 10 (no pre-lyric comments) and has no prior chorus before `{chorus: Chorus 2}`, so existing `layout.test.ts` and `parse.test.ts` assertions remain green untouched.
   - Full verification: `pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm build && pnpm test:e2e`.

---

## 5. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Breaking frozen B1.1 `parse-oracle.test.ts` snapshots | Keep `ParsedChart` shape and `define`'s `DirectiveKind` (`'kept'`) unchanged; parse `{define}` from `ParsedChart.directives`; `{soh}`/`{eoh}` are absent from all frozen fixtures. |
| ESLint / `LIGHT_SCREENS` boundary regressions | Place `notation-types.ts`, `section-heading.ts`, and `key-grammar.ts` in zero-dependency `src/client/music/source/`, keep `ChartView`/`ChartLyricLine` type-only from `@/music`, and keep `layout-chart.ts` instrument-agnostic. |
| Canonical key corruption in setlists or print URLs | Separate canonical English `soundingKeyLabel` (storage/select/URL `key`) from display-only `soundingKeyDisplay` / `shapeKeyDisplay`; serialize `notation` explicitly in print query builders. |
| Inline SongBook `{soh}…{eoh}` fragmenting charts | Restrict `{soh}`/`{eoh}` block handling strictly to standalone single-directive lines without selectors; strip `#rrggbb` color labels; keep inline pairs inside lyric tokens. |
| Malformed `{define}` clipping SVG or `{chorus}` blowup | Validate 6 strings, `base-fret 0→1`, `fret <= baseFret + 4` and `<= 24`; cap `{chorus}` expansion at `MAX_CHORUS_RECALLS = 32` and expand only outside open sections. |

---

## 6. Pending `[Human Gate] E4`

After Mini Council approval and green CI, deploy the PR branch to **`preview`** (do **not** merge to `main` or deploy to production) for owner manual verification (also documented in `docs/device-verification.md` Section O):
- [ ] Switch display notation across **English**, **Solfège (`Do Re Mi`)**, **German (`H`)**, **Nashville (`1 4 5`)**, and **Roman (`I IV V`)** in Settings, Song View, Performance Mode, and Print Preview; confirm canonical ChordPro source and setlist key overrides remain English and keyless charts show a clear fallback notice.
- [ ] Import a chart with a Solfège key (`Key: Sol` or `{key: Lam}`) and confirm it normalizes cleanly to canonical English (`G` / `Am`) with a clear import review note.
- [ ] Verify a chart with `{define: ...}` renders the unclipped custom guitar chord diagram (`Custom shape`) when tapped in Song View, Performance Mode, and Editor Chord Palette.
- [ ] Verify `{chorus}` expands the prior chorus body (including under transposition & notation switches), pre-lyric `{comment}` displays as a setup banner, and `{soh}…{eoh}` renders cleanly both top-level and inside a section (and inline SongBook pairs stay intact).
- [ ] Open a chart containing all four directives in the Editor, edit lyrics in Visual mode, switch Visual ↔ Source ↔ Preview, and confirm zero spurious unsupported-directive warning and exact byte-for-byte preservation of directives.
