/**
 * Undo and redo for one editing session, across Visual and Source (B3 PLAN.md §8). Entries are
 * text changes, never snapshots. Typing merges into one step until a pause, an edit somewhere
 * else, or a mode switch; every other change is its own step. Another window's version and Load
 * Latest are barriers: undo never reaches past them, so it can't bring back a version the
 * musician didn't choose (§8, Opus Round 1).
 */
export interface TextChange {
  /** Offset in the text before the change. */
  readonly from: number
  readonly removed: string
  readonly inserted: string
}

export type StepKind = 'typing' | 'command'

export interface Restored {
  readonly text: string
  /** Where the cursor goes: the end of the restored change. */
  readonly cursor: number
}

interface Entry {
  readonly change: TextChange
  readonly kind: StepKind
  readonly at: number
}

export const MERGE_PAUSE_MS = 1000
export const MAX_STEPS = 500
export const MAX_STORED_UNITS = 2_000_000

/** The smallest single change from `before` to `after` (common prefix and suffix kept). */
export function diffText(before: string, after: string): TextChange | null {
  if (before === after) return null
  const limit = Math.min(before.length, after.length)
  let start = 0
  while (start < limit && before.charCodeAt(start) === after.charCodeAt(start)) start += 1
  let end = 0
  while (
    end < limit - start &&
    before.charCodeAt(before.length - 1 - end) === after.charCodeAt(after.length - 1 - end)
  ) {
    end += 1
  }
  return {
    from: start,
    removed: before.slice(start, before.length - end),
    inserted: after.slice(start, after.length - end),
  }
}

export function applyChange(text: string, change: TextChange): string {
  return (
    text.slice(0, change.from) + change.inserted + text.slice(change.from + change.removed.length)
  )
}

export function invertChange(change: TextChange): TextChange {
  return { from: change.from, removed: change.inserted, inserted: change.removed }
}

const size = (change: TextChange): number => change.removed.length + change.inserted.length

export class EditHistory {
  #undo: Entry[] = []
  #redo: Entry[] = []
  #stored = 0
  #grouping = true

  get canUndo(): boolean {
    return this.#undo.length > 0
  }

  get canRedo(): boolean {
    return this.#redo.length > 0
  }

  /** Records `before` → `after`. Typing within a pause, next to the last step, merges into it. */
  record(before: string, after: string, kind: StepKind, now: number): void {
    const change = diffText(before, after)
    if (change === null) return
    this.#clearRedo()
    const last = this.#undo.at(-1)
    if (
      this.#grouping &&
      kind === 'typing' &&
      last?.kind === 'typing' &&
      now - last.at < MERGE_PAUSE_MS &&
      change.from <= last.change.from + last.change.inserted.length &&
      change.from + change.removed.length >= last.change.from
    ) {
      this.#undo.pop()
      this.#stored -= size(last.change)
      this.#push({ change: merge(last.change, change, before), kind, at: now })
    } else {
      this.#push({ change, kind, at: now })
    }
    this.#grouping = true
  }

  /** The next typing starts a new step (a mode switch, a cursor jump). */
  breakGroup(): void {
    this.#grouping = false
  }

  /** Another window's version or Load Latest: nothing before it can be undone or redone. */
  barrier(): void {
    this.#undo = []
    this.#redo = []
    this.#stored = 0
  }

  undo(text: string, now: number): Restored | null {
    const entry = this.#undo.pop()
    if (entry === undefined) return null
    this.#stored -= size(entry.change)
    const back = invertChange(entry.change)
    this.#redo.push({ change: entry.change, kind: entry.kind, at: now })
    this.#grouping = false
    return { text: applyChange(text, back), cursor: back.from + back.inserted.length }
  }

  redo(text: string, now: number): Restored | null {
    const entry = this.#redo.pop()
    if (entry === undefined) return null
    this.#push({ change: entry.change, kind: entry.kind, at: now })
    this.#grouping = false
    return {
      text: applyChange(text, entry.change),
      cursor: entry.change.from + entry.change.inserted.length,
    }
  }

  #push(entry: Entry): void {
    this.#undo.push(entry)
    this.#stored += size(entry.change)
    while (
      this.#undo.length > MAX_STEPS ||
      (this.#stored > MAX_STORED_UNITS && this.#undo.length > 1)
    ) {
      const dropped = this.#undo.shift()
      if (dropped !== undefined) this.#stored -= size(dropped.change)
    }
  }

  #clearRedo(): void {
    this.#redo = []
  }
}

/**
 * One change equal to `first` then `second`. `middle` is the text between them (after `first`,
 * before `second`); the two touch or overlap, as `record` checks.
 */
function merge(first: TextChange, second: TextChange, middle: string): TextChange {
  const start = Math.min(first.from, second.from)
  const firstEnd = first.from + first.inserted.length
  const end = Math.max(firstEnd, second.from + second.removed.length)
  // What the merged range held before `first`: `middle`'s range with `first` undone.
  const removed = middle.slice(start, first.from) + first.removed + middle.slice(firstEnd, end)
  const after = applyChange(middle, second)
  const inserted = after.slice(start, end + second.inserted.length - second.removed.length)
  return { from: start, removed, inserted }
}
