import {
  DEFAULT_BPM,
  DEFAULT_TIME_SIGNATURE,
  clampBpm,
  stepAccentOf,
  stepDurationSeconds,
  type StepAccent,
  type TimeSignature,
} from '@/music/light'

import { setAudioSessionMode, type AudioSessionHost } from './audio-session'

export type MetronomeAudioStatus = 'idle' | 'ready' | 'silent-fallback' | 'unavailable'

export interface MetronomeBeatEvent {
  readonly stepSeq: number
  readonly stepIndex: number
  readonly barIndex: number
  readonly accent: StepAccent
  readonly isCountIn: boolean
  readonly countInStep: number | null
  readonly stepsPerBar: number
}

export interface MetronomeSnapshot {
  readonly running: boolean
  readonly bpm: number
  readonly timeSignature: TimeSignature
  readonly clickEnabled: boolean
  readonly audioStatus: MetronomeAudioStatus
  readonly currentBeat: MetronomeBeatEvent | null
}

export interface MetronomeAudioParamLike {
  setValueAtTime(value: number, startTime: number): unknown
  linearRampToValueAtTime(value: number, endTime: number): unknown
  exponentialRampToValueAtTime(value: number, endTime: number): unknown
  cancelScheduledValues?(cancelTime: number): unknown
}

export interface MetronomeGainNodeLike {
  readonly gain: MetronomeAudioParamLike
  connect(destination: unknown): unknown
  disconnect?(): void
}

export interface MetronomeOscillatorNodeLike {
  type: OscillatorType
  readonly frequency: MetronomeAudioParamLike
  onended: ((event: Event) => void) | null
  connect(destination: unknown): unknown
  disconnect?(): void
  start(when?: number): void
  stop(when?: number): void
}

export interface MetronomeAudioContextLike {
  readonly state: string
  readonly currentTime: number
  readonly destination: unknown
  readonly outputLatency?: number
  resume(): Promise<void>
  close(): Promise<void>
  createOscillator(): MetronomeOscillatorNodeLike
  createGain(): MetronomeGainNodeLike
  addEventListener?(type: string, listener: EventListener): void
  removeEventListener?(type: string, listener: EventListener): void
}

export interface StageMetronomeOptions {
  readonly createAudioContext?: () => MetronomeAudioContextLike | null
  readonly audioSessionHost?: AudioSessionHost | null
  readonly nowMs?: () => number
  readonly setIntervalFn?: (fn: () => void, ms: number) => number
  readonly clearIntervalFn?: (id: number) => void
  readonly setTimeoutFn?: (fn: () => void, ms: number) => number
  readonly clearTimeoutFn?: (id: number) => void
  readonly requestFrame?: (cb: FrameRequestCallback) => number
  readonly cancelFrame?: (id: number) => void
  readonly doc?: Document | null
  readonly win?: Window | null
  readonly resumeTimeoutMs?: number
}

interface QueuedVisualBeat {
  readonly beat: MetronomeBeatEvent
  readonly scheduledAtSec: number
  readonly targetAudioSec: number
}

interface ActiveClickNode {
  readonly osc: MetronomeOscillatorNodeLike
  readonly gain: MetronomeGainNodeLike
}

const LOOKAHEAD_MS = 25
const SCHEDULE_AHEAD_SEC = 0.1
const VISUAL_LEAD_SEC = 0.015
const DEFAULT_RESUME_TIMEOUT_MS = 500

const CLICK_RAMP_SEC = 0.002
const CLICK_DECAY_SEC = 0.036
const CLICK_STOP_SEC = 0.04

function defaultCreateAudioContext(): MetronomeAudioContextLike | null {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') {
    return null
  }
  return new window.AudioContext()
}

function clickPitchHz(accent: StepAccent, isCountIn: boolean): number {
  if (isCountIn) return accent === 'downbeat' ? 1320 : 880
  if (accent === 'downbeat') return 1046.5
  if (accent === 'secondary') return 784
  return 659.25
}

function clickPeakGain(accent: StepAccent, isCountIn: boolean): number {
  if (isCountIn) return accent === 'downbeat' ? 0.34 : 0.22
  if (accent === 'downbeat') return 0.34
  if (accent === 'secondary') return 0.22
  return 0.15
}

/**
 * Drift-free Web Audio lookahead metronome with monotonic fallback, 1-bar count-in,
 * compound-meter dotted-quarter feel, and continuous mid-bar clock handoff.
 */
export class StageMetronome {
  readonly #createAudioContext: () => MetronomeAudioContextLike | null
  readonly #audioSessionHost: AudioSessionHost | null
  readonly #nowMs: () => number
  readonly #setIntervalFn: (fn: () => void, ms: number) => number
  readonly #clearIntervalFn: (id: number) => void
  readonly #setTimeoutFn: (fn: () => void, ms: number) => number
  readonly #clearTimeoutFn: (id: number) => void
  readonly #requestFrame: (cb: FrameRequestCallback) => number
  readonly #cancelFrame: (id: number) => void
  readonly #doc: Document | null
  readonly #win: Window | null
  readonly #resumeTimeoutMs: number

  readonly #listeners = new Set<(snapshot: MetronomeSnapshot) => void>()
  readonly #activeNodes = new Set<ActiveClickNode>()

  #ctx: MetronomeAudioContextLike | null = null
  #ctxStateHandler: EventListener | null = null
  #audioOpId = 0

  #running = false
  #disposed = false
  #bpm = DEFAULT_BPM
  #timeSignature: TimeSignature = DEFAULT_TIME_SIGNATURE
  #clickEnabled = false
  #audioStatus: MetronomeAudioStatus = 'idle'
  #currentBeat: MetronomeBeatEvent | null = null

  // Unified musical position state (single source of truth across both clocks).
  #stepIndex = 0
  #barIndex = 1
  #inCountIn = false
  #nextStepSeq = 1
  #lastEmittedSeq = 0

  #clockMode: 'audio' | 'monotonic' = 'monotonic'
  #nextStepAudioSec = 0
  #nextStepMonoMs = 0

  #visualQueue: QueuedVisualBeat[] = []
  #intervalId: number | null = null
  #rafId: number | null = null

  constructor(options: StageMetronomeOptions = {}) {
    this.#createAudioContext = options.createAudioContext ?? defaultCreateAudioContext
    this.#audioSessionHost =
      options.audioSessionHost !== undefined
        ? options.audioSessionHost
        : typeof navigator !== 'undefined'
          ? (navigator as Navigator & AudioSessionHost)
          : null
    this.#nowMs = options.nowMs ?? (() => performance.now())
    this.#setIntervalFn =
      options.setIntervalFn ?? ((fn, ms) => Number(globalThis.setInterval(fn, ms)))
    this.#clearIntervalFn =
      options.clearIntervalFn ??
      ((id) => {
        globalThis.clearInterval(id)
      })
    this.#setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => Number(globalThis.setTimeout(fn, ms)))
    this.#clearTimeoutFn =
      options.clearTimeoutFn ??
      ((id) => {
        globalThis.clearTimeout(id)
      })
    this.#requestFrame = options.requestFrame ?? ((cb) => window.requestAnimationFrame(cb))
    this.#cancelFrame =
      options.cancelFrame ??
      ((id) => {
        window.cancelAnimationFrame(id)
      })
    this.#doc =
      options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null
    this.#win =
      options.win !== undefined ? options.win : typeof window !== 'undefined' ? window : null
    this.#resumeTimeoutMs = options.resumeTimeoutMs ?? DEFAULT_RESUME_TIMEOUT_MS

    this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange)
    this.#win?.addEventListener('pagehide', this.#onPageHide)
  }

  get snapshot(): MetronomeSnapshot {
    return {
      running: this.#running,
      bpm: this.#bpm,
      timeSignature: this.#timeSignature,
      clickEnabled: this.#clickEnabled,
      audioStatus: this.#audioStatus,
      currentBeat: this.#currentBeat,
    }
  }

  subscribe(listener: (snapshot: MetronomeSnapshot) => void): () => void {
    this.#listeners.add(listener)
    listener(this.snapshot)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  setBpm(bpm: number): void {
    const clamped = clampBpm(bpm)
    if (clamped === this.#bpm) return
    this.#bpm = clamped
    if (this.#running) {
      const stepSec = stepDurationSeconds(this.#bpm, this.#timeSignature)
      if (this.#clockMode === 'audio' && this.#ctx !== null) {
        const maxNext = this.#ctx.currentTime + stepSec
        if (this.#nextStepAudioSec > maxNext) this.#nextStepAudioSec = maxNext
      } else {
        const maxNext = this.#nowMs() + stepSec * 1000
        if (this.#nextStepMonoMs > maxNext) this.#nextStepMonoMs = maxNext
      }
    }
    this.#emit()
  }

  setTimeSignature(sig: TimeSignature): void {
    if (
      sig.label === this.#timeSignature.label &&
      sig.stepsPerBar === this.#timeSignature.stepsPerBar
    ) {
      return
    }
    this.#timeSignature = sig
    if (this.#running && this.#clockMode === 'audio') {
      this.#stopActiveNodes()
      this.#switchAudioToMonotonic()
      if (this.#stepIndex >= sig.stepsPerBar) {
        this.#stepIndex = this.#stepIndex % sig.stepsPerBar
      }
      if (this.#clickEnabled && this.#ctx !== null && this.#ctx.state === 'running') {
        this.#switchMonotonicToAudio()
      }
    } else if (this.#stepIndex >= sig.stepsPerBar) {
      this.#stepIndex = this.#stepIndex % sig.stepsPerBar
    }
    this.#emit()
  }

  start(): void {
    this.#startInternal(false)
  }

  startCountIn(): void {
    this.#startInternal(true)
  }

  toggle(): void {
    if (this.#running) this.stop()
    else this.start()
  }

  setClickEnabled(enabled: boolean): void {
    if (this.#disposed) return
    if (enabled === this.#clickEnabled) {
      if (enabled && this.#audioStatus === 'silent-fallback') {
        this.retryAudio()
      }
      return
    }
    this.#clickEnabled = enabled
    if (!enabled) {
      this.#audioOpId++
      this.#stopActiveNodes()
      setAudioSessionMode('auto', this.#audioSessionHost)
      if (this.#running && this.#clockMode === 'audio') {
        this.#switchAudioToMonotonic()
      }
      if (this.#audioStatus !== 'unavailable') {
        this.#audioStatus = 'idle'
      }
      this.#emit()
      return
    }

    setAudioSessionMode('playback', this.#audioSessionHost)
    this.#unlockAudio()
    this.#emit()
  }

  retryAudio(): void {
    if (this.#disposed || !this.#clickEnabled) return
    setAudioSessionMode('playback', this.#audioSessionHost)
    this.#unlockAudio()
    this.#emit()
  }

  stop(): void {
    const hadState = this.#running || this.#currentBeat !== null
    this.#audioOpId++
    this.#running = false
    this.#currentBeat = null
    this.#visualQueue = []
    this.#clearLoops()
    this.#stopActiveNodes()
    setAudioSessionMode('auto', this.#audioSessionHost)
    if (hadState) {
      this.#emit()
    }
  }

  /** Closes cached AudioContext (e.g. after microphone tuner use so iOS resets audio routing). */
  resetAudioContext(): void {
    this.#audioOpId++
    this.#stopActiveNodes()
    if (this.#running && this.#clockMode === 'audio') {
      this.#switchAudioToMonotonic()
    }
    this.#closeContext()
    if (this.#audioStatus === 'ready') {
      this.#audioStatus = 'idle'
    }
    this.#emit()
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange)
    this.#win?.removeEventListener('pagehide', this.#onPageHide)
    this.stop()
    this.#closeContext()
    this.#listeners.clear()
  }

  #startInternal(withCountIn: boolean): void {
    if (this.#disposed) return
    this.#clearLoops()
    this.#stopActiveNodes()
    this.#visualQueue = []

    this.#running = true
    this.#inCountIn = withCountIn
    this.#stepIndex = 0
    this.#barIndex = withCountIn ? 0 : 1
    this.#currentBeat = null

    if (this.#clickEnabled) {
      setAudioSessionMode('playback', this.#audioSessionHost)
      if (this.#ctx !== null && this.#ctx.state === 'running') {
        this.#clockMode = 'audio'
        this.#audioStatus = 'ready'
        this.#nextStepAudioSec = this.#ctx.currentTime
      } else {
        this.#clockMode = 'monotonic'
        this.#nextStepMonoMs = this.#nowMs()
        this.#unlockAudio()
      }
    } else {
      this.#clockMode = 'monotonic'
      this.#nextStepMonoMs = this.#nowMs()
    }

    this.#startLoops()
    this.#tickSchedule()
    this.#drainVisuals()
    this.#emit()
  }

  #unlockAudio(): void {
    const opId = ++this.#audioOpId
    if (this.#ctx !== null && this.#ctx.state === 'closed') {
      this.#closeContext()
    }
    if (this.#ctx === null) {
      let created: MetronomeAudioContextLike | null = null
      try {
        created = this.#createAudioContext()
      } catch {
        this.#audioStatus = 'silent-fallback'
        return
      }
      if (created === null) {
        this.#audioStatus = 'unavailable'
        return
      }
      this.#attachContext(created)
    }

    const ctx = this.#ctx
    if (ctx === null) return

    if (ctx.state === 'running') {
      this.#audioStatus = 'ready'
      if (this.#running && this.#clockMode === 'monotonic') {
        this.#switchMonotonicToAudio()
      }
      return
    }

    let settled = false
    const timerId = this.#setTimeoutFn(() => {
      if (settled || opId !== this.#audioOpId || this.#disposed) return
      settled = true
      if (this.#ctx?.state !== 'running') {
        this.#audioStatus = 'silent-fallback'
        this.#emit()
      }
    }, this.#resumeTimeoutMs)

    let resumePromise: Promise<void>
    try {
      resumePromise = ctx.resume()
    } catch {
      this.#clearTimeoutFn(timerId)
      settled = true
      this.#audioStatus = 'silent-fallback'
      this.#emit()
      return
    }

    void resumePromise.then(
      () => {
        if (settled) return
        settled = true
        this.#clearTimeoutFn(timerId)
        if (opId !== this.#audioOpId || this.#disposed || !this.#clickEnabled) return
        if (this.#ctx !== null && this.#ctx.state === 'running') {
          this.#audioStatus = 'ready'
          if (this.#running && this.#clockMode === 'monotonic') {
            this.#switchMonotonicToAudio()
          }
          this.#emit()
        } else {
          this.#audioStatus = 'silent-fallback'
          this.#emit()
        }
      },
      () => {
        if (settled) return
        settled = true
        this.#clearTimeoutFn(timerId)
        if (opId !== this.#audioOpId || this.#disposed) return
        this.#audioStatus = 'silent-fallback'
        this.#emit()
      },
    )
  }

  #attachContext(ctx: MetronomeAudioContextLike): void {
    this.#ctx = ctx
    const handler: EventListener = () => {
      if (this.#disposed || this.#ctx !== ctx) return
      const state: string = ctx.state
      if (state === 'running') {
        if (this.#clickEnabled) {
          this.#audioStatus = 'ready'
          if (this.#running && this.#clockMode === 'monotonic') {
            this.#switchMonotonicToAudio()
          }
          this.#emit()
        }
      } else if (state === 'suspended' || state === 'interrupted' || state === 'closed') {
        if (this.#clickEnabled && this.#running) {
          this.#stopActiveNodes()
          if (this.#clockMode === 'audio') {
            this.#switchAudioToMonotonic()
          }
          this.#audioStatus = 'silent-fallback'
          this.#emit()
        }
      }
    }
    this.#ctxStateHandler = handler
    ctx.addEventListener?.('statechange', handler)
  }

  #closeContext(): void {
    const ctx = this.#ctx
    if (ctx === null) return
    if (this.#ctxStateHandler !== null) {
      ctx.removeEventListener?.('statechange', this.#ctxStateHandler)
      this.#ctxStateHandler = null
    }
    this.#ctx = null
    try {
      void ctx.close().catch(() => {})
    } catch {
      // Ignore already-closed AudioContext errors during teardown.
    }
  }

  /**
   * Switches from monotonic clock to Web Audio clock mid-bar without resetting or skipping a beat.
   */
  #switchMonotonicToAudio(): void {
    const ctx = this.#ctx
    if (ctx === null || ctx.state !== 'running') return
    const deltaSec = Math.max(0, (this.#nextStepMonoMs - this.#nowMs()) / 1000)
    this.#clockMode = 'audio'
    this.#nextStepAudioSec = ctx.currentTime + deltaSec
    this.#visualQueue = []
    this.#tickSchedule()
  }

  /**
   * Switches from Web Audio clock back to monotonic clock mid-bar, rolling back master musical
   * state to the first unshown lookahead step so zero steps are skipped or doubled.
   */
  #switchAudioToMonotonic(): void {
    const ctx = this.#ctx
    const nowMs = this.#nowMs()
    const currentAudioSec = ctx?.currentTime ?? 0

    // Any queued beat whose audio already began sounding advances visual state once rather than
    // rolling back and re-scheduling; roll back master state to the earliest future audio step.
    const unshown = this.#visualQueue.filter((entry) => entry.beat.stepSeq > this.#lastEmittedSeq)
    let firstFuture: QueuedVisualBeat | undefined
    for (const entry of unshown) {
      if (entry.scheduledAtSec <= currentAudioSec) {
        this.#lastEmittedSeq = entry.beat.stepSeq
        this.#currentBeat = entry.beat
      } else if (firstFuture === undefined) {
        firstFuture = entry
      }
    }

    if (firstFuture !== undefined) {
      const b = firstFuture.beat
      this.#stepIndex = b.stepIndex
      this.#barIndex = b.barIndex
      this.#inCountIn = b.isCountIn
      this.#nextStepSeq = b.stepSeq
      const deltaMs = Math.max(0, (firstFuture.scheduledAtSec - currentAudioSec) * 1000)
      this.#nextStepMonoMs = nowMs + deltaMs
    } else {
      const deltaMs = Math.max(0, (this.#nextStepAudioSec - currentAudioSec) * 1000)
      this.#nextStepMonoMs = nowMs + deltaMs
    }

    this.#visualQueue = []
    this.#clockMode = 'monotonic'
  }

  #startLoops(): void {
    if (this.#intervalId === null) {
      this.#intervalId = this.#setIntervalFn(() => {
        this.#tickSchedule()
      }, LOOKAHEAD_MS)
    }
    this.#scheduleFrame()
  }

  #clearLoops(): void {
    if (this.#intervalId !== null) {
      this.#clearIntervalFn(this.#intervalId)
      this.#intervalId = null
    }
    if (this.#rafId !== null) {
      this.#cancelFrame(this.#rafId)
      this.#rafId = null
    }
  }

  #scheduleFrame(): void {
    if (!this.#running || this.#rafId !== null) return
    this.#rafId = this.#requestFrame(() => {
      this.#rafId = null
      if (!this.#running) return
      if (this.#clockMode === 'monotonic') {
        this.#tickSchedule()
      }
      this.#drainVisuals()
      this.#scheduleFrame()
    })
  }

  #tickSchedule(): void {
    if (!this.#running) return
    const stepSec = stepDurationSeconds(this.#bpm, this.#timeSignature)

    if (this.#clockMode === 'audio' && this.#ctx !== null && this.#ctx.state === 'running') {
      const horizon = this.#ctx.currentTime + SCHEDULE_AHEAD_SEC
      let guard = 0
      while (this.#nextStepAudioSec <= horizon && guard < 16) {
        const beat = this.#consumeStep()
        const scheduledAt = this.#nextStepAudioSec
        const latency =
          typeof this.#ctx.outputLatency === 'number' && Number.isFinite(this.#ctx.outputLatency)
            ? Math.max(0, this.#ctx.outputLatency)
            : 0
        this.#visualQueue.push({
          beat,
          scheduledAtSec: scheduledAt,
          targetAudioSec: scheduledAt + latency,
        })
        this.#nextStepAudioSec += stepSec
        if (this.#clickEnabled && !this.#scheduleOscillator(this.#ctx, beat, scheduledAt)) {
          this.#audioStatus = 'silent-fallback'
          this.#stopActiveNodes()
          this.#switchAudioToMonotonic()
          this.#emit()
          return
        }
        guard++
      }
      return
    }

    // WebKit can flip ctx.state (e.g. 'interrupted') before dispatching 'statechange'; hand off
    // cleanly before running the monotonic loop so a stale #nextStepMonoMs never bursts ahead.
    if (this.#clockMode === 'audio') {
      this.#stopActiveNodes()
      this.#switchAudioToMonotonic()
      if (this.#clickEnabled) {
        this.#audioStatus = 'silent-fallback'
      }
      this.#emit()
    }

    // Monotonic drift-free clock (visual-only or silent fallback).
    const now = this.#nowMs()
    const stepMs = stepSec * 1000
    let emitted = false
    let guard = 0
    while (this.#nextStepMonoMs <= now && guard < 16) {
      const beat = this.#consumeStep()
      if (beat.stepSeq > this.#lastEmittedSeq) {
        this.#lastEmittedSeq = beat.stepSeq
        this.#currentBeat = beat
        emitted = true
      }
      this.#nextStepMonoMs += stepMs
      guard++
    }
    // If the tab froze for several bars, fast-forward cleanly by whole step increments without burst storm.
    if (this.#nextStepMonoMs <= now) {
      const missed = Math.floor((now - this.#nextStepMonoMs) / stepMs) + 1
      this.#nextStepMonoMs += missed * stepMs
    }
    if (emitted) this.#emit()
  }

  #drainVisuals(): void {
    if (!this.#running || this.#clockMode !== 'audio' || this.#ctx === null) return
    const nowAudio = this.#ctx.currentTime + VISUAL_LEAD_SEC
    let emitted = false
    while (this.#visualQueue.length > 0) {
      const head = this.#visualQueue[0]
      if (head === undefined || head.targetAudioSec > nowAudio) break
      this.#visualQueue.shift()
      if (head.beat.stepSeq > this.#lastEmittedSeq) {
        this.#lastEmittedSeq = head.beat.stepSeq
        this.#currentBeat = head.beat
        emitted = true
      }
    }
    if (emitted) this.#emit()
  }

  #consumeStep(): MetronomeBeatEvent {
    const sig = this.#timeSignature
    const stepIndex = this.#stepIndex
    const isCountIn = this.#inCountIn
    const barIndex = this.#barIndex
    const beat: MetronomeBeatEvent = {
      stepSeq: this.#nextStepSeq++,
      stepIndex,
      barIndex,
      accent: stepAccentOf(sig, stepIndex),
      isCountIn,
      countInStep: isCountIn ? stepIndex + 1 : null,
      stepsPerBar: sig.stepsPerBar,
    }

    const nextStep = stepIndex + 1
    if (nextStep >= sig.stepsPerBar) {
      this.#stepIndex = 0
      if (isCountIn) {
        this.#inCountIn = false
        this.#barIndex = 1
      } else {
        this.#barIndex = barIndex + 1
      }
    } else {
      this.#stepIndex = nextStep
    }
    return beat
  }

  #scheduleOscillator(
    ctx: MetronomeAudioContextLike,
    beat: MetronomeBeatEvent,
    whenSec: number,
  ): boolean {
    try {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.type = 'sine'
      osc.frequency.setValueAtTime(clickPitchHz(beat.accent, beat.isCountIn), whenSec)
      const peak = clickPeakGain(beat.accent, beat.isCountIn)
      gain.gain.setValueAtTime(0.0001, whenSec)
      gain.gain.linearRampToValueAtTime(peak, whenSec + CLICK_RAMP_SEC)
      gain.gain.exponentialRampToValueAtTime(0.0001, whenSec + CLICK_DECAY_SEC)

      osc.connect(gain)
      gain.connect(ctx.destination)

      const entry: ActiveClickNode = { osc, gain }
      this.#activeNodes.add(entry)
      osc.onended = () => {
        this.#activeNodes.delete(entry)
        try {
          osc.disconnect?.()
          gain.disconnect?.()
        } catch {
          // Ignore disconnect errors on ended nodes.
        }
      }

      osc.start(whenSec)
      osc.stop(whenSec + CLICK_STOP_SEC)
      return true
    } catch {
      return false
    }
  }

  #stopActiveNodes(): void {
    for (const entry of this.#activeNodes) {
      try {
        entry.osc.onended = null
        entry.osc.stop()
      } catch {
        // Ignore nodes that have already stopped.
      }
      try {
        entry.osc.disconnect?.()
        entry.gain.disconnect?.()
      } catch {
        // Ignore disconnect errors.
      }
    }
    this.#activeNodes.clear()
  }

  #emit(): void {
    const snap = this.snapshot
    for (const listener of this.#listeners) {
      listener(snap)
    }
  }

  readonly #onVisibilityChange = (): void => {
    if (this.#doc?.visibilityState === 'hidden' && this.#running) {
      this.stop()
    }
  }

  readonly #onPageHide = (): void => {
    if (this.#running) {
      this.stop()
    }
  }
}
