/**
 * Performance auto-scroll controller (C1 PLAN.md §4, PERF-05). Framework-free with injectable
 * frame scheduling for deterministic tests. Tracks fractional pixels so slow speeds never stall,
 * auto-pauses at bottom or when hidden, and immediately pauses on deliberate manual scroll.
 */
export const SPEED_PX_PER_SEC: readonly number[] = [
  12, // 1
  20, // 2
  30, // 3
  42, // 4
  56, // 5
  72, // 6
  90, // 7
  112, // 8
  138, // 9
  168, // 10
] as const

export interface ScrollableElement {
  scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  addEventListener(type: string, listener: EventListener, options?: AddEventListenerOptions): void
  removeEventListener(type: string, listener: EventListener, options?: EventListenerOptions): void
}

export interface AutoScrollerDeps {
  readonly requestFrame?: (cb: (now: number) => void) => number
  readonly cancelFrame?: (id: number) => void
  readonly doc?: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'>
}

const MAX_DT_MS = 100
export const MIN_DURATION_SCROLL_SECONDS = 30
const MIN_DERIVED_PX_PER_SEC = 2
const MAX_DERIVED_PX_PER_SEC = 400
const MANUAL_SCROLL_KEYS = new Set([
  'ArrowUp',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End',
  ' ',
])

export function speedToPxPerSec(speed: number): number {
  const clamped = Math.min(10, Math.max(1, Math.round(speed)))
  return SPEED_PX_PER_SEC[clamped - 1] ?? 30
}

/**
 * Derives a smooth scroll speed (px/s) from scrollable distance and `{duration}` seconds.
 * Values below `MIN_DURATION_SCROLL_SECONDS` or non-scrollable charts return `0`.
 */
export function durationToPxPerSec(maxScrollTop: number, durationSeconds: number): number {
  if (
    !Number.isFinite(maxScrollTop) ||
    !Number.isFinite(durationSeconds) ||
    maxScrollTop <= 0 ||
    durationSeconds < MIN_DURATION_SCROLL_SECONDS
  ) {
    return 0
  }
  return Math.min(
    MAX_DERIVED_PX_PER_SEC,
    Math.max(MIN_DERIVED_PX_PER_SEC, maxScrollTop / durationSeconds),
  )
}

/** Finds the closest manual speed step (`1..10`) for a given px/s rate. */
export function nearestSpeedStep(pxPerSec: number): number {
  if (!Number.isFinite(pxPerSec) || pxPerSec <= 0) return 3
  let bestStep = 1
  let bestDiff = Math.abs((SPEED_PX_PER_SEC[0] ?? 12) - pxPerSec)
  for (let i = 1; i < SPEED_PX_PER_SEC.length; i += 1) {
    const rate = SPEED_PX_PER_SEC[i]
    if (rate === undefined) continue
    const diff = Math.abs(rate - pxPerSec)
    if (diff < bestDiff) {
      bestDiff = diff
      bestStep = i + 1
    }
  }
  return bestStep
}

export class AutoScroller {
  readonly #raf: (cb: (now: number) => void) => number
  readonly #cancelRaf: (id: number) => void
  readonly #doc: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  > | null
  readonly #listeners = new Set<(running: boolean) => void>()

  #target: ScrollableElement | null = null
  #speed = 3
  #durationSeconds: number | null = null
  #running = false
  #frameId: number | null = null
  #lastTimestamp: number | null = null
  #carry = 0
  #lastProgrammaticTop: number | null = null
  #touchActive = false
  #touchStartY = 0
  #pointerDown = false

  readonly #onWheel: EventListener = () => {
    if (this.#running) this.pause()
  }

  readonly #onTouchStart: EventListener = (event) => {
    const touch = (event as TouchEvent).touches[0]
    if (touch === undefined) return
    this.#touchActive = true
    this.#touchStartY = touch.clientY
  }

  readonly #onTouchMove: EventListener = (event) => {
    if (!this.#running || !this.#touchActive) return
    const touch = (event as TouchEvent).touches[0]
    if (touch !== undefined && Math.abs(touch.clientY - this.#touchStartY) >= 6) {
      this.pause()
    }
  }

  readonly #onTouchEnd: EventListener = () => {
    this.#touchActive = false
  }

  readonly #onPointerDown: EventListener = (event) => {
    const pe = event as PointerEvent
    if (pe.pointerType === 'mouse' || pe.pointerType === 'pen') {
      this.#pointerDown = true
    }
  }

  readonly #onPointerUp: EventListener = () => {
    this.#pointerDown = false
  }

  readonly #onKeyDown: EventListener = (event) => {
    if (!this.#running) return
    const key = (event as KeyboardEvent).key
    if (MANUAL_SCROLL_KEYS.has(key)) this.pause()
  }

  readonly #onScroll: EventListener = () => {
    if (!this.#running || this.#target === null) return
    if (this.#touchActive || this.#pointerDown) {
      this.pause()
      return
    }
    if (
      this.#lastProgrammaticTop !== null &&
      Math.abs(this.#target.scrollTop - this.#lastProgrammaticTop) > 4
    ) {
      this.pause()
    }
  }

  readonly #onVisibilityChange: EventListener = () => {
    if (this.#doc?.visibilityState === 'hidden' && this.#running) {
      this.pause()
    }
  }

  constructor(deps: AutoScrollerDeps = {}) {
    this.#raf =
      deps.requestFrame ??
      ((cb) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : 0))
    this.#cancelRaf =
      deps.cancelFrame ??
      ((id) => {
        if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id)
      })
    this.#doc = deps.doc ?? (typeof document !== 'undefined' ? document : null)
    this.#doc?.addEventListener('visibilitychange', this.#onVisibilityChange)
  }

  get running(): boolean {
    return this.#running
  }

  get speed(): number {
    return this.#speed
  }

  get durationSeconds(): number | null {
    return this.#durationSeconds
  }

  currentPxPerSec(): number {
    if (this.#durationSeconds !== null) {
      if (this.#target === null) return speedToPxPerSec(this.#speed)
      const maxTop = Math.max(0, this.#target.scrollHeight - this.#target.clientHeight)
      return durationToPxPerSec(maxTop, this.#durationSeconds)
    }
    return speedToPxPerSec(this.#speed)
  }

  subscribe(listener: (running: boolean) => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  attach(target: ScrollableElement | null): void {
    if (this.#target === target) return
    this.#detachTarget()
    this.pause()
    this.#target = target
    if (target === null) return
    target.addEventListener('wheel', this.#onWheel, { passive: true })
    target.addEventListener('touchstart', this.#onTouchStart, { passive: true })
    target.addEventListener('touchmove', this.#onTouchMove, { passive: true })
    target.addEventListener('touchend', this.#onTouchEnd, { passive: true })
    target.addEventListener('touchcancel', this.#onTouchEnd, { passive: true })
    target.addEventListener('pointerdown', this.#onPointerDown, { passive: true })
    if (this.#doc !== null) {
      this.#doc.addEventListener('pointerup', this.#onPointerUp, { passive: true })
      this.#doc.addEventListener('pointercancel', this.#onPointerUp, { passive: true })
    } else {
      target.addEventListener('pointerup', this.#onPointerUp, { passive: true })
      target.addEventListener('pointercancel', this.#onPointerUp, { passive: true })
    }
    target.addEventListener('keydown', this.#onKeyDown)
    target.addEventListener('scroll', this.#onScroll, { passive: true })
  }

  setSpeed(speed: number): void {
    this.#speed = Math.min(10, Math.max(1, Math.round(speed)))
  }

  setDurationSeconds(seconds: number | null): void {
    this.#durationSeconds =
      seconds !== null && Number.isFinite(seconds) && seconds >= MIN_DURATION_SCROLL_SECONDS
        ? seconds
        : null
  }

  start(): void {
    if (this.#running || this.#target === null) return
    if (this.#atBottom(this.#target)) return
    this.#touchActive = false
    this.#pointerDown = false
    this.#running = true
    this.#lastTimestamp = null
    this.#carry = 0
    this.#lastProgrammaticTop = this.#target.scrollTop
    this.#emit()
    this.#schedule()
  }

  pause(): void {
    if (this.#frameId !== null) {
      this.#cancelRaf(this.#frameId)
      this.#frameId = null
    }
    this.#lastTimestamp = null
    this.#carry = 0
    this.#lastProgrammaticTop = null
    if (!this.#running) return
    this.#running = false
    this.#emit()
  }

  toggle(): void {
    if (this.#running) this.pause()
    else this.start()
  }

  /** Stops scrolling and returns the chart to the top. */
  reset(): void {
    this.pause()
    if (this.#target !== null) this.#target.scrollTop = 0
  }

  dispose(): void {
    this.pause()
    this.#detachTarget()
    this.#doc?.removeEventListener('visibilitychange', this.#onVisibilityChange)
    this.#listeners.clear()
  }

  #detachTarget(): void {
    const target = this.#target
    if (target === null) return
    target.removeEventListener('wheel', this.#onWheel)
    target.removeEventListener('touchstart', this.#onTouchStart)
    target.removeEventListener('touchmove', this.#onTouchMove)
    target.removeEventListener('touchend', this.#onTouchEnd)
    target.removeEventListener('touchcancel', this.#onTouchEnd)
    target.removeEventListener('pointerdown', this.#onPointerDown)
    if (this.#doc !== null) {
      this.#doc.removeEventListener('pointerup', this.#onPointerUp)
      this.#doc.removeEventListener('pointercancel', this.#onPointerUp)
    } else {
      target.removeEventListener('pointerup', this.#onPointerUp)
      target.removeEventListener('pointercancel', this.#onPointerUp)
    }
    target.removeEventListener('keydown', this.#onKeyDown)
    target.removeEventListener('scroll', this.#onScroll)
    this.#target = null
    this.#touchActive = false
    this.#pointerDown = false
  }

  #atBottom(target: ScrollableElement): boolean {
    return target.scrollTop + target.clientHeight >= target.scrollHeight - 1
  }

  #schedule(): void {
    this.#frameId = this.#raf((now) => {
      this.#frameId = null
      this.#tick(now)
    })
  }

  #tick(now: number): void {
    if (!this.#running || this.#target === null) return
    if (this.#atBottom(this.#target)) {
      this.pause()
      return
    }
    if (this.#lastTimestamp === null) {
      this.#lastTimestamp = now
      this.#schedule()
      return
    }
    const dt = Math.min(MAX_DT_MS, Math.max(0, now - this.#lastTimestamp))
    this.#lastTimestamp = now
    const maxTop = Math.max(0, this.#target.scrollHeight - this.#target.clientHeight)
    const rate =
      this.#durationSeconds !== null
        ? durationToPxPerSec(maxTop, this.#durationSeconds)
        : speedToPxPerSec(this.#speed)
    if (rate <= 0) {
      this.pause()
      return
    }
    const delta = (rate * dt) / 1000 + this.#carry
    const whole = Math.floor(delta)
    this.#carry = delta - whole
    if (whole > 0) {
      const nextTop = Math.min(maxTop, this.#target.scrollTop + whole)
      this.#lastProgrammaticTop = nextTop
      this.#target.scrollTop = nextTop
      if (this.#atBottom(this.#target)) {
        this.pause()
        return
      }
    }
    this.#schedule()
  }

  #emit(): void {
    for (const listener of this.#listeners) listener(this.#running)
  }
}
