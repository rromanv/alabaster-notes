import type { LibrarySession } from '@/db/library/access'

/**
 * Unsaved chart text and account switches (B3 PLAN.md §9.5, §18 AM1–AM2). Every open editor
 * registers here, so the switch dialog can save it first, warn about what couldn't be saved, and
 * keep it from being typed into while a switch runs. When a switch made in another window ends an
 * editor's songbook, its text is kept in this window's memory for that owner only: nothing shows
 * it unless the same account is active again.
 */
export interface OpenEditor {
  /** Saves now; `true` once the latest text is committed. */
  flush(): Promise<boolean>
  /** Whether switching would lose what's on screen: unsaved text, or a chart a conflict holds. */
  hasUnsaved(): boolean
  /** Why: changes typed here, or only a conflict holding a chart stored nowhere else (Opus R6). */
  risk(): 'changes' | 'conflict' | null
  /** The song title, for the dialog's warning. */
  title(): string
  exportCopy(): Promise<void>
  /** Read-only while a confirmed switch runs (§18 AM2). */
  setInert(inert: boolean): void
  /** Bumped by every edit, so a change during the switch can be noticed. */
  generation(): number
}

const editors = new Set<OpenEditor>()
let discarding = false

export function registerEditor(editor: OpenEditor): () => void {
  editors.add(editor)
  // A chart opened while a confirmed switch runs is read-only too (Sol R2): nothing can be typed
  // into it that the warning didn't cover and the switch would then let go.
  if (discarding) editor.setInert(true)
  return () => editors.delete(editor)
}

/** Saves every open editor; `true` when none has unsaved text left. */
export async function flushAll(): Promise<boolean> {
  const results = await Promise.all([...editors].map((editor) => editor.flush()))
  return results.every(Boolean) && unsavedEditors().length === 0
}

export function unsavedEditors(): OpenEditor[] {
  return [...editors].filter((editor) => editor.hasUnsaved())
}

/** The edit counters of every open editor, to compare before and after a switch attempt. */
export function generations(): number[] {
  return [...editors].map((editor) => editor.generation())
}

/**
 * What the switch warning was based on: each open editor, its edits and what's at risk in it. A
 * chart can come to need the warning with nothing typed, as when another window deletes it (Sol R6).
 */
export function checkpoint(): string {
  return JSON.stringify([...editors].map((editor) => [editor.generation(), editor.risk()]))
}

/**
 * The musician confirmed a switch after the warning: editors are read-only until it's done, and
 * their unsaved text is let go rather than kept (it was offered for export). `release` undoes both
 * when the switch didn't happen.
 */
export function beginConfirmedSwitch(): { release(): void } {
  discarding = true
  for (const editor of editors) editor.setInert(true)
  return {
    release() {
      discarding = false
      for (const editor of editors) editor.setInert(false)
    },
  }
}

/** Whether a closing editor's text was let go by a confirmed switch. */
export function isDiscarding(): boolean {
  return discarding
}

/**
 * The switch finished and the outgoing editors are gone: any editor still open is the incoming
 * account's, opened while the switch ran, and becomes writable (Sol R3).
 */
export function endConfirmedSwitch(): void {
  discarding = false
  for (const editor of editors) editor.setInert(false)
}

// Recovery after a switch in another window ----------------------------------------------------

export interface Recovery {
  readonly owner: LibrarySession
  readonly songId: string
  /** `null`: the song had no chart yet. */
  readonly arrangementId: string | null
  /** The `localRev` and text the unsaved text was based on (§18 AM1). */
  readonly baseRev: number | null
  readonly baseText: string | null
  readonly text: string
}

const recoveries = new Map<string, Recovery>()

function keyOf(owner: LibrarySession, songId: string, arrangementId: string | null): string {
  return JSON.stringify([owner.userId, owner.libraryId, songId, arrangementId ?? 'first'])
}

export function keep(recovery: Recovery): void {
  recoveries.set(keyOf(recovery.owner, recovery.songId, recovery.arrangementId), recovery)
}

/** Every text kept for this owner's song, whichever chart it was for. */
export function recoveriesOf(owner: LibrarySession, songId: string): Recovery[] {
  return [...recoveries.values()].filter(
    (found) =>
      found.songId === songId &&
      found.owner.userId === owner.userId &&
      found.owner.libraryId === owner.libraryId,
  )
}

/**
 * The kept text an editor opening this song offers back (§18 AM1): for the chart it opens, for
 * the song before it had a chart, or for one of its charts that's gone since, whatever the
 * address named (Sol R2), so normal navigation still reaches it.
 */
export function recoveryToOffer(
  owner: LibrarySession,
  songId: string,
  chart: { readonly bound: string | null; readonly existing: readonly string[] },
): Recovery | null {
  const { bound, existing } = chart
  return (
    recoveryFor(owner, songId, bound) ??
    (bound === null ? undefined : recoveryFor(owner, songId, null)) ??
    recoveriesOf(owner, songId).find(
      (found) => found.arrangementId !== null && !existing.includes(found.arrangementId),
    ) ??
    null
  )
}

/**
 * What restoring kept text over the open chart means: `unchanged` when it's the same chart at the
 * same revision and text it was based on, so it simply saves; otherwise the chart `changed` or
 * the one it was for was `deleted`, and nothing is written until the musician chooses (§18 AM1).
 */
export function restoreOutcome(
  kept: Recovery,
  bound: string | null,
  stored: { readonly localRev: number; readonly source: string } | null,
  chartCount: number,
): 'unchanged' | 'changed' | 'deleted' {
  if (kept.arrangementId !== null && stored === null) return 'deleted'
  if (kept.arrangementId !== bound) return 'changed'
  if (kept.arrangementId === null) return chartCount === 0 ? 'unchanged' : 'changed'
  return stored !== null && stored.localRev === kept.baseRev && stored.source === kept.baseText
    ? 'unchanged'
    : 'changed'
}

/** The kept text for this owner's chart, if any. Another account never gets it. */
export function recoveryFor(
  owner: LibrarySession,
  songId: string,
  arrangementId: string | null,
): Recovery | undefined {
  const found = recoveries.get(keyOf(owner, songId, arrangementId))
  if (found === undefined) return undefined
  return found.owner.userId === owner.userId && found.owner.libraryId === owner.libraryId
    ? found
    : undefined
}

export function forget(recovery: Recovery): void {
  recoveries.delete(keyOf(recovery.owner, recovery.songId, recovery.arrangementId))
}

/** Test support: a clean slate. */
export function resetUnsaved(): void {
  editors.clear()
  recoveries.clear()
  discarding = false
}
