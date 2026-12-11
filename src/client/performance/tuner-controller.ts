import { setAudioSessionMode, type AudioSessionHost } from './audio-session'
import {
  CHROMATIC_PITCH_BOUNDS,
  PitchSmoother,
  detectPitch,
  recommendedFftSize,
  type PitchBounds,
} from './pitch-detector'

export type TunerStatus =
  'idle' | 'requesting' | 'listening' | 'denied' | 'no-device' | 'unavailable' | 'error'

export interface TunerSnapshot {
  readonly status: TunerStatus
  readonly frequencyHz: number | null
  readonly clarity: number
  readonly rms: number
}

export interface TunerTrackLike {
  stop(): void
  addEventListener?(type: string, listener: EventListener): void
  removeEventListener?(type: string, listener: EventListener): void
}

export interface TunerMediaStreamLike {
  getTracks(): readonly TunerTrackLike[]
}

export interface TunerAnalyserLike {
  fftSize: number
  smoothingTimeConstant: number
  getFloatTimeDomainData(target: Float32Array<ArrayBuffer>): void
  disconnect?(): void
}

export interface TunerSourceNodeLike {
  connect(destination: unknown): unknown
  disconnect?(): void
}

export interface TunerAudioContextLike {
  readonly state: string
  readonly sampleRate: number
  resume(): Promise<void>
  close(): Promise<void>
  createMediaStreamSource(stream: TunerMediaStreamLike): TunerSourceNodeLike
  createAnalyser(): TunerAnalyserLike
  addEventListener?(type: string, listener: EventListener): void
  removeEventListener?(type: string, listener: EventListener): void
}

export interface TunerControllerOptions {
  readonly getUserMedia?:
    ((constraints: MediaStreamConstraints) => Promise<TunerMediaStreamLike>) | null
  readonly createAudioContext?: () => TunerAudioContextLike | null
  readonly audioSessionHost?: AudioSessionHost | null
  readonly nowMs?: () => number
  readonly requestFrame?: (cb: FrameRequestCallback) => number
  readonly cancelFrame?: (id: number) => void
  readonly setTimeoutFn?: (fn: () => void, ms: number) => number
  readonly clearTimeoutFn?: (id: number) => void
  readonly doc?: Document | null
  readonly win?: Window | null
  readonly frameIntervalMs?: number
  readonly resumeTimeoutMs?: number
  readonly smootherWindowSize?: number
  readonly holdMs?: number
}

const DEFAULT_FRAME_INTERVAL_MS = 50
const DEFAULT_RESUME_TIMEOUT_MS = 500

function defaultGetUserMedia():
  ((constraints: MediaStreamConstraints) => Promise<TunerMediaStreamLike>) | null {
  if (typeof navigator === 'undefined') return null
  const mediaDevices = navigator.mediaDevices as MediaDevices | undefined
  if (mediaDevices === undefined || typeof mediaDevices.getUserMedia !== 'function') {
    return null
  }
  return (constraints) => mediaDevices.getUserMedia(constraints)
}

function defaultCreateAudioContext(): TunerAudioContextLike | null {
  if (typeof window === 'undefined' || typeof window.AudioContext !== 'function') {
    return null
  }
  return new window.AudioContext()
}

function classifyMediaError(error: unknown): TunerStatus {
  const name =
    error instanceof Error
      ? error.name
      : typeof error === 'object' &&
          error !== null &&
          'name' in error &&
          typeof error.name === 'string'
        ? error.name
        : ''
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
    return 'denied'
  }
  if (
    name === 'NotFoundError' ||
    name === 'DevicesNotFoundError' ||
    name === 'OverconstrainedError'
  ) {
    return 'no-device'
  }
  return 'error'
}

/**
 * Strictly in-memory offline microphone tuner controller.
 * Never records, never routes mic audio to speakers, never persists samples, and releases every
 * track and AudioContext on stop, dialog close, track loss, page hide, or unmount.
 */
export class TunerController {
  readonly #getUserMedia:
    ((constraints: MediaStreamConstraints) => Promise<TunerMediaStreamLike>) | null
  readonly #createAudioContext: () => TunerAudioContextLike | null
  readonly #audioSessionHost: AudioSessionHost | null
  readonly #nowMs: () => number
  readonly #requestFrame: (cb: FrameRequestCallback) => number
  readonly #cancelFrame: (id: number) => void
  readonly #setTimeoutFn: (fn: () => void, ms: number) => number
  readonly #clearTimeoutFn: (id: number) => void
  readonly #doc: Document | null
  readonly #win: Window | null
  readonly #frameIntervalMs: number
  readonly #resumeTimeoutMs: number
  readonly #smoother: PitchSmoother

  readonly #listeners = new Set<(snapshot: TunerSnapshot) => void>()

  #status: TunerStatus = 'idle'
  #frequencyHz: number | null = null
  #clarity = 0
  #rms = 0
  #bounds: PitchBounds = CHROMATIC_PITCH_BOUNDS

  #sessionGen = 0
  #disposed = false
  #stream: TunerMediaStreamLike | null = null
  #ctx: TunerAudioContextLike | null = null
  #source: TunerSourceNodeLike | null = null
  #analyser: TunerAnalyserLike | null = null
  #buffer: Float32Array<ArrayBuffer> | null = null
  #rafId: number | null = null
  #lastSampleAtMs = -Infinity
  #trackCleanups: (() => void)[] = []
  #ctxStateCleanup: (() => void) | null = null

  constructor(options: TunerControllerOptions = {}) {
    this.#getUserMedia =
      options.getUserMedia !== undefined ? options.getUserMedia : defaultGetUserMedia()
    this.#createAudioContext = options.createAudioContext ?? defaultCreateAudioContext
    this.#audioSessionHost =
      options.audioSessionHost !== undefined
        ? options.audioSessionHost
        : typeof navigator !== 'undefined'
          ? (navigator as Navigator & AudioSessionHost)
          : null
    this.#nowMs = options.nowMs ?? (() => performance.now())
    this.#requestFrame = options.requestFrame ?? ((cb) => window.requestAnimationFrame(cb))
    this.#cancelFrame =
      options.cancelFrame ??
      ((id) => {
        window.cancelAnimationFrame(id)
      })
    this.#setTimeoutFn = options.setTimeoutFn ?? ((fn, ms) => Number(globalThis.setTimeout(fn, ms)))
    this.#clearTimeoutFn =
      options.clearTimeoutFn ??
      ((id) => {
        globalThis.clearTimeout(id)
      })
    this.#doc =
      options.doc !== undefined ? options.doc : typeof document !== 'undefined' ? document : null
    this.#win =
      options.win !== undefined ? options.win : typeof window !== 'undefined' ? window : null
    this.#frameIntervalMs = options.frameIntervalMs ?? DEFAULT_FRAME_INTERVAL_MS
    this.#resumeTimeoutMs = options.resumeTimeoutMs ?? DEFAULT_RESUME_TIMEOUT_MS
    this.#smoother = new PitchSmoother({
      ...(options.smootherWindowSize !== undefined
        ? { windowSize: options.smootherWindowSize }
        : {}),
      ...(options.holdMs !== undefined ? { holdMs: options.holdMs } : {}),
    })

    this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange)
    this.#win?.addEventListener('pagehide', this.#onPageHide)
  }

  get snapshot(): TunerSnapshot {
    return {
      status: this.#status,
      frequencyHz: this.#frequencyHz,
      clarity: this.#clarity,
      rms: this.#rms,
    }
  }

  subscribe(listener: (snapshot: TunerSnapshot) => void): () => void {
    this.#listeners.add(listener)
    listener(this.snapshot)
    return () => {
      this.#listeners.delete(listener)
    }
  }

  setBounds(bounds: PitchBounds): void {
    if (
      bounds.minFreqHz === this.#bounds.minFreqHz &&
      bounds.maxFreqHz === this.#bounds.maxFreqHz
    ) {
      return
    }
    this.#bounds = bounds
    this.#smoother.reset()
    this.#frequencyHz = null
    this.#clarity = 0
    this.#emit()
  }

  async start(): Promise<void> {
    if (this.#disposed) return
    // Re-entrancy guard: ignore double-taps while already requesting or listening.
    if (this.#status === 'requesting' || this.#status === 'listening') return

    const getUserMedia = this.#getUserMedia
    if (getUserMedia === null) {
      this.#setStatus('unavailable')
      return
    }

    const gen = ++this.#sessionGen
    this.#status = 'requesting'
    this.#frequencyHz = null
    this.#clarity = 0
    this.#rms = 0
    this.#smoother.reset()
    this.#emit()

    setAudioSessionMode('auto', this.#audioSessionHost)

    let ctx: TunerAudioContextLike | null = null
    try {
      ctx = this.#createAudioContext()
    } catch {
      if (this.#isStale(gen)) return
      this.#setStatus('error')
      return
    }
    if (ctx === null) {
      if (this.#isStale(gen)) return
      this.#setStatus('unavailable')
      return
    }

    // Attempt synchronous gesture-bound resume before prompting for microphone permission.
    if (ctx.state !== 'running') {
      void this.#resumeBounded(ctx)
    }

    let stream: TunerMediaStreamLike
    try {
      stream = await getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      })
    } catch (error: unknown) {
      this.#safeCloseContext(ctx)
      if (this.#isStale(gen)) return
      this.#setStatus(classifyMediaError(error))
      return
    }

    // Guard against stop()/close()/dispose() occurring while getUserMedia was pending.
    if (this.#isStale(gen)) {
      this.#stopStreamTracks(stream)
      this.#safeCloseContext(ctx)
      return
    }

    // Re-resume AudioContext after OS permission prompt dismisses (critical on iOS Safari).
    if (ctx.state !== 'running') {
      await this.#resumeBounded(ctx)
      if (this.#isStale(gen)) {
        this.#stopStreamTracks(stream)
        this.#safeCloseContext(ctx)
        return
      }
      if (ctx.state !== 'running') {
        this.#stopStreamTracks(stream)
        this.#safeCloseContext(ctx)
        this.#setStatus('error')
        return
      }
    }

    try {
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = recommendedFftSize(ctx.sampleRate)
      analyser.smoothingTimeConstant = 0
      // Strictly in-memory: connect source to AnalyserNode only, never to ctx.destination.
      source.connect(analyser)

      this.#ctx = ctx
      this.#stream = stream
      this.#source = source
      this.#analyser = analyser
      this.#buffer = new Float32Array(
        new ArrayBuffer(analyser.fftSize * Float32Array.BYTES_PER_ELEMENT),
      )
      this.#lastSampleAtMs = -Infinity

      this.#attachStreamLifecycle(stream, ctx, gen)

      this.#status = 'listening'
      this.#emit()
      this.#scheduleFrame(gen)
    } catch {
      this.#stopStreamTracks(stream)
      this.#safeCloseContext(ctx)
      if (!this.#isStale(gen)) {
        this.#setStatus('error')
      }
    }
  }

  #isStale(gen: number): boolean {
    return gen !== this.#sessionGen || this.#disposed
  }

  stop(): void {
    this.#sessionGen++
    this.#teardownHardware()
    this.#smoother.reset()
    this.#frequencyHz = null
    this.#clarity = 0
    this.#rms = 0
    if (this.#status !== 'idle') {
      this.#status = 'idle'
      this.#emit()
    }
  }

  dispose(): void {
    if (this.#disposed) return
    this.#disposed = true
    this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange)
    this.#win?.removeEventListener('pagehide', this.#onPageHide)
    this.#sessionGen++
    this.#teardownHardware()
    this.#smoother.reset()
    this.#listeners.clear()
  }

  #attachStreamLifecycle(
    stream: TunerMediaStreamLike,
    ctx: TunerAudioContextLike,
    gen: number,
  ): void {
    const onLost: EventListener = () => {
      if (gen !== this.#sessionGen || this.#disposed) return
      this.#sessionGen++
      this.#teardownHardware()
      this.#smoother.reset()
      this.#setStatus('error')
    }
    for (const track of stream.getTracks()) {
      track.addEventListener?.('ended', onLost)
      this.#trackCleanups.push(() => {
        track.removeEventListener?.('ended', onLost)
      })
    }
    const onCtxState: EventListener = () => {
      if (gen !== this.#sessionGen || this.#disposed) return
      const state: string = ctx.state
      if (state === 'interrupted' || state === 'suspended' || state === 'closed') {
        this.#sessionGen++
        this.#teardownHardware()
        this.#smoother.reset()
        this.#setStatus('error')
      }
    }
    ctx.addEventListener?.('statechange', onCtxState)
    this.#ctxStateCleanup = () => {
      ctx.removeEventListener?.('statechange', onCtxState)
    }
  }

  #scheduleFrame(gen: number): void {
    if (this.#disposed || gen !== this.#sessionGen || this.#status !== 'listening') return
    this.#rafId = this.#requestFrame(() => {
      this.#rafId = null
      if (this.#disposed || gen !== this.#sessionGen || this.#status !== 'listening') return
      const now = this.#nowMs()
      if (now - this.#lastSampleAtMs >= this.#frameIntervalMs) {
        this.#lastSampleAtMs = now
        this.#processFrame(now)
      }
      this.#scheduleFrame(gen)
    })
  }

  #processFrame(nowMs: number): void {
    const analyser = this.#analyser
    const buffer = this.#buffer
    const ctx = this.#ctx
    if (analyser === null || buffer === null || ctx === null) return

    analyser.getFloatTimeDomainData(buffer)
    const detected = detectPitch(buffer, ctx.sampleRate, this.#bounds)
    const nextFreq = this.#smoother.push(
      detected.status === 'pitch' ? detected.frequencyHz : null,
      nowMs,
    )
    const nextClarity = detected.status === 'pitch' ? detected.clarity : 0
    const changed =
      nextFreq !== this.#frequencyHz ||
      Math.abs(nextClarity - this.#clarity) > 0.02 ||
      Math.abs(detected.rms - this.#rms) > 0.01

    this.#frequencyHz = nextFreq
    this.#clarity = nextClarity
    this.#rms = detected.rms
    if (changed) this.#emit()
  }

  #teardownHardware(): void {
    if (this.#rafId !== null) {
      this.#cancelFrame(this.#rafId)
      this.#rafId = null
    }
    for (const cleanup of this.#trackCleanups) cleanup()
    this.#trackCleanups = []
    if (this.#ctxStateCleanup !== null) {
      this.#ctxStateCleanup()
      this.#ctxStateCleanup = null
    }
    try {
      this.#source?.disconnect?.()
      this.#analyser?.disconnect?.()
    } catch {
      // Ignore disconnect errors on teardown.
    }
    this.#source = null
    this.#analyser = null
    if (this.#stream !== null) {
      this.#stopStreamTracks(this.#stream)
      this.#stream = null
    }
    if (this.#ctx !== null) {
      this.#safeCloseContext(this.#ctx)
      this.#ctx = null
    }
    if (this.#buffer !== null) {
      this.#buffer.fill(0)
      this.#buffer = null
    }
  }

  #stopStreamTracks(stream: TunerMediaStreamLike): void {
    for (const track of stream.getTracks()) {
      try {
        track.stop()
      } catch {
        // Ignore already-stopped track errors.
      }
    }
  }

  #safeCloseContext(ctx: TunerAudioContextLike): void {
    try {
      void ctx.close().catch(() => {})
    } catch {
      // Ignore already-closed AudioContext errors.
    }
  }

  #resumeBounded(ctx: TunerAudioContextLike): Promise<void> {
    return new Promise((resolve) => {
      let done = false
      const timerId = this.#setTimeoutFn(() => {
        if (done) return
        done = true
        resolve()
      }, this.#resumeTimeoutMs)
      try {
        void ctx.resume().then(
          () => {
            if (done) return
            done = true
            this.#clearTimeoutFn(timerId)
            resolve()
          },
          () => {
            if (done) return
            done = true
            this.#clearTimeoutFn(timerId)
            resolve()
          },
        )
      } catch {
        done = true
        this.#clearTimeoutFn(timerId)
        resolve()
      }
    })
  }

  #setStatus(status: TunerStatus): void {
    this.#status = status
    this.#frequencyHz = null
    this.#clarity = 0
    this.#rms = 0
    this.#emit()
  }

  #emit(): void {
    const snap = this.snapshot
    for (const listener of this.#listeners) {
      listener(snap)
    }
  }

  readonly #onVisibilityChange = (): void => {
    if (this.#doc?.visibilityState === 'hidden') {
      this.stop()
    }
  }

  readonly #onPageHide = (): void => {
    this.stop()
  }
}
