# Slice E1 — Stage Performance & Pedals (`PLAN.md`)

**Status:** Draft (Plan Gate Round 2 — incorporates Round 1 findings from Gemini 4 Neon & Claude Opus 5.5)
**Slice ID:** `E1` — Stage performance & pedals (`PERF-09` section jump, `PERF-10`)
**Target Branch:** `feat/e1-stage-performance` (from `main` @ `441a7a8`)
**Target Version:** `1.2.0` (`MINOR` SemVer bump in `package.json`; preview builds show `v1.2.0-preview.<short-sha>`, production tag `v1.2.0` after `[Human Gate] E1` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps (uses existing library v1 `preferences` store), zero new npm dependencies, zero Web Bluetooth or Web MIDI APIs.

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (PRD v1.4)
- **Primary Slice E1 requirements:**
  - `PERF-09` (section-jump portion): In-stage section-jump drawer reusing the unified EN/ES section model from E0.
  - `PERF-10`: Configurable Bluetooth HID keyboard-style page-turner pedal bindings (standard DOM `KeyboardEvent`s; zero `navigator.bluetooth` / `requestMIDIAccess`).
- **E1 Feature Deliverables (PRD §9 Milestone E table):**
  1. **Tap-any-chord diagram popover** in Song View and Performance Mode, honoring active transposition and capo (with Guitar & Piano adapters and `COPY.md` unsupported-chord fallback).
  2. **"Next up" stage footer** in Performance Mode (setlist mode): next song title, effective key/capo, tempo, and entry cue (`entry.notes`).
  3. **Section-jump drawer** in Performance Mode.
  4. **Smart 15%-overlap page-turn scrolling** with `e.repeat` suppression and switch-bounce debounce.
  5. **Configurable Bluetooth HID pedal bindings** (presets + interactive key capture) in Settings and Performance Mode.
  6. **Device-local per-song zoom (text size) & auto-scroll speed**, plus **`{duration}`-derived auto-scroll** and **total setlist runtime**.
- **Preserved P0 / E0 invariants:** `PERF-01`–`PERF-08`, `MUS-03`, `MUS-05`–`MUS-07`, `SET-03`–`SET-04`, `OFF-01`–`OFF-05`, `BAK-02`–`BAK-03`, `LIGHT_SCREENS` lazy bundle isolation, and WCAG 2.2 AA contrast across light, dark, and all 7 Performance Mode contexts.

### Explicit Exclusions (No Scope Creep)
- No synced text-based stage annotations (`PERF-09` annotations belong in Slice F1).
- No Web Audio BPM pulse / metronome / tuner (Slice E2).
- No `@media print` / PDF layouts (Slice E3).
- No Nashville / Roman / Solfège / German notation switcher (Slice E4).
- No Ukulele / Bass adapters or algorithmic voicing ranker (Slice E5).
- No Spanish UI localization (Slice E6) or configurable Library swipe actions (Slice E7).
- No D1 migrations, no Dexie schema version bumps, no new backup manifest fields, and no `navigator.bluetooth` / `requestMIDIAccess`.

---

## 2. Architecture & Module Boundaries

All existing boundaries in `AGENTS.md`, `eslint.config.ts`, `lint/boundaries.ts`, `scripts/bundle-checks.ts`, and `tests/unit/build/mvp-boundaries.test.ts` remain intact:
- `SetlistDetailView`, `PerformanceView`, and `SettingsView` remain in `LIGHT_SCREENS`: zero static imports of `parse-chart.ts` or `@tonaljs/*`.
  - Pure duration parsing/formatting (`parseDurationSeconds`, `formatDuration`) lives in `src/client/music/source/duration.ts` (exported via `@/music/light`, zero external imports per `musicBoundary`).
  - Setlist runtime rollup (`summarizeSetlistDuration`) lives in `src/client/setlists/duration.ts` (imports `@/music/light` and `@/db/library/live` types only).
  - `ChordDiagramPopover.vue` uses `import type` from `@/music` only; `SongView` and `PerformanceView` compute diagrams using their already lazily loaded `import('@/music')` module.
- `dexie` stays strictly inside `src/client/db/**`.
- Pure, framework-free stage logic (`page-turn.ts`, `pedals.ts`, `next-up.ts`, `duration.ts`, `auto-scroll.ts`) is isolated for fast deterministic unit testing.

### Planned File Changes

| Area | New Files | Modified Files |
| --- | --- | --- |
| Light music engine (`@/music/light`), visual projection & full music entry | `src/client/music/source/duration.ts` | `src/client/music/source/header.ts`, `src/client/music/light.ts`, `src/client/music/index.ts` (re-export `chordText`), `src/client/editor/visual/project.ts` (add `'duration'` to `DETAILS`) |
| Setlist runtime helper | `src/client/setlists/duration.ts` | — |
| Preferences (device-local) | — | `src/client/db/library/preferences.ts` |
| Performance controllers | `src/client/performance/page-turn.ts`, `src/client/performance/pedals.ts`, `src/client/performance/next-up.ts` | `src/client/performance/auto-scroll.ts` |
| UI primitives & music/stage components | `src/client/components/ui/popover/PopoverAnchor.vue`, `src/client/components/music/ChordDiagramPopover.vue`, `src/client/components/performance/PerformanceSectionDrawer.vue`, `src/client/components/performance/PedalBindingsPanel.vue`, `src/client/components/performance/PerformancePedalDialog.vue` | `src/client/components/ui/popover/index.ts`, `src/client/components/music/ChartView.vue`, `src/client/components/music/GuitarChordDiagram.vue` (`hideCapoCaption`), `src/client/components/music/PianoChordView.vue` (responsive SVG scaling), `src/client/components/performance/PerformanceDisplayDialog.vue`, `src/client/components/performance/PerformanceSongJumpDialog.vue`, `src/client/components/setlists/SetlistEntryRow.vue` |
| Views & forms | — | `src/client/views/PerformanceView.vue`, `src/client/views/SongView.vue`, `src/client/views/SetlistDetailView.vue`, `src/client/views/SettingsView.vue`, `src/client/views/SongFormView.vue`, `src/client/library/song-form.ts` |
| Copy, version & tests | `tests/unit/performance/e1-stage.test.ts` (unit), `tests/component/e1-stage-ui.test.ts` (component) | `package.json` (`1.2.0`), `src/client/copy/en.ts`, `tests/unit/music/light.test.ts`, `tests/unit/performance/controllers.test.ts`, `tests/e2e/setlists-performance.spec.ts`, `tests/e2e/e0-visual-revamp.spec.ts` |

---

## 3. Detailed Design

### 3.1 Tap-Any-Chord Diagram Popover (Song View & Performance Mode)
- **`ChartView.vue`:**
  - Add optional prop `interactiveChords?: boolean` (default `false`, preserving Editor Preview and existing `ChartView` tests).
  - Emit `selectChord: [payload: { readonly mark: DisplayChord; readonly anchor: HTMLElement }]`.
  - When `props.interactiveChords` is true and `segment.mark !== null` and `(segment.mark.status === 'ok' || segment.mark.status === 'asWritten')`, render the chord mark as `<button type="button" data-testid="chart-chord" data-chord-button ...>` with `aria-label` (`format('chart.showChordDiagram', { chord: segment.mark.text })`), `aria-haspopup="dialog"`, subtle hover/focus-visible highlight, preserved `min-h-lh` / `whitespace-nowrap` inline geometry (never breaking `PERF-02` chord-over-word spacing), and expanded hit area (`relative after:absolute after:-inset-x-1 after:-inset-y-1.5` for >= 24 px tap comfort without shifting layout; WCAG 2.5.8 Inline Exception).
  - Keep `annotation` (`[*cue]`), `noChord` (`N.C.`), and empty slots as non-interactive `<span>` elements (without `data-chord-button`).
  - Keep `src/client/performance/swipe.ts` unchanged (`INTERACTIVE_SELECTOR` ignores `button`, so tapping a chord never accidentally triggers a song swipe).
  - Trade-off documented for `[Human Gate] E1`: each chord is a standard `<button>` rather than roving-tabindex with arrow keys, because Bluetooth pedals use `ArrowLeft`/`ArrowRight` in Performance Mode; VoiceOver / keyboard navigation ergonomics will be checked during the physical iPad/Mac gate.
- **Responsive Diagram Components (`PianoChordView.vue`, `GuitarChordDiagram.vue`):**
  - `PianoChordView.vue`: Add `max-w-full` on `<figure>` and `h-auto max-w-full` on `<svg>` so 2–4 octave slash chords (e.g., `G/B`, `D/F#`, `C/E`, intrinsic width 378 px) scale cleanly inside `PopoverContent` (`w-80` / 288 px inner) across 390/820/1280 viewports without horizontal clipping.
  - `GuitarChordDiagram.vue`: Add optional `hideCapoCaption?: boolean` prop (default `false`) so `ChordDiagramPopover` can display `Sounds {chord} · Capo {fret}` once in the header without duplicating `<figcaption data-testid="guitar-capo">Capo {fret}</figcaption>` underneath.
- **Single-Instance `ChordDiagramPopover.vue`:**
  - Add a thin `PopoverAnchor.vue` wrapper in `src/client/components/ui/popover/` (forwarding `PopoverAnchor` from `reka-ui` and exporting from `index.ts`) and compose the project's shadcn-vue `Popover` (`:modal="false"`) + `PopoverAnchor` (`:reference="anchorEl"`) + `PopoverContent` (`data-slot="popover-content"`, `data-chord-popover`, `align="center"`).
  - Mount one `<ChordDiagramPopover>` per view (`SongView`, `PerformanceView`), never one per chord token.
  - **Outside-click & toggle guard:** Handle `@interact-outside`: if the event target matches `closest('[data-chord-button]')`, call `event.preventDefault()` so the chord button's `@click` cleanly toggles closed on re-tapping the same chord or repositions to a different chord without flash-reopen. Taps on non-interactive spans (`annotation`, `N.C.`, lyrics, whitespace) close the popover normally.
  - **Focus restoration (`@close-auto-focus`):** Because `PopoverAnchor` is used without `PopoverTrigger`, explicitly track `restoreFocusOnClose` (set `true` on `Escape` or Close button click; `false` on outside pointer click or pedal dismissal). In `@close-auto-focus`, call `event.preventDefault()` and invoke `lastAnchorEl?.focus({ preventScroll: true })` when `restoreFocusOnClose` is true.
  - **Contents:**
    - Header: chord title (`displayChordName`), optional sounding/capo subtitle when `previewInstrument === 'guitar' && capo > 0 && soundingLabel !== shapeLabel` (`Sounds {chord} · Capo {fret}`, honoring `MUS-03`), a compact Guitar / Piano preview toggle (44×44 touch targets; initializes from saved `instrument` preference on each open without mutating the user's saved global instrument preference), and a 44×44 Close button.
    - Body: `<GuitarChordDiagram :hide-capo-caption="showHeaderCapoSubtitle" ... />` or `<PianoChordView ... />`.
  - **Transposition & Capo Correctness:**
    - Re-export `chordText` from `src/client/music/index.ts`.
    - For Guitar: pass `mark.sounding` with `{ capo: layout.capo, regionKey: mark.regionKey }` to `guitar.diagram(...)` (adapter calls `shapeChord` internally once, never double-shifting). Displayed title is `mark.text`; sounding subtitle uses `chordText(mark.sounding, mark.sounding.root, mark.sounding.bass)`.
    - For Piano: pass `mark.sounding` with `{ capo: 0, regionKey: mark.regionKey }` to `piano.diagram(...)`; displayed title is the sounding chord (`chordText(mark.sounding, ...)`), with no capo subtitle.
    - For `status === 'asWritten'`, `mark.sounding === null`, or `{ status: 'unavailable' }`: renders `t('diagram.unavailable')` (*"This chord is preserved, but a diagram isn’t available yet."*).
  - Closes cleanly on `Escape`, outside click, pedal trigger, song/arrangement change, key/capo change, lyrics-only toggle, or opening any stage modal dialog.
  - **Song View & Performance View wiring:**
    - `SongView.vue` retains its lazily imported `music` module in a `shallowRef`, reads `usePreference('instrument')`, enables `interactive-chords` on `<ChartView>`, and mounts `<ChordDiagramPopover>`.
    - `PerformanceView.vue` uses its existing lazy `engine.value.music`, enables `interactive-chords` on `<ChartView>`, and mounts `<ChordDiagramPopover>`. Portaled content automatically inherits all 7 Performance Mode theme/contrast contexts via `html[data-perf-theme]` / `html[data-perf-contrast]`.

### 3.2 "Next Up" Stage Footer & Responsive Chrome (`PerformanceView.vue`, `src/client/performance/next-up.ts`)
- Pure helper `buildNextUpInfo(nextEntry, { capoApplicable })` in `src/client/performance/next-up.ts` using `@/music/light` (`readHeader`, `isKeyValue`) only:
  - **Title:** `nextEntry.song?.title ?? nextEntry.entry.songTitle ?? missingArrangementName(...)`.
  - **Effective key & capo:** Reads `header.key` from `nextEntry.arrangement.source` (when `status !== 'missing'`). Applies `nextEntry.entry.keyOverride` only when `header.key !== null && isKeyValue(header.key)` (matching `resolvePerformanceDisplay`'s handling of keyless or unparseable-key charts). Effective capo is `capoApplicable ? (nextEntry.entry.capoOverride ?? 0) : 0`.
  - **Tempo:** Reads `header.tempo`; pure numeric strings (`/^\d{1,3}$/`) format as `"{bpm} BPM"`, while descriptive values (e.g. `"Slow"`) render as written.
  - **Cue:** `nextEntry.entry.notes?.trim() || null`.
  - **Status:** Carries `status: nextEntry.status` (`'ok' | 'archived' | 'missing'`).
- **Stage `capoApplicable` fallback:** Pass `resolvedDisplay.value?.capoApplicable ?? instrument.value.value === 'guitar'` to `buildNextUpInfo` and `PerformanceSongJumpDialog` so capo pills still display accurately if the current setlist entry is `missing`.
- **Responsive Stage Layout (390 px iPhone / 820 px iPad / 1280 px Mac):**
  - **Header (`data-testid="perf-header"`):** Tighten `< sm` padding and action-group gap (`px-2 sm:px-3`, `gap-1`) so Back + up to 4 right-side 44×44 buttons (Sections, Setlist Order, Key & Capo, Display) preserve legible title, position, and key summary on 390 px without horizontal overflow.
  - **Footer (`data-testid="perf-footer"`):** Structure as a `flex flex-col` container with the compact **Next up** glance strip above a single horizontal transport row (`flex flex-wrap items-center justify-between gap-1.5 sm:gap-2`).
  - **Next up strip (`data-testid="perf-next-up"`):** Shown in **setlist mode only**, kept **non-interactive** (glanceable stage cue so tapping near transport controls never triggers an accidental song jump mid-song; `Next Song` sits immediately below it):
    - Primary row: `Next up` label + `truncate` song title + compact monospace key/capo pill + optional `"Missing"` badge when `status === 'missing'` + tempo pill (`hidden sm:inline-flex` on `< sm` when cue or key/capo is present, or inline when space allows so the next title always remains legible at 390 px; always shown at `sm:`+).
    - Optional cue line: when `cue !== null`, renders on a compact `truncate text-xs text-muted-foreground` line underneath on `< sm` (and inline or sub-line on `sm:`+) so long rehearsal notes never crowd the title or bloat footer height.
    - Final setlist song: quiet single line (`data-testid="perf-end-of-setlist"`) reading `"End of setlist"`.
    - Single-song performance mode hides the Next up strip entirely.

### 3.3 Section-Jump Drawer (`PERF-09` jump)
- Wire `const sectionIdPrefix = useId()` in `PerformanceView.vue` and pass `:section-id-prefix="sectionIdPrefix"` to `<ChartView>`.
- Compute `songMapEntries = computed(() => (layout.value === null ? [] : buildSongMap(layout.value.blocks)))`.
- Add a 44×44 header button (`data-testid="perf-open-sections"`) shown whenever `songMapEntries.length >= 2`.
- **`PerformanceSectionDrawer.vue`:**
  - Built on Reka UI `DialogRoot` / `DialogPortal` / `DialogOverlay` / `DialogContent` styled as a responsive right-edge sheet (`fixed inset-y-0 right-0 z-50 flex w-full max-w-xs flex-col border-l bg-background shadow-xl`, respecting safe-area insets and `motion-reduce:animate-none`).
  - Lists every `SongMapEntry` as a 44 px+ button (`data-testid="perf-section-item"`) with its tonal `shortCode` chip (`chorus`/`bridge`/`verse`/`muted`) and full `label`, highlighting `activeBlockIndex` via `aria-current="location"`.
  - On open, `PerformanceView` computes `activeSectionBlockIndex` synchronously from `scrollAreaRef`'s current `scrollTop` and section element rects (zero idle observer overhead).
  - On select: pauses `autoScroller`, closes the drawer, intercepts `@close-auto-focus` (`event.preventDefault()`) so Reka UI does not yank scroll focus back to the header trigger, scrolls `scrollAreaRef` directly (`scrollAreaRef.scrollTo({ top, behavior })`, clamped to `[0, maxScrollTop]`, respecting `prefers-reduced-motion`), and focuses the jumped section's `h3` (`focus({ preventScroll: true })`).
  - Add `jumpRelativeSection(delta: -1 | 1)` in `PerformanceView` so optional `nextSection` / `prevSection` pedal bindings reuse the same scroll-container logic.

### 3.4 Smart 15%-Overlap Page-Turn Scrolling & `e.repeat` Debounce (`src/client/performance/page-turn.ts`)
- Pure helper `computePageTurnTarget(input)`:
  - Inputs: `scrollTop`, `scrollHeight`, `clientHeight`, `direction: -1 | 1`, optional `lineBounds: readonly { top: number; bottom: number }[]` (relative to scroll content top), `overlapRatio = 0.15`, `topPadding = 8`.
  - `maxScrollTop = Math.max(0, scrollHeight - clientHeight)`.
  - Base step: `step = Math.max(120, Math.round(clientHeight * (1 - overlapRatio)))` (85% advance = **15% visual overlap**).
  - `minOverlapPx = Math.round(clientHeight * overlapRatio)`.
  - Raw target: `rawTarget = clamp(scrollTop + direction * step, 0, maxScrollTop)`.
  - **Directional line-boundary snapping (no split lines AND zero skipped-line gaps):**
    - **Page Down (`direction === 1`):** If a line straddles `rawTarget` (`line.top < rawTarget && line.bottom > rawTarget`), snap **upward** to `line.top - topPadding` (increasing overlap) only if progress remains at least `minStep = Math.round(clientHeight * 0.5)` forward from `scrollTop`.
    - **Page Up (`direction === -1`):** Never snap upward past `rawTarget` (which could shrink overlap below 0 and skip lines above `scrollTop` on short viewports or large fonts!). Instead, if a line straddles `rawTarget`, snap **downward** to the first line's `top - topPadding` at or after `rawTarget` (growing overlap while keeping the top visible line intact), only if the snapped target still moves strictly upward from `scrollTop` (`snapped < scrollTop - 16`) and maintains `snapped >= scrollTop - clientHeight + minOverlapPx`. Always clamp to `[0, maxScrollTop]`.
  - Returns `{ targetTop: number; moved: boolean }`.
- **Back-to-back smooth-scroll tracking:**
  - `PerformanceView` tracks a short-lived `pendingPageTarget` (`{ top, expiresAt }`, valid for 450 ms, cleared on manual wheel/touch scroll, song change, section jump, or `autoScroller.reset()`), using `pendingPageTarget.top` as `scrollTop` when a second deliberate press arrives while smooth scrolling is still mid-flight so two intentional taps advance two full pages.
- **Switch-Bounce & Repeat Debounce (`createPedalGate` in `src/client/performance/page-turn.ts`):**
  - Default cooldown: `DEFAULT_PEDAL_DEBOUNCE_MS = 180` (with injectable `now()` for deterministic unit tests).
  - Rejects `event.repeat === true` immediately (`reason: 'repeat'`).
  - Rejects non-repeat triggers occurring within `debounceMs` of the last accepted trigger (`reason: 'debounce'`), protecting against Bluetooth foot-switch mechanical bounce.
  - Exposes `reset()` called on song change / unmount.

### 3.5 Configurable Bluetooth HID Pedal Bindings (`PERF-10`, `src/client/performance/pedals.ts`)
- **Pure DOM `KeyboardEvent` architecture:** Works with AirTurn, PageFlip, Donner, Lekato, iRig BlueTurn, and keyboards in HID keyboard mode on iPadOS/iOS/macOS Safari. Zero Web Bluetooth or Web MIDI.
- **Single source of truth:** Replaces the existing hard-coded C1 key listener in `PerformanceView.vue:601-618` completely so unbound or rebound keys never fall through to stale shortcuts.
- **Actions (`PedalAction`):**
  - `pageDown` (default: `'PageDown'`)
  - `pageUp` (default: `'PageUp'`)
  - `nextSong` (default: `'ArrowRight'`)
  - `prevSong` (default: `'ArrowLeft'`)
  - `toggleAutoScroll` (default: `null`)
  - `nextSection` (default: `null`)
  - `prevSection` (default: `null`)
- **Key Normalization (`normalizePedalKey(event)`):**
  - Uses `event.key` (consistent across iPadOS WebKit Bluetooth HID profiles), falling back to `event.code` only if `event.key` is empty or `'Unidentified'`.
  - Canonicalizes `' '` / `'Spacebar'` → `'Space'`, single ASCII letters to lowercase (`'j'`), and rejects non-bindable keys (`Shift`, `Control`, `Alt`, `Meta`, `CapsLock`, `NumLock`, `ScrollLock`, `Fn`, `Dead`, `Process`, `Escape`, `Tab`, `Unidentified`).
  - Human-friendly display labels (`formatPedalKey`): `'PageDown'` → `'Page Down'`, `'ArrowRight'` → `'Right Arrow'`, `'Space'` → `'Space'`, `'Enter'` → `'Enter'`, single letters uppercased (`'J'`).
- **Presets (`PEDAL_PRESETS`):**
  - **Standard (Default):** `PageDown` / `PageUp` / `ArrowRight` / `ArrowLeft` (preserves all existing C1 defaults).
  - **Up & Down Arrows:** `ArrowDown` / `ArrowUp` / `ArrowRight` / `ArrowLeft` (PageFlip / AirTurn Mode 4).
  - **2-Button Arrows:** `ArrowRight` = Page Down, `ArrowLeft` = Page Up, song nav unbound (AirTurn Mode 3).
- **Capture-Phase Event Handling & Modal Isolation in `PerformanceView.vue`:**
  - `anyDialogOpen` includes ALL stage modals: `displayOpen || keyOpen || jumpOpen || saveOpen || sectionsOpen || pedalsOpen` (explicitly excluding the non-modal chord popover).
  - Narrow `isEditableTarget(target)` to exclude the chord popover: `target.closest('[role="slider"], [role="dialog"]:not([data-chord-popover])') !== null`, so tapping a chord and then stepping on a foot pedal closes the chord popover and executes the pedal action instead of silently ignoring it.
  - Listens on `window` with `{ capture: true }`.
  - Bails out when `anyDialogOpen`, `readiness.resuming`, `event.altKey || event.ctrlKey || event.metaKey`, `event.defaultPrevented`, or `isEditableTarget(event.target)`.
  - For `'Space'` and `'Enter'`, also checks `isInteractiveControlTarget(event.target)` (`button, a[href], summary, [role="button"], [role="menuitem"]`) when focus is outside `[data-chord-popover]` so keyboard users activating focused controls aren't hijacked (while a pedal bound to `Space`/`Enter` still dismisses the chord popover cleanly).
  - For any matched bound key:
    - Calls `event.preventDefault()` and `event.stopPropagation()` **even when suppressed by `event.repeat` or switch-bounce debounce**, preventing native key-repeat scrolling and preventing `AutoScroller.#onKeyDown` from double-toggling `Space`.
    - On accepted trigger, closes any open chord popover and runs the bound action (`pageScroll`, `goNext`, `goPrevious`, `autoScroller.toggle`, `jumpRelativeSection`).
- **Configuration UI (`PedalBindingsPanel.vue` + `PerformancePedalDialog.vue`):**
  - Shared `PedalBindingsPanel.vue` hosted inside `PerformancePedalDialog.vue`, opened from:
    1. **Settings → Preferences** (`SettingsView.vue`, when `library.session !== null`): a clean row showing `"Foot pedal & keys"` with a quiet summary of current page-turn keys (e.g., `Page Down / Page Up`) and a `Configure…` button opening `PerformancePedalDialog`.
    2. **Performance Mode → Display → Foot pedal & keys…** (`PerformanceDisplayDialog.vue` button transitioning to `PerformancePedalDialog.vue`).
  - Supports preset selection, per-action **Change** (`"Press a pedal or key…"`), **Clear**, and **Reset to Defaults**.
  - **Capture mode safeguards:** While `capturingAction !== null`, `PerformancePedalDialog` intercepts `@escape-key-down` (`event.preventDefault()`) so `Escape` cancels key capture instead of closing the dialog; the capture listener ignores `event.repeat`, calls `event.preventDefault()` and `event.stopPropagation()` on capture keys (including `Space`/`Enter` so the focused `Change` button never re-triggers), clears any colliding action, and announces politely via `LiveRegion`.
- **Persistence (`'perf.pedalBindings'`):**
  - Stored in Dexie `preferences` table (`libraryId`-isolated, zero outbox, **excluded** from `BACKUP_PREFERENCE_KEYS`).
  - Zod schema merges partial stored objects with `DEFAULT_PEDAL_BINDINGS` (forward-compatible) and deduplicates keys in action-priority order so no two actions can share a key.

### 3.6 Device-Local Per-Song Zoom & Auto-Scroll Speed, `{duration}`-Derived Scroll & Setlist Runtime
- **`{duration}` in `@/music/light` (`src/client/music/source/duration.ts` & `header.ts`):**
  - Add `'duration'` to `HEADER_FIELDS` and `duration: string | null` to `ChartHeader` in `header.ts` (matching `parseChart().metadata.duration[0] ?? null` and adding `'duration'` to `EditableField`).
  - Add `'duration'` to `DETAILS` in `src/client/editor/visual/project.ts:53` so Visual Editor's locked metadata hint truthfully says *"Change it with Edit Details or in Source mode."*
  - `parseDurationSeconds(raw)`: parses `M:SS` (`^\d{1,3}:[0-5]\d$`), `H:MM:SS` (`^\d{1,2}:[0-5]\d:[0-5]\d$`), and positive integer seconds (`^\d{1,5}$`), returning `number | null` in `1..86399` (rejecting `0`, `0:00`, invalid seconds `>= 60`, negative/non-numeric strings).
  - `formatDuration(totalSeconds)`: formats `< 3600` as `M:SS` and `>= 3600` as `H:MM:SS`.
- **Setlist Runtime Rollup (`src/client/setlists/duration.ts`):**
  - `summarizeSetlistDuration(entries)`: iterates `ResolvedSetlistEntry[]` (skipping `status === 'missing'`), sums valid `parseDurationSeconds(readHeader(source).duration)`, and returns `{ totalSeconds, timedCount, totalCount }`.
  - **Truthful display (`COPY.md`):**
    - `timedCount === 0`: hidden.
    - `timedCount === totalCount`: `Total runtime: {duration}`.
    - `timedCount < totalCount` (including when missing entries exist): `{duration} ({timed} of {total} songs timed)`.
  - Displayed in `SetlistDetailView.vue` header and `PerformanceSongJumpDialog.vue` description/summary; individual entry durations appear as subtle `tabular-nums` badges on `SetlistEntryRow.vue` and `PerformanceSongJumpDialog.vue` rows when present.
- **Editing & Viewing `{duration}`:**
  - `SongFormView.vue` & `src/client/library/song-form.ts`: add optional `Duration (M:SS)` field (validated via `parseDurationSeconds` only when changed, writing `{duration: ...}` via `updateDirectives`).
  - `SongView.vue`: show compact duration pill alongside key/tempo/time (and in details panel).
- **`{duration}`-Derived Auto-Scroll (`src/client/performance/auto-scroll.ts`):**
  - Export `MIN_DURATION_SCROLL_SECONDS = 30` (guards against mistyped tiny values like `{duration: 4}` activating a runaway 400 px/s scroll; charts under 30 s display their duration metadata normally and stay on manual scroll speed).
  - Add `setDurationSeconds(seconds: number | null): void` and `get durationSeconds(): number | null` to `AutoScroller`.
  - Export `durationToPxPerSec(maxScrollTop: number, durationSeconds: number): number` (`clamp(maxScrollTop / durationSeconds, 2, 400)` when `maxScrollTop > 0 && durationSeconds >= MIN_DURATION_SCROLL_SECONDS`, else `0`) and `nearestSpeedStep(pxPerSec: number): number` (1..10).
  - In `AutoScroller.#tick(now)`: check `if (this.#atBottom(this.#target)) { this.pause(); return }` **before** `if (whole > 0)` so a `{duration}` song that fits on one screen (`maxTop === 0`, e.g., after zooming out or rotating) pauses cleanly instead of spinning RAF forever. Compute live `maxTop = Math.max(0, target.scrollHeight - target.clientHeight)` on each tick so zooming or rotating keeps pacing aligned to `{duration}`.
- **Device-Local Per-Song Zoom & Auto-Scroll Overrides (`'perf.songOverrides'`):**
  - New preference key `'perf.songOverrides'` in `src/client/db/library/preferences.ts` (strictly device-local, **excluded** from `BACKUP_PREFERENCE_KEYS`, zero outbox, isolated per `libraryId`).
  - Resilient entry-by-entry Zod parsing (`z.record(z.string(), z.unknown()).transform(...)`) drops only corrupt individual entries rather than wiping all song overrides if one entry is malformed.
  - Pure helper `setSongStageOverride(map, songId, patch, now)` removes empty override objects and prunes oldest `updatedAt` entries beyond `MAX_SONG_STAGE_OVERRIDES = 500`.
- **Stage Resolution & Controls (`PerformanceView.vue` & `PerformanceDisplayDialog.vue`):**
  - `activeSongId = computed(() => currentSong.value?.id ?? null)` and `currentOverride = computed(() => activeSongId.value ? (songOverrides.value.value[activeSongId.value] ?? null) : null)`.
  - **Effective text size (`activeFontSize`):** `currentOverride.value?.fontSize ?? fontSize.value.value`, bound directly to `:data-perf-font="String(activeFontSize)"`.
  - **Effective scroll pacing:**
    - `scrollDurationSeconds = computed(() => (chartDurationSeconds.value !== null && chartDurationSeconds.value >= MIN_DURATION_SCROLL_SECONDS ? chartDurationSeconds.value : null))`.
    - `isDurationScrollActive = computed(() => scrollDurationSeconds.value !== null && (currentOverride.value?.scrollMode === 'duration' || (currentOverride.value?.scrollMode === undefined && currentOverride.value?.scrollSpeed === undefined)))`.
    - **Footer auto-scroll controls (compact, zero extra width on 390 px):**
      - When `scrollDurationSeconds !== null`: the center speed slot becomes a `min-h-11` toggle button (`data-testid="perf-scroll-mode"`, `aria-pressed`) showing `Timed {M:SS}` when active (or `Speed {n}` with an accessible label to switch back to Timed when manual).
      - When `isDurationScrollActive` is true, `-`/`+` disabled states and click steps derive from `effectiveManualBase = nearestSpeedStep(currentDerivedPxPerSec)` (never disabled by an unrelated global `scrollSpeed === 1` or `10`!), and clicking `-`/`+` switches to `scrollMode: 'manual'` at `clamp(effectiveManualBase + delta, 1, 10)` saved to `perf.songOverrides[songId]`.
      - When `scrollDurationSeconds === null`: center displays `activeScrollSpeed` (`perf-speed-value`), and `-`/`+` saves per-song `scrollSpeed` (or global `perf.scrollSpeed` if no song is loaded).
  - **`PerformanceDisplayDialog.vue`:**
    - Accepts `fontSize` (active/song), `defaultFontSize` (`perf.fontSize`), `hasSong: boolean`, `hasSongFontOverride: boolean`, `hasSongOverrides: boolean`, `defaultScrollSpeed: number`, and emits `update:songFontSize`, `update:defaultFontSize`, `update:defaultScrollSpeed`, `resetSongOverrides`, and `openPedals`.
    - **Text size** row includes a `This song` / `All songs` scope toggle (`data-testid="perf-font-scope"`, defaulting to `This song` when `hasSong` is true so single-song zoom works immediately and existing reload persistence E2E passes; `All songs` when no song is open).
    - `perf-font-value` and `-`/`+` disabled bounds always reflect the **currently selected scope's own value** (`fontSize` for `This song`, `defaultFontSize` for `All songs`).
    - When `scope === 'all' && hasSongFontOverride`, displays a quiet helper line: *"This song uses {size} px until reset."* so the musician knows why the chart behind the dialog keeps its custom size.
    - Includes **Default scroll speed** (`All songs`, updating `perf.scrollSpeed`), **Reset this song’s zoom & scroll** (`data-testid="perf-reset-song-overrides"`, shown whenever `hasSongOverrides`), and **Foot pedal & keys…** (`data-testid="perf-open-pedals"`).

---

## 4. Data Integrity, Offline, Accessibility & Copy Checklist

- **Offline (`OFF-03`, `PERF-08`):** 100% local offline operation with zero API calls, zero external assets, and zero reloads during performance.
- **Identity Isolation:** `'perf.pedalBindings'` and `'perf.songOverrides'` stay inside the active library's Dexie `preferences` table, guarded by `libraryId` and `ACCOUNT_LOCK`.
- **Canonical Chart Integrity (`PERF-07`, `MUS-03`):** Chord taps, per-song zoom/speed, section jumps, and pedal actions never mutate the canonical arrangement or queue outbox entries. Only explicit `{duration}` edits in `SongFormView` mutate the chart via existing atomic `updateSong` + outbox.
- **Accessibility & Touch Targets:**
  - All dialogs, drawer items, popover buttons (`Guitar`/`Piano`/Close), footer controls, and Settings buttons are `>= 44×44 px` with visible focus rings and `prefers-reduced-motion` support.
  - Inline chord `<button data-chord-button>` tokens rely on WCAG 2.5.8 Inline Exception with expanded hit area (`after:-inset-x-1 after:-inset-y-1.5`) to preserve `PERF-02` lyric-chord alignment; `e0-visual-revamp.spec.ts` `interactiveTargetsUnder44` explicitly exempts `[data-chord-button]` while still auditing every other Song View & popover button (`>= 44×44 px`).
- **Voice & Copy (`COPY.md` & `catalog.test.ts`):**
  - Centralize all new strings in `src/client/copy/en.ts` using curly apostrophes `’`, real ellipsis `…`, zero `!`, zero developer jargon (`HID`, `KeyboardEvent`, `debounce`, `e.repeat`, `IndexedDB`), zero 3-digit numbers, and zero unused keys.
  - Reuse `approved['diagram.unavailable']` verbatim for unsupported chords.

---

## 5. Lean Test Plan

Consolidate into existing suites where natural; add only two focused E1 test files:
1. **Unit tests (`tests/unit/`):**
   - `tests/unit/music/light.test.ts`: extend `readHeader` parity with `duration`, plus `parseDurationSeconds` / `formatDuration` (`M:SS`, `H:MM:SS`, integer seconds, invalid/zero values).
   - `tests/unit/performance/controllers.test.ts`: extend `AutoScroller` tests for `{duration}`-derived pacing, live resize/zoom adaptation, `MIN_DURATION_SCROLL_SECONDS` floor, and pausing cleanly when `maxTop === 0`.
   - `tests/unit/performance/e1-stage.test.ts`:
     - `computePageTurnTarget`: 15% overlap, Page Down upward snap with `minStep` progress, Page Up downward snap + **no-gap invariant** across short landscape (~200 px), large font (80–100 px lines), and wrapped `<p>` cases, bounds clamping.
     - `createPedalGate`: `e.repeat` rejection and 180 ms bounce debounce with injected clock (zero real sleeps).
     - `pedals.ts`: key normalization, presets, collision-clearing rebinds, partial-value schema merge & deduplication.
     - `next-up.ts`: effective key/capo/tempo/cue, keyless/unparseable key ignore, missing/archived status.
     - `setlists/duration.ts`: full, partial (including missing entries), and empty runtime rollups.
     - `'perf.pedalBindings'` & `'perf.songOverrides'` preference validation, per-entry corrupt-record resilience, 500-entry LRU pruning, and backup exclusion.
2. **Component tests (`tests/component/e1-stage-ui.test.ts`):**
   - Tap-any-chord popover in `SongView` & `PerformanceView`: transposed chord + guitar capo shape + single `Capo` header subtitle, 3-octave slash chord (`G/B`) in Piano preview with responsive SVG classes, unsupported chord fallback, re-tap toggle, `Escape` focus return, and **pedal `PageDown` while popover open closes popover and scrolls page**.
   - `PerformanceView`: `"Next up"` footer (title, key/capo, tempo, cue, missing badge, end-of-setlist), section-jump drawer (EN/ES sections, scrolls container & pauses auto-scroll), per-song zoom/speed isolation + `PerformanceDisplayDialog` `This song`/`All songs` scope & override hint, `{duration}` timed scroll toggle + `-`/`+` stepping from timed mode, and pedal bindings (old hard-coded key retired, key capture + `Escape` cancels capture without closing dialog, collision clearing, `e.repeat` suppression, capture-phase `Space` auto-scroll without double-toggle).
   - `SetlistDetailView` truthful total & partial runtime + `SettingsView` Foot pedal & keys configuration entry.
3. **E2E tests (`tests/e2e/`):**
   - Extend `tests/e2e/setlists-performance.spec.ts` (offline Chromium + `@webkit`, zero real-clock sleeps): chord popover on Song View and transposed/capo Performance Mode (including 44×44 audit on open popover), `"Next up"` footer, section-jump drawer, 15%-overlap page turn + `e.repeat` suppression via repeated `keyboard.down`, custom pedal key binding persisting across offline reload, per-song zoom/speed isolation across songs, `{duration}`-derived scroll + total setlist runtime, 390 px mobile overflow check, and light + dark high-contrast axe scans.
   - Update `tests/e2e/e0-visual-revamp.spec.ts` `interactiveTargetsUnder44` selector to exempt inline `[data-chord-button]` (WCAG 2.5.8 Inline Exception).
4. **Verification commands:** `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm test:e2e`, and `E2E_BROWSER=webkit pnpm exec playwright test --grep @webkit`.

---

## 6. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Static `@/music` import accidentally pulled into `LIGHT_SCREENS` | Keep duration parsing in `@/music/light`, setlist rollup in `src/client/setlists/duration.ts`, and pass precomputed diagrams into `ChordDiagramPopover`; verified by `pnpm build`. |
| Piano slash-chord SVG clipped inside 320 px popover | Add `max-w-full` / `h-auto max-w-full` in `PianoChordView.vue` and assert in component test for `G/B`. |
| Pedal keys ignored while chord popover holds focus | Exclude `[data-chord-popover]` from `isEditableTarget`'s `[role="dialog"]` guard and test open-popover + `PageDown`. |
| Page Up skipping lines when snapping on short viewports / large fonts | Snap downward on Page Up while enforcing `targetTop >= scrollTop - clientHeight + minOverlapPx`; verified by no-gap unit tests. |
| Reka UI `Escape` during key capture closing `PerformancePedalDialog` | Intercept `@escape-key-down` (`preventDefault()`) while capture mode is active and test in `e1-stage-ui.test.ts`. |
| Hardware Bluetooth HID pedal key codes varying across iPadOS modes | Normalize via `event.key` with `event.code` fallback, ship AirTurn/PageFlip presets + live capture, and require `[Human Gate] E1` physical device test. |

---

## 7. `[Human Gate] E1` — Physical Hardware & Stage Verification (Pending)

Because Playwright keyboard events cannot substitute for real Bluetooth HID pedal pairing or physical iPadOS Safari stage behavior, Slice E1 requires owner verification on physical hardware (via `preview` deployment) before merging or deploying to production:
- [ ] **Bluetooth HID pedal pairing & bindings (iPadOS / macOS):** Pair a physical Bluetooth page-turner pedal (e.g., AirTurn / PageFlip / Donner) in OS Bluetooth settings, open Settings → Preferences → Foot pedal & keys, test a preset and custom key capture ("Press a pedal or key…"), verify `Escape` cancels capture without closing the dialog, and confirm bindings persist after closing and reopening the installed PWA offline.
- [ ] **Page-turn overlap & debounce on stage:** In Performance Mode with a multi-page song (portrait and landscape), trigger Page Down / Page Up via the foot pedal; verify ~15% visual overlap with zero sliced or skipped chord/lyric lines, confirm holding the foot switch down does **not** rapid-fire pages (`e.repeat` suppressed), and confirm quick switch bounce does not double-turn.
- [ ] **Tap-any-chord diagram popover:** On iPhone (390 px portrait) & iPad (portrait & landscape, light, dark, and high-contrast stage themes), tap chords in both Song View and transposed + capo Performance Mode; confirm guitar fret shapes match played shapes with single sounding/capo header subtitle, confirm Piano preview displays a 3-octave slash chord (`G/B` or `D/F#`) cleanly without clipping, confirm unsupported chords show the `COPY.md` notice, and verify tapping a chord then pressing a foot pedal closes the popover and turns the page. Also spot-check VoiceOver / keyboard navigation across interactive chord buttons.
- [ ] **Section-jump drawer & "Next up" footer:** Open the Section-jump drawer on a multi-section song, jump to Chorus/Bridge while auto-scroll is running (confirm smooth scroll + auto-scroll pause), and confirm the `"Next up"` footer displays the next song's title, effective key/capo, tempo, and cue cleanly without crowding or horizontal overflow on iPhone and iPad.
- [ ] **Per-song zoom, speed & `{duration}` auto-scroll:** Set distinct text sizes (`This song` vs `All songs`) and scroll speeds on two songs in a setlist, confirm each song retains its own zoom/speed offline across reload, verify a song with `{duration: M:SS}` paces smoothly to its length (including after rotating orientation or zooming), and confirm total setlist runtime matches truthfully (full and partial) in Setlist Detail and Setlist Order jump.
