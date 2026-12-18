import { shallowRef, toRaw, watch } from 'vue'

import type { UnresolvedDraftInput } from '@/backup/archive'
import type { FormInput } from '@/backup/forms'
import type { LibrarySession } from '@/db/library/access'
import type { ReplicaOwner } from '@/db/library/commands'
import type { WriteDeps } from '@/db/library/operations'
import type { FormCapture } from './form-origin'

export interface EditorDraftSnapshot {
  readonly owner: LibrarySession
  readonly kind: 'unsaved' | 'conflict'
  readonly songId: string
  readonly songTitle: string
  readonly arrangementId: string | null
  readonly arrangementName?: string | null
  readonly baseText?: string | null
  readonly baseRev?: number | null
  readonly text: string
}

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
  /** False when this draft could not be handed to the browser. */
  exportCopy(): Promise<boolean>
  /** Read-only while a confirmed switch runs (§18 AM2). */
  setInert(inert: boolean): void
  /** Bumped by every edit, so a change during the switch can be noticed. */
  generation(): number
  /**
   * Whether the chart on screen is still stored as it was read, read from storage now: another
   * window may have deleted or replaced it without this one hearing yet (Sol R7).
   */
  stored(): Promise<boolean>
  /** Returns the live unsaved/conflicted draft for full backup export, or `null` when clean. */
  draftSnapshot?(): EditorDraftSnapshot | null
}

const editors = new Set<OpenEditor>()
interface DirtyForm {
  isDirty: () => boolean
  capture?: () => FormCapture | null
}
const dirtyForms = new Set<DirtyForm>()
let draftGeneration = 0
let editorGeneration = 0
/** What a confirmed switch may let go of: each open editor as the warning showed it (Sol R7). */
let consent: ReadonlyMap<OpenEditor, string> | null = null
/** Whether an Update Ready refresh hold is active (separate from switch consent, C1 AM2). */
let updateHoldToken: symbol | null = null
/** Whether the page is suspended in BFCache awaiting lock/ownership recheck (C2 Sol R2 #1). */
let pageSuspendedHold = false
/** Whether a confirmed switch is running, for every switch dialog to wait on (Sol R8). */
const running = shallowRef(false)

function stateOf(editor: OpenEditor): string {
  return JSON.stringify([editor.generation(), editor.risk()])
}

function anyHoldActive(): boolean {
  return consent !== null || updateHoldToken !== null || pageSuspendedHold
}

/** Keeps open editors read-only across persisted `pagehide` until `pageshow` rechecks ownership. */
export function setPageSuspended(suspended: boolean): void {
  if (pageSuspendedHold === suspended) return
  pageSuspendedHold = suspended
  const inert = anyHoldActive()
  for (const editor of editors) editor.setInert(inert)
}

/** True while the page is gated across BFCache suspension until ownership is re-verified. */
export function isPageSuspended(): boolean {
  return pageSuspendedHold
}

export function registerEditor(editor: OpenEditor): () => void {
  editors.add(editor)
  editorGeneration++
  // A chart opened while a confirmed switch or update hold runs is read-only too (Sol R2, C1 AM2).
  if (anyHoldActive()) editor.setInert(true)
  return () => {
    if (editors.delete(editor)) editorGeneration++
  }
}

/** Synchronous observation catches edits and reverts in one tick. Only a counter,
 * never the draft itself, enters a destructive consent token. */
export function registerDirtyForm(
  isDirty: () => boolean,
  content: () => unknown = isDirty,
  capture?: () => FormCapture | null,
): () => void {
  const registration = { isDirty, capture }
  dirtyForms.add(registration)
  if (isDirty()) draftGeneration++
  const stop = watch(
    () => (isDirty() ? content() : null),
    () => {
      draftGeneration++
    },
    { deep: true, flush: 'sync' },
  )
  return () => {
    stop()
    if (dirtyForms.delete(registration) && isDirty()) draftGeneration++
  }
}

export function hasDirtyForms(): boolean {
  for (const form of dirtyForms) {
    if (form.isDirty()) return true
  }
  return false
}

export async function snapshotDirtyForms(deps: WriteDeps, owner: ReplicaOwner) {
  const generation = draftGeneration
  const captures: FormCapture[] = []
  for (const registration of dirtyForms) {
    if (!registration.isDirty()) continue
    const capture = registration.capture?.()
    if (!capture) return null
    captures.push(capture)
  }
  for (const owns of new Set(captures.map((capture) => capture.owns))) {
    if (!(await owns(deps, owner)) || draftGeneration !== generation) return null
  }
  const forms: FormInput[] = []
  for (const capture of captures) {
    const form = capture.read()
    if (!form) return null
    forms.push(form)
  }
  return generation === draftGeneration ? forms : null
}

/** True when any unrestored draft sits only in memory (C1 AM2); exposes zero owner/content data. */
export function hasRecoveries(): boolean {
  return recoveries.size > 0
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
  return JSON.stringify([editorGeneration, draftGeneration, [...editors].map(stateOf)])
}

export interface ConfirmedSwitch {
  /** Whether every open chart is still as the warning showed it. */
  stillAsShown(): Promise<boolean>
  /**
   * The switch is over, whether it happened or not: the editors still open become writable.
   * After a switch they're the incoming account's, opened while it ran (Sol R3).
   */
  release(): void
}

/** Whether a confirmed switch is running: no other can be confirmed until it ends (Sol R8). */
export function confirmedSwitchRunning(): boolean {
  return running.value
}

/**
 * The musician confirmed a switch after the warning: editors are read-only until it's done, and
 * what the warning showed is let go rather than kept (it was offered for export). Consent covers
 * that and nothing else (Sol R7): `stillAsShown` says whether it still describes every chart,
 * for the switch to check just before it happens. One switch at a time: `null` while another
 * runs, and only the switch that locked the editors unlocks them (Sol R8).
 */
export function beginConfirmedSwitch(): ConfirmedSwitch | null {
  if (anyHoldActive()) return null
  const shown = new Map([...editors].map((editor) => [editor, stateOf(editor)]))
  const drafts = draftGeneration
  consent = shown
  running.value = true
  for (const editor of editors) editor.setInert(true)
  return {
    release() {
      if (consent !== shown) return
      consent = null
      running.value = false
      if (!anyHoldActive()) {
        for (const editor of editors) editor.setInert(false)
      }
    },
    async stillAsShown() {
      if (drafts !== draftGeneration || consent !== shown) return false
      for (const editor of editors) {
        const seen = shown.get(editor)
        // A chart opened meanwhile was never shown: it may go only with nothing at risk in it.
        if (seen === undefined ? editor.risk() !== null : seen !== stateOf(editor)) return false
      }
      // A chart with nothing at risk may have been deleted or replaced elsewhere since.
      const clean = [...editors].filter((editor) => editor.risk() === null)
      const stored = await Promise.all(clean.map((editor) => editor.stored().catch(() => false)))
      return (
        stored.every(Boolean) &&
        drafts === draftGeneration &&
        consent === shown &&
        [...editors].every((editor) =>
          shown.has(editor) ? shown.get(editor) === stateOf(editor) : editor.risk() === null,
        )
      )
    },
  }
}

export interface UpdateHold {
  release(): void
}

/**
 * Holds every open editor inert while an explicit Update Ready refresh runs (C1 AM2).
 * Mutually exclusive with `beginConfirmedSwitch()` and never sets switch `consent`, so
 * `lettingGo()` stays false.
 */
export function beginUpdateHold(): UpdateHold | null {
  if (anyHoldActive()) return null
  const token = Symbol('update-hold')
  updateHoldToken = token
  for (const editor of editors) editor.setInert(true)
  return {
    release() {
      if (updateHoldToken !== token) return
      updateHoldToken = null
      if (!anyHoldActive()) {
        for (const editor of editors) editor.setInert(false)
      }
    },
  }
}

/**
 * Whether a confirmed switch lets go of this closing editor's text: only as the warning showed
 * it. Anything at risk that it didn't show is kept for its owner, as after a switch made in
 * another window (Sol R7).
 */
export function lettingGo(editor: OpenEditor): boolean {
  return consent !== null && consent.get(editor) === stateOf(editor)
}

// Recovery after a switch in another window ----------------------------------------------------

export interface Recovery {
  readonly owner: LibrarySession
  readonly songId: string
  /** The song's title as last read, for a copy exported after the song is gone (Sol R7). */
  readonly title: string
  /** `null`: the song had no chart yet. */
  readonly arrangementId: string | null
  readonly arrangementName?: string | null
  /** The `localRev` and text the unsaved text was based on (§18 AM1). */
  readonly baseRev: number | null
  readonly baseText: string | null
  readonly text: string
}

const recoveries = new Map<string, Recovery[]>()
const recoveryListeners = new Set<() => void>()

function notifyRecoveries(): void {
  draftGeneration++
  for (const listener of recoveryListeners) listener()
}

function keyOf(owner: LibrarySession, songId: string, arrangementId: string | null): string {
  return JSON.stringify([owner.userId, owner.libraryId, songId, arrangementId ?? 'first'])
}

/** Subscribes to changes in the in-memory recovery map (e.g. `LibraryOpenLock`). */
export function subscribeRecoveries(listener: () => void): () => void {
  recoveryListeners.add(listener)
  return () => {
    recoveryListeners.delete(listener)
  }
}

/** Distinct library IDs that currently hold at least one in-memory recovery in this tab. */
export function recoveryLibraryIds(): string[] {
  const ids = new Set<string>()
  for (const list of recoveries.values()) {
    for (const item of list) ids.add(item.owner.libraryId)
  }
  return [...ids]
}

/** Every in-memory recovery belonging to `owner` (never leaks another user's recoveries). */
export function recoveriesOfOwner(owner: LibrarySession): Recovery[] {
  return [...recoveries.values()]
    .flat()
    .filter(
      (found) => found.owner.userId === owner.userId && found.owner.libraryId === owner.libraryId,
    )
}

/**
 * Collects every unresolved draft belonging strictly to `owner` for full backup export (BAK-02):
 * active open editor drafts (unsaved/conflict) plus in-memory recoveries for this owner.
 */
export function snapshotUnresolvedDrafts(owner: LibrarySession): UnresolvedDraftInput[] {
  const out: UnresolvedDraftInput[] = []
  for (const editor of editors) {
    const snap = editor.draftSnapshot?.() ?? null
    if (
      snap !== null &&
      snap.owner.userId === owner.userId &&
      snap.owner.libraryId === owner.libraryId
    ) {
      out.push({
        kind: snap.kind,
        songId: snap.songId,
        songTitle: snap.songTitle,
        arrangementId: snap.arrangementId,
        arrangementName: snap.arrangementName ?? null,
        baseRev: snap.baseRev ?? null,
        baseText: snap.baseText ?? null,
        text: snap.text,
      })
    }
  }
  for (const rec of recoveriesOfOwner(owner)) {
    out.push({
      kind: 'recovery',
      songId: rec.songId,
      songTitle: rec.title,
      arrangementId: rec.arrangementId,
      arrangementName: rec.arrangementName ?? null,
      baseRev: rec.baseRev,
      baseText: rec.baseText,
      text: rec.text,
    })
  }
  return out
}

/** Drops every in-memory recovery belonging to `owner` (called on confirmed local removal). */
export function forgetOwner(owner: LibrarySession): void {
  let changed = false
  for (const [key, list] of [...recoveries.entries()]) {
    const next = list.filter(
      (entry) =>
        !(entry.owner.userId === owner.userId && entry.owner.libraryId === owner.libraryId),
    )
    if (next.length !== list.length) {
      changed = true
      if (next.length === 0) recoveries.delete(key)
      else recoveries.set(key, next)
    }
  }
  if (changed) notifyRecoveries()
}

/**
 * Keeps unsaved text for this owner's chart without discarding an earlier undecided recovery
 * (Astra R13): newer drafts are offered first, and resolving or discarding one reveals the next.
 */
export function keep(recovery: Recovery): void {
  const key = keyOf(recovery.owner, recovery.songId, recovery.arrangementId)
  const list = recoveries.get(key) ?? []
  const next = list.filter((entry) => toRaw(entry) !== toRaw(recovery))
  next.unshift(toRaw(recovery))
  recoveries.set(key, next)
  notifyRecoveries()
}

/** Every text kept for this owner's song, whichever chart it was for. */
export function recoveriesOf(owner: LibrarySession, songId: string): Recovery[] {
  return [...recoveries.values()]
    .flat()
    .filter(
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
  const found = recoveries.get(keyOf(owner, songId, arrangementId))?.[0]
  if (found === undefined) return undefined
  return found.owner.userId === owner.userId && found.owner.libraryId === owner.libraryId
    ? found
    : undefined
}

export function forget(recovery: Recovery): void {
  const key = keyOf(recovery.owner, recovery.songId, recovery.arrangementId)
  const list = recoveries.get(key)
  if (list === undefined) return
  const index = list.indexOf(toRaw(recovery))
  if (index < 0) return
  const next = [...list.slice(0, index), ...list.slice(index + 1)]
  if (next.length === 0) recoveries.delete(key)
  else recoveries.set(key, next)
  notifyRecoveries()
}

/** Test support: a clean slate. */
export function resetUnsaved(): void {
  editors.clear()
  dirtyForms.clear()
  recoveries.clear()
  recoveryListeners.clear()
  consent = null
  updateHoldToken = null
  pageSuspendedHold = false
  running.value = false
}
