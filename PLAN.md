# Slice B1.1 — Replace ChordSheetJS parsing

| Field | Value |
| --- | --- |
| Slice | B1.1 (`PRD.md` §9 Milestone B, version 1.3) |
| Revision | 2 plus amendments AM1–AM15 (§12). Plan Gate: Round 1 Sol 6, Neon 6, Opus 7; Round 2 Sol 6, Neon 7, Opus 8; escalated at the two-round cap. On December 5, 2026 the owner approved AM1–AM15 as binding and acknowledged D5 and D6. |
| Branch | `feat/b1-1-replace-chordsheetjs`, rebased onto `main` at `0418fb4` after the owner merged PR #7 (B2). B1.1's own diff is `git diff 0418fb4..HEAD`. |
| Why | Owner decision on B2 gate L1, December 5, 2026: ChordSheetJS is GPL-2.0-only, which can't be combined with the Apache-2.0 packages in the browser bundle (`AGENTS.md`, Dependency Licenses) |
| PRD IDs | MUS-01 (parse ChordPro, keep the source and unknown directives); MUS-02/03 (transposition and capo, unchanged); LIB-03, IMP-01–04, BAK-01 (B2's search, import and export keep working); OFF-01 (the engine stays precached); and the B1.1 row's exit criteria |
| Lands | After B2 merges, before any build containing B2 is deployed. B1.1 closes B2's gate L1. |

## 1. Scope

**In:**
1. An in-house parse step in `parseChart`, built on B1's lexer, whose output equals today's for every input except the differences listed in §3.6.
2. Remove `chordsheetjs` from `package.json`, the lockfile and every bundle, along with what exists only for it:
   - the GPL notice, the source offer and the GPL link in Settings → About;
   - the copy keys `settings.gplNotice`, `settings.sourceOffer` and `settings.readLicense`;
   - the lint rules and test cases that name it;
   - the `structureMismatch` issue code, which can no longer occur.
3. Keep B2's engine-placement checks, now matched on the engine's own modules (§5).
4. Make the license notices complete, with a reviewed provenance inventory and build checks (§4).
5. README (remove B2's GPL, source-offer and L1 text; describe the licenses as they now are) and this plan.

**Out:** any other behavior change (layout, transposition, capo, diagrams, library, import UI, export); B3; new music features; changes to `@/music/light` or its reader (`source/header.ts`).

## 2. ChordSheetJS's roles today

Only `src/client/music/parse/parse-chart.ts` imports it. B1's lexer (`source/lexer.ts`), `readDirective`, `directives.ts` and `literalLines` already supply every offset, token, name, value span and literal block. ChordSheetJS supplies five things:

| Role | Replaced by |
| --- | --- |
| Syntax errors that drive the bounded line repair | Line validity rules (§3.3), including the tag grammar (§3.2) |
| `Tag` fields (alias-expanded name, original name, selector, attributes) | `readTag` (§3.2) |
| Its line items, which decide each line's kind | Line-kind rules reproduced from today's behavior (§3.4) |
| A literal-block cross-check | Not needed: literal lines come from `literalLines` alone |
| Section warnings | B1's own section bookkeeping, reporting each event once (§3.6 D3) |

**Oracle:** today's `parseChart` at `7c35cf8` defines the expected output. Every difference from it is either fixed or listed in §3.6 with its reason.

## 3. The parser

### 3.1 Steps

`parseChart(source)` keeps its signature, its never-throw contract and its output type.
1. `splitLines`. Above `MAX_CHART_CHARS`, the chart is raw `tooLarge` (unchanged).
2. `literalLines` (unchanged). A block end missing its `}` is an unreadable line, as today.
3. Every non-literal line is checked against §3.3. An invalid line is unreadable (an `unreadableLine` issue).
4. More than `MAX_REPAIRS` lines that are unreadable under §3.3 make the whole chart raw `unreadable`, as today. Broken block ends don't count, as today: they are blanked before the repair loop and never reach its counter.
5. Chart lines, directives, key events, sections and metadata come from the existing `Builder` code (`addDirective`, `extendOpenSection`, solfège detection, chord analysis), reading `readTag` results instead of `Tag` objects.

`workingText` in `source/lines.ts` is deleted when nothing else uses it.

### 3.2 Tag grammar (`readTag`, in `parse/directives.ts`)

It matches ChordSheetJS 18, verified by probes. `readTag(inner)` returns `null` for an invalid directive, which makes the line unreadable.

| Part | Rule |
| --- | --- |
| Name | Optional leading space, then `[A-Za-z_]+`. Invalid: a digit (`{x_1}`, `{a1}`, `{title1}`), an empty name (`{}`, `{ }`, `{:x}`, `{1abc}`), any other character (`{a.b}`, `{Ébc}`, `{title!: x}`). |
| Selector | Optional `-[A-Za-z0-9_-]+` followed by an optional `!`. The selector never includes the `!` (`{title-es!: x}` → `es`; `{title-es-mx}` → `es-mx`). A leading `!` is invalid (`{title-!es}`). |
| After the name | End of the directive, whitespace, or `:` (with optional whitespace before it). Anything else is invalid. |
| `meta` | `{meta: name value}` and `{meta name value}` take the inner name and value, as `readDirective` does today. `{meta}`, `{meta: }` and an inner name that isn't `[A-Za-z_]` letters (`{meta:] x}`, `{meta:* x}`) are invalid (§3.6 D2, D8). |
| Attributes | Read only when the whole tail is one or more `key="value"` pairs: keys `[A-Za-z_-]+`, optional whitespace around `=`, double quotes, with at least one whitespace between the name or colon and the first pair (`{sov:label="A"}` stays a value). A tail that doesn't fit is the value as written (§3.6 D7). The last of duplicate keys wins. A key named `__proto__` keeps the whole tail as the value, as today. The object has a null prototype. |
| `name` | Two steps, in order: (1) ChordSheetJS's extra aliases, matched case-sensitively as written: `cf`→`chordfont`, `cs`→`chordsize`, `tf`→`textfont`, `ts`→`textsize`, `nk`→`new_key`, `sop`/`p`→`start_of_part`, `eop`/`ep`→`end_of_part`; (2) B1's `normaliseName` (lower-case plus B1's `ALIASES`). So `{P: x}` stays unknown, as today. B1's shared `ALIASES` table and the light reader don't change. |
| `originalName` | As ChordSheetJS gives it: the name as written, trimmed, case kept, without its selector. For `meta`, the inner name's first word as written (`{meta: Language es}` → `Language`; `{meta: title: Luz}` → `title:`). |
| Value and spans | `readDirective`, unchanged; it already owns `value`, `valueStart` and `valueEnd`. The value is empty when attributes were read. |

`readTag` is linear in the directive's length: a regex with no nested quantifiers, plus one pass over attribute pairs.

### 3.3 Line validity

A non-literal line is unreadable when any of these holds:
1. `lexLine` returns `null` (an unclosed `[` or `{`), as today.
2. A directive token fails `readTag`.
3. An empty annotation `[*]`, as today.
4. A literal-block start or end line holds anything other than the delimiter and trailing whitespace (`{eot} # back to lyrics`, `{end_of_tab}}`, `{end_of_tab}{start_of_grid}`), as today. With trailing whitespace only, see §3.6 D5.
5. Anything else the parity run (§6.2) finds unreadable today and the plan doesn't list in §3.6 is reproduced. The parity run is the check.

### 3.4 Line kinds

Reproduced from today's rules, now from lexer tokens alone:
- **directive:** after removing the indent of a line that holds exactly one directive and whitespace (today's `workingText` rule), every token is a directive, optionally followed by one `#` comment. So `{a}{b}` and `  {soc}` are directive lines, and `{a} {b}`, `{soc}␠␠` (unindented) and `{chorus} {c: gently}` stay lyric lines with inline directive tokens, as today. A chorus recall is still shown only on directive lines.
- **comment:** a `#` comment, alone or after whitespace.
- **blank:** whitespace only.
- **lyrics:** anything else.
- **literal** and **unreadable:** as in §3.1 and §3.3.

### 3.5 Light and full readers

`@/music/light` (`readHeader`, `updateDirectives`) keeps reading directives with `readDirective` and B1's `ALIASES`. One existing difference is out of scope and stays as it is today: in `{title: room="Live"}`, the full parser reads attributes and gives an empty title, while the light reader gives `room="Live"`. A test pins both readings so any later change is deliberate. Everything else the light-parity tests cover passes unchanged.

### 3.6 Behavior differences

Each one is listed with its reason. **D5 and D6 change how some well-formed charts read**; the owner acknowledged both on December 5, 2026. The chart text itself never changes (D6 keeps the backslash in the text as typed).

| # | Input | Today | B1.1 | Reason |
| --- | --- | --- | --- | --- |
| D1 | `{meta: constructor …}`, `{meta: __proto__ …}` | Whole chart raw `unreadable` | Read normally; the value goes to `metadata.custom` (built from a `Map`, returned with `Object.fromEntries`, so these stay ordinary own keys) | ChordSheetJS 18 throws `TypeError: this._name.trim is not a function` |
| D2 | `{meta}`, `{meta: }` | Whole chart raw `unreadable` (ChordSheetJS throws "Expected value" without a location) | That line is unreadable; the rest reads | Line-local repair, as everywhere else (B1 §3.2) |
| D3 | A section start inside another, or a mismatched end | Two `sectionMismatch` issues | One | The same event was read twice. Nothing outside the parser reads this code; tests only use `toContain`. |
| D4 | An empty literal block (`{start_of_tab}` then `{end_of_tab}`) | Whole chart raw `structureMismatch` | Read normally (an empty block) | A ChordSheetJS line-count mismatch, not a ChordPro rule |
| D5 | A literal-block start or end followed only by spaces or tabs (`{end_of_abc}␠␠`) | Line unreadable, plus a spurious `sectionMismatch`; transposition refused for the chart | A directive line; the block ends there | `literalLines` already ends the block there; ChordSheetJS didn't, and disagreed with it |
| D6 | A backslash before an ordinary character or at a line's end (`It\'s`, `Rock\`, `{title: W\ith}`) | Line unreadable; transposition refused for the chart | Read as written (the backslash stays in the text) | ChordSheetJS accepts only some escapes; B1's lexer and the light reader already read these as text |
| D7 | An attribute-shaped tail that doesn't fit the grammar (`label="A" B`, `label="a\"b"`) | Line unreadable (syntax error) | The tail is the value, as written | Keeps the text; same rule as any other non-attribute value |
| D8 | A `meta` directive whose inner name isn't letters (`{meta:] x}`, `{meta:* x y}`) | A directive with an empty name, feeding `metadata.custom['']` | Line unreadable | An empty metadata key is meaningless |

Effects across the app:
- D5 and D6 clear the import card's "some lines can't be read" notice, and allow transposing charts with a stray backslash or a padded block end. Those lines look the same in the song view and plain-text export, now as text instead of unreadable lines.
- D1 makes those charts readable, so they're no longer shown as written.
- Nothing else in B2 depends on these cases.

## 4. Complete license notices

### 4.1 What ships

Every shipped third-party piece needs a notice:
- the JS modules in the client and service-worker chunk maps;
- packages a stylesheet imports;
- helpers injected by the build tools;
- code a package carries inside its own files;
- code copied into `src/`;
- emitted static assets.

### 4.2 Provenance inventory (`scripts/provenance.ts`, reviewed by hand)

One entry per bundled `name@version`; the collector is keyed by `name@version`, so two versions are two entries. Each entry records:
- `license`: the license shown. For a dual license, the reviewed choice: `jszip` → `MIT`; About shows `MIT`, and the full dual-license text stays.
- `texts`: the license files to include. Default: the package's root `LICENSE*`, `NOTICE*` and `COPYING*` files. An entry can add files (`pako@1.0.11` → `lib/zlib/README` for its Zlib part) or use a reviewed excerpt (`vite`: its own MIT block only, not the licenses of its server-side dependencies, which don't ship).
- `embeds`: code the package carries inside its files, with name, version, license and text source, or `[]` after review. Today: `jszip@3.10.2` embeds `pako@1.0.11`, `lie@3.3.0`, `immediate` (via lie) and `setimmediate` (its `readable-stream` is replaced by a stub); `dexie@4.4.7` embeds `tslib`'s `__extends` helper (0BSD). Each of the 34 bundled packages is reviewed for inlined helpers during the build.

Plus, in the same file:
- **CSS imports:** each bare `@import` in a `src/**/*.css` module of the chunk map names a package, with its subpath stripped (`@scope/pkg/sub` → `@scope/pkg`). Today: `tailwindcss`, `tw-animate-css`.
- **Build-tool helpers:** a map from injected modules to their package (`vite/preload-helper.js` and `vite/modulepreload-polyfill.js` → `vite`; `rolldown/runtime.js` → `rolldown`). Only the helper's own package is listed; the tool's other dependencies don't ship.
- **Copied code:** `src/client/components/ui/**` comes from shadcn-vue (MIT). Its license text is kept in the repo (`src/client/legal/texts/shadcn-vue.LICENSE`, copied from the shadcn-vue repository at the version the code came from), because the package isn't installed.
- **Static assets:** emitted files outside `assets/` must come from `public/` (first-party: the app's icons, manifest, `robots.txt`, `_headers`). Any other emitted file needs an entry.

Package directories come from the chunk map's `.pnpm` paths. Embedded packages are found by walking from the parent package's directory, never through root `node_modules` hoisting or `require.resolve('<pkg>/package.json')`, which some packages don't export (`tw-animate-css`).

### 4.3 Build checks (`verify-build`)

The build fails when:
- a bundled `name@version`, CSS-imported package or injected module has no inventory entry, or an entry matches nothing in the build;
- a notice has no license text;
- an `AND` license ships fewer text sources than it has parts, unless reviewed;
- any license isn't allowed by `AGENTS.md` (MIT, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, Zlib or Apache-2.0; every part of an `AND`; a reviewed choice for an `OR`);
- an emitted file isn't from `public/` or `assets/` and isn't listed;
- `pnpm-lock.yaml`, a chunk map or any file in `dist/` mentions `chordsheetjs`;
- the committed `notices.generated.ts` differs from what the build produces (as today).

The notices file grows; it stays in the lazy, precached licenses chunk.

## 5. Engine placement checks

`scripts/bundle-checks.ts` marks the full engine as `src/client/music/parse/parse-chart.ts` plus `@tonaljs/*` (not the whole `parse/` folder: `parse/directives.ts` is correctly in the entry chunk through `@/music/light`). The checks stay as they are:
- the entry never loads the full engine, MiniSearch or JSZip;
- the Library screen never loads the full engine;
- the chunks holding `parse-chart.ts` and JSZip exist and are precached.

New unit cases: a chunk holding only `parse/directives.ts` passes; a chunk statically importing `parse-chart.ts` from the entry fails.

## 6. Tests

### 6.1 Kept unchanged

B1's music tests, the 17 fixtures and 3 goldens, the `@/music/light` parity tests, and B2's import, export, library and E2E tests, apart from the changes listed in §6.4.

### 6.2 Parity run (before ChordSheetJS is removed)

1. **Freeze the oracle.** A temporary worktree at `7c35cf8` runs today's `parseChart`, untouched, over the corpus and writes the results to `/tmp`, so the comparison never runs against edited shared helpers.
2. **Corpus:**
   - every fixture;
   - every source string in `tests/unit/music`, `tests/unit/import` and `tests/component`;
   - B2's seed library;
   - a synthetic bank: every alias, selector forms (negated, multi-part, invalid), attribute spacing, keys and quoting, `meta` forms, escapes (`\[ \] \{ \} \# \\` and ordinary letters), empty blocks, delimiter lines with trailing spaces, tabs or text, and joined directives;
   - for every fixture: deleting each character; inserting each of `[ ] { } \ * # " = : ! 1 ␠ ⇥` at every position; deleting, duplicating or blanking each line; adding trailing spaces to each line.
3. **Compare.** The new parser runs on the same corpus. The full `ParsedChart` is compared with deep equality. Each difference is matched to a §3.6 row; any other difference is fixed. The PR records the corpus size, the number of differences per row, and two examples of each.
4. **Commit the oracle.** Each fixture's frozen `ParsedChart` is committed as JSON (`tests/fixtures/chordpro/parsed/*.json`). `parse-oracle.test.ts` asserts the new parser equals it, apart from the D-rows written into the test as explicit expected changes. The frozen output survives the removal.

### 6.3 New tests (hand-written)

- `readTag`: every row of §3.2, valid and invalid, plus a timing check on a single 60,000-character directive line.
- D1–D8, one test each, including their layout and transposition effects.
- Section warnings that aren't duplicates stay: for example `{START_OF_VERSE}` closed by `{eov}`.
- The light/full reading of `{title: room="Live"}` (§3.5).
- Notices: each check in §4.3 is a pure function tested on hand-built chunk maps and package trees (CSS imports, helpers, a missing or stale entry, a version change, a GPL entry, an `OR` license without a choice, an `AND` license missing a text, a package with no text, an unlisted emitted file, and `chordsheetjs` in the lockfile or `dist`). The real build runs them all through `verify-build`.

### 6.4 Listed test changes (the only exceptions to "pass unchanged")

| Test | Change | Reason |
| --- | --- | --- |
| `parse.test.ts`: `{meta: constructor Oops}`; `{title: __proto__}` with `{meta: __proto__ x}` | Expect a structured chart with the custom metadata | D1 |
| `transpose-source.test.ts`: `{meta: constructor x}` refused as `unreadable` | Keep the raw-chart refusal case, using an input that is still raw (`tooLarge`); add a D1 case that transposes | D1; keeps the only raw-refusal coverage |
| `layout.test.ts`: "shows a raw chart line by line" (used `{meta: constructor x}`) | Same test with a still-raw input (21 broken lines); add a D1 layout test | D1; keeps the only raw-layout coverage |
| `light.test.ts`: the import walk proving `@/music/light` never reaches `chordsheetjs` | Prove it never reaches `parse/parse-chart.ts` or `@tonaljs/*` | The removed package can't be the marker |
| `tests/unit/build/lint-boundaries.test.ts`, `lint-config.test.ts`: cases naming `chordsheetjs` | Drop them; keep the `@tonaljs/*` and engine-entry cases | Removed ChordSheetJS rules |
| `export.test.ts` `describe('build checks')`: the ChordSheetJS placement label, and the GPL text byte for byte | Retarget placement to `parse-chart.ts` and Tonal; replace the GPL text check with §4's checks. The inventory test keeps its required browser packages and server-only exclusions and drops `chordsheetjs`. | Retargeted placement checks; removed GPL notice |
| `library-ui.test.ts`: GPL notice, source offer and GPL link | Check that About lists every notice (jszip shown as MIT) and opens a license text | Removed GPL notice and source offer |
| `tests/e2e/library.spec.ts` B2-2: source offer and GPL link | Open a license from the list offline | Same |

### 6.5 Verification

Full `pnpm verify` (typecheck, lint, format, tests, build with `verify-build`, E2E) on the final SHA, with the log recording that SHA.

## 7. UI and copy

Settings → About keeps the version, the "Open-source software" heading and intro, and the full notices list with offline license pages. Removed: the GPL paragraph and link, the source offer, and the keys `settings.gplNotice`, `settings.sourceOffer` and `settings.readLicense` (each used only there). Neon reviews `settings.openSourceBody` so it is exactly true once every shipped package is listed (for example "Alabaster Notes includes these open-source packages"). No approved COPY.md string changes.

## 8. Risks

| Risk | Mitigation |
| --- | --- |
| Charts that read one way today read another | Frozen-oracle parity run over the wide corpus (§6.2); every difference listed (§3.6) and committed as an oracle test |
| The inventory goes stale | Every bundled `name@version` needs an entry; a version change fails the build |
| A shipped piece is still missed | Unknown injected modules and emitted files fail the build; the PR lists every inventory entry and its review |
| The engine chunk grows or moves | Placement checks on every build |

## 9. Gates, order and handoff

- **No new `[Human Gate]`.** B2's device checks (`[Human Gate] B2`) stay **Pending**. They run on a build that includes B1.1.
- **Order:**
  1. The owner decides whether to merge PR #7 with that gate still pending. The PRD allows a code PR to merge with a documented pending gate; the owner merges it because of the gate.
  2. B1.1's PR is retargeted to `main`.
  3. B1.1 is verified again on that base, reviewed and merged.
  4. The owner deploys the combined build and runs the device checks.
- **Before that:** no build containing B2 is deployed (AGENTS.md temporary exception). Revisions without B2 are unaffected.
- **The PR's diff:** after the owner merged PR #7 and this branch was rebased onto `main`, B1.1's own diff is `0418fb4..HEAD` (it was `4098a43..HEAD` while stacked on PR #7).

## 10. Exclusions stated

`MAX_REPAIRS` keeps its meaning ("too many syntax-broken lines"). `structureMismatch` is removed from `ChartIssueCode` because nothing can produce it. No UI reads it.

## 11. Round 1 findings and where they're addressed

| Finding | Where |
| --- | --- |
| Engine marker matched all of `parse/` (Sol Blocker; Neon, Opus Major) | §5 |
| Line rules changed real output beyond D1–D5 (Sol, Opus Major) | §2 oracle, §3.3, §3.4, §3.6 D4–D8, §6.2 |
| Tag grammar and normalization order (Sol Major; Neon Major for negated selectors; Neon, Opus Minor) | §3.2 |
| Light and full readers (Sol Major) | §3.5 |
| Missed shipped code: Dexie's `tslib` helper, copied shadcn-vue code, emitted assets, pako's Zlib text (Sol, Neon Major; Opus Minor) | §4 |
| Raw-mode coverage would be lost (Neon Major; Sol, Opus Minor) | §6.4 |
| Oracle frozen before edits; wider corpus (Sol, Opus, Neon Minor) | §6.2 |
| `settings.readLicense`; jszip shown as MIT; Vite's text size (Neon, Opus) | §4.2, §7 |
| pnpm strict layout; CSS subpaths; tool helpers (Neon Minor) | §4.2 |
| Handoff, the stacked diff, L1 closure, `structureMismatch`, `MAX_REPAIRS` (Sol, Opus) | §9, §10, header |

## 12. Plan Gate escalation — amendments (approved by the owner, December 5, 2026)

Plan Gate Round 2 on rev 2 (sha256 `57675f6c…`): Sol 6/10 REVISE (1 Blocker, 3 Major), Neon 7/10 REVISE (4 Major), Opus 8/10 APPROVE (Minor only; Opus rebuilt a parser from rev 2 as written: 555 of 559 music, import, export and library tests pass, and the 4 failures are exactly §6.4's D1 rows). The gate escalated at its two-round cap. Every Round 2 finding is below. The owner approved them as binding, so the build follows §1–§11 as amended here, and acknowledged D5 and D6.

| # | Amendment | Replaces or extends | From |
| --- | --- | --- | --- |
| AM1 | **Every emitted file is accounted for.** Allowed: chunk files in the chunk maps (`assets/*.js`, `sw.js`); first-party build outputs (`index.html`, `manifest.webmanifest`, and any `registerSW` file the PWA plugin writes); verbatim copies of `public/`; `assets/*.css` built from reviewed `src/**/*.css` entries. Anything else, including a font, image or WASM file under `assets/`, fails `verify-build` unless the provenance inventory lists its source. Tests: today's outputs pass; an unlisted file under `assets/` fails. | §4.2 static assets, §4.3 | Sol Blocker, Neon Major, Opus |
| AM2 | **§3.3 rule 4 and D5 apply only to a paired closing end line inside an open block.** Start lines and unpaired ends follow §3.4, as today (`{start_of_tab} # riff`, `{sot}#`, `{start_of_tab}␠␠` and `{start_of_tab}e|--3--|` stay readable, and the section opens). D5's "Today" column covers only end lines. | §3.3 rule 4, §3.6 D5 | Neon, Opus, Sol |
| AM3 | **Only a bare `#`, with nothing after it and no space before it, keeps a directive line.** `{key: G}#` stays a directive line; `{key: G}# x` and `{c: hi}# note` stay lyric lines, as today. | §3.4 | Neon, Opus, Sol |
| AM4 | **A leading BOM on line 0 is set aside before the lone-directive trim and line classification**, as `workingText` does today. Offsets stay measured on `line.text`. | §3.4 | Neon |
| AM5 | **The repair budget keeps today's two categories.** `MAX_REPAIRS` counts only lines today's repair would blank (an unclosed `[`/`{`, or a directive that fails the tag grammar). Lines rejected after parsing (`[*]`, extra content on a closing block line) don't count, and today's issue order is kept: repaired lines first, then the rest in line order. Tests on both sides of the limit (21 `[*]x` lines stay structured; 21 unclosed lines go raw). | §3.1 step 4 | Sol Major, Opus N6 |
| AM6 | **`meta` inner names follow `readDirective`.** A `meta` directive is invalid only when `readDirective` returns no inner name (empty, or a first character outside `[A-Za-z0-9_!-]`, as in `{meta:] x}`). `{meta: my-key x}`, `{meta: x_1 x}`, `{meta: a1 x}`, `{meta: 123 x}` and `{meta: title: Luz}` stay valid. Case, selectors and spacing also stay as today: `{META: Language es}` keeps `META` as `originalName`, `{META}` and `{meta-es: …}` read as today, and attribute pairs need whitespace between them (`{sov a="1"b="2"}` stays unreadable). All of these go in the synthetic bank. | §3.2 `meta` and attributes rows, §3.6 D8 | Neon Major, Sol, Opus |
| AM7 | **D1 covers every `Object.prototype` member name, as written and case-sensitive.** Examples: `{constructor: x}`, `{toString: x}`, `{valueOf: x}`, `{hasOwnProperty: x}`, `{__proto__: x}`, and the `meta` forms. Today the whole chart is raw; with B1.1 it reads normally. All go in the synthetic bank. | §3.6 D1 | Sol, Neon, Opus |
| AM8 | **New D9: `%{…}` forms ChordSheetJS rejects** (`%{a.b}`, `%{a b}`, `%{title:x}`, `%{a\|}`, `%{título}`, `100%{c: x}`) are read as text, as B1's lexer already reads the valid ones; today the line is unreadable. `%` and `%{…}` forms join the corpus. | §3.6, §6.2 | Opus N3 |
| AM9 | **D3 reworded: only B1's own section warnings are reported.** The warnings only ChordSheetJS gave, because it compares names case-sensitively (`{START_OF_VERSE}` … `{eov}`, `{SOV}` … `{eov}`, `{Start_Of_Chorus}` … `{eoc}`) or on broken lines such as `{end_of_verse}}`, go away; they are listed. §6.3's example becomes a warning B1 reports itself (`{sov}` … `{eoc}`). | §3.6 D3, §6.3 | Opus N4 |
| AM10 | **Parity differences nothing reads** (for example, issue order that can't be matched) may be added as D rows in the PR, each with its reason and Council sign-off. Every other difference is fixed. | §6.2 step 3 | Opus N6 |
| AM11 | **Where each notice text comes from.** Transitive packages: walk the real `.pnpm` path from the parent (`jszip` → `pako`, `lie`, `setimmediate`; `lie` → `immediate`). Build helpers: `vite`'s own package, and `rolldown` inside `vite`'s `.pnpm` directory. CSS imports: from the root `node_modules`. Inlined or copied code with no installed package keeps a version-pinned text in `src/client/legal/texts/`: the TypeScript helpers Dexie inlines (`tslib@2.8.1`, per Dexie's source map, under 0BSD; that version isn't installed), and shadcn-vue's MIT text for `src/client/components/ui/**`, `src/client/lib/utils.ts` and the `stone` tokens in `main.css`. | §4.2 | Sol Major, Neon Major, Opus N7 |
| AM12 | **Notices are identified by `name@version` everywhere.** Settings → About keys and links by it, and LicenseView looks it up by it. Embedded code, CSS packages, build helpers and copied code show their version, or none (with no stray "·"). Test: two versions of one package each open their own page. | §4.2, §7 | Sol, Neon, Opus N7 |
| AM13 | **`readTag` lives in its own `parse/tag.ts`, imported only by `parse-chart.ts`**, so it never reaches the entry chunk through `@/music/light`. | §3.2 | Neon |
| AM14 | **Copy.** `settings.openSourceBody` becomes "Alabaster Notes includes code from these open-source projects. Select any entry below to read its license." (subject to Neon's copy pass). The README's current-slice pointer names B1.1. | §7, §1 | Neon, Sol |
| AM15 | **Smaller corrections.** The `chordsheetjs` check is case-insensitive. A `__proto__` attribute keeps today's two behaviors: `{sov __proto__="x"}` keeps the tail as the value, and `{sov __proto__="x" label="y"}` keeps `label`. The `7c35cf8` worktree gets its own `pnpm install --frozen-lockfile`. §9 reads "the owner, not an agent, merges PR #7, because its gate is pending". | §4.3, §3.2, §6.2, §9 | Neon, Opus, Sol |

## 13. Build record

Findings during the build, recorded for the PR Council. None changes an approved rule except where noted, and each is tested.

| # | Finding | What the build does |
| --- | --- | --- |
| B1 | Today's line validity, line kinds and repair targets all come from ChordSheetJS's view of each line (where a tag ends, which escapes it accepts, when `%{…}` is a meta expression, its literal sections). `readTag` alone (§3.2) can't reproduce them. | A clean-room line reader (`parse/line-view.ts`), built only from observed behavior (black-box probes against ChordSheetJS 18; its source was never read), plus a document pass for literal sections. The repair loop, culprit rule, cross-check and builder are unchanged. Like `parse/tag.ts`, it is imported only by `parse-chart.ts` (the light-entry test checks both). |
| B2 | ChordSheetJS reports the furthest failure position: after a literal start whose end never comes, a later syntax error is reported at the end of the chart, which today's culprit rule then reads. | Reproduced (§3.3 rule 5), so such charts read as they do today. |
| B3 | AM5's example is wrong for one case: today a closing block line with extra text (`{end_of_tab} # back`) is a repaired line, counted against `MAX_REPAIRS` (21 such blocks make the chart raw). | Reproduced as today and pinned by a test. `[*]` lines are not counted, as AM5 says. |
| B4 | D7 and AM6 overlap: `label="a\"b"` (D7: becomes the value) and `a="1"b="2"` (AM6: stays unreadable) both put text right after a closing quote. | A pair whose closing quote follows a backslash is D7; any other pair followed directly by text is invalid, as today. |
| B5 | Nested `%{a|%{a|…` 60,000 characters deep overflowed the stack in a recursive scan (caught by the §6.3 timing test). | Meta expressions are scanned once, right to left, with no recursion. |
| B6 | The review for inlined code (§4.2) found two embeds the plan didn't list: `tailwind-merge` copies `twJoin` from `clsx` v1.2.1 (MIT), and rolldown's runtime helpers follow esbuild's (MIT, shipped in rolldown's `THIRD-PARTY-LICENSE`). | Both are inventory embeds with their texts. `reka-ui`'s NOTICE names Apache-2.0 material in `dist/agent`, which isn't bundled; the inventory marks that path, so bundling it fails the build until reviewed. `@lucide/vue`'s LICENSE already carries the MIT text of its Feather-derived icons. |
| B7 | The shadcn-vue version had to be confirmed for its notice. | `v2.9.0`, as `src/client/components/ui/button/index.ts` records ("Generated by shadcn-vue 2.9.0"), the current release when the code was added on December 3, 2026. Its MIT text, tslib 2.8.1's 0BSD text (byte-exact, CRLF kept by `.gitattributes`) and clsx 1.2.1's MIT text are pinned in `src/client/legal/texts/`. |

| B8 | PR Round 1 (Sol, Neon, Opus) found five more places where today's reading wasn't reproduced. (1) An indented closing block line with text after it. (2) A literal-block start that fails the tag grammar, which today is an error on its own line. (3) A `%{…}` span inside a quoted attribute value, read up to its first `}`. (4) A directive value whose `%{…}` has no later `}` to close the directive, so its own `}` does (`{title: ol%{feo}`). (5) `[]` before a comment (`[]#x` is a comment line). | All five now read as before, each with a test. AM6's adjacent pair stays unreadable after an even run of backslashes. Closing lines are found in one backward pass, so many block starts stay linear. |
| B9 | D6 in a directive value: before B1.1, only `\\`, `\{` and `\}` were accepted there, so `{key: F\#}` was also an unreadable line, not only a backslash before an ordinary character. | Read as written, as D6 describes for directives (`{title: W\ith}`). The reason is the same: ChordSheetJS accepted only some escapes. Owner approved this wider D6 scope on December 5, 2026. |
| B10 | Two further differences (listed under AM10): **D10**, a `{` inside a directive value followed by an unclosed `{` (`{c: a {}` then `{`): the same lines are unreadable; the issue order changes and one fewer line counts as a repair, so a chart one line from the repair limit now stays structured; nothing reads the order. A directive with `\%` whose line still ends unreadable (`{d %{}\%{a|}`) is the same D6/D10 family. **D11**, ChordSheetJS threw "Unexpected empty expression" without a location on an empty `%{}` inside a directive in some charts, making the whole chart raw; that line now reads as written, like D1. D4 also covers the rare charts that were raw `structureMismatch` for other reasons; they now read normally or go raw `unreadable`, which looks the same. | Both pinned by tests. Owner approved D10 and D11 on December 5, 2026. |
| B11 | Four more embedded sources ship: `safari-14-idb-fix@3.0.0` (Apache-2.0) inside Dexie, per its source map; FileSaver.js (MIT, Eli Grey) inside Pinia's devtools helper; Radix Primitives (MIT, WorkOS), which reka-ui ports and credits; and focus-layers (MIT, Jon Egeland), credited in reka-ui's FocusScope. | Inventory embeds with pinned texts (49 notices). Emitted CSS is now traced to the chunk that built it; an unresolvable stylesheet import or an unused helper entry fails; `pnpm notices` refuses to write when a check fails. |
| B12 | `.gitignore`'s unanchored `build` also ignored `tests/unit/build/`, so `notices.test.ts` wasn't committed in Round 1. | Anchored to `/build/`; no other file was affected. AM13: `tag.ts` is also imported by `line-view.ts`; both are imported only inside the full engine and never reach the entry (the light-entry test checks both). |
| B13 | PR Round 2 (Sol 7, Neon 9, Opus 8) found: (1) nested `%{…}` spans inside a quoted attribute value (`{sov label="%{verse|%{title}}"}`) were lost; (2) inside a literal section, an end directive after other text on its line (`{End_Of_TAB}{eot}`) also ends the section, as an error when more text follows and as the chart shown as written when nothing does; (3) the tag-end scan was quadratic on lines with many directives; (4) two more embeds: modern-normalize (MIT) in Tailwind's Preflight, and promise-light (MIT) in Dexie's Promise; (5) stylesheet imports reached through a relative `@import` weren't followed; (6) the strict check replaced a whole line, which could hide a second change on it. | (1)–(3) read as before, each tested; spans and the last `}` are found once per line. (4) Embeds with pinned texts (51 notices). (5) Relative imports and each package's own stylesheet are followed, tested with a fixture tree. Every credit or copyright comment in shipped code and its source maps is now reviewed in `REVIEWED_CREDITS`; the build fails on a new or vanished one. One reviewed credit went to the owner, who accepted it as reviewed on December 5, 2026: zod's shipped `datetime()` says "Adapted from" a Stack Overflow answer (CC BY-SA); it shares only the ISO 8601 date-`T`-time-(offset or `Z`) shape with it. (6) Below. |
| B14 | PR Round 3 (Sol 7, Neon 9, Opus 9) found: (1) JSZip's bundle keeps the browserify loader (browser-pack, MIT) and the UMD wrapper (umd, MIT); (2) a stylesheet import of a package subpath (`pkg/extra.css`) was followed to the package's own stylesheet instead; (3) repeated attribute directives on one line were still quadratic (the one-slot cache alternated between the line and each tail); (4) an end directive after an unclosed `[` or `{` on its line, which was an error before; (5) a quoted value whose `%{` is closed by the directive's own `}` (`{sov label="%{a" }}`); (6) other whitespace, such as a no-break space, before a meta's inner name, where the builder still takes the name from the lexer; (7) a section that ends after other text on its line no longer stops reading at once. | (1) Embeds with pinned texts (53 notices). (2) Subpaths resolve through `exports`, then the file; the credit check also reads the stylesheets the build reads. (3) Two-slot cache; timing test with attribute directives. (4)–(6) read as before, each tested. (7) Reading goes on, and only a chart that then reads without an error is shown as written. **For the owner:** in corpus charts, a section ends after other text on its line, or is an empty block, and a `{` is left open onto the next line, before or after it (`{title: ` then `{artist: Jane}`, or a `{` after lyric text). ChordSheetJS's extra line and the lost line cancelled out, so the old parser stayed structured but read the following lines one out of step (the title became `Jane`). The new parser shows such a chart as written, or reads the empty-block form normally. Reproducing the misreading is not planned; the strict check reports these charts as B14, not as a D row. Owner approved B14 as a listed difference on December 5, 2026. |
| B15 | PR Round 4 (Sol 8, Neon 9, Opus 9) found: (1) zod's shipped `base64` regex is Stack Overflow answer 7874175 (CC BY-SA 3.0) with non-capturing groups and an empty-string branch, under a bare link the credit check missed; (2) stylesheet imports in `url()` without quotes, through a relative path into `node_modules`, or through a wildcard `exports` pattern weren't followed; (3) a meta-expression branch of spaces alone (`{chorus: %{a| }}`) read as a directive, where it was a lyrics line before; (4) B14 also happens with the open `{` before the block, and with a `{` after lyric text (`oh {`); (5) a package both bundled and imported from CSS would have had its JS files skipped by the credit check. | (1) The credit check now also matches Stack Overflow links; the base64 line is recorded, and the owner accepted it as reviewed (de minimis) on December 5, 2026. (2) Followed; an absolute or URL import now fails the build instead of being skipped. (3) Reads as before, tested. (4) B14 now names both orders and both kinds of `{` (the owner approved the wider scope on December 5, 2026); the strict check accepts a B14 chart only when it's shown as written or reads differently only from the first B14 line on. Tested. (5) The lists are merged, tested. Contrived quoted labels with a `"` inside an unclosed `%{` (`{sov label="%{a"%{a|}" }}`) still read differently (about 1 in 10,000 adversarial values, none in either corpus); they fall under D7 and D9. |
| B16 | PR Round 5 (Astra 8, replacing Sol; Neon 9; Opus 9) found: (1) a tab inside a meta-expression branch in a directive (`{chorus: %{capo|\tChorus}}`) made the directive a lyrics line and dropped its chorus recall; (2) stylesheet imports with no space after `@import`, an `exports` string or top-level conditions, a broader wildcard listed before a more specific one, and an entry stylesheet that can't be found weren't handled as the build handles them; (3) the strict check's B14 shape also matched ordinary sections, and the parity scripts could continue past a failed run. | (1) Tabs count like spaces inside a branch; a branch of spaces or tabs alone still isn't one. Tested, including the rendered recall. (2) Comments are removed and `@import` is read in any case, with or without a space; `exports` is read as Node reads it (string or conditions for `.`, the longest wildcard prefix wins, a pattern without a stylesheet target is skipped); an entry or subpath stylesheet that can't be found fails the build. A new test builds fixtures with the pinned Vite and Tailwind plugin and checks that every package whose CSS the build emits is one the check finds. (3) B14 needs a literal block; `run-sides.sh` and `rerun-strict.sh` stop on any failed run, and the refine loop repeats until nothing changes. |
| B17 | Astra's re-check of B16 (8/10): resolving `@import` again still disagreed with the build in two cases, a `production` condition listed before `default` and a wildcard tie (`./themes/*` against `./themes/*.css`); and the toolchain test missed marker selectors the build joins with commas. | The chunk map plugin now records every stylesheet a plugin reads while building (the files Tailwind and Vite's CSS plugin report through `addWatchFile`), and `readBuild` takes each one inside `node_modules` as its package's, alongside what the resolver finds. The build is the authority on which stylesheets ship; the resolver is a second net. The toolchain test builds through that recording, in production as `pnpm build` does, with both new fixtures, reads markers before `{`, `,` or space, and checks the nested package explicitly. On the app's build the recording finds exactly `tailwindcss/index.css` and `tw-animate-css/dist/tw-animate.css`. |

Parity run (strict, after PR Round 5): every chart where the frozen parser and the new one differ is neutralized cause by cause, touching only the text that differs. ChordSheetJS's own error for each line the two readers disagree on gives the row and the place: a rejected backslash is dropped (D6), the attribute text of that one directive is read as a value (D7), the `%{` at the error is made plain (D9), a prototype name or an empty or invalid `{meta}` is renamed (D1, D2, D8). The rest of the line stays, and lines with two causes get further passes, read again by both line readers. Closing lines lose trailing spaces (D5), empty literal blocks are removed (D4), and `%{}` gets a name (D11). Both parsers must then give identical full results (chart lines, directives, sections, key events, metadata, issues), apart from D3's trailing warnings, D10's issue order and repair count (only for D10's shape), a raw chart's code (§13 B10), and B14. Any chart left unmatched, or missing from a result set, fails the run. Run on the Round 1 parser, it reports Round 2's label regression.
- Main corpus, 84,813 charts: 14,700 differ, all by listed rows. D1 3,169 · D2 154 · D3 8,519 · D4 24 · D5 34 · D6 2,135 · D7 1,543 · D8 90 · D9 173 · D10 4 · D11 1 · B14 31 (the owner-approved forms, before and after the block, and a stray `{` in lyrics).
- 120,000 random two- and three-edit mutations of the fixtures: 18,238 differ, all explained. D2 7 · D3 14,454 · D5 9 · D6 3,692 · D7 29 · D8 99 · D9 269 · D10 18 · D11 1.

A chart can show several rows.
