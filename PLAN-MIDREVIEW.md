# Mid-review cleanup (MR) — after Milestone A, B1, B2 and B1.1

| | |
| --- | --- |
| ID | **MR** (not a PRD slice: a cleanup between B1.1 and B3; no new P0/P1/P2 features) |
| Branch | `chore/mid-review-cleanup` from `main` at `d54e096` |
| Why | The owner paused the slice loop for a read-only architecture and code-quality review (Opus 5.5 with Gemini 4 Neon, December 5, 2026). The owner asked to fix every finding before B3, to use the shadcn-vue skill properly, the impeccable skill for a better UI, the other installed skills (codebase-design, improve-codebase-architecture, vitest, vue, pinia, workers-best-practices, wrangler), and to remove code and tests that aren't needed. |
| Owner inputs | `[Human Gate] B2` passed on real devices (owner, December 5, 2026). A display problem with ChordPro charts that lack some fields is **tracked, not fixed here** (§12). |
| Baseline | `pnpm verify` green on `d54e096`: typecheck, lint, format, Vitest 66 files / 2,619 tests, build, Playwright 49 tests. |
| Authority | `PRD.md`, `AGENTS.md`, `COPY.md` and the Council skill govern. `PLAN.md` (B1.1) stays as the last slice plan and is not edited. This file governs MR only. Round 2 changes are listed in §17. |

## 1. Scope

In scope: every finding of the review report and of Plan Round 1, in nine workstreams (§2–§10). Each item keeps an ID (`F#`) so the Council and the PR can trace it.

Out of scope:

- New features or P1/P2 work (no editor, transposition, setlists, sync, backup, Spanish UI).
- The ChordPro missing-fields display problem (§12). ChartView is **not** changed (F22 no longer touches it).
- A visual redesign. The impeccable work is **refinement in Operate mode**: incumbent stone palette, type, layout and voice; only hierarchy, state and consistency defects.
- Changes to the sync contract, Dexie schema versions, D1 migrations or the service worker.
- A form library. Forms keep Vue state with shared Zod validation (AGENTS.md: Zod across client forms), wired into shadcn `Field`, `data-invalid`, `aria-invalid` and `FieldError`. This is a **deliberate deviation** from the shadcn-vue skill's "form state comes from a form library" rule: adding one would be a new browser dependency and a stack change.

Commits, in order, each green on `pnpm verify`: (1) W3a component install with no behavior change; (2) W9 removals; (3) W1; (4) W2 + W3b migration; (5) W4; (6) W5; (7) W6; (8) W7 docs and copy. Expected size: about 100+ files, about 60 of them copied shadcn-vue source.

## 2. W1 — Correctness (save and error paths)

**Failure routing (applies to F3–F5).** Failures are classified where they happen, never by a catch-all:

- `lib/chunk-error.ts` holds `isChunkLoadError` (moved from `router/index.ts`) and the readiness store gets `reportChunkFailure()`: sets `recovery = 'chunk-failed'` and calls `recheckShell()` once while the recovery stands. `main.ts` (`router.onError`, `vite:preloadError`) uses the same action, so the paths are deduplicated. A chunk failure never touches storage.
- The library store gets `reportReadFailure(handle, error)`: it calls `handle.markUnavailable()` only if `handle` is still the store's current library handle, its state is `open`, its Dexie instance is the one the read used, and the session generation is unchanged. A late rejection from a switched, suspended, reconnecting or newer-version handle is ignored. This matches what live reads already do in `observe`.
- Anything else (module evaluation, index work) is not a storage failure: the index stays title-only and is rebuilt on the next list change. No logging (`no-console`).

| ID | Problem (file) | Fix | Test |
| --- | --- | --- | --- |
| F1 | Editing a song with no chart: if `updateDirectives('', changes)` fails, `chart` becomes `undefined`, the rest saves and the form says Saved (`SongFormView.vue:360`). SYN-01, `COPY.md` Truthful Reassurance. | Build the first chart before `updateSong`; on `!ok` set `status = failed/invalid`, save nothing, don't navigate — as the New Song branch does. | Component test with the real `updateDirectives` returning `tooLong` from valid individual rows plus another field change: song, arrangements, tags and outbox unchanged; no navigation; the failed line shows. |
| F2 | Artist, composer and copyright have no length limit. | Limits from `src/shared/limits.ts` (F30): artist and composer 300 each, copyright 500 (OD5), checked **only on changed values**, like the brace check. An untouched long imported value still saves. Error `form.error.tooLong`. | Unit test of the schema; component test: an edited over-limit artist is refused; an untouched over-limit copyright with an unrelated edit saves. |
| F3 | `void refreshIndex(...)` has no catch (`stores/library.ts:85`). | `buildIndex`/`reindex` catch: stale generation → ignore; chunk error (`import('@/library/song-index')`) → `reportChunkFailure`; a Dexie read failure → `reportReadFailure` with the handle and Dexie instance captured at the start of the read; anything else → stay title-only. | Unit tests: an active read failure marks unavailable; an old read rejecting after a switch or reopen changes nothing; a chunk rejection sets recovery and leaves storage open; no unhandled rejection. |
| F4 | ImportView has unhandled awaits in `onFiles`, `onPaste` and `commit`'s `changed` refresh; one rejected `File.arrayBuffer()` aborts the whole selection (`import/read-files.ts:77`). | `readFiles` catches per file and returns the existing named `unreadable` rejection; `addTexts` skips the index when nothing is left to review. `ensureIndex()` is wrapped in all three entry points: a storage failure goes to `reportReadFailure`; otherwise `import.readFailed` shows. Paste keeps its text on failure; a failed refresh after `changed` keeps the reviewed cards and the `import.changed` line. | Component tests: mixed readable and unreadable files; paste failure keeps the text; conflict-refresh failure keeps the cards. |
| F5 | SongView's `import('@/music')` runs in an async watcher with no catch. | `.catch` → `reportChunkFailure` for chunk errors only. | Component test with a rejecting import. |
| F6 | `buildIndex` sorts with `(a.createdAt ?? Infinity) - (b.createdAt ?? Infinity)` → `NaN` (`stores/library.ts:180`). | Use `byCreation` from `db/library/live`. | Unit test with reverse-id input and different artist/key per arrangement, so today's id-ordered paging can't pass it by accident. |
| F7 | The switch dialog passes the live `account.outbox`, and the ExportPanel reads it live (`SwitchAccountDialog.vue:64, 86`); the runner skips the re-count when the outgoing library isn't open (`runner.ts:791`). | The dialog captures `{ target, shownOutbox }` when it opens and on every `ask-again`; the unsynced line and the export offer both read the capture. `shownOutbox` becomes `number \| null`: `null` means the outgoing songbook exists but couldn't be read, shown with a new `account.switch.unsyncedUnknown` line (Neon drafts). The runner compares under the account lock: an open library is counted as today; an outgoing profile whose library isn't readable now counts as `null`; any mismatch returns `ask-again`. A verified absent songbook (no outgoing profile) stays `0`. Cancel keeps initial focus. | Component and runner tests: 0 → 1 while open, first confirm passes the old count, `ask-again` refreshes the line and export offer, no profile activates until reconfirmed; closed outgoing storage shows the unknown line and still switches after confirmation. |
| F8 | Selection survives filter and search changes (`SongList.vue`). | **OD3:** prune the selection to the ids of **all** matching results (not just the 100 rendered) whenever they change. The prepared-file panels are already keyed by the selection, so a prepared ZIP is invalidated. | Component test: a match beyond page one stays selected; after a filter change the ZIP holds only matching songs; a prepared ZIP resets. |

## 3. W2 — Accessibility (PRD §5.2, §7, WCAG 2.2 AA)

| ID | Problem | Fix | Test |
| --- | --- | --- | --- |
| F9 | Route focus misses headings that render after an IndexedDB read (SongView, SongFormView edit and their not-found headings); `aria-labelledby` points at absent ids. | `lib/route-focus.ts`. `afterEach` keeps today's rules (never on initial load, never on query-only changes) and records a pending request for the new route; on `nextTick` it focuses `main h1` if present. `useRouteHeading(headingRef)` focuses the heading when it mounts if the request is still pending. The request clears on the next navigation, on any `focusin` anywhere in the document, or after 2 s. Sections bind `aria-labelledby` only while the heading exists. | Playwright (Chromium) with the detail read held back: Library → song and song → Edit focus the `<h1>`; moving focus or navigating before the read resolves means the late heading does not take focus; initial load and query changes don't move focus. |
| F10 | Form errors: dangling `aria-describedby="title-error"`; other errors not linked; New Song marks Title invalid on mount; empty artist row Remove reads “Remove “””; every artist input labelled “Artist”. | `Field` with `data-invalid`, control with `aria-invalid` and `aria-describedby` built from the ids that exist (Tags combines hint and error). An error shows after the field was changed and left, or after a Save attempt. On an invalid Save, set the attempt flag, `await nextTick()`, then focus the first invalid control **inside the form**. Empty-row Remove uses `form.removeEmptyArtist` / `form.removeEmptyComposer`; inputs use `form.artistN` / `form.composerN` (“Artist {n}”). | Component tests for each; axe in Playwright on the form, light and dark. |
| F11 | ExportPanel removes or disables the focused button while busy; Chromium and WebKit move focus to `<body>` (focus fixup; jsdom doesn't). Same pattern: SongFormView Save while saving, ImportView Import while importing. | While busy the button stays enabled-for-focus with `aria-disabled="true"`, `aria-busy="true"`, `aria-disabled:` styles and a re-entry guard; a decorative `Spinner` (`aria-hidden`). When the file is ready, focus moves to Save **only if** focus is still on the Prepare button. Same treatment for Save and Import. Deliberate deviation from the skill's "Spinner + disabled" composition, for this reason. | Playwright (Chromium): pending, ready, failed and nothing-to-export keep focus; focus moved elsewhere during preparation stays there. |
| F12 | Status lines are created with `v-if`, which VoiceOver on WebKit often skips; the song count and rejected-files list have no live region. | `LiveRegion.vue`: one always-mounted `role="status"` node and, where needed, a separate always-mounted `role="alert"` node (roles never toggled); `sr-only` while empty so empty regions add no gap. Used for export status, import outcome and rejected files, SongView and SongList action failures, and the list count (polite, atomic, already debounced). Regions sit outside branches that unmount on success (Import clears its cards). Save's "Saved" is a page-local line before navigation, so the destination keeps no announcement: the route focus on the song heading is the confirmation, as today. | Component tests assert the **same** initially empty node receives the expected text. VoiceOver checks in §16. |
| F13 | Touch targets: SongRow's selection checkbox is 20 px; links after an import are one line tall. | The checkbox sits in a 44×44 `<label>`; the links get `inline-flex min-h-11 items-center`. `targetsAtLeast44` (`layout-a11y.spec.ts:31`) measures the enclosing `<label>` for `button[role="checkbox"]` (the Reka checkbox is a button) and keeps 44×44 strict, width and height. | Playwright at 390 px: sizes, and a click on the expanded hit area toggles the checkbox. |
| F14 | Favorite toggles change `aria-label` and `aria-pressed` together. | Owned `Toggle` (F20) with a stable label `song.favorite` (Favorite “{title}”) and its pressed state; `song.unfavorite` goes. | Component test of label and state. |
| F15 | No reduced-motion handling for transitions and the dialog and spinner animations W3 adds. | `prefers-reduced-motion: reduce` in `main.css`: dialogs fade only (no zoom or slide), the spinner stops rotating and stays visible, color transitions drop to 0 ms. | New `tests/unit/build/styles.test.ts` checks the block; Playwright with `reducedMotion: 'reduce'` reads the open dialog's computed transform (none) and the spinner's animation (none). |

## 4. W3 — shadcn-vue foundation

**W3a install (commit 1, no behavior change).** Before adding, confirm with `shadcn-vue view` which style each item resolves to. Under `new-york`: `alert-dialog`, `dialog`, `field` (with `label`, `separator`), `input`, `textarea`, `checkbox`, `badge`, `alert`, `empty`, `toggle-group` (with `toggle`), `spinner`. `native-select` exists only under `new-york-v4`, so it's not installed: an owned `ui/native-select` (`NativeSelect.vue`, `NativeSelectOption.vue`) is written in the same shape, styled with the shared input classes, `inheritAttrs: false`, forwarding `id`, `name`, `disabled`, `aria-*` and `data-*` to the `<select>`. Never pass `--overwrite`; after each add, `git diff src/client/components/ui/button` must be empty. Step 7 review of each added file:

- Keep the 44 px default sizes and the global `:focus-visible` outline (comment in `ui/button/index.ts`); `Toggle`/`ToggleGroupItem` and any icon close button get `min-h-11 min-w-11`.
- The Toggle "on" state uses primary tokens (`data-[state=on]:bg-primary text-primary-foreground`) plus a leading `Check` icon, so on vs off is at least 3:1 in both themes (the registry's `bg-accent` is about 1.15:1 in light).
- No bare strings (`vue/no-bare-strings-in-template`): `DialogContent`'s close button takes its label from `action.close`; `Spinner` is decorative (`aria-hidden`, no `role="status"`, no "Loading").
- `Alert` takes its role from the caller: ReadinessNotice and RecoveryNotice pass `role="status"`, StorageErrorNotice keeps its role.
- Icons import from `@lucide/vue` only; no `lucide-vue-next` and no other new dependency in `package.json`.
- Any file that would exist only for an unused subcomponent is not kept (e.g. `DialogScrollContent`, `FieldSeparator` if unused): copied code follows the same dead-code rule as ours.

| ID | Change (W3b, with W2) |
| --- | --- |
| F16 | `ConfirmDialog`, `RenameDialog`, `SwitchAccountDialog` use `AlertDialog` / `Dialog` with `*Header`, `*Footer`, `*Title`, `*Description` (RenameDialog: `rename.description` or `:aria-describedby="undefined"`), removing the copied classes, raw `bg-black/50` and manual `z-40`/`z-50`. RenameDialog: `Field` + `Input` + `FieldError` with `rename.error.empty` / `form.error.tooLong`. |
| F17 | `destructive` Button variant: `bg-destructive text-destructive-foreground hover:bg-destructive/90`, new `--destructive-foreground` per theme (dark is a dark foreground, since dark `--destructive` with white is about 2.5–3:1) mapped in `@theme inline`; the registry's `text-white dark:bg-destructive/60` is not used. Only Delete Song and Delete Arrangement use it (not Archive or Leave). `styles.test.ts` computes the oklch contrast of the pair in both themes (≥ 4.5:1). |
| F18 | Forms: SongFormView, ImportCard, RenameDialog and SongList filters use `FieldGroup` / `FieldSet` / `FieldLegend` / `Field` / `FieldLabel` / `FieldDescription` / `FieldError`, `Input`, `Textarea`, the owned `NativeSelect`, and `Checkbox` inside a 44 px label. **The file picker stays a native `<input type="file">`** styled with the input classes inside `Field`: the registry `Input` binds `v-model`, and Vue writing `.value` back on a file input throws. ImportCard's native radios stay native (no `radio-group` yet; noted as intentional). |
| F19 | `Badge` for Draft, Archived and tags (SongRow, SongView); `Alert` for the three notices (roles as above); `Empty` for EmptyState with `EmptyTitle` rendered as an `<h2>`. |
| F20 | Tag filters: a labelled, wrapping `ToggleGroup type="multiple"` (one tab stop, arrow keys), driving the URL query as today. Tags are library data, so the group has `aria-labelledby` and wraps at 390 px. |
| F21 | Raw `<button :class="buttonVariants(...)">` (SongRow, SongView, SongList) becomes `<Button>` or `<Toggle>`; `RouterLink` with `buttonVariants` stays (documented pattern). |
| F22 | No `space-*` in the components MR touches; conditional classes through `cn()`; `size-*` for equal sides. ChartView is excluded (§12). |
| F23 | `@vueuse/core` is promoted from transitive to direct at exactly **14.4.0**, the version Reka already resolves (already in the notices). Used where it simplifies without changing behavior: `useEventListener` for `beforeunload`, `useTimeoutFn` for the 120 ms search pause and the 300 ms import-card pause (flush semantics kept), `useTitle` for F27. verify-build adds a check that exactly one `@vueuse/core` version ships. |

## 5. W4 — Impeccable refinement (Operate mode)

1. `impeccable context` first (done at plan time: no PRODUCT.md or DESIGN.md; refinement allowed on the incumbent). No `.impeccable/`, PRODUCT.md or DESIGN.md is committed in MR; `init` is offered to the owner afterwards.
2. **Evidence before edits:** screenshots of Library (empty, 3 songs, filtered, selecting), Song, Edit, New Song, Import (with a rejected file and a duplicate) and Settings, at 390×844, 820×1180 and 1280×800, light and dark, from the E2E build with seeded data, via a temporary Playwright script outside `tests/` (not committed).
3. Polish order: broken or misleading state → missing states → hierarchy and consistency → visuals → cleanup. Read `reference/craft-floor.md` before the first UI edit.
4. At the end, once: `impeccable detect --json <changed .vue/.css files>` plus a URL scan of the running E2E build at 1280 and 390 wide. Real findings are fixed; exceptions are listed in the PR. Before/after screenshots go in the PR description as a summary (not committed).

| ID | Change |
| --- | --- |
| F24 | SongView actions: Edit Details primary; Mark as Draft/Finished, Duplicate, Archive/Restore outline in one group; Delete Song separated and destructive. No overflow menu (OD6). |
| F25 | One control vocabulary on every screen (from W3), with one label/description/error rhythm (`Field` gaps). |
| F26 | Empty states teach the next step (approved copy unchanged) with a Lucide icon in `EmptyMedia` (`aria-hidden`), matching the nav icons. |

No new fonts, colors outside the token set, decorative motion, gradients or layout changes beyond these and what the evidence shows. Copy changes go through Neon (§11).

## 6. W5 — Vue and Pinia structure

| ID | Change |
| --- | --- |
| F27 | Document titles: `afterEach` returns on `to.path === from.path` **before** setting the title, so an arrangement switch keeps it. `documentTitleFor(text: string)` joins a raw title with the app name. SongView and SongFormView edit use `useTitle(..., { restoreOnUnmount: false })`, falling back to the route's meta title while loading, so the title is never empty. Not found uses `song.notFound`. Tests: Song → Settings shows "Settings · Alabaster Notes"; an arrangement switch keeps the song title; never empty while loading. |
| F28 | Nav current state: `NavItem.match` lists path segments (`/songs/`, `/import`); `aria-current="page"` on an exact match, `aria-current="true"` with the same current styling for a section match. |
| F29 | `ImportCard` stops writing to its props: it emits `update: [key: string, patch: Partial<Candidate>]`; ImportView applies the patch by candidate key. Typed text is still committed before a field edit (flush-before-field ordering kept); the unused `change` emit goes. |
| F30 | `src/shared/limits.ts`: wire limits (title 300, alternateTitle 300, sourceReference 500, tag 60, arrangement name 120, notes 60,000, chart source 60,000) and form-only limits (notes 5,000; artist/composer 300; copyright 500). Used by `entities.ts`, `music/limits.ts`, `directives-edit.ts`, `read-files.ts`, SongFormView, RenameDialog and SongView. Validation rules are kept exactly: title, alternate title and source length are always checked; notes length, braces, tempo, time and the new credit limits only on changed fields. Form validation becomes a Zod schema in `src/client/library/song-form.ts` built from these limits and mapped to copy keys. `fitUtf16(text, max)` trims to `max` UTF-16 units (Zod counts units) and drops a trailing lone high surrogate; used for Duplicate and Add Arrangement names. Tests: astral characters at the boundary for both actions; an unrelated edit on a chart with a legacy tempo or an over-limit imported credit still saves. |
| F31 | Shared account wiring: `useSongbookNotices()` returns the account-signals object and the `onSongbookAction` / `onStorageAction` handlers now copied into LibraryGate, SettingsView and AccountSection. AccountSection emits `switch`; SettingsView owns the single SwitchAccountDialog (no module-level state). `account-ui.test.ts` mounts AccountSection inside SettingsView or asserts the emit. |
| F32 | Stores get `acceptHMRUpdate` (guarded by `import.meta.hot`, dropped from the build). |
| F33 | `startReadiness` requires the account store: the `detachedState` branch exists only for tests (`readiness/runtime.ts:262`); `runtime.test.ts` passes a real account store. |

## 7. W6 — Worker

| ID | Change |
| --- | --- |
| F34 | `jwks.ts` `load()`: `await response.body?.cancel()` before returning on a non-200. Test: a stub non-200 body is cancelled. |
| F35 | `log.ts`: `console.error` for status ≥ 500, `console.log` otherwise (the existing targeted lint exception). |
| F36 | Generated `Env` (**OD2**): a `pnpm types:worker` script runs `wrangler types src/server/worker-configuration.d.ts --config wrangler.json --env-interface WranglerEnv --include-runtime=false --include-main-module=false --strict-vars=false` with no `.dev.vars`/`.env` present to infer from (the script fails if one exists). `pnpm typecheck` runs the same command with `--check`, which compares the generated header hash; the PR states that it proves the file matches the config, not that its body wasn't hand-edited. The file goes in `.prettierignore` and the ESLint global ignores. `env.ts`: `interface Env extends WranglerEnv { readonly ALLOW_MOCK_AUTH?: string }` (passed only with `--var` locally, never in `wrangler.json`; `check-deploy-config` keeps forbidding it). README's command table mentions the check. Tested on a clean checkout and with a deliberately changed binding (fails). |
| F37 | Clock injection: `verifyAccessJwt(token, keys, options, now)` passes `currentDate: new Date(now())` to `jwtVerify`; `createApp` threads `deps.now` into the JWT middleware and into `deviceRoutes`, which becomes `deviceRoutes(now)` instead of a module constant. Tests: a token valid on the real clock but expired on the injected clock is rejected; a registered device carries the injected timestamp. |
| — | **OD1 observability stays disabled** (no change). |

## 8. W7 — Docs and copy catalog

| ID | Change |
| --- | --- |
| F38 | `AGENTS.md` (**OD8**, owner approval in the PR): line 26 becomes “Do not import `chordsheetjs` anywhere: its GPL-2.0-only license can't be combined with the Apache-2.0 packages in the browser bundle. Slice B1.1 removed it (owner decision, December 5, 2026).” Line 40: drop the expired temporary exception, keeping a one-line history note. The stack line notes `@vueuse/core` as a shadcn-vue dependency. |
| F39 | `README.md`: refresh lines 37 and 41, line 95 (`[Human Gate] B2` passed, December 5, 2026) and line 194 (`PLAN.md` is the B1.1 plan; add `PLAN-MIDREVIEW.md`); the typecheck row (F36); a short “What the mid-review cleanup changes” section (Neon writes it). |
| F40 | `en.ts` header: A1–B2 `proposed` strings were approved in their PRs; `approved` still means verbatim from `COPY.md`. New MR strings are proposed and need owner approval in the PR. |
| F41 | Copy (Neon drafts, calm and truthful): `import.storageFull` (nothing was imported), `import.readFailed`, `account.switch.unsyncedUnknown`, `form.removeEmptyArtist`, `form.removeEmptyComposer`, `form.artistN`, `form.composerN`, `rename.error.empty`, `rename.description` (or none), `action.close`, and the storage-full lines for SongList and SongView so each promises only actions on that screen (`library/messages.ts`). `song.favorite` becomes Favorite “{title}”. Removed: `song.unfavorite`. The catalog test stays as is. |

## 9. W8 — Test reliability

| ID | Change |
| --- | --- |
| F42 | `library-ui.test.ts` sleeps: those waiting for an outcome become `vi.waitFor(...)`. The 150 ms wait in the pending-text test (`:704`) is an **ordering** step: it stays inside the 300 ms pause and asserts the pending state before the Key edit, then observes the commit afterwards. No fake timers (Dexie and fake-indexeddb rely on real timers). |
| F43 | Pathological-input guards (`chord-symbol.test.ts:125`, `tag.test.ts:167`, `differences.test.ts:132`): keep the real admitted-limit input and the result assertions; keep a generous absolute ceiling on the max-size case. A ratio check is added only where the small input takes at least ~5 ms, warmed up, median of 5 runs; otherwise only the absolute budget stays. |
| F44 | `api.test.ts` real-clock cooldown: **OD7, kept**, with a comment: it's the only proof that the Workers runtime clock drives the cooldown (the unit test fakes it). |
| F45 | E2E `waitForTimeout(500)` calls that prove nothing happened get a comment naming what they wait out. |
| F46 | Tests that drive raw controls move to the shadcn ones by role and label, never by weakening an assertion; tests that mounted AccountSection standalone follow F31. |

## 10. W9 — Removing unneeded code and tests (deletion test, YAGNI)

Rule for every row: a removal is made only after the named covering test or caller check is confirmed in the build; a "verify" row that doesn't confirm is kept and listed in the PR. Nothing here removes the only proof of an AGENTS.md or PRD requirement (list at the end).

**Production code and dependencies**

| ID | Item | Evidence | Action |
| --- | --- | --- | --- |
| F47 | `music/instruments/chord-tones.ts` (whole file) | no importer | Delete |
| F48 | `soundingMidi` (`guitar/adapter.ts:134`) | no caller; its comment is wrong | Delete |
| F49 | Test-only exports (`classifyFailure`, `classifyResponse`, `classifyOpenFailure`, `normalise`, `isLoopbackHost`, `isJsonContentType`, `mergeChordLine`, `chordOnlyLine`, `readLabel`, `overallCopy`, `storageErrorCopy`, `songbookLineCopy`, `appLineCopy`, `joinLines`) | used only by tests | Unexport (or delete `joinLines`, unused in `src`); their tests move to the public interface (F55) |
| F50 | `@vue/devtools-api` in `dependencies` | not imported; Pinia and Vue Router bring it | Remove the direct entry (verify notices unchanged) |
| F51 | `@eslint/js`, `jiti`, `vue-eslint-parser` in `devDependencies` | not imported directly | Verify each is a required peer (ESLint loading `eslint.config.ts`, typescript-eslint, eslint-plugin-vue); remove only those that aren't |
| F52 | `detachedState` in `readiness/runtime.ts` | test-only branch | Remove (F33) |
| F53 | Duplicate key list: `KEYS` in SongFormView | `music/theory/keys.ts` | Use the shared list if it has the same 24 keys in this order; otherwise move `KEYS` there |
| — | Kept: `syncChanges` (D1 table for C3), the `OutboxOperation` / `SnapshotQuery` / `ActiveUserIdRecord` types, `createGuardedFactory`, `parseRetryAfter`, `parseKeySet`, `hasUsableKeyMaterial`, the service-worker seams | needed by C3 or the clearest proof | Keep |

**Tests** (about 1,000 lines and 9 E2E tests; Playwright 49 → about 40)

| ID | Item | Covered by | Action |
| --- | --- | --- | --- |
| F54 | Duplicate coverage: offline #3 relaunch; E7 (merge into E7b); E8 503 retry (verify); E9 snapshot 410 (verify); B2-2 (license step merged into B2-3); api-local alice/401; AppShell focus test (replaced by F9's); `data-rules` Dexie-atomicity test (tests Dexie, not app code); bootstrap Worker unit test; derive/songbook duplicate expects; runner `:193` (merge into `:602`); AM8 flipped-state reconnect test (verify against `:464`); env-independent Worker token rows and the cold-cache key table run in one environment; mock positive control; snapshot S3/S6 folded into S2/S4; D5 in one environment; `guard()` asserts inside upgrade tests; upgrade lossy-rebuild table 5 → 2 rows; marker-like text cases; parseKeySet, readTag and D1 layout/transpose duplicates; `isForeignUrl`/`isSameOriginUrl` tables | the files and lines in the explorer report, copied into the PR | Remove or merge as listed |
| F55 | Implementation-detail tests (`classifyFailure`, `classifyResponse` table, `classifyOpenFailure`, `assertAdditiveHistory` on real schemas, `normalise`, `isLoopbackHost`, `isJsonContentType`, `mergeChordLine`/`chordOnlyLine`/`readLabel`, copy-map helpers) | public interfaces (`apiRequest`, `ManagedDatabase`, `mockSubject`, `readJsonBody`, `convert`, `settingsReadinessView`) | Re-express through the interface; drop the exports (F49) |
| F56 | Review-round names: council-r1 #9 (verify against `install.test.ts:136, :208`), #10–#12 move into `updates.spec.ts` / `eviction.spec.ts`; `council-r1.spec.ts` and `council-r2.spec.ts` are deleted; "PR #5", "Round N", "(Sol)" describes are renamed by behavior | — | Move, rename, remove #9 if verified |
| F57 | Tooling tests: one row per object in the deploy-config "exactly the keys" table; `lint-boundaries.test.ts` merged into `lint-config.test.ts` (real config at real paths); the inventory test in notices (verify the build fails on a missing text); css-toolchain build matrix trimmed to the distinct cases (verify); schema-shape tests covered by Worker responses (verify); export's build checks moved to `tests/unit/build/` | — | As listed |
| F58 | Generated case explosions (config truth table 168, catalog ~285, bootstrap 36) collapse to loops with the same assertions | — | About 490 fewer reported cases |
| F59 | Test helpers: one IndexedDB reader and one "enroll alice and wait" helper in `e2e/support/app.ts`; wrangler-dev + Access proxy and static-server setup as Playwright fixtures (`test.extend`); `until` → `eventually`; unexport file-local helpers; rename clashing `BUILD_A/B/C` and `TEST_TEAM_DOMAIN`/`TEST_AUD` | — | Merge |

**Must stay** (only proof of a requirement): parse-oracle and every `fixtures/chordpro/parsed/*` file; notices license checks; deploy-config mock-flag, observability, `workers_dev`/`preview_urls`, `run_worker_first` rows and the `checkMigrationSql` suite; real-D1 upgrade checks; Worker auth sections 1 (trimmed), 2, 3, 10, 13, the workerd-only key rows and the 31 s test; local-mock, config truth table (as a loop), access-jwt; the delete bans and guarded factory; open-protocol, schema history rules, library-writes rollback, data-rules `:112–190`; the HTTP mapping table (through `apiRequest`), `parseRetryAfter`, `retryDelay`; runner 403 stop and retry bounds; AUTH-10 library-ui tests and the 3,000-song mid-build switch; offline #1–#2, updates #4–#6 and #8, eviction 7(a)–(d) plus moved #10–#12, enrollment E1–E6, E10, E11, layout-a11y, library B2-1/3/4, api-local reserved-path and CSP; html-checks CSP and identity-header checks; catalog; the 300 ms search test, AM19 and the pathological-input guards.

## 11. Dependencies, licenses and copy process

- `@vueuse/core` 14.4.0, `@vueuse/shared` 14.4.0, `@vueuse/metadata` 14.4.0: MIT, already shipping through Reka and already in the notices; only the direct entry is new. `@vue/devtools-api` loses its direct entry (F50). No other runtime dependency.
- Provenance: `scripts/provenance.ts` is updated by hand where needed: the `COPIED` entry for shadcn-vue source records the CLI and registry used (`shadcn-vue@2.9.0`, `new-york`, plus the owned NativeSelect noted as written from the `new-york-v4` shape), `REVIEWED_CREDITS` and version entries match what ships. Then `pnpm notices`, run twice to prove it's deterministic; `verify-build` checks the result.
- Copy: after the build, Gemini 4 Neon runs the Voice & Copy pass on the diff (F41 keys, README section, PR summary) before the PR is frozen.

## 12. Tracked, not in MR

- **ChordPro charts that lack some fields display oddly** (owner, December 5, 2026, after the B2 device checks). The symptoms and an example chart are still needed; it goes with the next chart-display work (B3 or C1). MR doesn't touch ChartView or chart layout.
- C3 question (Neon): an offline create-then-delete coalesces into a `delete` with `baseRevision: null`; C3 decides whether the push accepts it or the outbox drops the unsent put.

## 13. Verification

- `pnpm verify` (typecheck incl. `wrangler types --check`, lint, format, test, build, test:e2e) on every commit and the exact final SHA.
- New and updated tests per row; Playwright (Chromium) for focus, reduced motion and target size; axe on Song and Edit, light and dark.
- Impeccable: before/after screenshots at three sizes, both themes; one detector pass at the end (§5).
- `pnpm notices` unchanged on a second run; one `@vueuse/core` version in the build.
- The PR lists every W9 removal with its covering test, and every "verify" that was kept.

## 14. Owner decisions (defaults applied unless the owner says otherwise)

| ID | Decision | Default |
| --- | --- | --- |
| OD1 | Production Workers observability | Stays disabled (tail only) |
| OD2 | Generated `Env` types | Adopt `wrangler types` with `--check` in typecheck |
| OD3 | Selection when filters change | Prune to all matching results. Trade-off: you can no longer gather songs from one search, then search again to add more |
| OD4 | Copy groups | A1–B2 strings count as approved; groups unchanged; MR strings proposed |
| OD5 | New field limits | Artist and composer 300 each, copyright 500, on changed values only |
| OD6 | Song actions | All visible; Delete separated and destructive; no overflow menu |
| OD7 | 31 s real-clock Worker test | Kept, with a comment |
| OD8 | AGENTS.md edits (F38) | **Owner decision (December 5, 2026): approved, subject to Council review in the PR** (no separate owner sign-off) |
| OD9 | Test removals (W9) | **Owner decision (December 5, 2026): remove the unneeded tests.** A test whose cover isn't confirmed is not "unneeded" and stays (as amended in A3, A4, A13–A17) |

## 15. Risks

- **Size** (~100+ files). Mitigation: commit order in §1, W3a mechanical first; each commit green.
- **Control swap.** The Reka `Checkbox` is a `button role="checkbox"`; tests move to roles; the device check (§16) covers iOS.
- **Focus timing (F9).** Requests clear on navigation, any `focusin`, or 2 s.
- **Zod form schema (F30).** Must keep today's rules exactly; the existing form tests run unchanged before new ones are added.
- **Test removals (W9).** Each removal names its cover; "verify" rows default to keep.

## 16. `[Human Gate] MR` — device spot-check (Pending until the owner runs it)

Runs on a **preview deploy** behind Access, following `docs/device-verification.md`. It needs the owner's deploy approval (now allowed, since B1.1 is on `main`); a local build can't run it on a real device.

On an iPhone and an iPad (Safari, iOS/iPadOS 27):

1. Library: tag filters with VoiceOver (one stop; arrow keys with a keyboard); select and export; status and language selects open the native picker.
2. Song: Delete Song confirmation shows the destructive button; Cancel has focus first; Escape works with a hardware keyboard.
3. Edit: an empty Title on Save is announced, and focus lands on it; Saving keeps focus on Save.
4. Export: VoiceOver reads "Preparing…" and the ready line, and focus moves to Save.
5. Import: choose files including one unreadable, review, import; the done links are easy to tap and announced.
6. Reduced Motion on: dialogs fade without zooming; the spinner doesn't spin.

Expected: everything works as before, with the changes above. The merge waits for this gate.

## 17. Council record and Round 1 amendments

| Round | `PLAN-MIDREVIEW.md` sha256 | Sol | Neon | Opus | Result |
| --- | --- | --- | --- | --- | --- |
| Plan 1 | `19eaa61f9d70cc93a33fd3364491f03bc4cfe7522355184e0fe3c6bc8c244550` | 6/10 REVISE | 7/10 REVISE | 7/10 REVISE | Revised |
| Plan 2 | `209fd57a491169b2b85cdbc8b0f454fbefa3e3c0e33714342c5040269d4ffcf9` | 7/10 REVISE | 9/10 APPROVE | 8/10 APPROVE | **Escalated** (cap of two plan rounds); owner approved A1–A20 and the build |

Round 1 amendments (all accepted unless noted):

| # | Change | Where | From |
| --- | --- | --- | --- |
| R1 | Native file input kept; registry `Input` binds `v-model` | F18 | Sol (Blocker), Neon, Opus |
| R2 | `native-select` 404 under `new-york`: owned NativeSelect with attribute forwarding | W3a | Sol, Neon, Opus |
| R3 | Failure routing classified at source; `reportReadFailure` checks handle, instance and generation; chunk path separate and shared with `main.ts` | W1, F3–F5 | Sol, Neon, Opus |
| R4 | Import: per-file read failures, skip empty, all three entry points, keep text and cards | F4 | Sol, Neon, Opus |
| R5 | Switch snapshot covers the export offer and `ask-again`; unreadable outbox is `null`, not 0 | F7 | Sol, Neon, Opus |
| R6 | Busy buttons use `aria-disabled` (focus fixup); conditional focus hand-off; Save and Import too; Playwright proof | F11 | Sol, Neon, Opus |
| R7 | Live regions: same node asserted; separate status and alert nodes; `sr-only` when empty; placement outside unmounting branches | F12 | Sol, Neon |
| R8 | UTF-16 trimming; shared limits include chart source and alternate title; validation rules spelled out; credit limits on changed values only | F2, F30 | Sol, Neon, Opus |
| R9 | Ordering wait kept in F42; F43 timing checks only with a measurable floor | F42, F43 | Sol, Opus |
| R10 | VueUse pinned to 14.4.0 (no duplicate); provenance updated by hand; one-version check | F23, §11 | Sol, Neon, Opus |
| R11 | `wrangler types` reproducible: explicit config, no env inference, `--include-main-module=false`, Prettier/ESLint ignores, honest `--check` wording | F36 | Sol, Neon, Opus |
| R12 | Toggle on-state ≥ 3:1 and 44 px; tags are a labelled wrapping group | W3a, F20 | Opus, Sol |
| R13 | Registry strings and roles fixed (Dialog close, Spinner, Alert roles); `@lucide/vue` only | W3a | Neon, Opus |
| R14 | Destructive token for dark mode; dedicated `styles.test.ts` | F17, F15 | Neon, Opus |
| R15 | Title handling: early return before the title, `restoreOnUnmount: false`, raw-title helper | F27 | Opus, Sol, Neon |
| R16 | Focus request clears on any `focusin` or after 2 s; negative tests | F9 | Sol, Opus, Neon |
| R17 | Target-size check measures the label for Reka checkboxes; click on the hit area | F13 | Neon, Opus, Sol |
| R18 | AccountSection emits `switch`; no module state | F31 | Opus, Neon |
| R19 | Clock plumbing named | F37 | Sol, Opus |
| R20 | `chord-tones.ts` deleted (un-exporting would fail lint) | F47 | Neon |
| R21 | ChartView excluded | F22, §12 | Opus, Sol |
| R22 | Form-library deviation stated | §1 | Opus, Sol |
| R23 | Human Gate on preview with owner deploy approval; VoiceOver steps added | §16 | Opus, Sol |
| R24 | PR size restated; W3a first | §1, §15 | Opus |
| R25 | Impeccable steps match the skill (context first, file list and URL scan, no artifacts committed) | §5 | Opus, Sol |
| R26 | AGENTS.md edits need owner approval (OD8) | F38 | Opus |
| R27 | **Owner request after Round 1:** use the other installed skills and remove unneeded code and tests: new W9 (F47–F59), OD9, F33 | §10 | Owner |
| R28 | Not adopted: shadcn `radio-group` for ImportCard (native radios are accessible already; out of scope) | F18 | Neon (Suggestion) |

### Round 2 amendments — approved by the owner (December 5, 2026)

The owner approved A1–A20 as binding, including A1's behavior (a switch waits while the old songbook's storage can't be read), and authorized the build. They override the body above where they differ.

| # | Amendment | Where | From |
| --- | --- | --- | --- |
| A1 | **An unknown outbox never authorizes a switch.** The consent snapshot binds the outgoing user and library, the target and `shownOutbox`. If the outgoing songbook exists but its count can't be read (closed handle or rejected count), activation is deferred: the dialog shows `account.switch.unsyncedUnknown` with Try Again (storage recovery), and no profile changes. A rejected count on an open library goes to `reportReadFailure` for that library, never to the registry failure path (`runner.ts:764`). `0` only after a successful count or a verified absent songbook. Tests: closed handle and rejected count each leave the active profile and a healthy registry unchanged. **Behavior to acknowledge:** while the old songbook's storage is unreadable, switching accounts waits until Try Again succeeds. | F7 | Sol (Major) |
| A2 | The global `vite:preloadError` listener in `main.ts` classifies `event.payload` with `isChunkLoadError`; a module-evaluation error shows no Reload notice and changes no storage. Tests through the global event path: evaluation error → nothing; chunk failure → recovery once. | W1 routing | Sol (Major) |
| A3 | **B2-2 stays** (150-song offline ZIP download is a B2 acceptance proof); the license-page step stays in it. When offline #3 is removed, B2-3 asserts `song-count` equals `ALICE_SONGS` right after the offline relaunch. B2-5 is must-stay and is updated for F7. | F54, must-stay | Sol (Major), Opus |
| A4 | Kept, no exact survivor: council-r1 #9 (moved into `updates.spec.ts`, renamed), the negative schema cases in `schemas-and-scripts.test.ts`, and the Worker mock positive control (`api.test.ts:185`). For every W9 removal, the covering test is recorded in a removal table in the PR description before the removal commit is pushed. | F54, F56, F57 | Sol, Opus |
| A5 | Re-entry guards live in `save()` and `commit()`, not click handlers (Enter submits through `aria-disabled`). After a successful import, if Import still owns focus, focus moves to the result summary; otherwise it stays. Browser tests: Enter during a save starts no second write; repeated Import while busy imports once; focus after import. | F11 | Sol, Opus |
| A6 | `wrangler types` runs through one script (`scripts/worker-types.ts`) used by both generate and `--check`, with Wrangler-selecting variables (`CLOUDFLARE_ENV`, `WRANGLER_*`) removed from the child environment and an explicit empty env file, so ignored local `.dev.vars`, `.env` or `.env.local` files don't change the result (tested with one present). | F36 | Sol |
| A7 | `music/limits.ts` and `music/source/directives-edit.ts` keep local constants (the music boundary allows only Tonal and relative imports); one unit test asserts they equal `src/shared/limits.ts`. Form-only limits live in `src/client/library/song-form.ts`. No lint boundary is loosened. | F30 | Opus |
| A8 | Commit 1 adds `@vueuse/core@14.4.0` exactly **before** any `shadcn-vue add`; after each add, `git diff package.json pnpm-lock.yaml` shows nothing else (no `reka-ui` bump, no `lucide-vue-next`). The tag toggle's on state is `data-[state=on]:bg-primary data-[state=on]:text-primary-foreground`. §11 drops `@vueuse/metadata` (not shipped). | W3a, §11 | Opus, Neon |
| A9 | The primary-plus-`Check` on state is a variant used only by the tag `ToggleGroupItem`. The Favorite toggle keeps today's ghost look; the filled vs outline star shows its state. | W3a, F14 | Opus |
| A10 | Reduced-motion test reads the open dialog's `--tw-enter-scale` (1) and `--tw-enter-translate-x/y` (0), or its `getAnimations()` keyframes, with a control run without `reduce`; the spinner check has the same control. | F15 | Opus |
| A11 | F50 dropped: `@vue/devtools-api` is a required peer of Pinia and stays. F51: `jiti` and `vue-eslint-parser` stay (needed by ESLint and eslint-plugin-vue); `@eslint/js` is removed only if nothing imports or requires it. | F50, F51 | Opus, Neon |
| A12 | F53 dropped (the shared key list would pull Tonal into the light entry). | F53 | Opus |
| A13 | Each removal goes in the commit that adds its cover. The AppShell focus and title component test stays, updated for `route-focus.ts`. | §1, F54 | Opus |
| A14 | The catalog test is not collapsed (per-key failure reporting stays). Other collapses keep a label per case (`expect(value, label)` or `expect.soft`). | F58 | Opus, Neon |
| A15 | If `joinLines` goes, its round-trip assertions stay in `lines.test.ts` with the join inlined. | F49 | Opus |
| A16 | Must-stay additions: the chord-tone oracles in `guitar.test.ts` and `piano.test.ts`; B2-5; `api-local.spec.ts:91–118` (production and preview reject the mock header). | must-stay | Opus, Neon |
| A17 | When merging the URL tables in `html-checks.test.ts`, the placeholder-host bypasses (`:195–203`) and browser-preprocessing bypasses (`:221–233`) stay intact. | F54 | Neon |
| A18 | F32 dropped (`acceptHMRUpdate`): dev-only code in every store, against W9's own rule, and the library store holds Dexie handles that hot swaps handle badly. | F32 | Opus |
| A19 | F38's history note in AGENTS.md still forbids deploying or rolling back to any revision from `0418fb4` up to (not including) `d54e096`: those builds contain ChordSheetJS. | F38 | Opus |
| A20 | F9's Playwright test holds the detail read back with an init script that delays IndexedDB request callbacks; no test seam in production code. F41 reads as keeping every catalog invariant. | F9, F41 | Opus, Neon |

Not adopted: splitting W9 into its own PR (Opus suggestion); the owner asked for one PR.

