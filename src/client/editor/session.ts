import { EditHistory, type StepKind } from './history'

/**
 * One editing session (B3 PLAN.md §2.1): the chart's text, the only copy, with its undo history.
 * Visual and Source are views of it. A view reports what the musician typed with `edit`; every
 * change the app makes (undo, sections, Load Latest, another window) goes through `apply` or
 * `replaceAll`, which also redraws the active view.
 */
export interface SessionView {
  /** Shows `text`, keeping the cursor near `cursor` (a source offset) when one is given. */
  replace(text: string, cursor: number | null): void
}

export type SessionListener = (text: string) => void

export class EditorSession {
  #text: string
  readonly history = new EditHistory()
  readonly #now: () => number
  #view: SessionView | null = null
  readonly #listeners = new Set<SessionListener>()
  /**
   * Read-only while a confirmed account switch runs (§18 AM2): the views refuse input, and here
   * undo, redo and app changes do nothing, so no change gets in after the musician's consent.
   */
  locked = false

  constructor(text: string, now: () => number = () => Date.now()) {
    this.#text = text
    this.#now = now
  }

  get text(): string {
    return this.#text
  }

  attach(view: SessionView): () => void {
    this.#view = view
    // A view opened (a mode switch): the next typing starts a new undo step.
    this.history.breakGroup()
    return () => {
      if (this.#view === view) this.#view = null
    }
  }

  onChange(listener: SessionListener): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  /** What the musician did in the active view; the view already shows it. */
  edit(next: string, kind: StepKind = 'typing'): void {
    if (next === this.#text) return
    if (this.locked) {
      // Nothing goes in while a switch holds the chart (Sol R8): the view shows the text again.
      this.#view?.replace(this.#text, null)
      return
    }
    this.history.record(this.#text, next, kind, this.#now())
    this.#set(next)
  }

  /** A change made by the app (a section command, a palette action in a view that can't). */
  apply(next: string, cursor: number | null = null): void {
    if (this.locked || next === this.#text) return
    this.history.record(this.#text, next, 'command', this.#now())
    this.#set(next)
    this.#view?.replace(next, cursor)
  }

  /** Another window's version, or Load Latest: a history barrier (§8). */
  replaceAll(next: string): void {
    this.history.barrier()
    if (next === this.#text) return
    this.#set(next)
    this.#view?.replace(next, null)
  }

  undo(): boolean {
    if (this.locked) return false
    const restored = this.history.undo(this.#text, this.#now())
    if (restored === null) return false
    this.#set(restored.text)
    this.#view?.replace(restored.text, restored.cursor)
    return true
  }

  redo(): boolean {
    if (this.locked) return false
    const restored = this.history.redo(this.#text, this.#now())
    if (restored === null) return false
    this.#set(restored.text)
    this.#view?.replace(restored.text, restored.cursor)
    return true
  }

  #set(next: string): void {
    this.#text = next
    for (const listener of this.#listeners) listener(next)
  }
}
