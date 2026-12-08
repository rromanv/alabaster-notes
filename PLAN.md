# Slice B3 — Dual-mode song editor

| Field | Value |
| --- | --- |
| Slice | B3 (`PRD.md` §9 Milestone B, version 1.3) |
| Revision | 2 plus amendments AM1–AM14 (§18), **approved by the owner as binding on December 6, 2026**. Round 1 on rev 1 (sha256 `127a1cb5…`): Sol 6 REVISE (6 Major), Neon 7 REVISE (5 Major), Opus 8 APPROVE (Minor only); §17 maps each finding. Round 2 on rev 2 (sha256 `d80ab086…`): Sol 7 REVISE (4 Major), Neon 9 APPROVE, Opus 9 APPROVE; the gate escalated at its two-round cap. |
| Branch | `feat/b3-dual-mode-editor`, cut from `main` at `ea7aa94` (after PR #10) |
| PRD IDs | EDT-01–EDT-09, MUS-04–MUS-07 (§1 says what is complete here and what a later slice finishes) |
| Builds on | B1's engine (`parseChart`, `layoutChart`, lexer, theory, adapters, diagram components), B1.1's parser, B2's library writes, song screens and the `preferences` table |
| Exit criteria (PRD B3 row) | Visual/source round-trip tests, undo/redo and autosave recovery, mobile-browser editing smoke tests, unsupported-directive fallback (§13) |

## 1. Requirements and scope

| ID | What B3 delivers | Left for |
| --- | --- | --- |
| EDT-01 | A new or existing song's chart is written and saved entirely offline (B2 already creates songs and drafts offline) | — |
| EDT-02 | Visual editor: lyric text with inline chord anchors whose labels sit above the text at their anchor, and the key-aware palette (§3, §6) | — |
| EDT-03 | Insert, replace or remove a chord at the cursor, mid-word and several per line, without changing any other character (§3.5) | — |
| EDT-04 | Source editor: ChordPro highlighting, chord autocomplete, inline validation readable without hover (§4) | — |
| EDT-05 | Live preview with `layoutChart` + `ChartView`, the engine C1's performance mode uses. Switching modes is exact; content the visual editor can't edit stays intact and locked, with COPY.md's warning (§3.7, §5) | — |
| EDT-06 | Add, rename, duplicate, reorder and delete sections (intro, verse, chorus, bridge, instrumental, outro, custom); Move Up/Down buttons alongside drag and drop (§7) | — |
| EDT-07 | Autosave on this device within a second of a pause; saved, unsaved, saving and failed are shown distinctly; pending edits are saved when leaving where possible (§9) | — |
| EDT-08 | Undo/redo across both modes; when another window changed the chart, both versions are kept until the musician chooses; Save as New Arrangement duplicates explicitly (§8, §9.4) | C3: conflicts from sync |
| EDT-09 | Suggestions from the selected major or minor key; manual entry of any chord the engine recognizes (non-diatonic, extended, sus, dim, aug, slash); nothing changes until the musician presses Insert or Replace (§6) | — |
| MUS-04 | Scale notes and key-aware suggestions in the palette; the current chord stays visible next to a candidate (§6) | P1 MUS-09: substitutions |
| MUS-05 | Guitar diagram for the candidate chord, from B1's validated collection; "unavailable" otherwise (§6) | — |
| MUS-06 | Piano chord view for the same chord label (§6) | — |
| MUS-07 | The instrument choice is a device preference, never written into the chart (§6). B3 shows no capo control | C1: capo controls, shown only where the adapter has `supportsCapo`. B1 A1 is already approved: chart chords are sounding harmony, and `{capo}` is a hint only. |

**In:** the editor screen and route, both editors, preview, palette, sections panel, undo/redo, autosave and conflicts, the instrument and editor-mode preferences, an **Edit Chart** entry on the song screen, the unsaved-chart step in the account-switch dialog, copy, tests, bundle and license checks for the new packages, README and the B3 device checklist.

**Out:** transposition and capo controls, saving a transposed arrangement, setlists, performance mode (C1); backup and restore (C2); sync and sync conflicts (C3); revision history (EDT-10), section references and `{define}` chords (EDT-11), Nashville numbers and substitutions (P1); visual editing of directives, comments and tab or grid blocks (Source mode only); changes to the parser, `@/music/light`, the Dexie schema, D1, the Worker or the B2 Edit Details form.

## 2. Architecture

### 2.1 One canonical text

The arrangement's ChordPro `source` is the only copy of the chart. An `EditorSession` (`src/client/editor/session.ts`) is bound to one arrangement (or to "no chart yet") and holds:
- the text being edited;
- the save baseline (arrangement id, `localRev`, and the text last saved);
- the undo history.

Visual, Source and Preview are views of that text:
- Each editor reports its changes to the session as text changes.
- Switching modes hands the current text to the other view.
- Undo, redo, section changes, Load Latest and updates from another window replace the text in the session, and the active view redraws only what changed.
- Choosing another arrangement ends the session (after its flush, §9.3) and starts a new one.

The PRD's "custom structured representation only as an editing projection" holds: the Tiptap document is rebuilt from the text and serialized back to it, never stored.

### 2.2 Files

New:
- `src/client/views/ChartEditorView.vue` — the screen (§10).
- `src/client/components/editor/`:
  - `VisualEditor.vue` (Tiptap; own chunk)
  - `SourceEditor.vue` (CodeMirror; own chunk)
  - `ChordPalette.vue`, `SectionsPanel.vue`, `SaveStatus.vue`, `SourceIssues.vue`
- `src/client/editor/` (framework-free logic, unit-tested):
  - `session.ts`, `history.ts`, `autosave.ts`, `sections.ts`, `chords.ts` (entry validation and the palette's lists)
  - `unsaved.ts`: the unsaved-chart registry and per-owner recovery (§9.5)
  - `visual/`: `schema.ts`, `project.ts` (text → document), `serialize.ts` (document → text), `structure.ts` (canonical comparison), `guard.ts`, `normalize.ts`, `commands.ts`, `clipboard.ts`, `chord-view.ts`, `spacing.ts`
  - `source/`: `setup.ts`, `offsets.ts`, `highlight.ts`, `complete.ts`, `lint.ts`, `theme.ts`
- `src/client/db/library/preferences.ts` and `src/client/library/use-preference.ts` — device preferences (§6.4).
- `src/client/library/key-options.ts` — the 24-key list now inside `SongFormView.vue`, shared with the palette.

Changed:
- `router/index.ts`: route `song-chart`.
- `views/SongView.vue`: **Edit Chart**.
- `views/SongFormView.vue`: imports `key-options.ts` only.
- `components/SwitchAccountDialog.vue`: the unsaved-chart step (§9.5).
- `db/library/operations.ts`: `saveChart`, `addArrangementFrom`.
- `db/library/writes.ts`: exports its identity check for preference writes; its `stale` result now says why (§9.2).
- `music/index.ts`: exports `lexLine`, `literalLines`, `splitLines` and their types (public surface only; no engine change).
- `components/music/ChartView.vue`: default headings for `intro`, `instrumental`, `outro`.
- `copy/en.ts`, `styles/main.css`, `lint/boundaries.ts`, `lint/restrictions.ts`, `eslint.config.ts`, `scripts/bundle-checks.ts`, `scripts/provenance.ts`, `legal/notices.generated.ts`.
- `package.json`, `pnpm-lock.yaml`, `README.md`, `docs/device-verification.md`.

### 2.3 Dependencies and licenses

Pinned exactly, all MIT:
- `@tiptap/core` 3.35.1 and `@tiptap/pm` 3.35.1. Tiptap core imports only `pm/{commands,history,keymap,model,schema-list,state,transform,view}`, which reach the matching `prosemirror-*` packages, `orderedmap`, `rope-sequence` and `w3c-keyname`.
- `@codemirror/state` 6.7.6, `@codemirror/view` 6.44.2, `@codemirror/commands` 6.11.2, `@codemirror/autocomplete` 6.20.4 and `@codemirror/lint` 6.9.8. These reach `@codemirror/language`, `@lezer/common`, `@lezer/highlight`, `@lezer/lr`, `style-mod`, `crelt`, `w3c-keyname` and `@marijn/find-cluster-break`.

No `@tiptap/vue-3`, no Tiptap extension packages (every node is ours) and no `@tiptap/pm` subpaths beyond what core uses.

The provenance inventory gets one entry per bundled `name@version`. B1.1's build checks fail on any package missing from the inventory, on any license other than those `AGENTS.md` allows, and on any new credit or copyright comment, so the PR lists each entry and each reviewed comment.

**Known credit:** Tiptap's `escapeForRegEx` carries a Stack Overflow link in its source map. The PR records whether it ships, from the final build's chunk map. If it ships, it goes into `REVIEWED_CREDITS` and to the owner for review, as B1.1 did for zod.

`pnpm notices` regenerates About.

### 2.4 Bundles, boundaries and offline

- **Lazy loading:** the editor screen is a lazy route. The two editors are separate async chunks, loaded when their mode opens.
- **`scripts/bundle-checks.ts`** adds Tiptap/ProseMirror (`node_modules/(@tiptap|prosemirror-)`) and CodeMirror (`node_modules/(@codemirror|@lezer|style-mod)`) to its markers:
  - the entry chunk and the Library and song screens never load them;
  - the chunks holding them exist and are precached (OFF-01).
  - Unit cases cover each new marker. `tests/unit/build/bundle-checks.test.ts` gets the new chunk fixtures (§13.4).
- **`lint/boundaries.ts`:** `@tiptap/*`, `prosemirror-*`, `@codemirror/*`, `@lezer/*` and `style-mod` may be imported only under `src/client/editor/` and `src/client/components/editor/`.
- **`lint/restrictions.ts`:** calls to `setContent`, `insertContent` and `insertContentAt` are allowed only in `editor/visual/commands.ts`. Its helpers take ProseMirror `Node`/JSON content, never strings, so no editor path parses HTML (§12).
- Lint fixture tests cover both rules.
- **Missing chunk:** a missing editor chunk reports `readiness.reportChunkFailure()` (Reload), as the song screen does. Nothing in storage is touched.

## 3. Visual editor (Tiptap)

### 3.1 Schema and setup (`visual/schema.ts`, built with `@tiptap/core` `Node.create`)

| Node | Content and attributes |
| --- | --- |
| `doc` | `block+`. `bom` (the chart starts with U+FEFF; §3.2), `eol` (the chart's own line ending: the first terminator in the text, else `\n`) |
| `lyric` | Editable line: `(text \| chord)*`, `whitespace: 'pre'`. `eol` (the terminator after this line in the source) |
| `chord` | Inline atom. `inner`: the exact text between `[` and `]`, spaces included, so `[ G ]` and `[*Softly]` come back unchanged |
| `kept` | Locked block atom, never edited in place. `raw` (the line or lines exactly as written, inner terminators included), `eol`, `role`, `key` (a unique id for the guard), `label` (for sections) |
| `text` | — |

**Editor options:**
- Tiptap runs with `injectCSS: false`, `enableInputRules: false` and `enablePasteRules: false`.
- `enableCoreExtensions: { clipboardTextSerializer: false, paste: false, drop: false }`: §3.6 owns the clipboard.
- There is no History extension (§8), no gap cursor and no drop cursor.
- The editable root has `role="textbox"`, `aria-multiline="true"` and an `aria-label`.

**Base CSS:** with Tiptap's CSS off, `main.css` carries ProseMirror's required base rules. Without them, a browser types doubled or trailing spaces as U+00A0, which `whitespace: 'pre'` would keep in the chart. The rules:
- `white-space: pre-wrap; white-space: break-spaces`, `word-wrap: break-word` and `font-variant-ligatures: none` on the root;
- `white-space: normal` on `[contenteditable=false]`;
- `img.ProseMirror-separator`, `.ProseMirror-hideselection` and `.ProseMirror-selectednode`.

The rules are written for this app, not copied. An E2E check types a double space and a trailing space and finds U+0020 in the saved text (§13.3).

### 3.2 Text → document (`visual/project.ts`)

**BOM:** a leading U+FEFF belongs to the document alone. It is removed from line 0's text before node 0 is built, and `doc.bom` is set; nothing else holds it.

**Line kinds:** `parseChart(source)` decides each line's kind exactly as the song screen reads it (B1.1). Each source line becomes one node, except that a literal block becomes one node.

| Source, as the parser reads it | Node | Locked-line description (§3.4) |
| --- | --- | --- |
| A lyrics line where `lexLine` gives only text, chords and cues, every bracket span non-empty, and the same chord and cue spans as the parser's tokens | `lyric`; text tokens become text nodes with their exact source slices (escapes included), and chord and cue tokens become `chord` nodes | — (editable) |
| A blank or whitespace-only line | `lyric` holding that whitespace | — (editable) |
| A line holding only a directive Edit Details edits: `title`, `artist`, `composer`, the first key event, `tempo`, `time`, `copyright`, language (B2's `EditableField`) | `kept`, role `details` | "Change it with Edit Details or in Source mode." |
| A line holding only another metadata directive: `subtitle`, `album`, `year`, `lyricist`, `capo`, `x_*`, `{meta: …}` of other names, a later key change | `kept`, role `meta` | "Change it in Source mode." |
| A section start or end other than a literal block | `kept`, role `sectionStart` / `sectionEnd`, `label` from the parser | "Change it with Sections or in Source mode." |
| A line holding only a `comment`-family or `chorusRecall` directive, or a `#` comment line | `kept`, role `note` | "Change it in Source mode." |
| A literal block (`tab`, `grid`, `abc`, `ly`, `textblock`, `svg`), from its start line to its end line, or to the end of the chart when unclosed | One `kept`, role `literal` | "Change it in Source mode." |
| Anything else: a lyric line with an inline directive, a `#` comment, an empty `[ ]` or `[*]`, or tokens the lexer and parser read differently; several directives on one line; `kept`-kind directives (formatting such as `{textfont}`, `{new_page}`, `define`, selectors, unknown names); `transpose`; an unreadable line | `kept`, role `custom`; triggers the warning (§3.7) | "Kept as written. Change it in Source mode." |

A chart in raw mode (`tooLarge`, or `unreadable` as a whole) has no visual projection (§3.7).

### 3.3 Document → text, line endings and exactness

**Serialization (`visual/serialize.ts`):**
- A `lyric` is its text nodes as stored, plus `[` + `inner` + `]` for each chord.
- A `kept` is its `raw`.
- Each node except the last is followed by its `eol`; the last is followed by nothing, as `splitLines` defines it.
- The BOM is put back first when `bom` is set.

**Line-ending rules for edits (`visual/normalize.ts`):**
- **Enter:** ProseMirror's split gives both halves the line's attributes, so a new break uses the terminator of the line it splits.
- **Joining:** joining two lines (Backspace or Delete) keeps the first line's terminator.
- **Normalizing:** after every transaction, an `appendTransaction` sets the last node's `eol` to `''` and any other empty `eol` to the document's `eol`. So splitting an unterminated last line gives `A` the chart's `eol` and `B` none. Uniform charts are unaffected; in a mixed chart only a join chooses which terminator survives, deterministically, as stated.

**Canonical structure (`visual/structure.ts`):** two documents are equal when their node sequences match:
- type;
- for a `lyric`: adjacent text merged, chord `inner`, and `eol`;
- for a `kept`: `raw`, `role` and `eol`;
- and the document's `bom`.

`key` is excluded; it identifies locked nodes within one document.

**Invariants (tested, §13.1):**
1. Exact round trip: for every chart with a visual projection, `serialize(project(s)) === s`. The lexer's text tokens cover every character between brackets, and a `lyric` is built only when lexer and parser agree, so this holds by construction. A scratch run on the fixtures and their one-character mutations (18,445 lyric-line variants) found no mismatch.
2. Stable structure: after every accepted transaction and its normalization, `project(serialize(doc))` has the same canonical structure as `doc`.
3. Locked lines are kept: every `kept` node before a user transaction is still present afterwards, with its `key`, `raw` and relative order (§3.4).

### 3.4 What typing can't do (`visual/guard.ts`)

A ProseMirror `filterTransaction` refuses any user transaction (typing, deleting, IME, cut, paste or drop) that would:
1. change how a touched `lyric` line reads: the lexer must read the line's serialized text back as exactly its text runs and non-empty chords, with no directive or comment token and no unclosed `[` or `{`. So `{`, `#` and a `\` that would escape a chord's `[` are refused; or
2. remove or alter a `kept` node: the `key` → `raw` map and the order of `kept` keys must be unchanged.

When ProseMirror refuses a DOM-originated transaction it redraws the dirty range, so the screen stays in step with the document.

**App-made transactions:** undo/redo, section changes, Load Latest and updates from another window carry a meta flag and bypass the guard. They replace a node range with a fresh projection of the new text.

**Refusals:** each refusal is announced once, politely, with the hint that fits:
- a syntax character: "That character is part of ChordPro formatting. To type it, use Source mode.";
- a locked line: that line's description from §3.2.

**`[`:** typing `[` doesn't insert it. It opens the palette's chord field at the cursor (§6).

### 3.5 Chords at the cursor (`visual/commands.ts`)

| Command | Where | Change |
| --- | --- | --- |
| Insert | A text cursor in a `lyric` | One `chord` node at the cursor: at a word's start, mid-word (`lyr[D/F#]ics`), at the line's end, or next to other chords |
| Replace | A selected `chord` node | Only that node's `inner` |
| Remove | A selected `chord` node | Only that node |

Each command is one undo step, and nothing else on the line changes (tested character by character). Clicking or tapping a chord selects it; the arrow keys step over chords and Backspace or Delete removes one.

**Display (`chord-view.ts`):**
- Each chord is a zero-width anchor at its position. Its label sits above the text, set with `textContent`, never HTML.
- A visually hidden "Chord " (or "Cue ") prefix is real text inside a non-editable span. There is no `aria-label` on a generic element and no interactive role inside the textbox.
- Cues are italic. A bracketed token that isn't a chord the engine recognizes is underlined with dots and described as kept as written.
- Lines reserve room above for labels.
- **Spacing (`spacing.ts`):** a pure function of the measured anchor x, label width, row and line end. It adds space before an anchor only where its label would overlap the previous label on the same row, and after the last anchor where its label would run past the line box, so lines wrap instead of overflowing.
- **Measuring:** a `requestAnimationFrame` pass reads the rects once and writes margins through the CSSOM (allowed by the CSP), on changed lines and on resize.
- **E2E:** labels never overlap, each starts within 1 px of its anchor, and a 320 px viewport has no horizontal overflow.

### 3.6 Clipboard and drop (`visual/clipboard.ts`)

ProseMirror parses HTML before its own `handlePaste` and `handleDrop` props run. So the editor handles `paste`, `drop`, `copy` and `cut` in `handleDOMEvents`, calling `preventDefault()` before ProseMirror sees the event.

**Paste and drop:**
- Only `text/plain` is read. An HTML-only payload inserts nothing and announces "Only plain text can be pasted here."
- Text with line breaks, directives or comments splits the current line at the cursor and goes in as its own lines, read as §3.2 reads a chart; a single line of text, chords and cues goes in inline.
- Pasted line breaks take the chart's `eol`.
- A paste or drop is accepted only if the whole new text projects back to the same structure everywhere outside the inserted lines, so a pasted `{start_of_tab}` can't swallow the lines after it. Otherwise it's refused with the syntax hint.
- Drops from outside are handled as pastes, and chords aren't draggable.

**Copy and cut:** they put the selection's ChordPro text (`serialize` on the slice, with the chart's `eol`) on the clipboard as `text/plain` only. Cut then deletes through the guard.

### 3.7 When Visual is offered

| Chart | Behavior |
| --- | --- |
| No `custom` nodes | Visual is available. `details`, `meta`, `note`, section and `literal` lines show locked, text as written, with a short role label |
| `custom` nodes | Opening the editor starts in Source with the approved notice: "This chart has custom formatting that the visual editor doesn't support yet. You can keep editing it safely in Source mode." Choosing Visual asks first, with the same text and **Keep Editing in Source** (default) / **Switch to Visual**. In Visual those lines show locked and say they're kept as written |
| Raw mode | Visual is unavailable, with a sentence saying why |

Locked lines never change in Visual (§3.4). The warning covers what Visual can't edit, not a risk of loss.

**Undo into a raw chart:** when an undo step in Visual leaves a chart without a projection, the editor switches to Source and says why.

## 4. Source editor (CodeMirror 6)

### 4.1 Setup (`source/setup.ts`, `source/theme.ts`)

**Extensions:**
- `lineNumbers`, `highlightSpecialChars`, `drawSelection` and `EditorView.lineWrapping`;
- `defaultKeymap` (no `indentWithTab`, so Tab leaves the editor);
- the session's undo/redo bindings, and Mod-S to save now;
- autocomplete, lint and highlighting (below);
- `contentAttributes` with an `aria-label`.

Not used: CodeMirror history (§8), `lintGutter` and `highlightWhitespace`.

**CSP `style-src 'self'`:** CodeMirror's `style-mod` writes a `<style>` element when mounted in a document, which this policy refuses. It uses a constructed stylesheet only inside a shadow root. So `SourceEditor.vue` mounts the view in an open shadow root (`EditorView({ root })`). CodeMirror otherwise sets styles only through the CSSOM, which the CSP allows.

**CSP `img-src 'self'`:** `@codemirror/lint`'s base theme draws underlines as `data:` SVG background images, which this policy blocks. `theme.ts` overrides `.cm-lintRange-{error,warning,info,hint}` with `background-image: none` and draws the underline with `text-decoration` (wavy, in the theme's colours).

**Theme:** `theme.ts` reads the app's CSS custom properties, which inherit into the shadow tree. It sets a `:focus-visible` outline with `var(--ring)`, because the app's global focus rules don't cross the shadow boundary.

**E2E (§13.3):** no CSP violation while a diagnostic is shown, and CodeMirror's computed styles (`.cm-editor` is `display: flex`; a lint range has its underline).

### 4.2 Positions and line endings (`source/offsets.ts`)

- `EditorState.lineSeparator` is the chart's `eol`.
- The session's text is always `state.sliceDoc()`, never `doc.toString()` (which joins with `\n`).
- CodeMirror counts its separator as one position, and any other terminator in a mixed chart stays inside a CodeMirror line as ordinary characters. So `offsets.ts` maps both ways: source offset = position + (separators before it) × (`eol.length` − 1). Every diagnostic, completion, palette insertion and undo step goes through this mapping. No code assumes CodeMirror lines are parser lines.
- A `transactionFilter` turns line breaks in typed, pasted or dropped text (`\r\n`, `\r`, `\n`) into the chart's `eol`. Terminators already in the text are never changed.
- A leading BOM stays in the text.
- Tests use a real `EditorState` (§13.1).

### 4.3 Highlighting, autocomplete and validation

**Highlighting (`highlight.ts`):**
- A `ViewPlugin` decorates the visible range. Each CodeMirror line is cut into its `splitLines` segments, and each segment is lexed on its own with B1's `lexLine`, so a `[` can never pair with a `]` on another source line.
- It marks chords, cues, directives (name and value), `#` comments and `%{…}` expressions.
- Segments inside literal blocks (`literalLines` over the whole text) get a literal class and no chord marks; a segment the lexer can't close gets an "unreadable" class.
- `highlightSegments(lineText, startLine, literal)` is pure and unit-tested.

**Autocomplete (`complete.ts`):**
- It opens after an unclosed `[` in the cursor's source line. It offers the palette's key suggestions for the key in effect there, then the chords already in the chart, filtered by the typed prefix.
- Choosing one inserts the chord, plus `]` when none follows.
- Only chords `chords.ts` accepts are offered.

**Validation (`lint.ts`, `SourceIssues.vue`):**
- A CodeMirror `linter`, 300 ms after typing, runs `parseChart` and maps each `ChartIssue` by its source line's `start` offset (and the token, when `text` locates it) through `offsets.ts`:
  - warnings: `unreadableLine`, `sectionMismatch`, `unclosedBlock`, `invalidKey`, `invalidCapo`;
  - information ("stays as written"): `unsupportedChord`, `unrecognizedQuality`, `solfegeChords`, `transposeInstruction`, `capoHint`.
- The underline is only a marker. Messages are never hover-only: the **Lines to check** list under the editor shows each one with its line number, and **Go to line** (44×44) moves the cursor there.
- When the cursor sits on a line with an issue, its message also shows above the editor, announced politely.
- Whole-chart `tooLarge` and `unreadable` show as a notice above the editor.

## 5. Preview

`layoutChart(parseChart(text), {})` rendered by `ChartView`, the same code the song screen and C1's performance mode use. It runs 150 ms after the last change.

Preview is a third mode on every screen size. At `lg` and wider, **Show Preview Alongside** (on by default there) puts it next to Visual or Source. It's read-only and needs no network.

## 6. Chord palette, diagrams and the instrument preference

### 6.1 Key and suggestions (EDT-09, MUS-04)

- **Key:** the key in effect at the cursor's line (the last key event at or before it, else the opening key). A **Key for suggestions** select (the 24 keys of `key-options.ts`) overrides it for this editing session; it never writes the chart, and Edit Details still owns the chart's `{key}`.
- **Above the lists:**
  - with a key: the approved "Suggestions based on the key of {key}. Nothing changes until you choose it." (shown as text, not a hover tooltip), and the scale (`scaleNotes`);
  - with none: the approved "Choose a key to explore chord suggestions." and the select.
- **Lists:** `suggestChords(key)` triads and sevenths (minor keys add the harmonic-minor V and V7), labelled by chord name only (no Roman numerals, which are P1). Then **Chords in this song**: distinct chords in order of first use, up to 24.
- **Type a chord:** accepted when `analyzeChord` reads a chord with a known quality, or `N.C.`; Unicode accidentals are accepted. Anything else, or a value containing `[`, `]`, `{`, `}` or a line break, gets "This isn't a chord Alabaster Notes recognizes yet." with an example.

### 6.2 Applying (EDT-03, EDT-09)

Choosing a suggestion, a song chord or a typed chord makes it the candidate and shows its diagram. Nothing changes until an action is pressed:
- with a text cursor: **Insert {chord}**;
- with a chord selected: the current chord and the candidate side by side, each with its diagram, and **Replace {from} with {to}**; **Remove {chord}** is always offered;
- with the cursor on a locked line, or in Source inside a directive, comment or literal block: Insert is disabled, with a sentence saying where to put the cursor.

The palette works in Visual and Source:
- In Source, a cursor inside `[…]` (lexer on the cursor's source line) selects that chord, and Insert writes `[X]` at the cursor (mapped through `offsets.ts`).
- Focus returns to the editor after an action.
- Typing `[` in Visual focuses the chord field, and Escape returns to the editor.

### 6.3 Diagrams (MUS-05, MUS-06)

- `guitar.diagram(sounding, { capo: 0, regionKey })` or `piano.diagram(…)`, shown with B1's `GuitarChordDiagram` and `PianoChordView`.
- Unsupported chords show the approved "This chord is preserved, but a diagram isn't available yet."
- The chord label is the same for both instruments.

### 6.4 Preferences (MUS-07)

**Instrument** (Guitar / Piano) and the **last editor mode** (Visual / Source) are device preferences:
- They live in the library database's existing `preferences` table, as `{ key, libraryId, value, updatedAt }`, so they're per library and per device.
- Each value is validated with Zod on read; an invalid value reads as the default (guitar, visual).
- Writes go through `writePreference`: the same identity check as `runWrite`, the shared account lock, and the `preferences` table alone. Preferences aren't synced entities, so there's no outbox entry (C2's backup includes preferences; C3 decides sync).
- They never touch the chart.
- B3 shows no capo control (§1, MUS-07).

## 7. Sections (EDT-06)

### 7.1 Panel (`SectionsPanel.vue`)

The panel lists the sections `parseChart` finds in the current text (literal blocks included), each with **Rename**, **Duplicate**, **Move Up**, **Move Down** and **Delete**, plus **Add Section** (Intro, Verse, Chorus, Bridge, Instrumental, Outro, Custom).
- A section with no label shows its default heading (the copy catalog's section names, or its kind as written).
- Rows can also be dragged with a pointer. The buttons are the touch and keyboard alternative, and work everywhere.
- Delete asks first and says Undo can bring the section back.
- The panel works in every mode, Preview included. In Visual, section lines show as locked headings.

### 7.2 Source changes (`editor/sections.ts`)

Each change is a pure function of the text: one undo step, re-parsed to confirm the expected sections and every line outside the change before it's applied. Otherwise it's refused and nothing changes. It touches only the lines it moves, copies or removes.

| Change | Text written |
| --- | --- |
| Add | `{start_of_<kind>: <Label>}`, an empty line, then `{end_of_<kind>}`, using the chart's `eol`. Kinds `verse`, `chorus`, `bridge`, `intro`, `instrumental`, `outro`; Custom writes `start_of_part` with the musician's name. ChordPro allows any letters, digits and underscores here, and other apps read unknown sections as lyrics. Labels come from the catalog ("Verse N" counts existing verses). It goes after the end of the section holding the cursor, else after the last section, else at the end of the chart, with an empty line before it unless one is already there. |
| Rename | Only the start directive's value span: `{sov: Verse 1}` becomes `{sov: Verse 2}`, and `{start_of_chorus}` becomes `{start_of_chorus: Refrain}`. Name and form are kept. Refused, with a sentence, for an attribute label (`label="…"`), an empty name, or `{`, `}` or a line break. |
| Duplicate | The section's lines, start to end, inserted after its end line (with an empty line between). The label is kept. |
| Move Up/Down | Swaps the section's lines with the neighbouring section's; the lines between them stay put. |
| Delete | Removes the section's lines, start to end. |

**When a change is offered:**
- **Boundary lines:** Duplicate, Move and Delete are offered only when the section's start and end lines each hold that one directive and whitespace. The parser accepts `{end_of_verse} {tempo: 80}` and `{eov} # note`, and whole-line moves would carry or drop the tempo or the comment. When a boundary line holds anything else, those actions are disabled and the panel says the section can be changed in Source mode.
- **Malformed sections:** when the parser reports `sectionMismatch` or `unclosedBlock`, the panel offers no changes and says the sections can be changed in Source mode.

**Text details:**
- **Terminators:** each line keeps its own. When a change moves a line away from the end, it gets the chart's `eol`, and the new last line gets none.
- **BOM:** a leading BOM is removed before a change and put back at offset 0, so it never moves with a section or is lost.

## 8. Undo and redo (EDT-08, `editor/history.ts`)

**One history per session, across modes:**
- Entries are text diffs (offset, removed, inserted), never snapshots.
- Typing merges into one step until a 1 s pause, a non-adjacent edit or a mode switch.
- Each chord command, section change and paste is its own step.
- At most 500 steps or 2,000,000 stored UTF-16 code units; the oldest go first. A new edit clears redo.
- It ends when the session ends (another arrangement, leaving the screen); autosave has saved everything by then (§9.3).

**Barriers:** an update from another window and Load Latest (§9.4) clear the history before they apply. Undo never reaches past another window's saved version, so autosave can't overwrite it unasked. Recovering the musician's own version is the explicit choice in §9.4.

**Commands:**
- **Undo** and **Redo** toolbar buttons (44×44, disabled when empty);
- Mod-Z, Shift-Mod-Z and Mod-Y in both editors;
- `beforeinput` `historyUndo`/`historyRedo` (iOS shake and three-finger gestures) is caught by both editors and routed to the session.

**Applying a step:** the session replaces the text. CodeMirror gets a minimal change through `offsets.ts`. Tiptap re-projects and replaces only the changed node range (§3.4, app-made). The cursor goes to the end of the restored change. An undone or redone change is an ordinary edit for autosave.

## 9. Autosave and saving (EDT-07, SYN-01)

### 9.1 Writes (`db/library/operations.ts`, one `runWrite` each)

**`saveChart(deps, { songId, target, source })`** returns `{ arrangementId, rev }`. `target` is `{ kind: 'arrangement', id, rev }` or `{ kind: 'first', name }`.

- **Arrangement:**
  - Requires the live song and arrangement, with `arrangement.songId === songId` and `localRev === rev`; otherwise `changed`.
  - An unchanged source returns `ok` with the same rev and writes nothing.
  - Otherwise it puts the arrangement and touches the song (Recently edited, search reindex by `touchRev`), and returns `rev + 1`. `runWrite` raises an arrangement's `localRev` by exactly one per put; a test reads the stored record.
- **First:** for a song with no chart. Requires the live song and no live arrangement; otherwise `changed`. Creates "Original", touches the song, and returns the new id with rev 1.
- **Too long:** `source.length > LIMITS.chartSource`, or a body over `MAX_BODY_BYTES`, is `invalid`.
- **Outbox:** B2's coalescing keeps one unsent entry (`pending`, zero attempts) per arrangement, however many autosaves run.
- **Song fields:** never touched. Editing `{title}` in Source changes only the chart, as B2 §3.2 maps it.

**`addArrangementFrom(deps, { songId, name, source })`** returns `{ arrangementId, rev }` and requires the live song. Callers pass `fitUtf16(format('name.copy', { name }), LIMITS.arrangementName)`, so a long name still validates. It is offered only once the session has an arrangement (not for "no chart yet").

**Why `stale` happened:** `runWrite`'s `stale` is split by reason, through an added `reason` on that one result kind. Existing callers keep treating every `stale` as they do today.
- `closed`: the library handle isn't `open` (a back/forward-cache suspend, an idle reconnect).
- `switched`: the owner session is gone, or the active profile or database belongs to someone else.

### 9.2 The autosave controller (`editor/autosave.ts`)

The controller is pure, with injected timers, and is bound to one session (its arrangement id or "first").

| Rule | Detail |
| --- | --- |
| When | 800 ms after the last change, or 5 s after the first unsaved change while typing goes on (PRD §7: within 1 s of a pause) |
| One at a time | Edits made during a save are saved next, with the latest text |
| Idle | The session starts `idle`, with nothing to save, and shows no status: an opened chart isn't called saved by a session that hasn't saved it. For a song with no chart, the prefilled header (§10.1) is the baseline; leaving untouched creates nothing |
| `saved` | Only after the write returned `ok` and the session's text still equals what was written; otherwise `unsaved` again |
| `failed` | Retried after 2 s, 5 s and 15 s, then waits for the musician |
| `stale` `closed` | Waits, still `unsaved`, and saves as soon as the handle is `open` again (including after `pageshow`). After 15 s it shows as `failed`, with retry |
| `stale` `switched` | Terminal: shown as switched (§9.5), with no retry offered |
| `storage-full`, `invalid` | No automatic retry |
| `changed` | Pauses autosave for §9.4 |
| `flush()` | Saves now and resolves `true` only once the latest text is committed |

**Own writes:** before each `saveChart` call, the controller records `{ rev: expected rev + 1, text }`. A live arrangement emission with exactly that `localRev` and `source` is the editor's own write, whether it arrives before or after the save resolves. Any other newer `localRev` is another window's.

What `SaveStatus.vue` shows for each state:

| State | Shown |
| --- | --- |
| Idle | Nothing |
| Saved | "Saved", or "Saved on this device" while offline (approved) |
| Unsaved | "Unsaved changes" (approved, from COPY.md) |
| Saving | "Saving…" (approved) |
| Failed | A button, "Couldn't save — tap to retry or export a copy." (approved), and **Export a Copy** |
| Storage full | `form.storageFull`, **Try Again**, **Export a Copy** |
| Too long | "This chart is too long to save. Shorten it, or export a copy to keep it.", **Export a Copy** |
| Switched | "Another songbook is open on this device now, so this chart can't be saved here. Export a copy to keep your changes.", **Export a Copy** |

**Announcements:** failures, conflicts and the switched state are announced assertively, and the first "Saved" after a failure politely; routine saves aren't announced.

**Export a Copy** hands the session's text to the browser as `<title>.chordpro` (B2's `textFile`/`saveFile`) and never claims a file was saved.

### 9.3 Leaving and switching arrangements

**Guards:**
- `onBeforeRouteLeave` covers Done, the navigation, Edit Details and every other route.
- `onBeforeRouteUpdate` covers a new `?arrangement=` (the header select, Back/Forward) and another song's `/chart`.

**What a guard does:**
- `idle` or saved: go.
- Otherwise `flush()` ("Saving…"), with writes pinned to the outgoing session's arrangement and rev; go when it resolves `true`.
- Otherwise B2's confirm dialog (**Leave Without Saving** / **Keep Editing**), with Export a Copy in the status. Keep Editing leaves the route, and the header select, on the current arrangement.
- An update that proceeds ends the session and starts a new one for the new arrangement: history, baseline, autosave and conflict state all reset. So Undo can never write one arrangement's text into another.

**Page lifecycle:**
- `visibilitychange` to hidden flushes (switching apps on iOS fires it while the page is still active).
- `pagehide` doesn't: on a persisted `pagehide` the app's capture listener suspends the database (`page-lifecycle.ts`), and the `closed` rule above saves after `pageshow`.
- `beforeunload` asks unless the state is idle or saved.

A save started as the page goes away is best effort. Only a confirmed "Saved" is promised to survive a force-quit (§15).

### 9.4 Other windows

The editor watches its arrangement live (`useSongDetail`). The owner-session check comes first: when the session's owner is gone (§9.5), the live query's "song not found" is shown as switched, not as deleted.

| What arrives | Editor state | Result |
| --- | --- | --- |
| Another window's newer `localRev` (§9.2 own-write rule) | Idle or saved, nothing pending | The new text loads behind a history barrier (§8); "This chart was updated in another window." (polite) |
| The same | Unsaved, saving or failed, or a save returns `changed` | Autosave pauses. A banner says the chart changed elsewhere and the musician's version is still here, with three choices (below). Nothing is overwritten without one of them. |
| The arrangement deleted | Any | `form.chartDeletedElsewhere`, with **Save as New Arrangement** and **Export a Copy** |
| The song deleted | Any | `form.deletedElsewhere`, with **Export a Copy** |

The three choices in the banner:
- **Save as New Arrangement** writes the session's text with `addArrangementFrom`, and a new session continues on it.
- **Load Latest** asks first: "Load the latest version? Your version in this window will be replaced. Save it as a new arrangement first to keep both." (**Load Latest** / **Keep My Version**). It then replaces the text behind a barrier.
- **Export a Copy**.

**Save as New Arrangement** is also always in the toolbar menu once an arrangement exists: EDT-08's explicit duplication, which leaves the current arrangement as last saved.

### 9.5 Identity and account switches

**Writes:** the editor binds to its owner session (`useOwnerSession`). After a switch `deps()` is null and every save is `stale` `switched`, so nothing is written to another library (AGENTS.md identity isolation).

**Switching in this window.** The switch dialog lives in `LibraryGate`, so it can open on the editor screen.
- **Registration:** `unsaved.ts` keeps a registry each open editor joins with `flush()`, `hasUnsaved()`, `title` and `exportCopy()`.
- **On open:** `SwitchAccountDialog` awaits `flushAll()` before it captures the outbox count, so a saved chart is in the count it shows.
- **Unsaved text left:** if an editor still has unsaved text (a failed or refused save), the dialog adds "Changes to the chart for "{title}" haven't been saved. Export a copy before switching to keep them." with **Export a Copy**.
- **Confirming:** this is the musician's explicit choice. The switch then remounts every screen (`AppShell`'s `songbookKey`) and the unsaved text is discarded. It is never written to, or shown in, the incoming songbook.

**Switching in another window.**
- That window can't flush this one. When this editor's owner session ends while it holds unsaved text, `unsaved.ts` keeps the text in memory, keyed by the owner's user and library ids and the arrangement id, before the remount.
- The incoming account never sees it. Nothing renders it unless the active session is that owner again.
- If the owner becomes active again in this window and reopens that chart, the editor offers "Unsaved changes from before the switch are still in this window." with **Restore Them** / **Discard**. Restoring starts as unsaved edits on the then-current text, through the normal save path and its `changed` check.
- Closing the window discards the text. The device checklist notes this limit.

## 10. Screen, entry points, layout and accessibility

### 10.1 Route and entry

- **Route:** `/songs/:songId/chart` (`song-chart`, `?arrangement=`), lazy. The title key is `editor.title`, and the tab title is the song's title (`documentTitleFor`), as on the song screen.
- **Entry:** the song screen gets a primary **Edit Chart** (Edit Details becomes outlined).
- **A song with no chart:** `song.noChart` mentions Edit Chart. The editor then starts with `{title: <song title>}` and an empty line (via `updateDirectives`; empty if that's refused) as the session's baseline. Nothing is saved until the first change, which creates "Original".
- **Arrangement:** an unknown `?arrangement=` falls back to the first, as on the song screen.

### 10.2 Layout

- **Header:** an h1 "Edit the chart for "{title}"" (focused on arrival, `useRouteHeading`), the arrangement (a select when there are several), and **Done**.
- **Toolbar:** the mode toggle (Visual / Source / Preview), Undo, Redo, Sections, Chords, a menu (Save as New Arrangement) and the save status. It's sticky, so the software keyboard never hides it.
- **Body:** the editor (with **Lines to check** under Source); at `lg` and wider, an aside holding the palette and preview.
- **Phone:** one column; Chords and Sections open as panels under the toolbar. Targets are 44×44, with no hover-only actions and no horizontal overflow at 320 px.
- **Starting mode:** the saved editor-mode preference, except per §3.7.

### 10.3 Keyboard and accessibility

- **Keys:** Mod-Z, Shift-Mod-Z, Mod-Y, Mod-S, `[` (Visual), Escape (palette back to editor). Tab always leaves an editor.
- **Editors:**
  - both editors expose a textbox with `aria-multiline` and a label: CodeMirror's content element natively, Tiptap's root with `role="textbox"`;
  - chords read through hidden text ("Chord G", "Cue Softly"), with no interactive roles inside the textbox;
  - locked lines carry their §3.2 description.
- **Focus:** visible in both editors, the shadow root included.
- **Display:** Reduce Motion is respected; contrast is checked in light and dark (axe).

## 11. Copy

- **Approved, verbatim from COPY.md**, added to `approved`:
  - "Unsaved changes";
  - "Suggestions based on the key of {key}. Nothing changes until you choose it." (the catalog test maps `{key}` to COPY.md's `[G]`);
  - "Choose a key to explore chord suggestions.";
  - the custom-formatting warning (§3.7).
  - Already present: `save.saved`, `save.savedOnDevice`, `save.saving`, `save.failed`, `diagram.unavailable`, `form.storageFull`, `form.chartDeletedElsewhere`, `form.deletedElsewhere`, `confirm.leave.*`.
- **Proposed** (drafted in this plan where quoted; refined in Gemini 4 Neon's Voice & Copy pass):
  - **Screen:** title, h1, Edit Chart and Done; mode and editor labels; Undo and Redo; Show Preview Alongside.
  - **Visual editor:** the syntax-character and plain-text-only hints; the four locked-line descriptions (§3.2); chord and cue prefixes; Visual unavailable, and switched to Source after an undo; Keep Editing in Source and Switch to Visual.
  - **Saving and other windows:** too long; switched; updated elsewhere, changed elsewhere, and the Load Latest confirmation with Keep My Version; Save as New Arrangement; the switch dialog's unsaved-chart line; Restore Them and Discard, with their sentence.
  - **Palette:** heading, key select, scale, lists, the chord field, its hint and error, Insert/Replace/Remove, Now/New, instrument and placement.
  - **Sections panel:** actions, kinds, rename, delete confirmation, malformed, boundary line, attribute label.
  - **Source mode:** Lines to check, Go to line, and the lint messages per issue code.
  - **Other screens:** section headings Intro, Instrumental and Outro; the revised `song.noChart`.
- No COPY.md string changes. Every new key is used, as the catalog test requires.

## 12. Security, privacy and data integrity

- **Rendering:** lyrics and chords are rendered only as text (ProseMirror text nodes, `textContent`, Vue interpolation).
- **Clipboard:** it's intercepted before ProseMirror parses anything (§3.6), and only `text/plain` is read. No editor code passes a string to Tiptap's content APIs (lint, §2.4), so imported text is never parsed as HTML or executed.
- **Network:** no new requests and no new hosts. The editor works fully offline.
- **CSP:** unchanged (`style-src 'self'`, `img-src 'self'`, no `unsafe-eval`).
  - Tiptap's style tag is off.
  - CodeMirror's styles go into a constructed sheet in its shadow root.
  - CodeMirror's `data:` image underlines are replaced, and its gutter and whitespace images aren't used.
- **Logging:** nothing logs chart text (AGENTS.md).
- **Writes:**
  - every chart write is one `runWrite` with its outbox entry (SYN-01);
  - "Saved" appears only after the write committed and the text still matches;
  - other windows' edits are never overwritten or brought back without the musician's choice (§8 barriers, §9.4);
  - identity is bound to the owner session, and unsaved text never crosses accounts (§9.5).
- **Limits:** the chart is capped at 60,000 characters (`LIMITS.chartSource`), as the parser and the wire schema already are.
- **Storage:** no Dexie schema version, no D1 migration and no server change.

## 13. Tests

### 13.1 Unit (Vitest)

**`editor/visual` mapping:**
- Invariant 1 (§3.3) on:
  - the 17 fixtures and 3 goldens, and CRLF, CR, mixed endings, BOM, trailing and no trailing newline;
  - literal blocks (closed, unclosed, empty);
  - `[ ]` and `[*]`;
  - every role in §3.2;
  - the mutation corpus: every fixture with each character deleted, and each of `[ ] { } \ * # " = : ! 1 ␠ ⇥ %` inserted at every position.
- Raw charts have no projection. The role of each line is checked against a table, `{x_custom: …}` and `{subtitle: …}` as `meta`.

**Visual edits, in a real headless Tiptap `Editor` (jsdom, as a scratch run confirmed works with these nodes):**
- **Chord commands** with exact expected text: insert at a word's start, mid-word, at the line's end and next to another chord; replace; remove.
- **Line edits:** Enter (`keyboardShortcut('Enter')`) in the middle and at the end of an unterminated last line and of a CRLF line; Backspace joining lines; Delete at line end.
- **The guard** refuses `{`, `#`, a `\` before a chord, deleting or typing over a `kept` line (with the right hint), and a paste that would change other lines. It accepts Spanish text and IME-style replacements.
- **After each step:** invariants 2 and 3.

**Property test:** seeded random sequences of typing, Enter, Backspace, Delete, chord commands and pastes on every fixture. After each accepted transaction: invariants 2 and 3, and untouched lines byte-identical.

**`spacing`:** overlap on one row, rows kept apart, no space where labels fit, a long trailing label.

**Source mode, in a real `EditorState` with the setup's extensions:**
- **`offsets`:** for BOM, CRLF and mixed-ending charts (`A\r\nB\nC\rD`), each of the following, then the saved text is checked exactly:
  - edit after a break;
  - accept a completion;
  - insert from the palette;
  - place each lint diagnostic on its source line;
  - undo and redo through the session.
- **Line endings:** typed and pasted breaks become the chart's `eol`; existing terminators are never changed.
- **`highlightSegments`:** each token kind, literal blocks, and a mixed-ending line that is two source lines.
- **`lint`:** each issue code mapped by offset.
- **`complete`:** candidates from the key, the song's chords and the prefix; the closing `]`.

**Session and saving:**
- **`history`:** grouping, pauses, step kinds, the bounds, redo cleared, steps across modes, barriers.
- **`autosave`** (fake timers):
  - the 800 ms and 5 s timings; single flight; the edit-during-save path;
  - `idle` until the first change;
  - `saved` only after `ok` with equal text;
  - the retry schedule; `closed` waiting and saving on reopen; `switched` terminal; no retry for the other failures; the pause on `changed`;
  - `flush()` resolving `false` until committed;
  - own-write recognition when the live emission arrives before the save resolves.
- **`session`:** a new arrangement resets history, baseline and autosave; undo after a switch can't touch the old arrangement.
- **`unsaved`:** the registry's `flushAll()`; recovery kept per owner, never returned for another session, restored for the same owner.

**Other modules:**
- **`sections`:**
  - each change and kind; numbering;
  - rename forms (`{sov: …}`, `{start_of_chorus}`, attribute refused);
  - CRLF and the last-line rule; BOM kept at offset 0;
  - boundary lines with inline metadata and with a trailing comment disable Duplicate, Move and Delete;
  - refusal when malformed; lines outside the change untouched.
- **`chords`:** accepts G, Em7, Dsus4, Bdim, Caug, C/E, F#m7b5, F♯m, N.C.; refuses Chorus, x2, empty input, brackets and braces.
- **Operations** (fake IndexedDB):
  - `saveChart` rev check (returned rev equals the stored `localRev`), the unchanged no-op, `invalid` when too long, the song touched;
  - ten autosaves leave one pending outbox entry;
  - first-chart creation and its `changed` precondition;
  - `stale` with `closed` (handle not open) and with `switched`; storage-full mapping;
  - `addArrangementFrom` with a 120-unit name.
- **Preferences:** written per library; an invalid stored value reads as the default; no outbox entry; refused after a switch.
- **Build:** `bundle-checks` cases for the new markers; lint-boundary and content-API restriction cases; the copy catalog.

### 13.2 Component (Vitest + jsdom, B2's harness: real stores, router and fake IndexedDB)

- **`ChordPalette`:** key-based lists, the no-key state, entry validation, Insert/Replace/Remove events, the current chord visible while replacing, the instrument preference saved, the diagram's "unavailable" text.
- **`SectionsPanel`:** buttons and disabled ends, rename, delete confirmation, the malformed and boundary-line states.
- **`SaveStatus`:** every state and its copy; idle shows nothing; offline uses "Saved on this device".
- **`SourceIssues`:** lists every diagnostic with its line; Go to line.
- **Failed write, then retry:** a Dexie `updating` hook on `arrangements` throws once. Failed is shown, then the scheduled retry saves, then "Saved".
- **Account switch with an unsaved editor** (B2 harness `switchTo`): the dialog shows the unsaved-chart line after `flushAll()` fails, and confirming leaves the incoming library with neither the text nor an outbox entry for it. A switch made outside the dialog keeps the text only for the original owner, and switching back offers Restore Them.
- **The song screen:** the Edit Chart link, and the no-chart state.

### 13.3 End-to-end (Playwright, Chromium, B2's enrolled-offline setup) — `tests/e2e/editor.spec.ts`

| Test | What it covers |
| --- | --- |
| B3-1 Offline round trip | In Visual, type a lyric line with a double space and a trailing space, insert a chord mid-word, replace it, remove another; "Saved" appears. Source shows the exact ChordPro, with U+0020 spaces; type in Source; Preview shows the chord above its word. A cold relaunch offline keeps every edit, and the outbox holds one entry for the arrangement. |
| B3-2 Sections | Add, rename, duplicate, Move Up/Down (buttons and keyboard), drag, delete with confirmation; Undo brings it back; the text matches. |
| B3-3 Undo across modes | Edit in Visual, switch, edit in Source, undo twice to the original, redo. |
| B3-4 Unsupported content | A chart with `{new_page}` and `{foo: bar}` opens in Source with the notice, and Visual asks first. A chart whose only extra is `{x_custom: …}` opens in Visual with that line locked, with no warning. Editing lyrics in Visual leaves every locked line byte-identical. A raw chart offers Source only. |
| B3-5 Two tabs | Both edit; the second gets the banner; Save as New Arrangement keeps both versions. Load Latest asks first, then Undo stops at the barrier. A clean tab picks up the other's save. |
| B3-6 Leaving and switching arrangements | Typing then navigating away saves without a dialog; `visibilitychange` hidden saves. Typing in arrangement A then choosing B in the header while A's write is in flight: A has the text, B is unchanged and opens, and Undo in B does nothing. |
| B3-7 Mobile smoke (iPhone and iPad viewports, touch) | Tap into Visual, type, insert a chord from the palette, switch modes, Undo from the toolbar, open Sections, read a Source diagnostic in Lines to check. No horizontal overflow at 320 px; 44×44 targets. |
| B3-8 Chord labels | On a dense line, labels don't overlap, and each starts within 1 px of its anchor. |
| B3-9 Accessibility and CSP | axe (no serious or critical violations) in Visual, Source with a diagnostic shown, and Preview, light and dark. No CSP violations in any test. CodeMirror's computed styles are present. |
| B3-10 Clipboard | Pasting a payload whose HTML and plain text differ inserts only the plain text. An HTML-only paste inserts nothing. Copying several Visual lines and pasting them into Source and back into Visual gives the same ChordPro. |

Playwright WebKit was tried for B3-7 and B3-9 and can't run here: the host is missing WebKit's system libraries, and installing them needs root. Safari is covered by `[Human Gate] B3` (§15).

### 13.4 Changes to existing tests

| Test | Change | Reason |
| --- | --- | --- |
| `library-ui.test.ts` "shows a song with no chart truthfully" | New `song.noChart` text | The copy now mentions Edit Chart |
| `tests/unit/build/bundle-checks.test.ts` | New chunk fixtures and markers for the editor chunks | §2.4 placement checks |
| `tests/unit/build/lint-*.test.ts` | New boundary and restriction cases | §2.4 rules |
| `tests/unit/copy/catalog.test.ts` | `COPY_PLACEHOLDERS` gains `key: '[G]'` | The approved suggestion string |

Everything else in B1, B1.1, B2 and MR passes unchanged.

### 13.5 Verification

`pnpm verify` (typecheck, lint, format, tests, build with `verify-build`, E2E) on the final SHA, with the log recording that SHA. `pnpm notices` is run after adding the packages, and the generated file is committed.

## 14. Risks

| Risk | Mitigation |
| --- | --- |
| Visual editing changes a chart | Exactness by construction (§3.3), explicit line-ending rules, the guard and the clipboard interception (§3.4, §3.6), and the corpus, real-editor and property tests (§13.1). Locked lines never change in Visual. |
| Source mode changes line endings or misplaces positions | `sliceDoc`, the offset map and the input filter (§4.2), tested on BOM, CRLF and mixed charts in a real `EditorState` |
| iOS Safari quirks with editable content (software keyboard, autocorrect, dictation, selection handles, undo gestures) | ProseMirror's base CSS (§3.1); Chromium touch-emulation smoke tests; `beforeinput` history routing; the `[Human Gate] B3` checklist on real devices (§15) |
| CSP blocks editor styles or images | Shadow-root mount, the lint-underline override, Tiptap's CSS off, and an E2E check with a diagnostic shown that also reads computed styles; Safari confirmed on device |
| Edits lost when leaving, switching arrangements or accounts | Save within 1 s of a pause; route leave and update guards; flush on hidden; the `closed` wait; the switch dialog's flush and warning; per-owner recovery (§9.3–§9.5) |
| Autosave floods the outbox or slows search | B2's outbox coalescing (one unsent entry per arrangement); reindexing by `touchRev` touches one song |
| Large charts feel slow | Serialization is linear per transaction; preview and lint are debounced; a unit benchmark serializes and projects a 60,000-character chart under 50 ms |
| Bundle size | Two lazy chunks, precached; the placement checks fail the build if they move into the first screens |
| A new license or credit slips in | B1.1's inventory and credit checks fail the build; every entry is reviewed in the PR (§2.3) |

## 15. `[Human Gate] B3` (pending; doesn't block the code PR)

A new section in `docs/device-verification.md`, to run on a deployed build that includes B3, on a physical iPhone and iPad (iOS/iPadOS 27, installed PWA) and the Mac Safari web app. Record the device, OS and browser, and the result of each step:

1. In airplane mode, open a song → **Edit Chart**. In Visual, type a lyric line with the software keyboard (autocorrect and predictive text on), dictate a line, type a Spanish line with accents, and type a double space. The text matches what was typed.
2. Tap inside a word and insert a chord from the palette; tap a chord and replace it, then remove it. The words around it don't change, and the label sits above its anchor.
3. Select text with the selection handles, copy, and paste it into another line, and into Source mode. Both pastes match.
4. In Source mode, type `[` and pick a chord from autocomplete. Type a broken directive and read its message under **Lines to check**, without hovering.
5. Undo and redo with the toolbar, with shake to undo (iPhone) or the three-finger gesture (iPad), and with Cmd-Z / Shift-Cmd-Z on Mac.
6. Add, rename, move and delete a section using the buttons.
7. Type, wait for "Saved", then force-quit and reopen offline. The edit is there. Also note, as an observation only, whether an edit made just before switching apps survives.
8. The editors are fully styled (no unstyled Source editor, wavy underlines visible), and nothing is hidden behind the keyboard in portrait or landscape.
9. Mac: side-by-side preview, keyboard shortcuts, Mod-S.

## 16. Delivery

- **One PR for B3 only:** `feat/b3-dual-mode-editor` from `ea7aa94`.
- **Docs:** README gets a "What Slice B3 adds" section, and its docs list names this plan for B3.
- **Flow:** Council PR review per the skill. Gemini 4 Neon's Voice & Copy pass runs before the Draft PR. No merge or deploy by agents.
- **Gates:** `[Human Gate] B3` is pending in the PR description, with §15's checklist. `[Human Gate] MR` stays pending as before.

**Assumptions stated for the owner** (none blocks the slice):
1. Autosave writes the canonical arrangement, finished songs included, local-first, as every other edit does; EDT-07 names drafts. Experimenting without touching it starts with Save as New Arrangement.
2. Section labels the editor writes are English, from the catalog, like B2's "Original".
3. Custom sections are written as `start_of_part`.
4. Unsaved text kept after a switch in another window lives only in that window's memory (§9.5).

## 17. Round 1 findings and where they're addressed

| Finding | Where |
| --- | --- |
| Sol M1: CodeMirror `toString()` returns LF, positions differ from offsets, mixed endings split differently | §4.2, §4.3, §13.1 |
| Sol M2: split and join terminators, BOM duplication, `[ ]` and the guard vs the property test | §3.2, §3.3, §3.4, §13.1 |
| Sol M3: an account switch remounts the editor and drops unsaved text | §9.5, §13.2 |
| Sol M4: arrangement changes are route updates; `pagehide` suspends storage; force-quit claims | §9.3, §15 step 7, §13.2, B3-6 |
| Sol M5: section changes on shared boundary lines | §7.2, §13.1 |
| Sol M6: HTML parsed before `handlePaste`; Tiptap's own clipboard serializer | §3.1, §3.6, B3-10 |
| Sol m7, Neon m10, Opus m5: `{x_custom}` is metadata; `details` overstated Edit Details | §3.2, B3-4 |
| Sol m8: Tiptap's Stack Overflow credit | §2.3 |
| Neon M1: lint underlines are `data:` images under `img-src 'self'` | §4.1, §12, B3-9 |
| Neon M2: Source diagnostics were hover-only | §4.3, B3-7, §15 step 4 |
| Neon M3, Opus m3: `stale` conflated a brief storage reconnect with a switch; no switched copy; precedence over "deleted" | §9.1, §9.2, §9.4, §9.5 |
| Neon M4: no idle state for an unsaved or chart-less session | §9.2, §10.1 |
| Neon M5: `onBeforeRouteUpdate` and session reset | §2.1, §9.3, B3-6 |
| Neon m6: one refusal hint for two causes | §3.2, §3.4 |
| Neon m7: BOM in section changes | §3.2, §7.2 |
| Neon m8: `addArrangementFrom` contract, `fitUtf16`, no-chart case | §9.1 |
| Neon m9: `role="textbox"`, chord labelling | §3.1, §3.5, §10.3 |
| Neon m11, Opus s8: wider boundaries, HTML-string content APIs, test-list gaps | §2.4, §12, §13.4 |
| Neon notes: shadow-root focus, undo into a raw chart, trailing labels at 320 px | §4.1, §3.7, §3.5 |
| Opus m1: ProseMirror's base CSS | §3.1, B3-1 |
| Opus m2: Undo could revert another window's version | §8 barriers, §9.4 |
| Opus m4: B1 A1 is already approved | §1 MUS-07 |
| Opus m6: mixed endings in highlighting and lint | §4.2, §4.3 |
| Opus s7: recognising the editor's own writes | §9.2, §13.1 |
| Opus s9: Playwright WebKit | Declined with reason (§13.3): it can't run on this host; Safari is in the Human Gate |

## 18. Plan Gate escalation — amendments (approved by the owner, December 6, 2026)

Round 2 on rev 2 (sha256 `d80ab08633e4f76b8cb6eaa6ad130323f5b13129b80a43a173e50605ab99490e`): Sol 7/10 REVISE (4 Major, 2 Minor), Neon 9/10 APPROVE (5 Minor), Opus 9/10 APPROVE (7 Minor, 3 Suggestions). The gate escalated at its two-round cap. The Builder reproduced both of Sol's editor findings on the pinned packages:
- CodeMirror's default Enter turns `A\r\nB|\nC` into `A\r\nB\r\nC`.
- In Visual, deleting `B` in `A\rB\nC` leaves three lines on screen that save as two.

On December 6, 2026 the owner approved AM1–AM14 as binding. The build follows §1–§17 as amended here.

| # | Amendment | Replaces or extends | From |
| --- | --- | --- | --- |
| AM1 | **Restoring after a switch never overwrites a newer chart.** The recovery kept in memory stores the target (song id, and arrangement id or "first"), the base `localRev`, the baseline text and the unsaved text. It is keyed by user id, library id, song id and `arrangementId ?? 'first'`. **Restore Them** first compares the stored chart with that baseline. If the rev or text changed, the editor opens in §9.4's choices (Save as New Arrangement / Load Latest / Export a Copy) instead of autosaving. Test: edit at rev N; another window saves N+1; switch; switch back; Restore. N+1 stays untouched until the musician chooses. | §9.5 cross-window recovery | Sol M1, Opus m7, Neon m5 |
| AM2 | **The switch dialog binds consent to what it showed.** On open it shows a checking state with Switch disabled while `flushAll()` runs. Then it reads the outgoing outbox count directly from storage (`readOutboxCount`, as `songsNow` does) and captures. `flush()` resolves `false` on any outcome but `ok`, and stops waiting in `closed` after 5 s. From Confirm until the switch outcome, every registered editor is read-only (Tiptap `setEditable(false)`, CodeMirror `readOnly`). On `not-switched`, `ask-again` or `unreadable` they become editable again, and a draft that changed meanwhile sends the dialog back to checking. Confirming discards the warned-about unsaved text without stashing it. Test: the real dialog with a held (deferred) switch. Text typed during the wait is refused, and neither the text nor an outbox entry reaches the incoming library. | §9.5 switching in this window, §13.2 | Sol M2, Neon m1, Opus m4 |
| AM3 | **Source edits never rewrite a line ending.** Enter runs `insertNewline` (it inserts the chart's `eol` and deletes nothing), not `insertNewlineAndIndent`. A `transactionFilter` on user input (typing, paste, drop, deletion) does three things: (a) moves an insertion that lands between a stray `\r` and the separator `\n` to before the `\r`; (b) widens a deletion that removes half of a `\r\n` pair to the whole pair; (c) turns inserted breaks into the `eol`. Changes the session applies (undo/redo, sections, Load Latest, palette) carry an annotation and are left alone. Tests use a real `EditorState` and the real key binding: Enter mid-line in `A\r\nB\nC`; typing at the end of a CRLF line in an LF chart; Backspace across that CRLF; paste; undo of a non-preferred break. Each saved text is checked exactly. | §4.1, §4.2, §13.1 | Sol M3, Opus m1 |
| AM4 | **Visual never accepts an edit whose line breaks read back differently.** Besides its lexer check, the guard serializes the touched lines and one neighbour on each side. It requires `splitLines` to return exactly those lines. Otherwise it refuses, with "This line ending can't be changed here. Edit it in Source mode." Test: deleting `B` in `A\rB\nC` is refused; uniform charts are unaffected (property test). | §3.4, §13.1 | Sol M4 |
| AM5 | **Refused characters never reach the screen.** `{`, `#` and a `\` before a chord are refused in `handleTextInput` and `beforeinput`, before the DOM changes; the guard still covers IME, autocorrect and dictation. B3-4 adds a step: type `{` and `#` in Visual; the line's DOM text equals the saved text, and the hint is announced. | §3.4, §13.3 | Opus m5 |
| AM6 | **Guard rule 2 matches invariant 3.** Every `kept` node that existed before a transaction keeps its `key`, `raw` and relative order. A validated paste (§3.6) may add newly projected `kept` nodes. | §3.4 | Neon m3 |
| AM7 | **Which `stale` is which.** The reason is `switched` when `deps()` is null, or when the registry is readable and the active profile or database isn't the session's. That check runs before the handle state. It is `closed` for a handle that isn't `open`, or a registry that can't be read, while the profile still matches. Test each cause. | §9.1 | Neon m2, Opus m3 |
| AM8 | **Keyboard chord selection.** A selection that covers exactly one chord (Shift+Arrow) selects it for Replace and Remove, as a tap does. | §3.5, §10.3 | Neon m4 |
| AM9 | **A rename elsewhere isn't a chart change.** A newer `localRev` whose `source` equals the session's last-saved text moves the baseline forward silently: no banner, no barrier. Test. | §9.2, §9.4 | Opus m2 |
| AM10 | **Chart-wide issues are listed too.** Issues with `line: null` (`unclosedBlock`, `solfegeChords`) appear in **Lines to check** as chart-wide entries without Go to line. Test both. | §4.3 | Sol m5 |
| AM11 | **Export a Copy names the file safely.** `sanitizeFilename(title, t('name.untitled'))` + `.chordpro`, as B2 does. Test the name and the exact contents. | §9.2 | Sol m6 |
| AM12 | **No HTML strings into the editor, anywhere.** The content-API rule also covers `new Editor({ content })`, which takes only `project.ts` output. Lint fixture. | §2.4, §12 | Opus m6 |
| AM13 | **Small clarifications.** After a first-chart `changed` (another window added a chart), the banner offers Save as New Arrangement (it needs only the live song). `lyric` is declared before `kept` in the block group, so ProseMirror's default block is always `lyric`. Spacing margins go only on chord views, which have no content, so ProseMirror ignores them. | §9.1, §9.4, §3.1, §3.5 | Opus s8, s9 |
| AM14 | **WebKit in CI.** CI already installs browsers with `--with-deps`. B3 adds `webkit` there and a WebKit project running B3-7 and B3-9. The PR reports CI's WebKit result separately, and local runs skip it, because this host can't run WebKit. It adds Safari-engine evidence; it doesn't replace `[Human Gate] B3`. | §13.3 | Opus s10 |

**Reviewers' notes, for the record:**
- Opus would rate three Round 1 Majors as Minor: Sol M3, since B2's form remounts the same way and autosave limits exposure to about a second; Sol M6, since ProseMirror parses clipboard HTML in a detached document; and Neon M4. All three fixes stay.
- Neon confirmed every Round 1 fix, the CSP claims and the copy plan against the pinned packages.
- Neon adds two notes, both taken into the build: `theme.ts` overrides CodeMirror's light-only autocomplete and lint colours with the app's custom properties so dark mode passes axe; and focus stays visible inside the shadow root.
