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
  hasUnsaved(): boolean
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

/** The switch finished and every editor was replaced. */
export function endConfirmedSwitch(): void {
  discarding = false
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
