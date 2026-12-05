# PLAN.md — Slice B1: ChordPro + Tonal music engine

| Field | Value |
| --- | --- |
| Slice | B1 — ChordPro + Tonal music engine (Milestone B, P0). One slice, one Draft PR. |
| Branch | `feat/b1-music-engine`, from `main` at `cef0432` (Milestone A: A1–A3 and `[Human Gate] A3` merged) |
| Authority | `PRD.md` v1.2, `AGENTS.md`, `COPY.md`, Council skill. This plan edits none of them. A1–A3 binding amendments still hold. |
| Revision | 2. Round 1 reviewed rev 1 `36475088…` (Sol 6, Neon 7, Opus 7; all REVISE). Dispositions are in §16. Round 2 reviewed rev 2 `dcc4bb66…` (Sol 7 REVISE, Neon 9 APPROVE, Opus 8 APPROVE). The Plan Gate **escalated at the two-round cap**. On 2026-12-04 the owner approved §17's amendments AM1–AM8 as **binding**, confirmed A7 (bare `2` = add9) and authorised the build. §17 and this row were added after Round 2; §1–§16 are unchanged from the reviewed rev 2. |
| Human Gate | **Not required for B1.** B1 needs no dashboard, live sign-in or physical device. On-device reading checks belong to C1 and Milestone D (§12). |

## 1. Requirements covered

"Partial" means B1 builds the engine part, and the named slice adds the screen, storage or device check.

| ID | B1 delivers | Finished by |
| --- | --- | --- |
| MUS-01 | Parse ChordPro into a structured chart: lyrics, chord anchors, section boundaries, metadata and every directive (known or not). The input text is kept byte-for-byte and never re-serialized | Full |
| MUS-02 | Transpose supported chords through all 12 pitch classes: major/minor keys, accidentals, extended chords, slash bass, mid-chart key changes. Target-key spelling (§4.3). Bracketed text that isn't a recognised chord is never changed and gets a visible warning while transposing | Full (engine + `ChartView` notices) |
| MUS-03 | Capo: shape root = sounding root − capo (mod 12), with the slash bass moved the same way. Sounding key and shape key are reported separately | Full (engine); controls in C1 |
| MUS-04 (partial) | Major/minor scale notes and key-aware suggestions from music-theory rules; pure, never mutates | B3 palette ("keep original chords visible while previewing") |
| MUS-05 | Guitar diagrams from a small, **original**, independently validated voicing collection (standard tuning, common types). Anything else shows "unavailable"; fingerings are never invented | Full (adapter + `GuitarChordDiagram`); B3 places it |
| MUS-06 | Basic piano view: chord tones and bass on a keyboard, with the same chord labels as the chart | Full (adapter + `PianoChordView`) |
| MUS-07 (partial) | Instrument adapters are separate from song harmony; each declares `supportsCapo` (guitar yes, piano no) | B3/C1 (stored preferences, controls) |
| EDT-09 (partial) | `analyzeChord(text)` accepts valid non-diatonic, extended, sus, dim, aug and slash chords for manual entry, and rejects words and cues | B3 |
| EDT-05 (partial) | One layout engine (`layoutChart`) for preview and performance | B3 (preview), C1 (performance) |
| PERF-02 (partial) | Layout binds every chord to the word it sits on, so a chord never wraps away from its lyric | C1 (on-device reading) |
| PERF-07 (partial), AGENTS "Music Engine Rules" | Display transposition and capo are projections. The canonical source changes only through `transposeSource`, which a later slice calls for an explicit "save as new arrangement" | C1 |
| PRD §6.2 | Documented directive ↔ metadata mapping (§3.4) for B2's indexed fields | B2 (writes them) |

PRD B1 exit criteria → tests (§11):

| Exit criterion | Covered by |
| --- | --- |
| Fixtures for all 12 transpositions | T5 (24 hand-written key tables + modulation), T11 (hand-written golden outputs) |
| Slash chords | T4, T5, T6, T8, T9 |
| Capo | T6, T8 |
| Representative guitar/piano chord tones | T8, T9 (independent tuning/MIDI oracle) |
| Invalid input | T3, T4, C1 |
| Preservation of supported directives | T2, T11 |

**Not in B1:**
- B2: storing songs or arrangements, search, import/export files, plain-text export.
- B3: editors, chord palette, autosave, section editing.
- C1: setlists, performance screen, display preferences, transposition/capo controls, saving a transposed arrangement.
- C2: backup. C3: sync.

There is no new route or screen; nothing mounts the new components until B2/B3/C1.

No P1/P2 work:
- MUS-08: voicing generation or ranking. Instantiating our own movable templates at a fret is lookup, not generation.
- MUS-09: substitutions. MUS-10: Nashville or Roman numeral views.
- EDT-11: custom `{define}` diagrams. MUS-11: other instruments.

There are no server, D1, API, service-worker or Dexie changes, and `wrangler.json` is unchanged.

## 2. Architecture and files

The engine is pure TypeScript in `src/client/music/`, with one public entry, `index.ts`.

**ChordSheetJS** reads structure: line types, sections, directive names and aliases, attributes, literal blocks, metadata, and syntax-error locations.

**Tonal** (`@tonaljs/*`) supplies note, interval, key and chord facts.

Three behaviours of ChordSheetJS 18.0.0, found by probing, decide the design:
- It keeps a 1:1 line mapping with the source.
- Its `ChordProFormatter` rewrites unknown directives: `{unknown_thing: hello}` → `{meta: unknown_thing hello}`.
- `Chord.transpose` spells without regard to key: `Bb`+1 → `Cb`.

So the source is **never** re-serialized, and spelling is ours.

```
src/client/music/
  index.ts                     # public surface; the only module other code imports
  types.ts                     # ParsedChart, ChartLine, Token, ChordSymbol, ChartIssue, ChartLayout, …
  limits.ts                    # MAX_CHART_CHARS = 60_000 (T3 asserts it equals ArrangementBodySchema's cap)
  source/lines.ts              # split keeping each line's exact terminator; BOM handling
  source/lexer.ts              # one line → text | chord | annotation | inline-directive tokens with offsets; balance check
  source/transpose-source.ts   # byte-exact rewrite of chord roots/basses and key values (§6)
  parse/parse-chart.ts         # ChordSheetJS parse + bounded repair + per-line cross-check (§3)
  parse/directives.ts          # directive classification table (§3.3)
  parse/metadata.ts            # directive → ChartMetadata mapping (§3.4)
  theory/accidentals.ts        # ♯/♭ ⇄ #/b normalisation; per-token style kept
  theory/chord-symbol.ts       # token → chord | noChord | text (§4.1)
  theory/keys.ts               # key parsing, conventional key table, neutral table, spelling (§4.3)
  theory/transpose.ts          # one semitone offset applied across key regions
  theory/capo.ts               # shapeChord, shapeKey, capoForShapes
  theory/suggestions.ts        # scaleNotes, suggestChords
  layout/layout-chart.ts       # ParsedChart + DisplayOptions → ChartLayout (§5)
  instruments/types.ts         # InstrumentAdapter, DiagramResult
  instruments/chord-tones.ts   # essential/optional tones per quality (§7.1)
  instruments/guitar/voicings.ts  # original collection (data only)
  instruments/guitar/adapter.ts
  instruments/piano/adapter.ts
src/client/components/music/
  ChartView.vue                # renders a ChartLayout; text interpolation only
  GuitarChordDiagram.vue       # SVG diagram or the approved "unavailable" line
  PianoChordView.vue           # SVG keyboard or the approved "unavailable" line
src/client/copy/en.ts          # + keys (§8), each used by a component
lint/boundaries.ts, lint/shared-imports.ts, eslint.config.ts   # + music boundary (§9)
tests/unit/music/*.test.ts, tests/component/music/*.test.ts
tests/fixtures/chordpro/*.chordpro, tests/fixtures/chordpro/golden/*.chordpro   # §11.3
.gitattributes                 # keep the CRLF fixture byte-exact
```

## 3. Parsing (`parseChart(source): ParsedChart`, never throws)

### 3.1 Input and lines
- `source` is any string.
  - Longer than `MAX_CHART_CHARS` (60 000 UTF-16 units, the `ArrangementBodySchema.source` cap): returned in `mode: 'raw'`, with every line shown as written and issue `tooLarge`.
  - Lines are split on `\r\n | \n | \r`, and each line keeps its exact terminator. N line breaks give N + 1 line records; the last record has terminator `''` and may be empty. This matches ChordSheetJS's line count: `"a\n"` → 2 lines, `""` → 1. `join(lines) === source` for every input.
  - A leading U+FEFF is removed from the parser's working copy only. The working copy uses `\n`; the source is untouched.
  - Unicode is never normalised; NFC/NFD are kept as typed.

### 3.2 Parse, repair, cross-check
**1. Parse with bounded repair.** Parse with `new ChordProParser().parse(working)`. Unclosed `{` spans lines, so ChordSheetJS reports an unclosed directive at **column 1 of the next line**. An unclosed `[` is reported on its own line. Probed on `{key: G⏎[G]Hello`, `{title: Bad⏎{key: G}`, `[G]a {c: x⏎…`, `{c: Intro⏎…` and two separate `[` errors.

On a syntax error at line L:
- **Pick the line to blank.** Blank line L−1 if both of these hold: L−1 has an unbalanced `{` or `[` per `lexer.isBalanced`, and either the column is 1 or line L itself is balanced. Otherwise blank line L.
- **Record it.** Blanking happens in the working copy only, and the line is recorded as `unreadableLine`.
- **Stop when stuck.** If the chosen line is already blank (no progress), or after 20 repairs, the chart falls back to `mode: 'raw'` with issue `unreadable`.
- **Other errors.** Any exception that is not a located `SyntaxError` → `mode: 'raw'`, issue `unreadable`. ChordSheetJS 18 throws `TypeError` on `{meta: constructor …}`.
- **Scope.** Only lines actually blanked are marked. Literal blocks never trigger repairs, because ChordSheetJS parses unclosed brackets inside tab/grid blocks without error.

**2. Check the line count.** The invariant is `song.lines.length === lines.length`. If it fails → raw mode, issue `structureMismatch`.

**3. Classify each line** using ChordSheetJS:

| Kind | Lines |
| --- | --- |
| `directive` | Lines whose items are all Tags; a line may hold several tags |
| `comment` | `#` lines: kept, never rendered |
| `literal` | Lines inside `tab`, `grid`, `abc`, `ly`, `textblock` and other literal sections: raw text, never chord-scanned |
| `blank` | Empty lines |
| `lyrics` | Everything else |

**4. Cross-check every `lyrics` line.** `source/lexer.ts` also tokenises the line into `[chord]`, `[*annotation]`, inline `{…}` spans and text, each with UTF-16 start/end. `\[` is not a chord opener, which matches ChordSheetJS.
- **Chords and annotations:** the lexer's ordered chord list must equal ChordSheetJS's non-empty `ChordLyricsPair.chords` for that line, and annotations must match.
- **Inline `{…}` spans:** each must match a Tag item. These spans are recorded in `directives` and are not part of lyric text. Inline `{key: …}` is a key change at that offset; an inline comment renders as a comment after the line.
- **Disagreement:** the line becomes `unreadable` (shown as written, never rewritten), with issue `unreadableLine`.
- **Lyric text** comes from the lexer, so `%{…}` and backslashes appear exactly as typed.

**5. Parser warnings.** ChordSheetJS parser warnings (for example, a section opened inside another) become `sectionMismatch` issues with line numbers. Content is unaffected.

### 3.3 Directive classification (`parse/directives.ts`)
Every directive becomes a `DirectiveRef { line, start, end, name (normalised), originalName, value, attributes, selector, kind, known }`. Nothing is lost, even when it isn't rendered.

| Kind | Directives | Effect |
| --- | --- | --- |
| `metadata` | §3.4 | Not a line; consumers show metadata |
| `key` | `key`, `meta: key` (no selector) | Key event at its position (opening key or a change) |
| `sectionStart` / `sectionEnd` | `start_of_X` / `end_of_X` and short forms (`sov`, `soc`, `sob`, `sot`, `sog`, …), for any X | Section boundary. Label = value, else the `label=` attribute, else the default label for known kinds |
| `comment` | `comment`/`c`, `comment_italic`/`ci`, `comment_box`/`cb`, `highlight` | Comment line (style kept) |
| `chorusRecall` | `{chorus}` (optional label) | A "Chorus" reference line, not expanded |
| `transposeInstruction` | `{transpose}` | Not applied. Flag `hasTransposeInstruction`; chords are shown as written relative to it |
| `capoHint` | `{capo}` | Metadata `capo`, flag `capoHint` (§3.4, §14 A1) |
| `kept` | Formatting (`textfont`, `chordcolour`, `columns`, `new_page`, …), `define`/`chord`, `new_song`, selector-qualified directives (`{title-es: …}`, `{key-es: …}`), and every unknown directive | Hidden. Listed with `known: false` when unknown (input for B3's "Source mode" warning) |

Selector-qualified directives never feed metadata or key state, so `{title-es}` can't silently replace the title.

A `{start_of_X}` without a matching end closes at the next section start or at the end of the chart, with a `sectionMismatch` issue.

### 3.4 Metadata mapping (`ChartMetadata`; documented in code and README for B2)
| Field | Source directive(s) | Notes |
| --- | --- | --- |
| `title`, `subtitle` | `title`/`t`, `subtitle`/`st` | The first value is primary; all values are kept in order |
| `artist`, `composer`, `lyricist` | Same names | Arrays |
| `album`, `year`, `duration`, `copyright` | Same names | Text as written |
| `key` | The first `key` event | **Sounding key**, parsed to `{ tonic, mode }`. Invalid → `null` with issue `invalidKey` |
| `tempo`, `time` | `tempo`, `time` | Text as written; `tempoBpm` if a plain number |
| `capo` | `capo` | The chart's own capo hint (integer 0–11, else `invalidCapo`). It is **not** used to reinterpret chords (§14 A1) |
| `language` | `meta: language` | As written (e.g. `es`, `en`) |
| `custom` | Any other `meta: name value` and `x_*` | Name → values |

## 4. Chords and keys

### 4.1 Chord symbols (`analyzeChord(token, context)`)
1. **Grammar.**
   - **Root:** `[A-G]`, then an optional single accidental (`# b ♯ ♭`), then the suffix.
   - **Bass:** if the rest ends with `/[A-G][#b♯♭]?`, that part is the bass. So `C6/9` is not a slash chord.
   - **No chord:** `N.C.`, `NC` and `N.C` (case-insensitive) → `noChord`.
2. **Strict suffix grammar.** The suffix must consist only of these tokens: `maj`, `ma`, `M`, `min`, `mi`, `m`, `dim`, `aug`, `sus`, `add`, `alt`, `no`, `omit`, `o`, `ø`, `Δ`, `°`, `+`, `-`, digits, accidentals, `(`, `)`, `,`. This rejects `Chorus`, `Coda`, `Bridge`, `Break`, `Ending`, `Coro`, `Final`, `Fa`, `Ch`, `Cfoo`, `x2`, `Riff` and `H`.
3. **Aliases.** Normalise for analysis only, with ordered, anchored rules:
   - `ø7`/`ø` → `m7b5`
   - `Δ7`/`Δ` → `maj7`
   - `°7` → `dim7`, `°` → `dim`
   - A leading `-` → `m`
   - `-` before a digit after a digit → `b` (`C7-9` → `C7b9`)
   - `(add9)` → `add9`, other parentheses removed
   - `sus` not followed by `2` or `4` → `sus4`
4. **Ask Tonal.** Call `Chord.get(root + normalisedSuffix)` with ASCII accidentals. The bass is never included, because a slash chord passed to Tonal returns inversion-ordered intervals and folds in the bass.
5. **Result.**
   - Recognised and non-empty → `kind: 'chord'`, `quality: { id, intervals, pitchClasses }`. The `id` is derived from the interval list, because Tonal's `type` is `''` for add9.
   - Otherwise → `kind: 'text'`: kept as written, never transposed, rejected by `analyzeChord` for manual entry, issue `unsupportedChord`.
6. **Solfège charts.** If any chord bracket in the chart holds an unambiguous solfège name (`Re`, `Mi`, `Sol`, `La`, `Si`, with optional accidental and suffix), every solfège-form token becomes `text`, including `Do` and `Fa`. The issue is `solfegeChords`. This matters because Tonal reads `Do` as D diminished. In an English chart, an isolated `[Do]` stays D diminished; this is documented.

### 4.2 Accidentals
Each rewritten root or bass keeps its token's style. If the token used `♯`/`♭`, the new accidentals use them; otherwise ASCII.

### 4.3 Keys and spelling (`theory/keys.ts`, `theory/transpose.ts`)
- **Transposition.** A transposition is **one semitone offset** `n` for the whole chart; `n` is an integer in −11…11 (`RangeError` otherwise).
  - `{ semitones: n }` uses `n` directly.
  - `{ toKey }` sets `n = toKey − openingKey`.
  - `{ toKey }` needs an opening key (else `RangeError('noKey')`), and the same mode (else `RangeError('modeMismatch')`).
- **Identity.** If `n ≡ 0 (mod 12)`, nothing is respelled: `{key: Gb}` + 0 stays `Gb Cb Db`.
- **Key regions.** Key events (§3.3, in source order, including inline ones) split the chart into regions. Each region's key k becomes k′ = the conventional spelling of `k + n`. For the opening region under `{ toKey }`, k′ is exactly `toKey`. A G chart that modulates to D, transposed +2, reads A then E.
  - **Conventional table**, major: C, Db, D, Eb, E, F, F#, G, Ab, A, Bb, B.
  - **Conventional table**, minor: Cm, C#m, Dm, Ebm, Em, Fm, F#m, Gm, G#m, Am, Bbm, Bm.
- **Spelling a chord in a region.**
  1. Transpose the root and bass with `Note.transpose(note, Interval.distance(k.tonic, k′.tonic))`. This keeps functional spelling: G→Bb turns `C#` into `E`.
  2. If the result has a double accidental, or is `Cb/Fb/E#/B#` outside k′'s scale, respell it enharmonically.
  3. The respelling uses k′'s accidental direction. C major, A minor and keyless charts use the neutral table.
- **Neutral table:** C C# D Eb E F F# G Ab A Bb B. It is also how chords are spelled in a chart with no key.

### 4.4 Capo (`theory/capo.ts`)
- `capo` is an integer 0–11 (`RangeError` otherwise). `capo: 0` is the identity.
- `shapeChord(sounding, capo, regionKey)` moves the root and bass down `capo` semitones. Spelling follows the same rule, in `shapeKey = conventional(regionKey − capo)`.
- `capoForShapes(soundingKey, shapeKey)` gives the capo that makes those shapes (Bb sounding, G shapes → 3).
- Capo never changes the sounding key, the source, or the piano view.

### 4.5 Scales and suggestions (`theory/suggestions.ts`)
- `scaleNotes(key)`: the major or natural/harmonic minor scale, spelled in the key.
- `suggestChords(key | null)`, built from `Key.majorKey` and `Key.minorKey`:
  - **Major key:** the seven diatonic triads and sevenths.
  - **Minor key:** natural-minor triads and sevenths, plus the harmonic-minor V and V7 (marked `source: 'harmonicMinor'`).
- Each item is `{ degree: 1–7, symbol, kind: 'triad' | 'seventh', source }`.
- `null` key → `{ suggestions: [], reason: 'noKey' }`.
- No sus, add or substitutions (MUS-09 is P1). Pure.

## 5. Layout (`layoutChart(parsed, options): ChartLayout`)

- **Options:** `{ transpose?: { semitones } | { toKey }, capo?: number, show: 'chordsAndLyrics' | 'lyricsOnly' }`. The input is never mutated (tested with a frozen chart). With neither transposition nor capo active, every chord shows exactly as written.
- **Output:**
  - **Header:** `soundingKey` (after transposition), plus `shapeKey` and `capo` when capo > 0, and `metadata`.
  - **`blocks`:** in order, each `{ kind, label | null, lines }`. Lines before any section form an unlabelled block.
  - **`issues`.**
  - **`notices`:** the set of §8 notices that are true for these options. It is computed here, not in Vue:
    - `keptAsWritten`: only when transposition or capo is active and `text` tokens exist.
    - `linesAsWritten`: when there are unreadable lines or raw mode.
    - `transposeInstruction`: when `{transpose}` is present.
    - `capoHint`: when the chart has `{capo}`.
    - `gridNotChanged`: when transposition or capo is active and grid blocks exist.
- **Lyrics lines are a list of units.** A unit is the unbreakable thing a chord sits on.
  - **Words:** text is split at whitespace runs. A chord binds to the next word on the line, so `[G] Wait` binds G to "Wait", and a mid-word chord (`lyr[D/F#]ics`) stays inside its word.
  - **Chord-only units:** a chord followed by another chord before any word, or at the end of the line, forms its own unit. So `[G] [C] [D]` stays three units.
  - **Gaps:** units are separated by `gap { text }` items holding the exact whitespace from the source.
  - **Segments:** each unit is `{ segments: [{ chord: DisplayChord | null, text }] }`.
- **`DisplayChord`:** `{ text, status: 'ok' | 'asWritten' | 'noChord', sounding, shape }`. `text` is the transposed then capo'd root and bass, with the suffix verbatim. `asWritten` chords keep their original text.
- **Other line kinds:**
  - `comment { style, text }`
  - `chorusRecall { label }`
  - `literal { text }`
  - `unreadable { text }`
  - `spacer` (consecutive blank lines collapse to one)
  - Metadata, kept and `#`-comment lines produce nothing.
- **`lyricsOnly`:** drops chords and chord-only units, keeping gaps. Leading whitespace on the line is trimmed.

**`ChartView.vue`** renders a `ChartLayout` and nothing else:
- `<section>`s, with a heading for labelled blocks.
- Each unit is an inline-flex, nowrap group. Each segment stacks its chord above its text.
- Gaps render as text with `white-space: pre`, so the line wraps only at gaps.
- Comments render as comments, literal blocks in monospace, unreadable lines as written.
- `asWritten` chords get a dotted underline while a transposition is active.
- Each active notice is one calm line above the chart.
- All content uses `{{ }}` interpolation only (`vue/no-v-html` is already enforced).
- No typography or theme controls (C1).

## 6. Source rewrite (`transposeSource(parsed, transpose) → { ok: true, text, changed } | { ok: false, reason }`)

- **Purpose.** For an explicit "save as new arrangement"; a later slice calls it. B1 exposes and tests it, and nothing in B1 calls it. If `n ≡ 0` it returns the source unchanged.
- **Refusals.** It refuses whenever the result could be partly transposed:

  | Reason | When |
  | --- | --- |
  | `unreadable` | Raw mode, or any `unreadable` line |
  | `transposeInstruction` | A `{transpose}` directive |
  | `chordGrid` | A grid block |
  | `conditionalKey` | A selector-qualified key directive |
  | `noKey` / `modeMismatch` | As in §4.3 |

- **What it rewrites**, using lexer offsets:
  - The root and bass characters inside `chord` tokens on `lyrics` lines.
  - The value of every key event, whether a directive line or an inline `{key: …}`.
  - Key events are rewritten in source order, so each region's chords use that region's new key (§4.3).
- **Everything else stays byte-identical:** suffixes, `text` tokens, spacing, terminators, BOM, comments, literal blocks, other directives, `{capo}`.
- **Guarantee (T11).** After masking chord roots/basses and key values, input equals output. Three hand-written golden files pin exact output independently of the lexer.

## 7. Instrument adapters

```ts
InstrumentAdapter<D> {
  id: 'guitar' | 'piano'
  supportsCapo: boolean
  diagram(sounding: ChordSymbol, ctx: { capo: number; regionKey: Key | null }): D | { status: 'unavailable'; reason }
}
```

Both adapters always receive the **sounding** chord.
- **Guitar** (`supportsCapo: true`) applies `shapeChord(sounding, ctx.capo, ctx.regionKey)` itself and returns the shape and `capo`.
- **Piano** (`supportsCapo: false`) ignores `capo`.

So a caller cannot shift a chord twice.

### 7.1 Chord-tone rules (`chord-tones.ts`; also printed in the README)
| Quality | Essential | Optional |
| --- | --- | --- |
| `maj`, `m` | root, 3rd | 5th |
| `5` | root, 5th | — |
| `sus2`, `sus4` | root, 2nd / 4th, 5th | — |
| `7`, `maj7`, `m7` | root, 3rd, 7th | 5th |
| `7sus4` | root, 4th, 7th | 5th |
| `6`, `m6` | root, 3rd, 6th | 5th |
| `add9` | root, 3rd, 9th | 5th |
| `9` | root, 3rd, 7th, 9th | 5th |
| `m7b5` | root, ♭3, ♭5, ♭7 | — |
| `dim` | root, ♭3, ♭5 | — |
| `dim7` | root, ♭3, ♭5, 𝄫7 | — |
| `aug` | root, 3rd, ♯5 | — |

Other recognised qualities (for example `13` or `maj7#11`) get a piano view but no guitar diagram (`reason: 'noVoicing'`).

### 7.2 Guitar (`voicings.ts`, `adapter.ts`)
- **The collection** is original and authored in this repo. Fingerings are standard facts, so there is no third-party dataset or licence. Standard tuning is E2 A2 D3 G3 B3 E4.

  | Kind | Contents |
  | --- | --- |
  | Open shapes (~40) | C, D, E, G, A, Am, Dm, Em, the common 7/maj7/m7/sus shapes, Cadd9, power chords |
  | Movable templates, E-shape (root on string 6) | maj, m, 7, m7, maj7, sus4, 7sus4, 5 |
  | Movable templates, A-shape (root on string 5) | maj, m, 7, m7, maj7, sus2, sus4, m7b5, 6, m6, 9, add9, dim, aug, 5 |
  | Other movable | One dim7 shape |
  | Explicit slash shapes | G/B, C/E, C/G, D/F#, D/A, A/C#, Am/G, F/C, G/D |

- **Lookup**, for the shape chord's root pitch class, quality and bass:
  1. An exact open or slash entry.
  2. Otherwise, the lowest-fret instantiation of a movable template at frets 1–12.
  3. Otherwise, unavailable.
- **Slash chords** come only from an explicit slash entry. The bass is never dropped and a shape is never invented (`reason: 'noVoicing'`).
- **Result:** `{ status: 'ok', frets: [6 × (-1 | 0…15)], baseFret, barre?, source: 'open' | 'movable' | 'slash', capo }`. Frets count above the capo.
- **Validation (T8)** uses an independent oracle: fixed MIDI values for the open strings (40 45 50 55 59 64) plus fret, compared with hand-written expected pitch-class sets per quality. It runs on every entry and on every template × 12 roots, and checks:
  - Sounding pitch classes ⊆ (chord tones ∪ bass).
  - Every essential tone (§7.1) is present.
  - The lowest sounding note is the bass (slash) or the root.
  - The fretted span is ≤ 4 frets, and the highest fret is ≤ 15.

  Templates that fail are fixed or removed.

### 7.3 Piano (`adapter.ts`)
- **Tones:** from `Chord.get(root + suffix)`, without the bass, in interval order.
- **Voicing:**
  - **No slash:** close position from the root at octave 3 (MIDI 48 + chroma). Each next tone is the nearest pitch above the last. The root is marked `bass`.
  - **Slash:** the bass at octave 2 (MIDI 36 + chroma), then the same close voicing from the root at octave 3.
  - Spelled names are kept, and the octave comes from the chroma: `Cb` sits on the key B, named `Cb`.
- **Range:** the result includes `range` = the whole octaves C…B covering the voicing (2–4 octaves, always within C2–B5). Tonal's widest interval is a 13th (21 semitones), so the top note is ≤ 59 + 21 = 80 ≤ B5, and nothing is ever dropped.
- **Result:** `{ status: 'ok', keys: [{ midi, name, role: 'bass' | 'tone' }], range }`. `quality: null` → unavailable.

### 7.4 Components
- **`GuitarChordDiagram.vue`:**
  - SVG: 6 strings × 5 frets, dots, open/muted marks, a base-fret label, and a capo label when capo > 0.
  - `role="img"` with label and description (§8).
  - When unavailable: the approved COPY line.
- **`PianoChordView.vue`:**
  - SVG keyboard over `range`: highlighted keys; the bass is marked by shape and label, not only by colour.
  - `role="img"` with the note names.
  - When unavailable: the same approved line.

Both use SVG attributes and classes only, so they work under A1's CSP (`style-src 'self'`).

## 8. Copy

**Approved**, verbatim from COPY.md (the catalog test checks it):

| Key | Text | Used by |
| --- | --- | --- |
| `diagram.unavailable` | This chord is preserved, but a diagram isn’t available yet. | both diagram components |

COPY.md's suggestion tooltip and "Choose a key…" belong to B3's palette, so they are not added yet.

**Proposed** drafts: Gemini 4 Neon's Voice & Copy pass refines them, and the owner approves them in the PR. Each key is used by a component, because the catalog test fails on unused keys.

| Key | Draft | Used by |
| --- | --- | --- |
| `chart.keptAsWritten` | Some bracketed markings aren’t chords Alabaster Notes recognizes, so they stay as written in the new key. | ChartView (transposition/capo active) |
| `chart.linesAsWritten` | Part of this chart couldn’t be read, so it’s shown exactly as written. | ChartView |
| `chart.transposeInstruction` | This chart includes a transpose instruction that isn’t applied here. Chords after it are shown as written. | ChartView |
| `chart.capoHint` | This chart suggests capo {fret}. Its chords are shown as written. | ChartView |
| `chart.gridNotChanged` | Chord grids in this chart stay in the original key. | ChartView (transposition/capo active) |
| `section.verse` / `.chorus` / `.bridge` / `.tab` / `.grid` | Verse / Chorus / Bridge / Tab / Chord grid | ChartView default headings |
| `chart.chorusRecall` | Chorus | ChartView |
| `diagram.guitar.label` | {chord} on guitar | GuitarChordDiagram |
| `diagram.guitar.strings` | Strings from low to high: {frets} | GuitarChordDiagram |
| `diagram.guitar.muted` | muted | GuitarChordDiagram (description) |
| `diagram.capo` / `diagram.baseFret` | Capo {fret} / Fret {fret} | GuitarChordDiagram |
| `diagram.piano.label` | {chord} on piano: {notes} | PianoChordView |
| `diagram.piano.bass` | Bass {note} | PianoChordView |

All strings go through `t()`/`format()`. Chord names and lyrics are song content, not copy.

## 9. Lint and build guards

- **Generalise `app-local/shared-relative-imports`** (lint/shared-imports.ts) to take its root as an option. Its use for `src/shared` is unchanged; the same rule now also applies to `src/client/music` with root `src/client/music`, so `../db/open` fails there.
- **`app/client-music`** (`src/client/music/**/*.ts`):
  - Allow only `chordsheetjs` and `@tonaljs/*`, plus relative imports that stay inside the music root.
  - Ban `vue`, `pinia`, `vue-router`, `dexie` and `@/**`.
  - Ban `chordsheetjs/*`, so the `./pdf` entry and its `jspdf` peer are unreachable.
  - Ban dynamic `import()` via `app-local/no-dynamic-import`.
- **Everywhere else in `src/client`:**
  - Ban `chordsheetjs` and `@tonaljs/*` in `forbiddenEverywhereInClient`, so `app/client-db` and `app/service-worker`, which replace `no-restricted-imports`, inherit it.
  - Ban deep imports, both `@/music/*` and the relative `^\.{1,2}/(?:\.\./)*music/.+`, in `pageImportBoundaries`.
- **Server:** `serverBoundary` bans both libraries too. Shared code is already allowlist-only (`zod`).
- **Fixtures:** every rule gets lint fixtures in `tests/unit/build/lint-boundaries.test.ts`.
- **Bundle:** nothing in the app entry imports `@/music` in B1, so the shipped bundle and precache manifest don't change. The engine reaches the browser for the first time in B2, as a lazy route chunk (~75 KB gzipped, from the probe) that A1's manifest precaches.

## 10. Dependencies

All versions are exact pins. All were published before the 1440-minute `minimumReleaseAge` gate (ChordSheetJS 18.0.0: 2026-09-24; Tonal packages: 2026-11-29 or earlier). None has build scripts, so `allowBuilds` is unchanged.

| Package | Version | Licence | Use |
| --- | --- | --- | --- |
| `chordsheetjs` | 18.0.0 | GPL-2.0-only | Structure parsing. No runtime dependencies; peer `jspdf` is optional and not installed |
| `@tonaljs/note` | 4.14.1 | MIT | Notes, enharmonics |
| `@tonaljs/interval` | 5.2.1 | MIT | Key-to-key intervals |
| `@tonaljs/key` | 4.14.1 | MIT | Scales, diatonic chords |
| `@tonaljs/chord` | 6.8.1 | MIT | Chord recognition, tones |

ChordSheetJS uses no `eval` or `new Function`, so it is CSP-safe. Its parse path never calls `console` or `process.emitWarning`; T3 spies on both.

## 11. Tests

### 11.1 Unit (`tests/unit/music/`, node project)
- **T1 lines:**
  - LF, CRLF, CR and mixed endings; a BOM; a trailing newline; empty input.
  - The N + 1 record rule.
  - `join(split(s)) === s` for every fixture.
- **T2 parse and preservation:**
  - Each fixture's sections: kinds, and labels from the value or `label=`.
  - Metadata per §3.4, including the aliases `t`, `st` and `meta:`.
  - The full directive list: `{x_custom}`, `{unknown_thing}`, `{title-es}`, `{define}`, multi-tag lines, inline `{c:}` and inline `{key:}`.
  - Literal blocks never chord-scanned; `#` comments kept; `{chorus}` recall; `%{…}` shown verbatim.
  - Spanish/English text and NFD lines unchanged.
  - `sectionMismatch` for nested sections.
- **T3 invalid input (never throws):**
  - Reported cases, each marking exactly the broken line: `{title: Ok}⏎{key: G⏎[G]Hello⏎[C]World` (line 2 only), `{title: Bad⏎{key: G}` (line 1), `{key: D⏎[D]later` (line 1), `[G]a {c: x⏎[C]next` (line 1), `{c: Intro⏎[G]x` (line 1), two separate unclosed `[`.
  - Fallbacks to raw mode: `{meta: constructor Oops}`; more than 20 bad lines; 60 001 characters (`tooLarge`).
  - `MAX_CHART_CHARS === ` the `ArrangementBodySchema` max.
  - Control characters, empty input, a directives-only chart.
  - Deterministic mutation: delete each `]` and each `}` of two fixtures in turn. Every result keeps all other lines readable.
  - `console.*` and `process.emitWarning` are spied on: no calls.
- **T4 chord symbols** (a ~70-row table):
  - Notation variants: `♯`/`♭`, `C6/9`, `Bb/C`, `F#7(b9)/A#`, `Cø7`, `Cø`, `CΔ7`, `CΔ`, `C-7`, `C7-9`, `Csus`, `Csus2`, `Cadd9`, `C2`, `Cm(maj7)`.
  - Kept as text, never transposed: `Chorus`, `Coda`, `Bridge`, `Break`, `Ending`, `Coro`, `Final`, `Fa`, `Ch`, `Cfoo`, `x2`, `Riff`, `H`.
  - The solfège chart rule: `Do` is text when `Re`/`Sol` appear, and Ddim otherwise.
- **T5 transpositions** (hand-written expectation tables, never generated by the code under test):
  - Major: `G D/F# Em7 Cadd9 Am7 D7sus4 Bb Eb/G` in all 12 major keys.
  - Minor: `Em C G D/F# B7 Am7 F#m7b5` in all 12 minor keys.
  - Offsets −11…11 equal their mod-12 rows.
  - Modulation: a G chart that moves to D, transposed by +2 and to `{toKey: Bb}`; exact output for both regions.
  - Identity: `{key: Gb}` + 0 is unchanged.
  - Keyless charts use the neutral table; the accidental style is kept.
  - `RangeError` for 12, 0.5, `noKey` and `modeMismatch`.
- **T6 capo:**
  - Capo 0–11 × 12 sounding roots: `chroma(shape) = (chroma(sounding) − capo) mod 12`, for both root and bass.
  - The shape-key spelling table.
  - `capoForShapes` round trip; capo 0 is the identity.
  - `RangeError` for −1 and 12.
- **T7 scales and suggestions:**
  - Full hand-written tables for C, G, F, Bb, E and F# major, and Am, Em, Dm, F#m and Bbm minor.
  - Across all 24 keys: every suggested tone is in the key's scale (harmonic minor for V/V7).
  - `scaleNotes` for the same keys.
  - `null` → `noKey`.
- **T8 guitar:**
  - The §7.2 oracle over the whole collection, and over every template × 12 roots.
  - Fixtures:

    | Chord | Shape | Notes |
    | --- | --- | --- |
    | C | `x32010` | |
    | G | `320003` | |
    | D/F# | `200232` | |
    | Bm | `x24432` | A-shape, fret 2 |
    | F | `133211` | E-shape, fret 1 |
    | Bb7 | | A-shape |
    | Cdim | | A-shape |
    | Caug | | A-shape |

  - Capo: Bb sounding with capo 3 → G `320003`, labelled capo 3. The adapter is given the sounding chord.
  - Unavailable: `C13`, `Cmaj7#11`, `E/C#`, a `text` token.
- **T9 piano:**
  - Exact MIDI and roles for C, Cm, G7, D/F#, Bb/C, Bbmaj7, F#m7b5, Badd9, B9, G13, Bmaj7#11, Cb, Caug and Cdim7.
  - Every recognised Tonal chord type × 12 roots: pitch classes = chord ∪ bass, and every key falls within `range` ⊆ C2–B5.
  - `supportsCapo === false`.
- **T10 layout:**
  - Binding: `[G] Wait` binds to "Wait"; mid-word chords stay inside their word; `[G] [C] [D]` gives three units.
  - Gaps: the gap text equals the source whitespace.
  - `lyricsOnly`: its text equals the lyrics with chords removed.
  - A frozen input is unchanged.
  - Notices appear only when true: `keptAsWritten` absent at 0/0; `gridNotChanged` only with transposition or capo.
  - Display text matches T5/T6, and the identity case preserves spelling.
- **T11 `transposeSource`:**
  - For every fixture × 12 offsets: the masked input equals the masked output, and line count, terminators and BOM are identical.
  - Three hand-written goldens in `golden/`: `en-basic` +3, `key-change` +2, and `es-acentos` to `{toKey: Bb}`. Each is compared byte-for-byte.
  - Round trip: +n then −n gives back conventionally spelled fixtures.
  - Every refusal reason in §6; `n ≡ 0` returns the input.
- **Existing tests:** the copy catalog test covers the new keys; the lint-boundary fixtures cover §9.

### 11.2 Component (`tests/component/music/`, jsdom)
- **C1 `ChartView`:**
  - Section headings.
  - Chord-above-text structure inside nowrap units.
  - Gap text spacing: the line's `textContent` equals the lyric text exactly.
  - Each notice appears only when its flag is set.
  - `<script>` / `<img onerror>` lyrics render as text, with no element created.
  - `lyricsOnly`.
- **C2 `GuitarChordDiagram`:** accessible name and description; dot, muted and open counts; capo label; the exact approved line when unavailable.
- **C3 `PianoChordView`:** highlighted keys and their names; a distinct bass marker; key count matches `range`; accessible name; the approved line when unavailable.

### 11.3 Fixtures (`tests/fixtures/chordpro/`)
All content is hand-written and original; no third-party lyrics.
- `en-basic`, `es-acentos` (ñ, ¿, accents, an NFD line).
- `directives-unknown`, `sections-nested`, `literal-blocks` (tab, grid, abc, textblock).
- `slash-and-extended`, `key-change` (including an inline `{key:}`), `no-key`, `unicode-accidentals`.
- `bracket-words` (`[Chorus]`, `[x2]`, `[Coda]`), `solfege`.
- `crlf` (committed with CRLF; `.gitattributes`: `tests/fixtures/chordpro/crlf.chordpro -text`), `bom`.
- `malformed`, `transpose-directive`, `capo-hint`, `html-in-lyrics`.
- `golden/*`.

### 11.4 Commands
`pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build` and `pnpm test:e2e`.

B1 adds no E2E spec, because no route mounts the engine. The existing suites run to show nothing regressed. Real outcomes go in the PR.

## 12. `[Human Gate]`
None for B1. Charts aren't reachable in the app until B2 mounts them, so there is nothing to check on a device yet.

Reading legibility, wrapping on iPhone/iPad and wake lock are checked in C1 and in Milestone D's physical-device gate.

## 13. Risks
| Risk | Mitigation |
| --- | --- |
| **ChordSheetJS is GPL-2.0-only.** Giving the app bundle to anyone, invitees included, is distribution under GPL-2.0. Recipients must get the licence text and the corresponding source, or a written offer. The repo has no LICENSE file and no `license` field | Stack fixed by AGENTS.md; not reopened. B1 ships nothing to browsers (§9), so there is no obligation yet. **Before B2 first ships the engine**, the owner approves a compliance plan: a third-party notice that keeps the GPL text, plus how invitees get the source. Owner decision §14 A5 |
| ChordSheetJS major versions move fast (16→18 in one month) | Exact pin. T2/T3 pin the behaviours we rely on: line mapping, error location, tag attributes, literal sections. Upgrades get their own PR |
| The two readers of a line disagree | The per-line cross-check makes the line `unreadable`; it is never rewritten (§3.2), and `transposeSource` refuses (§6) |
| Bracketed words or cues mistaken for chords | Strict suffix grammar plus Tonal plus the solfège rule (§4.1); T4 lists real cues |
| Spelling conventions are partly taste (F# vs Gb, Ebm vs D#m) | One documented table (§4.3), easy to change |
| Charts with `{capo}` usually write **shape** chords (ChordPro convention). Treating them as sounding and adding a user capo would shift them twice | Flagged with a visible `capoHint` notice; never reinterpreted silently. The owner decides the long-term rule (§14 A1) before C1 adds capo controls |
| Limited guitar coverage | "Unavailable" shown honestly; MUS-08 (P1) expands it |
| Engine weight once loaded (~75 KB gz) | Lazy route chunk from B2, precached for offline |

## 14. Assumptions for owner confirmation
- **A1.** Chart chords are **sounding** harmony. A chart's `{capo}` is shown as a hint (`chart.capoHint`) and never used to reinterpret its chords. Confirm, or ask C1 to offer "chords are capo shapes" per chart.
- **A2.** The conventional key table: F# major, Eb minor, and the neutral sharps C#/F# with flats Eb/Ab/Bb.
- **A3.** An original voicing collection rather than a third-party dataset. This closes PRD §12's dataset/licence question for P0.
- **A4.** The new components stay unmounted until B2, B3 or C1.
- **A5.** ChordSheetJS's GPL-2.0-only licence. Approve a compliance plan (notice plus source access for invitees) before B2 ships it.
- **A6.** Solfège chord names are kept as written, with a warning, in P0 (§4.1).

## 15. Delivery
- Branch `feat/b1-music-engine`. Commits: plan; engine; adapters; components and copy; tests; docs.
- Gemini 4 Neon's Voice & Copy pass refines §8, then updates the README with what B1 enables, the metadata mapping and the chord-tone table.
- Draft PR to `main`, with the Council scorecard and §14 listed for the owner. No merge or deploy.

## 16. Round 1 dispositions (rev 1 `36475088…`)

| # | Finding (raised by) | Disposition | Where |
| --- | --- | --- | --- |
| R1 | Unclosed `{` is reported on the next line, so the repair blanked valid lines; non-syntax exceptions were not handled (Sol M, Neon M, Opus M) | **Accepted.** Back-step to an unbalanced previous line, a no-progress stop, and raw fallback for unlocated exceptions. Prototyped on all reported inputs; T3 lists them | §3.2, T3 |
| R2 | Modulations collapsed into one key (Sol M) | **Accepted.** One semitone offset, with a new key per region in source order; `toKey`/mode rules; identity at n ≡ 0 (Opus m, Neon m) | §4.3, T5, T11 |
| R3 | The rewrite could succeed on a partly transposed chart; inline `{key}` was missed (Sol M, Neon m) | **Accepted.** Explicit refusals; inline key events; hand-written goldens | §3.2, §6, T11 |
| R4 | Words like `Chorus`, `Bridge` and `Fa` were transposed; alias rules were naive (Sol M, Opus M, Neon M, Opus s) | **Accepted.** Strict suffix grammar, anchored aliases, the bass kept out of Tonal, quality from intervals, the solfège rule | §4.1, T4 |
| R5 | Piano voicings overflowed the keyboard; `D/F#` and `Bb/C` were mis-analysed (Sol M, Neon M, Opus m) | **Accepted.** Root at octave 3, slash bass at octave 2, a computed range within C2–B5, a proof that 13ths fit; T9 covers every Tonal type | §7.3, T9 |
| R6 | A chord could wrap away from its word; spacing was undefined (Sol M) | **Accepted.** Chord binds to the next word; explicit gap items; DOM text test | §5, T10, C1 |
| R7 | Capo contract ambiguous; risk of shifting twice (Neon M) | **Accepted.** Adapters take the sounding chord; guitar applies capo | §7, T8 |
| R8 | Unused copy keys fail the catalog test; notices could be untrue; piano had no unavailable state (Neon M, Opus m) | **Accepted.** Notices computed from options, each key used, truthful wording, piano uses the approved line | §5, §7.4, §8 |
| R9 | Lint boundary gaps (Neon m, Opus m) | **Accepted.** Bans in `forbiddenEverywhereInClient` and `serverBoundary`; relative-root rule; dynamic-import ban | §9 |
| R10 | Guitar coverage and tone rules: `dim`, `aug`, `5`; independent oracle (Neon m, Sol m, Opus m) | **Accepted.** Per-quality table; templates added; tuning-MIDI oracle | §7.1, §7.2, T8 |
| R11 | Line-count rule; multi-tag and inline directives; neutral table for C major / A minor (Neon m, s) | **Accepted** | §3.1, §3.2, §4.3 |
| R12 | Grid blocks not transposed with no warning (Opus m) | **Accepted.** `gridNotChanged` notice; rewrite refuses | §5, §6 |
| R13 | GPL wording inaccurate (Sol m, Opus m) | **Accepted.** Distribution to invitees stated plainly; compliance plan required before B2 ships | §13, §14 A5 |
| R14 | `{capo}` convention risk (Opus m) | **Accepted.** `capoHint` notice; owner decision before C1 | §3.3, §13, §14 A1 |
| R15 | Test strength: goldens, `emitWarning` spy, cap equality, `scaleNotes` (Opus s) | **Accepted** | T3, T7, T11 |

## 17. Round 2 outcome and owner-approved binding amendments (build)

Round 2 reviewed rev 2 `dcc4bb66851b2ef5762deabb85ad267b96cc10780f8eb614f0dc6dd24679ccfc`:

| Delegate | Score | Verdict | Blocking findings |
| --- | --- | --- | --- |
| OpenAI GPT 6.2 Sol | 7/10 | REVISE | 3 Major (AM1, AM2, AM3) |
| Gemini 4 Neon | 9/10 | APPROVE | none |
| Claude Opus 5.5 | 8/10 | APPROVE | none |

All three confirmed that Round 1's R1–R15 are resolved, apart from the residue below. Neon and Opus rated the same residue Minor, because every failure degrades safely to "shown as written" and is caught by T3/T4.

The gate did not pass. On 2026-12-04 the owner approved AM1–AM8 as **binding**; they override the sections listed.

| # | Amendment (source) | Overrides |
| --- | --- | --- |
| AM1 | **Repair looks back across blank lines.** When choosing the line to blank, scan back from L−1 past blank and already-blanked lines to the nearest non-blank line. Blank that line if it is unbalanced; otherwise blank L. If a parse succeeds but `song.lines.length ≠ lines.length`, blank the first unblanked line that has an unbalanced `{` outside literal blocks and retry; this counts toward the 20-repair cap. Only after that does `structureMismatch` apply. New T3 fixtures each assert the exact blanked line: `{title: Bad⏎⏎[G]x⏎[C]y`, `{meta: language en⏎⏎{start_of_verse}…`, `{start_of_chorus⏎[C]x…`, `{end_of_verse⏎⏎{start_of_chorus}`. The T3 mutation test uses `en-basic` and `es-acentos`, not `literal-blocks`. (Sol M; Opus m, s; Neon m) | §3.2, T3 |
| AM2 | **Extended-chord notation.** The suffix grammar accepts `/` between digits (`6/9`). Grouped alterations `(b9,#11)` normalise to `b9#11`. `(N)` becomes `addN` when the suffix has no 7th, and otherwise the parentheses are dropped, so `C(9)` → `Cadd9` and `Cmaj7(9)` → `Cmaj9`. A bare `4` → `sus4`, so `D4` is not read as quartal. Piano and guitar reuse the normalised intervals from `analyzeChord` and never re-parse the display suffix. New rows go into T4 and T9. (Sol M; Opus m; Neon m) | §4.1, §7, T4, T9 |
| AM3 | **No partial transposition.** (a) A token that passes both the root grammar and the strict suffix grammar is a chord. Its root and bass always transpose, and its suffix stays verbatim. If Tonal doesn't recognise it, it gets `quality: null` and issue `unrecognizedQuality`, with no diagram. Only grammar failures (cues, words) are `text`, which are never harmony. (b) `transposeSource` refuses any nonzero rewrite when any key event is invalid (`reason: 'invalidKey'`). (c) An `ok` result also returns the `keptAsWritten` tokens, so C1 can show the warning. New T11 rows. (Sol M; Opus m) | §4.1, §6, T11 |
| AM4 | **Slash-bass spelling follows its root.** When a root is respelled, the bass is respelled from the new root using the original root→bass interval, and any double accidental is simplified. T5 expects `E/G#`, `A/C#` and `B/D#` for `Eb/G` in Ab, Db and Eb. (Opus m) | §4.3, T5 |
| AM5 | **The round-trip test checks pitch.** T11's +n/−n round trip asserts pitch-class recovery for chromatic charts. Exact spelling is asserted only in the goldens and in the fixtures listed as reversible. (Sol m) | T11 |
| AM6 | **Notices are true for every option.** Neon's drafts are adopted as the starting point for the Voice & Copy pass. `chart.keptAsWritten`: "Some bracketed markings aren’t chords Alabaster Notes recognizes, so they stay as written." `chart.gridNotChanged`: "Chord grids in this chart stay as written." `chart.transposeInstruction`: "This chart includes a transpose instruction that isn’t applied automatically." `chart.capoHint`: "This chart suggests capo {fret}. Alabaster Notes doesn’t adjust its chords automatically." C1 tests each notice with and without an active transposition or capo. (Sol m; Opus m; Neon m) | §8, C1 |
| AM7 | **Annotations and default headings.** `[*annotation]` renders as a cue above its lyric in a cue style. It is never transposed and raises no notice. `parse-chart` emits `label: null` for unlabelled blocks. `ChartView` maps `SectionKind → CopyKey` with literal keys, so `src/client/music` never imports copy. (Neon s) | §3.3, §5 |
| AM8 | **`{meta: key …}` span.** `DirectiveRef` records the UTF-16 span of the key value itself (after `key `, not after `meta:`), and T11 covers it. (Neon s) | §3.3, §6, T11 |

One more owner assumption arose from AM2:
- **A7 (confirmed by the owner, 2026-12-04).** A bare `2` suffix (`D2`) follows Tonal: add9, with the 3rd kept.

## 18. Owner decisions after PR Round 3 (2026-12-04)

The PR Council escalated at its three-round cap on `627ff34` (Sol 8 REVISE, Neon 8 REVISE, Opus 9 APPROVE). The owner then decided:

- **Override:** apply the remaining Round 3 fixes with regression tests and run full `pnpm verify`. No Round 4 Council review; the PR is marked Ready for review.
  - The fixes are: linear-time suffix scan; selector-qualified grids; `#` comments read the way ChordSheetJS reads them; literal-block bodies masked and brace-less block ends closed in the parser's working copy only; rewrites re-read each chord and refuse `ambiguousChord`; template-literal lazy imports.
- **A1 approved:** chart chords are sounding harmony, and a chart's `{capo}` is a hint only.
- **A2 approved:** the conventional key table (§4.3).
- **A5 approved, with a lightweight compliance plan for B2.**
  - Settings → About carries the ChordSheetJS GPL-2.0 licence notice.
  - Invited users get the corresponding source on request.
- **Copy:** all 18 proposed B1 copy keys (§8, §17 AM6) are approved as written in `src/client/copy/en.ts`.
