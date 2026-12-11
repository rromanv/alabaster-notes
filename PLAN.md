# Implementation Plan — Slice E2: Stage Timing & Offline Tuner

**Status:** Draft (Plan Gate Round 2 — incorporates all Round 1 findings from Claude Opus 5.5 & Gemini 4 Neon)
**Slice ID:** `E2` — Stage timing & offline tuner
**Target Branch:** `feat/e2-stage-timing-tuner` (from `main` @ `8f87a9c`)
**Target Version:** `1.3.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.3.0-preview.<short-sha>`, production tag `v1.3.0` after `[Human Gate] E2` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema version bumps (uses existing library v1 `preferences` store), zero new npm dependencies, zero external audio/CDN assets, zero `MediaRecorder` or audio persistence.

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (PRD v1.4, §9 Milestone E)
- **Primary Slice E2 deliverables:**
  1. **Drift-free Web Audio visual BPM pulse strip** in Performance Mode driven automatically by the active chart’s `{tempo}` and `{time}` directives (with session-local BPM/meter adjustment that never mutates the canonical arrangement, and musically accurate dotted-quarter pulse timing for compound worship meters `6/8`, `9/8`, and `12/8`).
  2. **Optional audible sine click & 1-bar count-in** synthesized purely with Web Audio oscillators (click defaults **OFF** each stage session to prevent accidental stage PA output), setting `navigator.audioSession.type = 'playback'` where supported, and providing **graceful silent fallback** whenever Web Audio is unavailable, throws, or is suspended/interrupted by iOS Safari.
  3. **Built-in offline chromatic & instrument microphone tuner** accessible in Performance Mode (1-tap on the stage timing strip) and Song View (`More actions → Tuner`):
     - Zero-dependency autocorrelation-family pitch detector (preset-bounded YIN CMNDF + raw `d(τ)` parabolic interpolation) + precision cents gauge (`-50¢` to `+50¢`, `±5¢` in-tune window).
     - Presets: **Chromatic**, **Guitar** (`E2 A2 D3 G3 B3 E4`), **Bass** (`E1 A1 D2 G2`), **Ukulele** (`G4 C4 E4 A4`), and **Violin** (`G3 D4 A4 E5`), with auto string detection and tap-to-lock target string.
     - **Strict on-device privacy:** microphone audio is processed strictly in-memory via `AnalyserNode` (`Float32Array` reused and zeroed on stop), never connected to audio output, never recorded (`MediaRecorder` absent), never stored in IndexedDB/Cache/localStorage, and never transmitted over the network. All `MediaStreamTrack`s stop immediately on Stop, dialog close, track ended, page hide, or unmount.
  4. **Lean automated coverage:** scheduler timing/zero-drift, compound-meter duration, seamless mid-bar clock handoff, 1-bar count-in, silent fallback, synthetic-waveform pitch detection across all presets, microphone lifecycle cleanup, component flows, and offline Playwright E2E (using `page.clock`, zero real-clock sleeps) + accessibility/responsive checks.
- **Preserved P0 / E0 / E1 invariants:** `PERF-01`–`PERF-10`, `OFF-01`–`OFF-05`, `BAK-02`–`BAK-03`, `LIGHT_SCREENS` lazy bundle isolation, strict CSP (`script-src 'self'; worker-src 'self'`), 44×44 touch targets, zero horizontal overflow across 390/820/1280 px, and WCAG 2.2 AA contrast across all 8 CSS theme contexts (app light/dark + all 7 Performance Mode theme/contrast contexts verified in `tests/unit/build/styles.test.ts`).

### Explicit Exclusions (No Scope Creep)
- No `@media print` / PDF layouts (Slice E3).
- No notation systems / Solfège / Nashville / Roman views or `{define}`/`{chorus}` upgrades (Slice E4).
- No Ukulele/Bass chord-diagram adapters or voicing generator (Slice E5).
- No Spanish UI localization (Slice E6) or catalog audit/importer polish (Slice E7).
- No tap-tempo persistence into ChordPro source, no audio recording/backing tracks/MIDI, no `AudioWorklet` external files or `blob:` workers, no D1 migrations, no Dexie version bump, and no new npm packages.

---

## 2. Architecture & Module Boundaries

All existing boundaries in `AGENTS.md`, `eslint.config.ts`, `lint/boundaries.ts`, `scripts/bundle-checks.ts`, and `tests/unit/build/mvp-boundaries.test.ts` remain intact:
- `PerformanceView` remains in `LIGHT_SCREENS`: zero static imports of `parse-chart.ts` or `@tonaljs/*`.
  - Pure `{tempo}` and `{time}` parsing lives in `src/client/music/source/timing.ts` (zero external imports per `musicBoundary`) and is exported through `@/music/light`.
  - `src/client/performance/next-up.ts` reuses `parseTempoBpm` from `@/music/light` so the `"Next up"` footer and `StagePulseStrip` share one single tempo parser.
- All stage audio, timing, and DSP modules live under `src/client/performance/` with zero third-party dependencies and injectable clock/Web Audio/MediaDevices hooks for deterministic, sleep-free tests.
- `dexie` stays strictly inside `src/client/db/**`; the single new device-local preference (`'perf.tunerPreset'`) is excluded from `BACKUP_PREFERENCE_KEYS` (and added to its `Exclude<PreferenceKey, ...>` union in `src/client/db/library/preferences.ts`).
- Strict TypeScript (`strictTypeChecked`, zero `any`, zero `console.*`, no legacy `webkitAudioContext`), zero bare strings in templates, and existing semantic OKLCH CSS tokens from `src/client/styles/main.css` (without modifying or breaking any token block markers in `tests/unit/build/styles.test.ts`).

### Planned File Changes

| Area | New Files | Modified Files |
| --- | --- | --- |
| Light music timing parser (`@/music/light`) | `src/client/music/source/timing.ts` | `src/client/music/light.ts`, `src/client/performance/next-up.ts` |
| Device-local preferences | — | `src/client/db/library/preferences.ts` |
| Metronome & offline tuner engines | `src/client/performance/metronome.ts`, `src/client/performance/pitch-detector.ts`, `src/client/performance/tuner-presets.ts`, `src/client/performance/tuner-controller.ts` | — |
| Stage timing & tuner UI components | `src/client/components/performance/StagePulseStrip.vue`, `src/client/components/performance/TunerDialog.vue` | — |
| Views & styles | — | `src/client/views/PerformanceView.vue`, `src/client/views/SongView.vue`, `src/client/styles/main.css` (optional reduced-motion utility rules appended outside token blocks) |
| Copy, version, docs & tests | `tests/unit/performance/e2-timing-tuner.test.ts`, `tests/component/e2-timing-tuner-ui.test.ts` | `package.json` (`1.3.0`), `src/client/copy/en.ts`, `README.md`, `docs/device-verification.md` (Section M), `tests/unit/music/light.test.ts`, `tests/unit/build/styles.test.ts`, `tests/e2e/setlists-performance.spec.ts` |

---

## 3. Detailed Design

### 3.1 `{tempo}` & `{time}` Parsing (`src/client/music/source/timing.ts`, exported via `@/music/light`)
- Constants: `MIN_BPM = 20`, `MAX_BPM = 300`, `DEFAULT_BPM = 80`, `DEFAULT_TIME_SIGNATURE` (`4/4`), plus selectable `STAGE_TIME_SIGNATURES`: `2/4`, `3/4`, `4/4`, `5/4`, `6/8`, `9/8`, `12/8`.
- **`parseTempoBpm(raw: string | null | undefined): number | null`:**
  - Trims input and matches `/^(\d{1,3}(?:\.\d+)?)\s*(?:bpm)?$/i`.
  - Rounds to nearest integer (`Math.round`); returns `null` if `< MIN_BPM` or `> MAX_BPM` (descriptive strings such as `"Slow"` or out-of-range values like `"0"` return `null` cleanly).
  - Reused in `src/client/performance/next-up.ts` so `Next up` and `StagePulseStrip` parse `{tempo}` identically.
- **`parseTimeSignature(raw: string | null | undefined): TimeSignature | null`:**
  - Supports `"C"` (common time → `4/4`) and `/^(\d{1,2})\s*\/\s*(2|4|8|16)$/` with `numerator` in `1..16`.
  - **Explicit beat-unit model (simple vs. compound worship meters):**
    - **Simple meters** (`2/4`, `3/4`, `4/4`, `5/4`, `2/2`, `7/8`, etc.):
      - `isCompound: false`, `beatsPerBar: numerator`, `subdivisionsPerBeat: 1`, `stepsPerBar: numerator`.
      - Step `0` is `'downbeat'`; remaining steps are `'beat'`.
      - One bar takes `beatsPerBar × (60 / bpm)` seconds (`stepDurationSec = 60 / bpm`).
    - **Compound meters** (`denominator === 8 && numerator >= 6 && numerator % 3 === 0` → `6/8`, `9/8`, `12/8`):
      - `isCompound: true`, `beatsPerBar: numerator / 3` (`2` for `6/8`, `3` for `9/8`, `4` for `12/8`), `subdivisionsPerBeat: 3`, `stepsPerBar: numerator` (`6`, `9`, `12` eighth-note pulse pips per bar).
      - `{tempo}` represents the **dotted-quarter felt beat** (worship chart convention), so one bar takes **`beatsPerBar × (60 / bpm)`** seconds (e.g., `6/8` at `66 BPM` = `2 × 60/66 ≈ 1.818 s` per bar, with each eighth-note pip stepping every `(60 / bpm) / 3 ≈ 0.303 s`).
      - Step `0` is `'downbeat'`, steps `3, 6, 9` (`step % 3 === 0`) are `'secondary'` (dotted-quarter accents), and remaining eighths are `'beat'` (subdivisions).
- **`resolveChartTiming(header: { tempo: string | null; time: string | null }): ChartTiming`:**
  - Returns `{ bpm, hasChartTempo, rawTempo, timeSignature, hasChartTime }` using `DEFAULT_BPM` / `DEFAULT_TIME_SIGNATURE` when missing or unparseable, without ever modifying chart text.

### 3.2 Drift-Free Web Audio Metronome & 1-Bar Count-In (`src/client/performance/metronome.ts`)
- **Single-source-of-truth step state & seamless dual-clock handoff:**
  - Maintains one unified musical timeline state: `{ stepIndex, barIndex, inCountIn, stepSeq, bpm, timeSignature }`, where `stepDurationSec = (60 / bpm) / timeSignature.subdivisionsPerBeat`.
  - **Audio timeline (active when `clickEnabled && ctx !== null && ctx.state === 'running'`):**
    - Coarse lookahead interval `LOOKAHEAD_MS = 25`, lookahead horizon `SCHEDULE_AHEAD_SEC = 0.1`.
    - Strictly advances `nextStepAudioSec += stepDurationSec` (zero cumulative timer drift).
    - Queues visual events (`{ stepSeq, stepIndex, barIndex, accent: 'downbeat' | 'secondary' | 'beat', isCountIn, countInStep, stepsPerBar, targetAudioSec }`) drained by `requestAnimationFrame` when `targetAudioSec <= ctx.currentTime + 0.015` (incorporating `ctx.outputLatency` when available and finite).
  - **Monotonic fallback timeline (visual-only mode OR silent fallback):**
    - Uses `performance.now()` (injectable `nowMs()`) with strict accumulator `nextStepMonoMs += stepDurationSec * 1000` (zero cumulative drift even without `AudioContext`).
  - **Continuous mid-bar clock switching (zero skipped, doubled, or restarted beats):**
    - **Monotonic → Audio** (e.g., user turns Click ON or `retryAudio()` succeeds mid-bar): preserves `stepIndex`, `barIndex`, `inCountIn`, and `stepSeq`, mapping the already-scheduled next step via `nextStepAudioSec = ctx.currentTime + Math.max(0, (nextStepMonoMs - nowMs()) / 1000)`.
    - **Audio → Monotonic** (e.g., user turns Click OFF or `statechange` reports interruption mid-bar): preserves musical position, drops unplayed future visual queue entries beyond the currently active `stepSeq`, and maps via `nextStepMonoMs = nowMs() + Math.max(0, (nextStepAudioSec - ctx.currentTime) * 1000)`.
    - Monotonic `lastEmittedSeq` guarantees no boundary step ever renders twice.
- **Audible Sine Click Synthesis (Web Audio only, zero audio files):**
  - Pure `OscillatorNode` (`type = 'sine'`) → `GainNode` → `ctx.destination` with click-free percussive ramp and short stop.
  - Musical sine pitches:
    - Regular bars: `1046.5 Hz` (`downbeat`), `784 Hz` (`secondary` dotted-quarter accent in `6/8`/`9/8`/`12/8`), `659.25 Hz` (`beat`/subdivision, softer gain).
    - 1-bar count-in: `1320 Hz` (count-in step 1), `880 Hz` (remaining count-in steps) so count-in is audibly distinct from bar 1.
- **Stage Safety, iOS `audioSession`, Silent Fallback & Routing Cleanup:**
  - Audible click defaults to **OFF** on every Performance Mode session (prevents accidental PA output).
  - Uses standard `AudioContext` (no legacy `webkitAudioContext`). Widens `ctx.state` to `string` when checking WebKit’s non-standard `'interrupted'` state under strict TypeScript.
  - **iOS `navigator.audioSession` support:** typed feature detection (`type AudioSessionType = 'auto' | 'playback'`). Sets `audioSession.type = 'playback'` when enabling Click (so iPhone/iPad sound plays even when the hardware silent switch is on where supported by iOS Safari) and restores `'auto'` on click-off, `stop()`, `dispose()`, and before opening the Tuner (`getUserMedia` needs play-and-record routing). Because older/restricted Safari configurations may still mute `'ambient'` audio under the hardware silent switch without changing `ctx.state`, the Timing popover includes a concise calm hint when Click is on (*"No sound? Check your device volume or silent switch."*).
  - Turning Click ON calls synchronous `unlockAudio()` inside the tap handler (`new AudioContext()` + `ctx.resume()`), bounded by a `500 ms` timeout and guarded by a monotonic `audioOpId` so stale async resumes never leak sound after `stop()` or click-off.
  - Explicit `audioStatus: 'idle' | 'ready' | 'silent-fallback' | 'unavailable'`:
    - Missing `AudioContext` → `'unavailable'`.
    - Constructor throws, `resume()` rejects/times out, context stays `'suspended'`, or `statechange` fires `'interrupted'` / `'suspended'` while running → `'silent-fallback'`, seamlessly continuing visual pulse on the monotonic clock.
  - **`resetAudioContext()`:** closes any cached metronome `AudioContext` after `TunerDialog` closes so the next click starts a fresh context cleanly after WebKit exits play-and-record microphone routing.
- **1-Bar Count-In, Live Controls & Background Lifecycle:**
  - `start()`: begins immediately on bar 1 step 0.
  - `startCountIn()`: schedules `stepsPerBar` count-in steps (`isCountIn: true`, `countInStep: 1..stepsPerBar`, spanning exactly 1 full bar in both simple and compound meters), then seamlessly enters bar 1 step 0 on the exact next step boundary.
  - `setBpm(bpm)` / `setTimeSignature(sig)`: update safely mid-run (clamping `nextStep` if BPM increases so tempo changes feel immediate, and wrapping `stepIndex` on meter change).
  - `stop()` / `dispose()` / `visibilitychange === 'hidden'` / `pagehide`: stops scheduler immediately, restores `audioSession.type = 'auto'`, clears timers/visual queue, and closes `AudioContext` on `dispose()` (zero background battery or audio drain).

### 3.3 Stage BPM Pulse Strip UI (`src/client/components/performance/StagePulseStrip.vue` & `PerformanceView.vue`)
- Mounted inside `PerformanceView.vue` directly below `perf-header` whenever `lockState === 'granted' && layout !== null`, with `:inert="readiness.resuming"` (matching `perf-header` and `perf-footer`).
- **Responsive layout (zero horizontal overflow at 390 / 820 / 1280 px, compact on landscape phone, all controls `>= 44×44 px`):**
  - **Mobile `< sm` (`390 px`):** clean two-row layout (`flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-1.5 [@media(max-height:480px)]:py-0.5`):
    - Row 1 (`flex items-center justify-between gap-1`): left `[Start/Stop size-11]` + `[BPM · Meter trigger min-h-11 px-2.5]`; right `[Count-in size-11]` + `[Click size-11]` + `[Tuner size-11]` (~`292 px <= 374 px`, zero overflow even at `300 · 12/8`).
    - Row 2 (`w-full`): full-width Visual BPM Pulse Track (`perf-pulse-track`, `h-6`, full `374 px` width so even `12/8` has `~28 px` per pip).
  - **Tablet, Desktop & Landscape Phone (`sm:`+ / `>= 640 px`):** collapses automatically into a single sleek horizontal row (~`52 px` tall, preserving chart reading height on `844×390` landscape iPhone), tightening track gaps (`gap-0.5 px-1`) when `stepsPerBar > 6`.
  - **1-bar count-in display (all viewports):** renders `Count-in {beat}/{total}` **centered inside/over** `perf-pulse-track` (in place of horizontal siblings) so count-in never adds width or causes overflow.
- **WCAG 2.2 AA & Non-Color Beat-Pip Geometry (`perf-pulse-track`):**
  - Fixed-height track (`flex items-end h-6 rounded-md bg-raised px-1.5 py-1`) containing `stepsPerBar` pips (`data-testid="perf-beat-pip"`, `data-active`, `data-accent`, `data-count-in`).
  - Pairs AA-verified semantic tokens (`>= 4.5:1` on `bg-raised` across all 8 contexts, verified in `tests/unit/build/styles.test.ts`!) with **non-color visual geometry** so downbeats, secondary accents, regular beats, and inactive beats remain distinct even in monochrome High-Contrast Performance modes:
    - **Active `downbeat`:** `h-full` + `bg-primary`
    - **Active `secondary` (compound dotted-quarter):** `h-3/4` + `bg-bridge-text` (never decorative `--bridge`!)
    - **Active `beat` / subdivision:** `h-[55%]` + `bg-chord`
    - **Inactive step:** `h-1.5` + `border border-muted-foreground bg-background` (hollow low baseline)
  - Opacity/color/height state changes only — zero bounce/scale motion under `prefers-reduced-motion: reduce`.
- **Tempo & Meter Popover (`data-testid="perf-timing-popover"`, `data-timing-popover`, `:modal="false"`):**
  - Session BPM buttons (`−5`, `−1`, tabular BPM readout via `'perform.tempoBpm'`, `+1`, `+5`, all `>= 44×44 px`, labels bound via script/copy constants for `vue/no-bare-strings-in-template`).
  - Meter selector (`2/4`, `3/4`, `4/4`, `5/4`, `6/8`, `9/8`, `12/8`) using `ToggleGroup` with `:spacing="1"` and flex-wrap so multi-row borders stay intact.
  - Quiet source caption (`From chart` / parameterized `"Chart has no tempo — default {bpm} BPM"` / `"Adjusted for this session only. Your chart stays untouched."`), calm silent-switch hint when Click is on (`"No sound? Check your device volume or silent switch."`), and **Reset to chart** button when overridden.
- **Silent fallback notice:** When `clickEnabled` is ON and `audioStatus` is `'silent-fallback'` or `'unavailable'`, displays a calm non-blocking status bar (`data-testid="perf-audio-fallback"`, `role="status"`) below the strip with **Retry sound** (when `'silent-fallback'`) and **Dismiss** (reusing `'perform.dismissNotice'`, `size-11`).
- **Explicit Popover & Foot-Pedal Interaction Rule in `PerformanceView.vue`:**
  - **Do NOT exempt `[data-timing-popover]` from `isEditableTarget`:** Reka UI’s `PopoverContent` renders with `role="dialog"`, so keeping `[role="dialog"]:not([data-chord-popover])` ensures `ArrowLeft`/`ArrowRight`/`Space`/`Enter` navigate and activate controls inside the timing popover instead of accidentally triggering `nextSong`/`prevSong` pedals!
  - When focus is **outside** `[data-timing-popover]` and any foot-pedal action fires, close `timingOpen.value = false` (alongside `activeChord.value = null`).
  - Opening the timing popover clears `activeChord`; opening a chord popover closes `timingOpen`; song/arrangement changes stop the metronome, reset session BPM/meter overrides, and close `timingOpen`.
  - Opening `TunerDialog` stops any running metronome and sets `tunerOpen = true` (included in `anyDialogOpen` to block pedals and swipes while tuning); closing `TunerDialog` calls `metronome.resetAudioContext()`.
  - `onBeforeUnmount` calls `metronome.dispose()`.

### 3.4 Offline Pitch Detection DSP (`src/client/performance/pitch-detector.ts`)
- Pure TypeScript, zero external dependencies, single-pass in-memory analysis over `Float32Array`:
  - **Window sizing:** `recommendedFftSize(sampleRate)` returns `8192` when `sampleRate > 64_000`, otherwise `4096`. Integration window `W = Math.floor(samples.length * 0.375)` (`1536` at `4096`, `3072` at `8192`).
  - **Preset-bounded frequency/lag scan (`PitchBounds`):**
    - `chromatic`: `32..1600 Hz`
    - `guitar`: `55..520 Hz`
    - `bass`: `32..170 Hz` (cuts scan work ~3× and eliminates octave-up `E2` misreads on phone microphones whose response rolls off below 70 Hz)
    - `ukulele`: `170..680 Hz`
    - `violin`: `130..1050 Hz`
    - Always clamps `minLag = Math.max(2, Math.floor(sampleRate / maxFreqHz))` and `maxLag = Math.min(Math.ceil(sampleRate / minFreqHz), samples.length - W - 2)` (safe index headroom for `tau + 1` even at `192 kHz`).
  - **Algorithm (YIN CMNDF valley selection + raw `d(τ)` parabolic interpolation):**
    1. Subtract sample mean (DC offset removal) into a reusable scratch buffer.
    2. Compute RMS amplitude; if `< RMS_THRESHOLD` (`0.008`), return `{ status: 'silent', rms }`.
    3. Compute squared-difference `d(tau)` and cumulative mean normalized difference `cmndf(tau)` for `tau = 1..maxLag + 1`.
    4. Scan `[minLag..maxLag]` for the first dip below `YIN_THRESHOLD = 0.15` and walk forward to its local valley minimum; if none crosses `0.15`, accept global minimum only if `< 0.25`; otherwise return `{ status: 'unstable', rms }`.
    5. Refine `tauBest` via parabolic interpolation on the **unnormalized `d(tau)`** values `(d[tauBest - 1], d[tauBest], d[tauBest + 1])` (avoiding CMNDF normalization bias per the YIN paper, preserving sub-cent accuracy at Violin `E5` 659.25 Hz), clamped to `[-0.5, 0.5]`, returning `{ status: 'pitch', frequencyHz: sampleRate / tauRefined, clarity: 1 - cmndf[tauBest], rms }`.
  - **`frequencyToPitch(frequencyHz, referenceA4Hz = 440)`:** converts Hz → nearest chromatic MIDI note, musical note name (`C`, `C♯`, `D`, `E♭`, `E`, `F`, `F♯`, `G`, `A♭`, `A`, `B♭`, `B`), octave, signed cents (`-50..+50`), and `inTune` (`Math.abs(cents) <= 5`).
  - **`PitchSmoother`:** bounded 5-sample median filter on recent frequencies + `600 ms` hold window before clearing to waiting state.

### 3.5 Chromatic & Instrument Presets (`src/client/performance/tuner-presets.ts`)
- Preset IDs: `'chromatic' | 'guitar' | 'bass' | 'ukulele' | 'violin'` (stored in device-local Dexie preference `'perf.tunerPreset'`, excluded from `BACKUP_PREFERENCE_KEYS`).
- Standard tunings (`A4 = 440 Hz`), each paired with its `PitchBounds`:
  - **Chromatic:** `C1–G6` (`32..1600 Hz`)
  - **Guitar:** `E2` (82.41), `A2` (110.00), `D3` (146.83), `G3` (196.00), `B3` (246.94), `E4` (329.63) (`55..520 Hz`)
  - **Bass:** `E1` (41.20), `A1` (55.00), `D2` (73.42), `G2` (98.00) (`32..170 Hz`)
  - **Ukulele:** `G4` (392.00), `C4` (261.63), `E4` (329.63), `A4` (440.00) (`170..680 Hz`)
  - **Violin:** `G3` (196.00), `D4` (293.66), `A4` (440.00), `E5` (659.25) (`130..1050 Hz`)
- **`evaluateTunerReading(frequencyHz, presetId, lockedStringId, referenceA4Hz = 440)`:**
  - In `chromatic`: evaluates against nearest chromatic pitch.
  - In an instrument preset: compares against `lockedStringId` if locked, else selects the string minimizing log-frequency distance `|1200 * log2(freq / stringFreq)|`. Returns `{ noteLabel, octave, frequencyHz, targetString, cents, gaugeCents: clamp(cents, -50, 50), direction: 'flat' | 'in-tune' | 'sharp' }`.

### 3.6 Strictly In-Memory Microphone Controller (`src/client/performance/tuner-controller.ts`)
- Explicit opt-in `start()` called only on user tap (`Start Tuner`):
  - **Re-entrancy guard:** if `status === 'requesting' || status === 'listening'`, returns immediately (no-op, preventing duplicate streams/contexts).
  - Verifies `navigator.mediaDevices?.getUserMedia` and `AudioContext` exist (else `status = 'unavailable'`).
  - Restores `navigator.audioSession.type = 'auto'` if available before requesting mic, creates/resumes `AudioContext` inside the tap gesture, then calls `getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } })`.
  - **Post-permission iOS Safari resume:** once `getUserMedia` resolves (and `sessionGen` still matches), checks `ctx.state !== 'running'` and awaits a bounded `ctx.resume()` so iOS Safari’s permission dialog does not leave `AnalyserNode` returning zeros.
  - Connects `MediaStreamAudioSourceNode` → `AnalyserNode` (`fftSize = recommendedFftSize(ctx.sampleRate)`, `smoothingTimeConstant = 0`) — **never** connects to `ctx.destination`.
  - Reuses one pre-allocated `Float32Array(analyser.fftSize)` across frames (throttled to ~50 ms via `requestAnimationFrame`), feeding `detectPitch(buffer, sampleRate, activeBounds)` → `PitchSmoother` → reactive state callback.
  - Supports live `setBounds(bounds)` when switching presets while listening (resets smoother so stale frames from another instrument clear immediately).
- **Zero-leak teardown & interruption handling (`stop()` / `dispose()` / `visibilitychange === 'hidden'` / `pagehide` / `track.ended`):**
  - Increments monotonic `sessionGen` so late-resolving `getUserMedia()` immediately stops all tracks and closes its `AudioContext`.
  - Listens to `track 'ended'` and `ctx 'statechange'` (widened string check for `'interrupted'`): tears down cleanly and transitions to `'error'` with `Start Tuner` available so the UI never hangs silently after a phone call or Bluetooth disconnect.
  - Cancels RAF, disconnects nodes, stops all stream tracks, closes `AudioContext`, zeroes the reusable `Float32Array` buffer (`fill(0)`), and resets smoother.
- **Error mapping:** `NotAllowedError` / `PermissionDeniedError` / `SecurityError` → `'denied'`; `NotFoundError` / `DevicesNotFoundError` / `OverconstrainedError` → `'no-device'`; missing API → `'unavailable'`; `NotReadableError` / `AbortError` / track ended / other → `'error'`.

### 3.7 Offline Tuner Dialog UI (`src/client/components/performance/TunerDialog.vue`)
- Built with existing shadcn-vue `Dialog` (`DialogContent` using `max-h-[85dvh] overflow-y-auto sm:max-w-md` matching sibling Performance dialogs for landscape iPhone `844×390`), `Button`, `Alert`, and `ToggleGroup` (with `:spacing="1"` and flex-wrap so wrapped rows keep clean borders).
- Optionally loaded via `defineAsyncComponent` (precached automatically by Workbox) and accepts optional `returnFocus?: HTMLElement | null` (wired to `moreTrigger` in `SongView.vue` matching sibling dialogs).
- Accessible from:
  1. **Performance Mode:** 1-tap `Tuner` button on `StagePulseStrip.vue` (`data-testid="perf-open-tuner"`).
  2. **Song View:** `More actions → Tuner` (`data-testid="song-open-tuner"`).
- **Contents:**
  - Calm header + privacy subtitle (`"Works offline. Microphone audio stays on this device and is never recorded or sent."`).
  - Instrument preset selector (`Chromatic`, `Guitar`, `Bass`, `Ukulele`, `Violin`) — `min-h-11` buttons (`data-testid="tuner-preset-*"`).
  - **Pitch Readout & Precision SVG Cents Gauge (`data-testid="tuner-gauge"`):**
    - Large tabular note + octave (`A4` / `—`), live Hz (`440.0 Hz`), signed cents (`+12¢` / `−15¢` / `In tune`), and clear direction text (`Tune up` / `In tune` / `Tune down`).
    - Precision horizontal SVG scale with tick labels bound via script constants (`−50`, `−25`, `0`, `+25`, `+50` — zero bare template strings), center `±5¢` in-tune band, and high-contrast indicator needle (instant positioning under `prefers-reduced-motion: reduce`).
  - **String Target Strip** (for Guitar, Bass, Ukulele, Violin): `min-h-11 min-w-11` buttons showing each string name (`E2`, `A2`, …); highlights nearest detected string in Auto mode or locks/unlocks a tapped string (`aria-pressed`).
  - Prominent `min-h-11` **Start Tuner** / **Stop Tuner** button (`data-testid="tuner-toggle"`), calm status/error `Alert`s (`denied`, `no-device`, `unavailable`, `error`), and quiet `A4 = 440 Hz` caption (`format('tuner.referencePitch', { hz: 440 })`).
  - Closing the dialog (`open -> false`) or unmounting calls `controller.stop()` immediately.

---

## 4. Data Integrity, Privacy, Offline, Accessibility & Copy Checklist

- **Offline (`OFF-01`, `OFF-03`, `PERF-08`):** Zero network calls, zero external audio assets, zero external dependencies; everything bundles same-origin and precaches via Workbox.
- **Privacy (PRD E2 & `AGENTS.md`):** Zero `MediaRecorder`, zero audio storage in Dexie/localStorage/Cache, zero audio output routing of microphone input, immediate `MediaStreamTrack.stop()` + buffer zeroing on stop/close/track-ended/background/unmount.
- **Identity Isolation:** `'perf.tunerPreset'` lives in the active library’s Dexie `preferences` table (`libraryId`-isolated, zero outbox, excluded from `BACKUP_PREFERENCE_KEYS`).
- **Canonical Chart Integrity (`PERF-07`):** Session BPM/meter adjustments never modify the arrangement or queue outbox entries.
- **Accessibility & Responsive Craft:**
  - All strip buttons, popover controls, preset buttons, string target buttons, and Start/Stop button are `>= 44×44 px` with visible focus rings.
  - Zero horizontal overflow across `390×844`, `820×1180`, and `1280×800` viewports (and scrollable landscape dialog on `844×390`).
  - Beat pips and cents gauge pair non-color geometry/shape/text with AA-verified semantic tokens (`>= 4.5:1` across all 8 CSS theme contexts, asserted in `tests/unit/build/styles.test.ts`) and respect `prefers-reduced-motion: reduce`.
- **Voice & Copy (`COPY.md` & `catalog.test.ts`):**
  - All new strings centralized in `src/client/copy/en.ts` using curly apostrophes `’`, real ellipsis `…`, zero `!`, zero developer jargon (`AudioContext`, `Web Audio`, `autocorrelation`, `FFT`, `getUserMedia`, `MediaStream`), zero literal 3-digit numbers (`100–599`), and zero unused keys; reuses existing `'perform.tempoBpm'` and `'perform.dismissNotice'`.

---

## 5. Lean Test Plan

Keep coverage compact, fast, deterministic, and high-signal (2 new focused test files + targeted additions to existing files):
1. **Unit tests (`tests/unit/`):**
   - `tests/unit/music/light.test.ts`: extend with `parseTempoBpm`, `parseTimeSignature` (simple + compound `6/8`/`9/8`/`12/8`/`C`), and `resolveChartTiming`.
   - `tests/unit/build/styles.test.ts`: add beat-pip active-on-raised contrast assertions (`primary`, `bridge-text`, `chord` on `raised`) to the existing 8-context loop.
   - `tests/unit/performance/e2-timing-tuner.test.ts`:
     - `StageMetronome`: zero drift across 100+ steps on injected Web Audio clock AND monotonic fallback clock; compound meter bar duration (`6/8 @ 66 BPM` = `2 × 60/66` s); 1-bar count-in (`4/4`, `3/4`, `6/8`) seamless transition to bar 1; **mid-bar clock switch** (toggling Click ON mid-bar + audio interruption mid-bar keep step/bar continuity with zero skipped/doubled beats); sine oscillator pitch scheduling + `audioSession` toggling (`'playback'` / `'auto'`); graceful silent fallback on missing/throwing/suspended/interrupted `AudioContext`; live BPM/meter updates; clean teardown on `stop()`, `dispose()`, and `visibilitychange`.
     - `detectPitch`, `frequencyToPitch`, `PitchSmoother`, `evaluateTunerReading`: one concise `it.each` table (~8 representative synthetic sine & multi-harmonic waveforms spanning Bass `E1` 41.20 Hz, Guitar `E2`/`E4`, Ukulele `G4`/`A4`, Violin `G3`/`E5`, plus sharp `+18¢` and flat `-22¢` detuned signals within `±1.5¢`), silence/DC/noise rejection, auto vs locked string matching, and `192 kHz` lag-bounds clamping.
     - `TunerController`: in-memory stream lifecycle, post-permission `AudioContext.resume()`, start re-entrancy guard, `track 'ended'` recovery, immediate `track.stop()` + `AudioContext.close()` on stop/dispose/hidden, late-resolving `getUserMedia` race protection (zero leaked tracks), error status mapping (`denied`, `no-device`, `unavailable`, `error`).
     - `'perf.tunerPreset'` preference validation & exclusion from `BACKUP_PREFERENCE_KEYS`.
2. **Component tests (`tests/component/e2-timing-tuner-ui.test.ts`):**
   - `PerformanceView` timing strip: reads `{tempo}`/`{time}`, starts/stops visual pulse, runs 1-bar count-in, toggles click with graceful silent fallback when Web Audio is unavailable, adjusts session BPM/meter in popover (verifying Arrow keys navigate meter without triggering song change, while outside-focus pedals close the popover) without mutating canonical arrangement, resets on song change, pauses metronome when opening Tuner, and blocks pedals while Tuner is open.
   - `TunerDialog` (in Performance Mode and Song View, verifying `SongView` focus return): switches presets & persists `'perf.tunerPreset'`, locks/unlocks string target, renders live detected note + cents gauge from injected synthetic waveform samples, displays calm permission-denied guidance, and releases microphone tracks cleanly on close.
3. **E2E tests (`tests/e2e/setlists-performance.spec.ts`):**
   - Extend the existing offline Performance Mode E2E suite using Playwright `page.clock` (zero real-clock sleeps, Chromium + `@webkit`):
     - Verify `{tempo}`/`{time}` BPM pulse strip renders with zero horizontal overflow (including during 1-bar count-in and `12/8`) and `>= 44×44` targets across 390/820/1280 viewports.
     - Start visual pulse & 1-bar count-in advancing deterministically via `page.clock`, toggle click under simulated unavailable/blocked Web Audio to verify graceful silent fallback notice while visual pulse continues.
     - Open the offline Tuner dialog, switch presets, feed deterministic synthetic waveforms through stubbed `getUserMedia` + `AnalyserNode` (`addInitScript`) to verify live note/cents gauge rendering, verify clean mic track stop on close, and run light + dark high-contrast axe scans.
4. **Verification commands:** `pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm test:e2e`, and `E2E_BROWSER=webkit pnpm exec playwright test --grep @webkit`.

---

## 6. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| Compound `6/8`/`12/8` worship charts pulsing 3× too slowly | Define compound meters with dotted-quarter felt beats (`beatsPerBar = numerator / 3`, `subdivisionsPerBeat = 3`) so bar duration = `beatsPerBar × 60/bpm`; verified by `6/8 @ 66 BPM` unit assertion. |
| iOS silent switch muting Web Audio silently | Set `navigator.audioSession.type = 'playback'` while Click is active (restoring `'auto'` on stop/tuner) and provide calm silent-switch guidance in the Timing popover. |
| Mid-bar click toggle or iOS interruption skipping/doubling beats | Maintain one master step state and convert remaining step delta continuously between `ctx.currentTime` and `performance.now()`; verified by mid-bar switch unit test. |
| Bass `E1` (`41.20 Hz`) missed or octave-doubled on phone mics; Violin `E5` interpolation bias | Bound YIN lag scan per preset (`32..170 Hz` on Bass), use `4096`/`8192` buffer with clamped `maxLag`, and perform parabolic refinement on raw `d(τ)`. |
| iOS audio remaining on low-volume play-and-record routing after tuner closes | Close metronome’s cached `AudioContext` (`resetAudioContext()`) when `TunerDialog` closes and re-resume `AudioContext` after `getUserMedia` resolves; verify in `[Human Gate] E2`. |
| Leaked microphone stream or stuck listening state | Track monotonic `sessionGen`, guard `start()` re-entrancy, handle `track 'ended'`, and stop all tracks + zero buffer on close/hidden/unmount. |
| Performance Mode strip overflow on 390 px iPhone or high-contrast pip loss | Responsive two-row mobile / single-row `sm:`+ layout, centered count-in overlay, AA `bridge-text` token + distinct pip heights/hollow baseline; verified in `styles.test.ts` and E2E. |
| Static `@/music` import pulled into `LIGHT_SCREENS` | Keep timing parsing in `src/client/music/source/timing.ts` exported via `@/music/light` and keep DSP/metronome zero-dependency; enforced by `pnpm build`. |

---

## 7. `[Human Gate] E2` — Physical iOS/iPadOS & Mac Hardware Verification (Pending)

Because Playwright and synthetic waveforms cannot verify physical iOS Safari audio unlock, hardware silent-switch behavior, audio routing after microphone use, or real acoustics, Slice E2 requires owner verification on physical hardware (via `preview` deployment `v1.3.0-preview.<sha>`) before merging or deploying to production:
- [ ] **iOS Safari Web Audio Unlock, Audible Sine Click & Silent Switch:** On physical iPhone and iPad (installed Home Screen PWA + Safari, offline in airplane mode), open Performance Mode on songs with `{tempo}`/`{time}` (including `4/4` and compound `6/8`), tap **Click** ON, and confirm crisp audible sine clicks on 1-bar count-in and steady beats (and that `6/8` pulses at the natural dotted-quarter feel). Toggle the hardware silent/ring switch to confirm `audioSession` playback behavior and verify the calm silent-switch hint in the Timing popover. Lock the screen / switch apps while running and confirm the pulse stops cleanly without background audio, then restarts cleanly on tap when returning.
- [ ] **Stage Visual BPM Pulse & Drift Check:** Run the visual BPM pulse and 1-bar count-in (e.g., `72 BPM · 4/4` and `66 BPM · 6/8`) for 1–2 minutes against a reference metronome on physical iPhone/iPad; confirm zero audible/visual drift, smooth mid-bar Click ON/OFF transitions, and clear beat-pip hierarchy across Light, Dark, and High Contrast Performance themes (and with iOS Reduce Motion enabled).
- [ ] **Physical Microphone Permission, Real-Instrument Tuning & Post-Mic Audio Routing:** Open the offline Tuner from both Performance Mode and Song View in airplane mode; tap **Start Tuner**, grant microphone access, and tune a real guitar, bass, ukulele, or violin (or external reference tone) across Chromatic and instrument presets (both Auto and locked string). Confirm steady cents gauge tracking (including on first permission grant), confirm the orange iOS microphone indicator disappears immediately on **Stop**, closing the dialog, or switching apps, and verify denying microphone permission displays calm recovery guidance. Immediately after closing the Tuner, turn **Click** ON in Performance Mode and confirm normal speaker volume (not stuck on low-volume earpiece routing).
- [ ] **Responsive Stage Fit (iPhone Portrait/Landscape & iPad):** Confirm Performance Mode header, timing strip (including during 1-bar count-in and `12/8`), Timing popover, Tuner dialog (including scrolling cleanly on landscape iPhone), chart, and footer fit with zero horizontal overflow and comfortable 44×44 touch targets.

---

## 8. Owner Addendum — Standalone Tools Tab (`/tools`, Replacing `Drafts` Tab)

Added on owner request during `[Human Gate] E2` preview testing so both the drift-free metronome and offline tuner are directly accessible without opening a song or setlist:
- **Navigation (`src/client/nav/items.ts`):** Replace the `Drafts` tab with **Tools** (`Library · Tools · Setlists · Settings`). Remove `DraftsView.vue`; keep drafts accessible via **Library → Filter → Status → Drafts** (including draft count and empty-drafts state in `SongList.vue`) and redirect `/drafts` → `/library?status=drafts`.
- **Shared Tuner UI (`src/client/components/performance/TunerPanel.vue`):** Extract the tuner body from `TunerDialog.vue` so both the modal dialog and standalone `/tools` reuse identical UI, YIN pitch detection, and mic teardown logic with zero duplication.
- **Standalone Tools screen (`src/client/views/ToolsView.vue`, registered in `LIGHT_SCREENS` & `SCREENS`):** Segmented **Metronome | Tuner** switcher on `/tools` (works offline without `LibraryGate`), reusing `StageMetronome`, `TunerPanel`, and device-local `perf.tunerPreset`, with mutual audio/mic teardown and `metronome.resetAudioContext()` on segment switch for clean iOS speaker routing.

