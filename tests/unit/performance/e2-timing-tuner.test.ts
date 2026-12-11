import { describe, expect, it, vi } from 'vitest'

import {
  BACKUP_PREFERENCE_KEYS,
  PREFERENCE_DEFAULTS,
  PREFERENCE_SCHEMAS,
} from '@/db/library/preferences'
import { parseTimeSignature, stepDurationSeconds } from '@/music/light'
import {
  StageMetronome,
  type MetronomeAudioContextLike,
  type MetronomeAudioParamLike,
  type MetronomeBeatEvent,
  type MetronomeGainNodeLike,
  type MetronomeOscillatorNodeLike,
} from '@/performance/metronome'
import {
  PitchSmoother,
  detectPitch,
  frequencyToPitch,
  recommendedFftSize,
} from '@/performance/pitch-detector'
import {
  TunerController,
  type TunerAnalyserLike,
  type TunerAudioContextLike,
  type TunerMediaStreamLike,
  type TunerTrackLike,
} from '@/performance/tuner-controller'
import {
  TUNER_PRESETS,
  evaluateTunerReading,
  type TunerPresetId,
} from '@/performance/tuner-presets'

function synthWaveform(
  freqHz: number,
  sampleRate: number,
  length: number,
  harmonics: readonly number[] = [1, 0.55, 0.25],
  dcOffset = 0,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(new ArrayBuffer(length * Float32Array.BYTES_PER_ELEMENT))
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate
    let val = dcOffset
    for (let h = 0; h < harmonics.length; h++) {
      val += (harmonics[h] ?? 0) * Math.sin(2 * Math.PI * freqHz * (h + 1) * t)
    }
    out[i] = val * 0.4
  }
  return out
}

interface FakeOscRecord {
  type: OscillatorType
  freqHz: number
  startedAt: number
  stoppedAt: number | null
  aborted: boolean
}

class FakeAudioContext implements MetronomeAudioContextLike {
  state = 'running'
  currentTime = 0
  readonly destination = { id: 'dest' }
  outputLatency = 0
  readonly oscillators: FakeOscRecord[] = []
  resumeCalls = 0
  closeCalls = 0
  resumeImpl: () => Promise<void> = () => {
    this.state = 'running'
    return Promise.resolve()
  }
  readonly #listeners = new Map<string, Set<EventListener>>()

  resume(): Promise<void> {
    this.resumeCalls++
    return this.resumeImpl()
  }

  close(): Promise<void> {
    this.closeCalls++
    this.state = 'closed'
    return Promise.resolve()
  }

  createOscillator(): MetronomeOscillatorNodeLike {
    const rec: FakeOscRecord = {
      type: 'sine',
      freqHz: 0,
      startedAt: 0,
      stoppedAt: null,
      aborted: false,
    }
    this.oscillators.push(rec)
    const freqParam: MetronomeAudioParamLike = {
      setValueAtTime: (value) => {
        rec.freqHz = value
      },
      linearRampToValueAtTime: () => undefined,
      exponentialRampToValueAtTime: () => undefined,
    }
    const osc: MetronomeOscillatorNodeLike = {
      get type() {
        return rec.type
      },
      set type(v: OscillatorType) {
        rec.type = v
      },
      frequency: freqParam,
      onended: null,
      connect: () => undefined,
      disconnect: () => undefined,
      start: (when = 0) => {
        rec.startedAt = when
      },
      stop: (when?: number) => {
        if (when === undefined) rec.aborted = true
        else rec.stoppedAt = when
      },
    }
    return osc
  }

  createGain(): MetronomeGainNodeLike {
    const gainParam: MetronomeAudioParamLike = {
      setValueAtTime: () => undefined,
      linearRampToValueAtTime: () => undefined,
      exponentialRampToValueAtTime: () => undefined,
    }
    return {
      gain: gainParam,
      connect: () => undefined,
      disconnect: () => undefined,
    }
  }

  addEventListener(type: string, listener: EventListener): void {
    const set = this.#listeners.get(type) ?? new Set()
    set.add(listener)
    this.#listeners.set(type, set)
  }

  removeEventListener(type: string, listener: EventListener): void {
    this.#listeners.get(type)?.delete(listener)
  }

  emitState(next: string): void {
    this.state = next
    for (const listener of this.#listeners.get('statechange') ?? []) {
      listener(new Event('statechange'))
    }
  }
}

class FakeSchedulerHost {
  nowMs = 0
  readonly intervals = new Map<number, { fn: () => void; ms: number; nextAt: number }>()
  readonly timeouts = new Map<number, { fn: () => void; at: number }>()
  readonly frames = new Map<number, FrameRequestCallback>()
  #nextId = 1

  setInterval = (fn: () => void, ms: number): number => {
    const id = this.#nextId++
    this.intervals.set(id, { fn, ms, nextAt: this.nowMs + ms })
    return id
  }

  clearInterval = (id: number): void => {
    this.intervals.delete(id)
  }

  setTimeout = (fn: () => void, ms: number): number => {
    const id = this.#nextId++
    this.timeouts.set(id, { fn, at: this.nowMs + ms })
    return id
  }

  clearTimeout = (id: number): void => {
    this.timeouts.delete(id)
  }

  requestFrame = (cb: FrameRequestCallback): number => {
    const id = this.#nextId++
    this.frames.set(id, cb)
    return id
  }

  cancelFrame = (id: number): void => {
    this.frames.delete(id)
  }

  advance(deltaMs: number, ctx?: FakeAudioContext, stepMs = 10): void {
    const target = this.nowMs + deltaMs
    while (this.nowMs < target) {
      const next = Math.min(target, this.nowMs + stepMs)
      this.nowMs = next
      if (ctx !== undefined) ctx.currentTime = this.nowMs / 1000

      for (const [id, t] of [...this.timeouts]) {
        if (t.at <= this.nowMs) {
          this.timeouts.delete(id)
          t.fn()
        }
      }
      for (const entry of [...this.intervals.values()]) {
        while (entry.nextAt <= this.nowMs) {
          entry.nextAt += entry.ms
          entry.fn()
        }
      }
      const pendingFrames = [...this.frames.entries()]
      this.frames.clear()
      for (const [, cb] of pendingFrames) {
        cb(this.nowMs)
      }
    }
  }
}

function makeFakeDoc(): { doc: Document; setHidden(hidden: boolean): void } {
  let visibilityState: DocumentVisibilityState = 'visible'
  const listeners = new Set<EventListener>()
  const doc = {
    get visibilityState() {
      return visibilityState
    },
    addEventListener: (_type: string, listener: EventListener) => {
      listeners.add(listener)
    },
    removeEventListener: (_type: string, listener: EventListener) => {
      listeners.delete(listener)
    },
  } as unknown as Document
  return {
    doc,
    setHidden(hidden: boolean) {
      visibilityState = hidden ? 'hidden' : 'visible'
      for (const fn of listeners) fn(new Event('visibilitychange'))
    },
  }
}

describe('StageMetronome (drift-free scheduler, compound meters, count-in & silent fallback)', () => {
  it('stays drift-free over 100+ steps on Web Audio clock and on monotonic fallback clock', () => {
    const host = new FakeSchedulerHost()
    const ctx = new FakeAudioContext()
    const audioSession = { type: 'auto' }
    const metronome = new StageMetronome({
      createAudioContext: () => ctx,
      audioSessionHost: { audioSession },
      nowMs: () => host.nowMs,
      setIntervalFn: host.setInterval,
      clearIntervalFn: host.clearInterval,
      setTimeoutFn: host.setTimeout,
      clearTimeoutFn: host.clearTimeout,
      requestFrame: host.requestFrame,
      cancelFrame: host.cancelFrame,
      doc: null,
      win: null,
    })

    // 1. Web Audio clock at 120 BPM (0.5 s / beat) across 105 beats (52.5 s)
    metronome.setBpm(120)
    metronome.setClickEnabled(true)
    expect(audioSession.type).toBe('playback')
    metronome.start()
    host.advance(52_500, ctx, 20)

    expect(ctx.oscillators.length).toBeGreaterThanOrEqual(105)
    expect(ctx.oscillators[0]?.type).toBe('sine')
    expect(ctx.oscillators[0]?.freqHz).toBe(1046.5)
    expect(ctx.oscillators[1]?.freqHz).toBe(659.25)
    const hundredth = ctx.oscillators[100]
    expect(hundredth?.startedAt).toBeCloseTo(50.0, 6)

    metronome.stop()
    expect(audioSession.type).toBe('auto')

    // 2. Monotonic fallback clock (click OFF) across 105 beats
    const monoBeats: Array<{ at: number; beat: MetronomeBeatEvent }> = []
    metronome.setClickEnabled(false)
    let lastSeq = 0
    metronome.subscribe((snap) => {
      if (snap.currentBeat !== null && snap.currentBeat.stepSeq !== lastSeq) {
        lastSeq = snap.currentBeat.stepSeq
        monoBeats.push({ at: host.nowMs, beat: snap.currentBeat })
      }
    })
    const startMs = host.nowMs
    metronome.start()
    host.advance(52_500, ctx, 10)
    expect(monoBeats.length).toBeGreaterThanOrEqual(105)
    expect((monoBeats[100]?.at ?? 0) - startMs).toBeCloseTo(50_000, 0)
    metronome.dispose()
  })

  it('paces compound 6/8 at 66 BPM on dotted-quarter beats (bar = 2 * 60/66 s) and counts in 1 bar cleanly', () => {
    const host = new FakeSchedulerHost()
    const ctx = new FakeAudioContext()
    const sig68 = parseTimeSignature('6/8')
    expect(sig68).not.toBeNull()
    if (sig68 === null) return

    const metronome = new StageMetronome({
      createAudioContext: () => ctx,
      audioSessionHost: null,
      nowMs: () => host.nowMs,
      setIntervalFn: host.setInterval,
      clearIntervalFn: host.clearInterval,
      setTimeoutFn: host.setTimeout,
      clearTimeoutFn: host.clearTimeout,
      requestFrame: host.requestFrame,
      cancelFrame: host.cancelFrame,
      doc: null,
      win: null,
    })

    metronome.setBpm(66)
    metronome.setTimeSignature(sig68)
    metronome.setClickEnabled(true)

    const events: MetronomeBeatEvent[] = []
    let seenSeq = 0
    metronome.subscribe((snap) => {
      if (snap.currentBeat !== null && snap.currentBeat.stepSeq !== seenSeq) {
        seenSeq = snap.currentBeat.stepSeq
        events.push(snap.currentBeat)
      }
    })

    metronome.startCountIn()
    const expectedBarSec = (2 * 60) / 66
    expect(stepDurationSeconds(66, sig68) * 6).toBeCloseTo(expectedBarSec, 6)

    // Advance 2 full bars (1 bar count-in + 1 regular bar)
    host.advance(Math.ceil(expectedBarSec * 2 * 1000) + 60, ctx, 10)

    // First 6 steps are count-in (1..6), step 7 is bar 1 downbeat
    expect(events.slice(0, 6).every((e) => e.isCountIn)).toBe(true)
    expect(events[0]?.countInStep).toBe(1)
    expect(events[5]?.countInStep).toBe(6)
    expect(events[6]?.isCountIn).toBe(false)
    expect(events[6]?.barIndex).toBe(1)
    expect(events[6]?.stepIndex).toBe(0)
    expect(events[6]?.accent).toBe('downbeat')
    expect(events[9]?.accent).toBe('secondary') // beat 4 in 6/8

    // Check bar duration on scheduled audio timestamps: osc[6] - osc[0] == 2 * 60/66 s
    expect((ctx.oscillators[6]?.startedAt ?? 0) - (ctx.oscillators[0]?.startedAt ?? 0)).toBeCloseTo(
      expectedBarSec,
      5,
    )
    // Count-in uses distinct brighter tones vs bar tones
    expect(ctx.oscillators[0]?.freqHz).toBe(1320)
    expect(ctx.oscillators[1]?.freqHz).toBe(880)
    expect(ctx.oscillators[6]?.freqHz).toBe(1046.5)
    expect(ctx.oscillators[9]?.freqHz).toBe(784)
    metronome.dispose()
  })

  it('switches clocks continuously mid-bar inside the 100 ms lookahead window without skipping or doubling steps', () => {
    const host = new FakeSchedulerHost()
    const ctx = new FakeAudioContext()
    const metronome = new StageMetronome({
      createAudioContext: () => ctx,
      audioSessionHost: null,
      nowMs: () => host.nowMs,
      setIntervalFn: host.setInterval,
      clearIntervalFn: host.clearInterval,
      setTimeoutFn: host.setTimeout,
      clearTimeoutFn: host.clearTimeout,
      requestFrame: host.requestFrame,
      cancelFrame: host.cancelFrame,
      doc: null,
      win: null,
    })

    const beats: Array<{ atMs: number; stepSeq: number; stepIndex: number; barIndex: number }> = []
    let lastSeq = 0
    metronome.subscribe((snap) => {
      if (snap.currentBeat !== null && snap.currentBeat.stepSeq !== lastSeq) {
        lastSeq = snap.currentBeat.stepSeq
        beats.push({
          atMs: host.nowMs,
          stepSeq: snap.currentBeat.stepSeq,
          stepIndex: snap.currentBeat.stepIndex,
          barIndex: snap.currentBeat.barIndex,
        })
      }
    })

    // 120 BPM 4/4 -> 500 ms per step
    metronome.setBpm(120)
    metronome.start() // step 0 at t=0 (monotonic)
    host.advance(300, ctx, 10)

    // Turn Click ON mid-bar at t=300 ms (200 ms before beat 2 at t=500 ms)
    metronome.setClickEnabled(true)
    host.advance(650, ctx, 10) // t=950 ms -> beat 2 at 500 ms shown; beat 3 at 1000 ms is inside 100 ms lookahead!

    // Turn Click OFF right inside the 100 ms lookahead window (50 ms before beat 3 at t=1000 ms)
    const countBeforeOff = ctx.oscillators.length
    metronome.setClickEnabled(false)
    // Future scheduled oscillator for t=1.0s must be aborted cleanly on click-off
    expect(ctx.oscillators[countBeforeOff - 1]?.aborted).toBe(true)

    host.advance(550, ctx, 10) // t=1500 ms -> beat 3 (1000 ms) and beat 4 (1500 ms)

    // Turn Click ON again at t=1700 ms, then simulate mid-bar iOS 'interrupted' state inside lookahead (t=1950 ms)
    host.advance(200, ctx, 10)
    metronome.setClickEnabled(true)
    host.advance(250, ctx, 10) // t=1950 ms -> bar 2 beat 1 at 2000 ms is inside lookahead
    ctx.emitState('interrupted')
    expect(metronome.snapshot.audioStatus).toBe('silent-fallback')

    host.advance(600, ctx, 10) // t=2550 ms -> bar 2 beat 1 (2000 ms) and beat 2 (2500 ms)

    // Verify strictly contiguous step indices across 6 beats with zero skips or doubles
    expect(beats.slice(0, 6).map((b) => [b.barIndex, b.stepIndex])).toEqual([
      [1, 0],
      [1, 1],
      [1, 2],
      [1, 3],
      [2, 0],
      [2, 1],
    ])
    for (let i = 1; i < 6; i++) {
      const gap = (beats[i]?.atMs ?? 0) - (beats[i - 1]?.atMs ?? 0)
      expect(gap).toBeGreaterThanOrEqual(470)
      expect(gap).toBeLessThanOrEqual(530)
    }
    metronome.dispose()
  })

  it('falls back gracefully to silent visual pulse when Web Audio is missing, throws, or stays suspended, and stops on hide', async () => {
    const host = new FakeSchedulerHost()
    const fakeDoc = makeFakeDoc()
    const { doc } = fakeDoc

    // Case A: AudioContext unavailable
    const noAudio = new StageMetronome({
      createAudioContext: () => null,
      audioSessionHost: null,
      nowMs: () => host.nowMs,
      setIntervalFn: host.setInterval,
      clearIntervalFn: host.clearInterval,
      setTimeoutFn: host.setTimeout,
      clearTimeoutFn: host.clearTimeout,
      requestFrame: host.requestFrame,
      cancelFrame: host.cancelFrame,
      doc,
      win: null,
    })
    noAudio.setBpm(120)
    noAudio.setClickEnabled(true)
    expect(noAudio.snapshot.audioStatus).toBe('unavailable')
    noAudio.start()
    host.advance(550, undefined, 10)
    expect(noAudio.snapshot.currentBeat?.stepIndex).toBe(1)
    fakeDoc.setHidden(true)
    expect(noAudio.snapshot.running).toBe(false)
    noAudio.dispose()

    // Case B: AudioContext.resume() rejects -> silent-fallback while visual pulse keeps running
    const badCtx = new FakeAudioContext()
    badCtx.state = 'suspended'
    badCtx.resumeImpl = () => Promise.reject(new Error('blocked'))
    const blocked = new StageMetronome({
      createAudioContext: () => badCtx,
      audioSessionHost: null,
      nowMs: () => host.nowMs,
      setIntervalFn: host.setInterval,
      clearIntervalFn: host.clearInterval,
      setTimeoutFn: host.setTimeout,
      clearTimeoutFn: host.clearTimeout,
      requestFrame: host.requestFrame,
      cancelFrame: host.cancelFrame,
      doc: null,
      win: null,
    })
    blocked.setBpm(120)
    blocked.setClickEnabled(true)
    await Promise.resolve()
    await Promise.resolve()
    expect(blocked.snapshot.audioStatus).toBe('silent-fallback')
    blocked.start()
    host.advance(550, undefined, 10)
    expect(blocked.snapshot.currentBeat?.stepIndex).toBe(1)
    blocked.dispose()
  })

  it('handles WebKit state flip before statechange without bursting beats, avoids outputLatency double-clicks, and recreates closed AudioContext on retry', () => {
    // 1. WebKit sets ctx.state = 'interrupted' before dispatching 'statechange' -> zero 16-beat jump
    const host = new FakeSchedulerHost()
    let activeCtx = new FakeAudioContext()
    let createdCount = 0
    const metronome = new StageMetronome({
      createAudioContext: () => {
        createdCount++
        activeCtx = new FakeAudioContext()
        return activeCtx
      },
      audioSessionHost: null,
      nowMs: () => host.nowMs,
      setIntervalFn: host.setInterval,
      clearIntervalFn: host.clearInterval,
      setTimeoutFn: host.setTimeout,
      clearTimeoutFn: host.clearTimeout,
      requestFrame: host.requestFrame,
      cancelFrame: host.cancelFrame,
      doc: null,
      win: null,
    })

    metronome.setBpm(120)
    metronome.setClickEnabled(true)
    metronome.start()
    host.advance(1100, activeCtx, 25) // ~beat 3 (seq 3)
    const seqBefore = metronome.snapshot.currentBeat?.stepSeq ?? 0
    expect(seqBefore).toBeGreaterThanOrEqual(2)

    // Mutate state WITHOUT firing 'statechange' and advance one 25 ms scheduler tick
    activeCtx.state = 'interrupted'
    host.advance(25, undefined, 25)
    expect(metronome.snapshot.audioStatus).toBe('silent-fallback')
    expect((metronome.snapshot.currentBeat?.stepSeq ?? 0) - seqBefore).toBeLessThanOrEqual(1)

    // 2. Closed AudioContext is replaced cleanly on retryAudio()
    activeCtx.state = 'closed'
    metronome.retryAudio()
    expect(createdCount).toBe(2)
    expect(metronome.snapshot.audioStatus).toBe('ready')
    metronome.stop()
    metronome.dispose()

    // 3. Non-zero outputLatency: mid-bar meter change never re-schedules an already-started click or adds latency drift
    const latHost = new FakeSchedulerHost()
    const latCtx = new FakeAudioContext()
    latCtx.outputLatency = 0.05 // 50 ms output latency
    const latMetro = new StageMetronome({
      createAudioContext: () => latCtx,
      audioSessionHost: null,
      nowMs: () => latHost.nowMs,
      setIntervalFn: latHost.setInterval,
      clearIntervalFn: latHost.clearInterval,
      setTimeoutFn: latHost.setTimeout,
      clearTimeoutFn: latHost.clearTimeout,
      requestFrame: latHost.requestFrame,
      cancelFrame: latHost.cancelFrame,
      doc: null,
      win: null,
    })
    latMetro.setBpm(120)
    latMetro.setClickEnabled(true)
    latMetro.start() // beat 1 scheduled at 0.0s, visual target at 0.05s
    latHost.advance(520, latCtx, 10) // beat 2 scheduled at 0.50s (already sounding!), targetAudioSec 0.55s (> 0.52 + 0.015)
    const sig34 = parseTimeSignature('3/4')
    expect(sig34).not.toBeNull()
    if (sig34 !== null) {
      latMetro.setTimeSignature(sig34)
    }
    latHost.advance(520, latCtx, 10) // advance past t=1.0s
    const scheduledTimes = latCtx.oscillators.map((o) => o.startedAt)
    // Expect beat 1 (~0.0), beat 2 (~0.5), beat 3 (~1.0) — no duplicate at 0.52 and no +0.05 latency drift at 1.05
    expect(scheduledTimes).toHaveLength(3)
    expect(scheduledTimes[0]).toBeCloseTo(0.0, 2)
    expect(scheduledTimes[1]).toBeCloseTo(0.5, 2)
    expect(scheduledTimes[2]).toBeCloseTo(1.0, 2)
    latMetro.dispose()
  })
})

describe('Pitch detection & instrument presets (synthetic waveforms, zero dependencies)', () => {
  it.each<{
    readonly label: string
    readonly preset: TunerPresetId
    readonly freqHz: number
    readonly expectedNote: string
    readonly expectedCents: number
    readonly expectedDirection: 'flat' | 'in-tune' | 'sharp'
    readonly sampleRate?: number
  }>([
    {
      label: 'Bass E1 (41.20 Hz multi-harmonic)',
      preset: 'bass',
      freqHz: 41.203,
      expectedNote: 'E1',
      expectedCents: 0,
      expectedDirection: 'in-tune',
    },
    {
      label: 'Bass G2 (98.00 Hz)',
      preset: 'bass',
      freqHz: 98.0,
      expectedNote: 'G2',
      expectedCents: 0,
      expectedDirection: 'in-tune',
    },
    {
      label: 'Guitar E2 (82.41 Hz multi-harmonic)',
      preset: 'guitar',
      freqHz: 82.407,
      expectedNote: 'E2',
      expectedCents: 0,
      expectedDirection: 'in-tune',
    },
    {
      label: 'Guitar E4 (329.63 Hz)',
      preset: 'guitar',
      freqHz: 329.628,
      expectedNote: 'E4',
      expectedCents: 0,
      expectedDirection: 'in-tune',
    },
    {
      label: 'Ukulele G4 (392.00 Hz)',
      preset: 'ukulele',
      freqHz: 391.995,
      expectedNote: 'G4',
      expectedCents: 0,
      expectedDirection: 'in-tune',
    },
    {
      label: 'Violin E5 (659.25 Hz at 48 kHz — raw d(tau) interpolation)',
      preset: 'violin',
      freqHz: 659.255,
      expectedNote: 'E5',
      expectedCents: 0,
      expectedDirection: 'in-tune',
      sampleRate: 48_000,
    },
    {
      label: 'Chromatic A4 sharp (+18 cents)',
      preset: 'chromatic',
      freqHz: 440 * 2 ** (18 / 1200),
      expectedNote: 'A4',
      expectedCents: 18,
      expectedDirection: 'sharp',
    },
    {
      label: 'Guitar A2 flat (-22 cents)',
      preset: 'guitar',
      freqHz: 110 * 2 ** (-22 / 1200),
      expectedNote: 'A2',
      expectedCents: -22,
      expectedDirection: 'flat',
    },
  ])(
    'detects $label accurately within ±1.5 cents',
    ({ preset, freqHz, expectedNote, expectedCents, expectedDirection, sampleRate = 48_000 }) => {
      const n = recommendedFftSize(sampleRate)
      const wave = synthWaveform(freqHz, sampleRate, n, [1, 0.6, 0.3], 0.05)
      const detected = detectPitch(wave, sampleRate, TUNER_PRESETS[preset].bounds)
      expect(detected.status).toBe('pitch')
      if (detected.status !== 'pitch') return

      const evalResult = evaluateTunerReading(detected.frequencyHz, preset)
      expect(evalResult.noteLabel).toBe(expectedNote)
      expect(Math.abs(evalResult.cents - expectedCents)).toBeLessThanOrEqual(1.5)
      expect(evalResult.direction).toBe(expectedDirection)
    },
  )

  it('rejects silence, pure DC offset, and noise; clamps 192 kHz lag bounds safely; supports locked strings & smoothing', () => {
    const silent = new Float32Array(4096)
    expect(detectPitch(silent, 48_000).status).toBe('silent')

    const dcOnly = new Float32Array(4096).fill(0.5)
    expect(detectPitch(dcOnly, 48_000).status).toBe('silent')

    // Deterministic pseudo-random white noise
    const noise = new Float32Array(4096)
    let seed = 1337
    for (let i = 0; i < noise.length; i++) {
      seed = (seed * 16807) % 2147483647
      noise[i] = (seed / 2147483647) * 2 - 1
    }
    expect(detectPitch(noise, 48_000).status).toBe('unstable')

    // 192 kHz high sample rate must stay in-bounds and still resolve A4 cleanly
    const hiRate = synthWaveform(440, 192_000, recommendedFftSize(192_000))
    const hiRes = detectPitch(hiRate, 192_000, TUNER_PRESETS.chromatic.bounds)
    expect(hiRes.status).toBe('pitch')
    if (hiRes.status === 'pitch') {
      expect(frequencyToPitch(hiRes.frequencyHz).label).toBe('A4')
    }

    // Locked string comparison guides wildly flat string straight to target
    const flatE2 = evaluateTunerReading(73.42, 'guitar', 'E2')
    expect(flatE2.targetString?.id).toBe('E2')
    expect(flatE2.cents).toBeLessThan(-150)
    expect(flatE2.gaugeCents).toBe(-50)
    expect(flatE2.direction).toBe('flat')

    // PitchSmoother smooths jitter, holds briefly on silence, rejects single-frame octave glitches,
    // and flushes cleanly after two consecutive agreeing frames on a new string
    const smoother = new PitchSmoother({ windowSize: 5, holdMs: 500 })
    expect(smoother.push(440.2, 0)).toBeCloseTo(440.2, 2)
    expect(smoother.push(439.8, 50)).toBeCloseTo(440.2, 2)
    expect(smoother.push(440.0, 100)).toBeCloseTo(440.0, 2)
    expect(smoother.push(null, 400)).toBeCloseTo(440.0, 2) // held within 500 ms
    expect(smoother.push(null, 700)).toBeNull() // expired
    expect(smoother.push(82.41, 800)).toBeCloseTo(82.41, 2)
    expect(smoother.push(164.82, 850)).toBeCloseTo(82.41, 2) // single-frame octave glitch rejected
    expect(smoother.push(82.41, 900)).toBeCloseTo(82.41, 2)
    expect(smoother.push(329.63, 950)).toBeCloseTo(82.41, 2) // frame 1 of real string jump waits
    expect(smoother.push(329.63, 1000)).toBeCloseTo(329.63, 2) // frame 2 confirms and flushes history
  })
})

describe('TunerController (strictly in-memory lifecycle, privacy & race protection)', () => {
  function makeMockTunerEnv(wave: Float32Array<ArrayBuffer>, initialState = 'suspended') {
    const host = new FakeSchedulerHost()
    const trackListeners = new Set<EventListener>()
    const stopSpy = vi.fn()
    const track: TunerTrackLike = {
      stop: stopSpy,
      addEventListener: (_type, fn) => {
        trackListeners.add(fn)
      },
      removeEventListener: (_type, fn) => {
        trackListeners.delete(fn)
      },
    }
    const stream: TunerMediaStreamLike = { getTracks: () => [track] }
    const connectedTo: unknown[] = []
    let lastTargetBuffer: Float32Array<ArrayBuffer> | null = null
    const analyser: TunerAnalyserLike = {
      fftSize: 2048,
      smoothingTimeConstant: 0.8,
      getFloatTimeDomainData: (target) => {
        lastTargetBuffer = target
        target.set(wave.subarray(0, target.length))
      },
      disconnect: vi.fn(),
    }
    const source = {
      connect: (dest: unknown) => {
        connectedTo.push(dest)
      },
      disconnect: vi.fn(),
    }
    const resumeSpy = vi.fn(() => {
      ctx.state = 'running'
      return Promise.resolve()
    })
    const closeSpy = vi.fn(() => {
      ctx.state = 'closed'
      return Promise.resolve()
    })
    const ctxStateListeners = new Set<EventListener>()
    const ctx: TunerAudioContextLike & { state: string } = {
      state: initialState,
      sampleRate: 48_000,
      resume: resumeSpy,
      close: closeSpy,
      createMediaStreamSource: () => source,
      createAnalyser: () => analyser,
      addEventListener: (type, fn) => {
        if (type === 'statechange') ctxStateListeners.add(fn)
      },
      removeEventListener: (type, fn) => {
        if (type === 'statechange') ctxStateListeners.delete(fn)
      },
    }
    return {
      host,
      stream,
      track,
      stopSpy,
      resumeSpy,
      closeSpy,
      ctx,
      analyser,
      connectedTo,
      getLastBuffer: () => lastTargetBuffer,
      fireTrackEnded: () => {
        for (const fn of trackListeners) fn(new Event('ended'))
      },
      fireCtxState: (nextState: string) => {
        ctx.state = nextState
        for (const fn of ctxStateListeners) fn(new Event('statechange'))
      },
    }
  }

  it('keeps mic strictly in-memory, resumes post-permission, zeroes buffer & stops tracks on stop/hide/track-ended', async () => {
    const wave = synthWaveform(440, 48_000, 4096)
    const env = makeMockTunerEnv(wave, 'suspended')
    const fakeDoc = makeFakeDoc()
    const { doc } = fakeDoc
    const audioSession = { type: 'playback' }
    let getUserMediaCalls = 0

    const controller = new TunerController({
      getUserMedia: () => {
        getUserMediaCalls++
        // Simulate iOS Safari suspending AudioContext while permission dialog was open
        env.ctx.state = 'suspended'
        return Promise.resolve(env.stream)
      },
      createAudioContext: () => env.ctx,
      audioSessionHost: { audioSession },
      nowMs: () => env.host.nowMs,
      requestFrame: env.host.requestFrame,
      cancelFrame: env.host.cancelFrame,
      setTimeoutFn: env.host.setTimeout,
      clearTimeoutFn: env.host.clearTimeout,
      doc,
      win: null,
    })

    // Re-entrancy guard: two simultaneous start() calls invoke getUserMedia only once
    await Promise.all([controller.start(), controller.start()])
    expect(getUserMediaCalls).toBe(1)
    expect(audioSession.type).toBe('auto')
    expect(env.resumeSpy).toHaveBeenCalledTimes(2) // pre-prompt + post-permission resume
    expect(controller.snapshot.status).toBe('listening')
    expect(env.connectedTo).toEqual([env.analyser]) // never connected to destination

    env.host.advance(60)
    expect(controller.snapshot.frequencyHz).not.toBeNull()
    expect(frequencyToPitch(controller.snapshot.frequencyHz ?? 0).label).toBe('A4')

    const buf = env.getLastBuffer()
    expect(buf).not.toBeNull()

    // Stopping zeroes the reusable audio buffer, stops mic tracks, and closes AudioContext
    controller.stop()
    expect(env.stopSpy).toHaveBeenCalledTimes(1)
    expect(env.closeSpy).toHaveBeenCalledTimes(1)
    expect(buf?.every((v) => v === 0)).toBe(true)

    // Re-start and verify track 'ended' moves cleanly to 'error' with hardware released
    env.ctx.state = 'running'
    await controller.start()
    expect(controller.snapshot.status).toBe('listening')
    env.fireTrackEnded()
    expect(controller.snapshot.status).toBe('error')
    expect(env.stopSpy).toHaveBeenCalledTimes(2)

    // Re-start and verify AudioContext 'suspended' interruption (older WebKit) releases hardware
    env.ctx.state = 'running'
    await controller.start()
    expect(controller.snapshot.status).toBe('listening')
    env.fireCtxState('suspended')
    expect(controller.snapshot.status).toBe('error')
    expect(env.stopSpy).toHaveBeenCalledTimes(3)

    // Re-start and verify visibilitychange hidden stops immediately
    env.ctx.state = 'running'
    await controller.start()
    fakeDoc.setHidden(true)
    expect(controller.snapshot.status).toBe('idle')
    expect(env.stopSpy).toHaveBeenCalledTimes(4)
    controller.dispose()
  })

  it('stops leaked tracks if getUserMedia resolves after stop(), and maps permission/hardware errors cleanly', async () => {
    const wave = synthWaveform(440, 48_000, 4096)
    const env = makeMockTunerEnv(wave, 'running')
    let resolveMedia!: (stream: TunerMediaStreamLike) => void
    const pendingMedia = new Promise<TunerMediaStreamLike>((res) => {
      resolveMedia = res
    })

    const controller = new TunerController({
      getUserMedia: () => pendingMedia,
      createAudioContext: () => env.ctx,
      audioSessionHost: null,
      doc: null,
      win: null,
    })

    const startPromise = controller.start()
    controller.stop()
    resolveMedia(env.stream)
    await startPromise

    expect(env.stopSpy).toHaveBeenCalledTimes(1)
    expect(env.closeSpy).toHaveBeenCalledTimes(1)
    expect(controller.snapshot.status).toBe('idle')
    controller.dispose()

    // Error classification checks
    const makeErrController = (err: Error | null) =>
      new TunerController({
        getUserMedia: err === null ? null : () => Promise.reject(err),
        createAudioContext: () => env.ctx,
        audioSessionHost: null,
        doc: null,
        win: null,
      })

    const unavailable = makeErrController(null)
    await unavailable.start()
    expect(unavailable.snapshot.status).toBe('unavailable')
    unavailable.dispose()

    const denied = makeErrController(
      Object.assign(new Error('denied'), { name: 'NotAllowedError' }),
    )
    await denied.start()
    expect(denied.snapshot.status).toBe('denied')
    denied.dispose()

    const noDevice = makeErrController(Object.assign(new Error('none'), { name: 'NotFoundError' }))
    await noDevice.start()
    expect(noDevice.snapshot.status).toBe('no-device')
    noDevice.dispose()

    const busy = makeErrController(Object.assign(new Error('busy'), { name: 'NotReadableError' }))
    await busy.start()
    expect(busy.snapshot.status).toBe('error')
    busy.dispose()
  })
})

describe('Device-local tuner preset preference', () => {
  it('validates all 5 presets, defaults to chromatic, and excludes perf.tunerPreset from backups', () => {
    expect(PREFERENCE_DEFAULTS['perf.tunerPreset']).toBe('chromatic')
    expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('perf.tunerPreset')).toBe(false)
    for (const id of ['chromatic', 'guitar', 'bass', 'ukulele', 'violin'] as const) {
      expect(PREFERENCE_SCHEMAS['perf.tunerPreset'].safeParse(id).success).toBe(true)
    }
    expect(PREFERENCE_SCHEMAS['perf.tunerPreset'].safeParse('banjo').success).toBe(false)
  })
})
