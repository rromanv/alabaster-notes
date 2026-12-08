import type { ChartTarget, SavedChart } from '@/db/library/operations'
import type { WriteResult } from '@/db/library/writes'

/**
 * Autosave for one editing session (B3 PLAN.md §9.2, EDT-07, SYN-01). Pure: the write, the
 * storage state and the clock are injected. Nothing is called saved until a write returned `ok`
 * and the text on screen still equals what it wrote.
 */
export type AutosaveState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'unsaved' }
  | { readonly kind: 'saving' }
  | { readonly kind: 'saved' }
  | { readonly kind: 'failed'; readonly reason: 'failed' | 'storage-full' | 'invalid' }
  | { readonly kind: 'switched' }
  | { readonly kind: 'changed' }

export interface Timers {
  set(run: () => void, ms: number): unknown
  clear(handle: unknown): void
}

export interface AutosaveDeps {
  save(text: string, target: ChartTarget): Promise<WriteResult<SavedChart>>
  /** Whether the songbook can be written now (its handle is open). */
  isOpen(): boolean
  /** Calls back when the songbook opens again; returns an unsubscribe. */
  onOpen(listener: () => void): () => void
  readonly timers: Timers
  onState(state: AutosaveState): void
  /** After every committed write (the editor's new baseline). */
  onSaved?(saved: SavedChart, text: string): void
  /**
   * The stored chart now, read after a write is refused as `changed`: when only its name changed
   * (§18 AM9), the write goes again on the new revision instead of pausing.
   */
  reread?(
    arrangementId: string,
  ): Promise<{ readonly localRev: number; readonly source: string } | null>
}

export const DEBOUNCE_MS = 800
export const MAX_WAIT_MS = 5000
export const RETRY_MS = [2000, 5000, 15_000] as const
/** How long a closed songbook is waited for before the musician is told (§9.2). */
export const CLOSED_NOTICE_MS = 15_000
/** How long `flush()` waits for a closed songbook to open (§18 AM2). */
export const FLUSH_WAIT_MS = 5000

export interface Baseline {
  readonly target: ChartTarget
  /** The text stored for `target`, or `null` when the song has no chart yet. */
  readonly savedText: string | null
  /** What "nothing to save" means: the saved text, or the prefilled text of a new chart. */
  readonly cleanText: string
}

interface Expected {
  readonly arrangementId: string | null
  readonly rev: number
  readonly text: string
}

export class Autosave {
  readonly #deps: AutosaveDeps
  #target: ChartTarget
  #savedText: string | null
  #cleanText: string
  #text: string
  #state: AutosaveState = { kind: 'idle' }
  #everSaved = false
  #inFlight: Promise<void> | null = null
  #debounce: unknown = null
  #maxWait: unknown = null
  #retry: unknown = null
  #retries = 0
  #closedNotice: unknown = null
  #unsubscribeOpen: (() => void) | null = null
  #paused = false
  #disposed = false
  /** Writes started or finished by this session, to recognise them in live reads (§9.2). */
  #expected: Expected[] = []
  #waiters: (() => void)[] = []
  /** Bumped by every new baseline: a write started before it can't change this session's state. */
  #epoch = 0
  /** Whether the last write that finished committed, or can simply go again. */
  #lastOk = true
  /**
   * Paused only because a write was refused, before anything said why: a later read that shows
   * only a rename resumes it. A pause the editor asks for (a conflict) never sets this.
   */
  #refused = false

  constructor(deps: AutosaveDeps, baseline: Baseline) {
    this.#deps = deps
    this.#target = baseline.target
    this.#savedText = baseline.savedText
    this.#cleanText = baseline.cleanText
    this.#text = baseline.cleanText
  }

  get state(): AutosaveState {
    return this.#state
  }

  get target(): ChartTarget {
    return this.#target
  }

  get savedText(): string | null {
    return this.#savedText
  }

  /** Whether the text on screen differs from what's stored. */
  get hasUnsaved(): boolean {
    return this.#dirty()
  }

  /**
   * Whether anything is still on its way to storage: unsaved text, or a write in flight. A write in
   * flight can replace the baseline, so text that matches the baseline isn't settled yet (Sol R1).
   */
  get pending(): boolean {
    return this.#dirty() || this.#inFlight !== null
  }

  /** Read as a call: the text can change during any `await`. */
  #dirty(): boolean {
    return this.#text !== this.#cleanText
  }

  /** The session's text changed. */
  edit(text: string): void {
    if (this.#disposed) return
    this.#text = text
    if (this.#state.kind === 'switched') return
    if (this.#paused) {
      // Nothing is written while held or paused, and the status still tells the truth (Sol R4).
      if (['idle', 'saved', 'unsaved'].includes(this.#state.kind)) this.#showHeld()
      return
    }
    if (!this.#dirty()) {
      this.#cancelTimers()
      if (this.#inFlight === null) this.#set(this.#everSaved ? { kind: 'saved' } : { kind: 'idle' })
      return
    }
    if (this.#inFlight === null) this.#set({ kind: 'unsaved' })
    this.#schedule()
  }

  /**
   * Saves now. Resolves `true` only once the latest text is committed (§18 AM2): any other
   * outcome, or a closed songbook that doesn't open within `FLUSH_WAIT_MS`, resolves `false`.
   */
  async flush(): Promise<boolean> {
    // Drains: text typed while a write ran is written next, until a write fails or all is stored.
    for (;;) {
      if (this.#disposed || this.#state.kind === 'switched') return false
      if (this.#inFlight !== null) {
        await this.#settle()
        if (!this.#lastOk) return false
        continue
      }
      if (!this.#dirty()) return true
      if (this.#paused) return false
      this.#cancelTimers()
      if (!this.#deps.isOpen()) {
        // Arm the reopen listener and closed-storage notice independently of this caller's 5 s
        // wait, so a timed-out flush still saves once storage recovers (Astra R13).
        this.#waitClosed()
        const opened = await this.#waitForOpen(FLUSH_WAIT_MS)
        if (!opened || !this.#lastOk) return false
        // Re-check state after awaiting reopen: the open listener may already have started saving.
        continue
      }
      await this.#runNow()
      if (!this.#lastOk) return false
    }
  }

  /**
   * Stops writing to the current chart and waits for a write already started (Save as New
   * Arrangement, Sol R1): nothing typed meanwhile reaches the original. `resume` undoes it.
   */
  async hold(): Promise<void> {
    this.#paused = true
    this.#cancelTimers()
    this.#cancelRetry()
    while (this.#inFlight !== null) await this.#inFlight
  }

  /** Writes again after a `hold` that didn't lead to a new baseline. */
  resume(): void {
    if (this.#disposed || this.#state.kind === 'switched') return
    this.#paused = false
    this.edit(this.#text)
  }

  /** No write in flight (read through a method: a write can finish during any `await`). */
  #idle(): boolean {
    return this.#inFlight === null
  }

  #stopped(): boolean {
    return this.#disposed || this.#paused || this.#state.kind === 'switched'
  }

  /** The musician pressed Try Again. */
  retry(): void {
    if (this.#disposed || this.#paused || !this.#dirty()) return
    this.#retries = 0
    this.#cancelRetry()
    void this.#runNow()
  }

  /**
   * A live read of the arrangement. Returns `own` for this session's writes (whichever order the
   * read and the write's promise arrive in), `same` when only something other than the chart
   * changed (a rename, §18 AM9), and `other` for another window's chart.
   */
  classify(record: {
    readonly id: string
    readonly localRev: number
    readonly source: string
  }): 'own' | 'same' | 'other' | 'older' {
    const target = this.#target
    // This window's write, read as it landed, or with a rename on top before its own result
    // arrived (Opus R2); once it has, a rename on top reads as `same` and moves the baseline.
    const unconfirmed = (rev: number) => target.kind !== 'arrangement' || rev > target.rev
    const known = this.#expected.find(
      (entry) =>
        (entry.arrangementId === null || entry.arrangementId === record.id) &&
        entry.text === record.source &&
        (entry.rev === record.localRev || (entry.rev < record.localRev && unconfirmed(entry.rev))),
    )
    if (known !== undefined) return 'own'
    if (target.kind === 'arrangement' && record.localRev <= target.rev) return 'older'
    if (this.#savedText !== null && record.source === this.#savedText) return 'same'
    return 'other'
  }

  /** Moves the baseline to a newer record of the same chart (a rename elsewhere, §18 AM9). */
  advance(id: string, rev: number): void {
    if (this.#target.kind === 'arrangement' && this.#target.id === id && rev > this.#target.rev) {
      this.#target = { kind: 'arrangement', id, rev }
      // A write refused for this revision alone goes again on the new one.
      if (this.#refused && this.#paused && !this.#disposed) {
        this.#refused = false
        this.#paused = false
        this.edit(this.#text)
      }
    }
  }

  /** Another window changed the chart: autosave stops until the musician chooses (§9.4). */
  pause(): void {
    this.#refused = false
    this.#paused = true
    this.#cancelTimers()
    this.#cancelRetry()
    this.#set({ kind: 'changed' })
  }

  get paused(): boolean {
    return this.#paused
  }

  /**
   * A new baseline: the latest version loaded, or the session moved to a new arrangement. The
   * text on screen is `text`; it saves if it differs from the new baseline.
   */
  rebase(baseline: Baseline, text: string): void {
    this.#epoch += 1
    this.#cancelTimers()
    this.#paused = false
    this.#refused = false
    this.#lastOk = true
    this.#target = baseline.target
    this.#savedText = baseline.savedText
    this.#cleanText = baseline.cleanText
    this.#expected = []
    this.#retries = 0
    this.#cancelRetry()
    // The text it now starts from is stored, so "Saved" is true of it.
    if (baseline.savedText !== null) this.#everSaved = true
    this.#set(this.#everSaved ? { kind: 'saved' } : { kind: 'idle' })
    this.edit(text)
  }

  /** Another account's songbook is active: nothing more is saved here (§9.5). */
  switched(): void {
    this.#epoch += 1
    this.#cancelTimers()
    this.#cancelRetry()
    this.#set({ kind: 'switched' })
  }

  dispose(): void {
    this.#epoch += 1
    this.#disposed = true
    this.#cancelTimers()
    this.#cancelRetry()
    this.#unsubscribeOpen?.()
    this.#unsubscribeOpen = null
    for (const wake of this.#waiters.splice(0)) wake()
  }

  // Internals -----------------------------------------------------------------------------------

  #set(state: AutosaveState): void {
    this.#state = state
    this.#deps.onState(state)
  }

  #schedule(): void {
    const { timers } = this.#deps
    if (this.#debounce !== null) timers.clear(this.#debounce)
    this.#debounce = timers.set(() => {
      this.#debounce = null
      void this.#runNow()
    }, DEBOUNCE_MS)
    this.#maxWait ??= timers.set(() => {
      this.#maxWait = null
      void this.#runNow()
    }, MAX_WAIT_MS)
  }

  #cancelTimers(): void {
    const { timers } = this.#deps
    if (this.#debounce !== null) timers.clear(this.#debounce)
    if (this.#maxWait !== null) timers.clear(this.#maxWait)
    this.#debounce = null
    this.#maxWait = null
  }

  #cancelRetry(): void {
    const { timers } = this.#deps
    if (this.#retry !== null) timers.clear(this.#retry)
    if (this.#closedNotice !== null) timers.clear(this.#closedNotice)
    this.#retry = null
    this.#closedNotice = null
    this.#unsubscribeOpen?.()
    this.#unsubscribeOpen = null
  }

  /** Resolves once the save in flight (and any it queued) has finished. */
  async #settle(): Promise<boolean> {
    while (this.#inFlight !== null) await this.#inFlight
    return !this.#dirty()
  }

  async #runNow(): Promise<void> {
    if (this.#stopped()) return
    this.#cancelTimers()
    if (this.#inFlight !== null) {
      // The edit is saved right after the one in flight, with the latest text.
      await this.#inFlight
      if (this.#dirty() && this.#idle()) await this.#runNow()
      return
    }
    if (!this.#dirty()) return
    this.#cancelRetry()
    const text = this.#text
    const target = this.#target
    const epoch = this.#epoch
    this.#expected.push({
      arrangementId: target.kind === 'arrangement' ? target.id : null,
      rev: target.kind === 'arrangement' ? target.rev + 1 : 1,
      text,
    })
    this.#set({ kind: 'saving' })
    const run: Promise<void> = this.#deps.save(text, target).then(async (result) => {
      if (result.kind === 'changed') await this.#reconcile(target, epoch)
      if (this.#inFlight === run) this.#inFlight = null
      // A new baseline came while this write ran: its result belongs to the old one (Neon R1),
      // and says nothing about saves from the new one (Neon R2).
      if (epoch !== this.#epoch) return
      this.#lastOk = result.kind === 'ok'
      this.#outcome(result, text, target)
    })
    this.#inFlight = run
    await run
  }

  /** After a refused write: if the stored chart differs only by its name, move to its revision. */
  async #reconcile(used: ChartTarget, epoch: number): Promise<void> {
    if (used.kind !== 'arrangement' || this.#deps.reread === undefined) return
    if (this.#advancedSince(used)) return
    const latest = await this.#deps.reread(used.id).catch(() => null)
    if (latest === null || epoch !== this.#epoch) return
    if (this.#savedText !== null && latest.source === this.#savedText) {
      this.advance(used.id, latest.localRev)
    }
  }

  #outcome(result: WriteResult<SavedChart>, text: string, used: ChartTarget): void {
    if (this.#disposed) return
    if (result.kind === 'ok') {
      this.#retries = 0
      this.#cancelRetry()
      this.#everSaved = true
      this.#target = { kind: 'arrangement', id: result.value.arrangementId, rev: result.value.rev }
      this.#savedText = text
      this.#cleanText = text
      this.#expected = this.#expected.filter((entry) => entry.rev >= result.value.rev)
      this.#deps.onSaved?.(result.value, text)
      if (this.#paused) {
        // A write that landed during a hold: it's stored, and nothing more is written yet.
        if (this.#state.kind === 'saving') this.#showHeld()
        return
      }
      if (this.#dirty()) {
        this.#set({ kind: 'unsaved' })
        this.#schedule()
      } else {
        this.#set({ kind: 'saved' })
      }
      return
    }
    this.#expected = this.#expected.filter((entry) => entry.text !== text)
    switch (result.kind) {
      case 'changed':
        // A rename read while this write was out moved the baseline past the revision it used
        // (§18 AM9): it was refused for that alone, so it goes again on the new one.
        if (this.#advancedSince(used)) {
          // Not a failure: `flush()` carries on with the next write.
          this.#lastOk = true
          if (this.#dirty()) {
            this.#set({ kind: 'unsaved' })
            this.#schedule()
          } else {
            this.#set(this.#everSaved ? { kind: 'saved' } : { kind: 'idle' })
          }
          return
        }
        this.#refuse()
        return
      case 'stale':
        if (result.reason === 'switched') this.switched()
        else this.#waitClosed()
        return
      case 'storage-full':
      case 'invalid':
        this.#cancelRetry()
        this.#set({ kind: 'failed', reason: result.kind })
        return
      case 'failed':
        this.#cancelRetry()
        this.#set({ kind: 'failed', reason: 'failed' })
        this.#scheduleRetry()
        return
    }
  }

  /** The status while nothing is written: unsaved text says so; otherwise what's stored stands. */
  #showHeld(): void {
    if (this.#dirty()) this.#set({ kind: 'unsaved' })
    else if (this.#inFlight === null)
      this.#set(this.#everSaved ? { kind: 'saved' } : { kind: 'idle' })
  }

  /** Paused until something says why; if nothing else had paused it, a rename can resume it. */
  #refuse(): void {
    const pausedBefore = this.#paused
    this.pause()
    this.#refused = !pausedBefore
  }

  #advancedSince(used: ChartTarget): boolean {
    const now = this.#target
    return (
      used.kind === 'arrangement' &&
      now.kind === 'arrangement' &&
      now.id === used.id &&
      now.rev > used.rev
    )
  }

  #scheduleRetry(): void {
    const delay = RETRY_MS[this.#retries]
    if (delay === undefined) return
    this.#retries += 1
    this.#retry = this.#deps.timers.set(() => {
      this.#retry = null
      void this.#runNow()
    }, delay)
  }

  /** The songbook is briefly closed: stay unsaved and save as soon as it opens (§9.2). */
  #waitClosed(): void {
    this.#set({ kind: 'unsaved' })
    this.#unsubscribeOpen?.()
    this.#unsubscribeOpen = this.#deps.onOpen(() => {
      this.#cancelRetry()
      void this.#runNow()
    })
    this.#closedNotice ??= this.#deps.timers.set(() => {
      this.#closedNotice = null
      if (this.#dirty() && this.#state.kind === 'unsaved') {
        this.#set({ kind: 'failed', reason: 'failed' })
      }
    }, CLOSED_NOTICE_MS)
  }

  #waitForOpen(ms: number): Promise<boolean> {
    if (this.#deps.isOpen()) return Promise.resolve(true)
    return new Promise((resolve) => {
      let done = false
      const finish = (value: boolean): void => {
        if (done) return
        done = true
        unsubscribe()
        this.#deps.timers.clear(timer)
        resolve(value)
      }
      const unsubscribe = this.#deps.onOpen(() => {
        finish(true)
      })
      const timer = this.#deps.timers.set(() => {
        finish(false)
      }, ms)
      this.#waiters.push(() => {
        finish(false)
      })
    })
  }
}
