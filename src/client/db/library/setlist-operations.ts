import { isKeyValue } from '@/music/light'

import { isRealCalendarDate } from '../../../shared/date'
import type { EntityBody } from '../../../shared/entities'
import { LIMITS, MAX_SETLIST_ENTRIES } from '../../../shared/limits'
import type { ArrangementRecord, SetlistEntryRecord, SetlistRecord, SongRecord } from '../records'

import { byCreation, byEntryOrder, entryTitle, type ResolvedSetlistEntry } from './live'
import type { WriteDeps } from './operations'
import { ownsRecord } from './ownership'
import { bodyOf, localRevOf, recordOf } from './records'
import { runWrite, type WriteContext, type WriteResult } from './writes'

function run<T>(
  deps: WriteDeps,
  operation: (context: WriteContext, newId: () => string) => Promise<T>,
): Promise<WriteResult<T>> {
  const newId = deps.newId ?? (() => crypto.randomUUID())
  const now = (deps.now ?? (() => Date.now()))()
  return runWrite(deps.access, deps.session, (context) => operation(context, newId), now, newId)
}

function envelope(
  context: WriteContext,
  id: string,
): {
  id: string
  libraryId: string
  revision: null
  updatedAt: number
  deletedAt: null
} {
  return {
    id,
    libraryId: context.libraryId,
    revision: null,
    updatedAt: context.now,
    deletedAt: null,
  }
}

function normalizeOptionalText(value: string | null | undefined, max: number): string | null {
  if (value === undefined || value === null) return null
  const trimmed = value.trim()
  if (trimmed === '') return null
  if (trimmed.length > max) return trimmed
  return trimmed
}

function validateKeyOverride(context: WriteContext, keyOverride: string | null): string | null {
  if (keyOverride === null) return null
  const trimmed = keyOverride.trim()
  if (trimmed === '') return null
  if (!isKeyValue(trimmed)) context.invalid()
  return trimmed
}

function validateCapoOverride(context: WriteContext, capoOverride: number | null): number | null {
  if (capoOverride === null) return null
  if (!Number.isInteger(capoOverride) || capoOverride < 0 || capoOverride > 11) context.invalid()
  return capoOverride
}

function validateDate(context: WriteContext, date: string | null | undefined): string | null {
  if (date === undefined || date === null) return null
  const trimmed = date.trim()
  if (trimmed === '') return null
  if (!isRealCalendarDate(trimmed)) context.invalid()
  return trimmed
}

function patchSetlist(
  setlist: SetlistRecord,
  patch: Partial<EntityBody<'setlist'>>,
): SetlistRecord {
  const body: EntityBody<'setlist'> = { ...bodyOf('setlist', setlist), ...patch }
  return {
    ...setlist,
    ...recordOf('setlist', body, {
      id: setlist.id,
      libraryId: setlist.libraryId,
      revision: setlist.revision,
      updatedAt: setlist.updatedAt,
      deletedAt: setlist.deletedAt,
    }),
  }
}

function patchEntry(
  entry: SetlistEntryRecord,
  patch: Partial<EntityBody<'setlistEntry'>>,
): SetlistEntryRecord {
  const body: EntityBody<'setlistEntry'> = { ...bodyOf('setlistEntry', entry), ...patch }
  return {
    ...entry,
    ...recordOf('setlistEntry', body, {
      id: entry.id,
      libraryId: entry.libraryId,
      revision: entry.revision,
      updatedAt: entry.updatedAt,
      deletedAt: entry.deletedAt,
    }),
  }
}

// Setlist CRUD (SET-01) ------------------------------------------------------------------------

export interface SetlistFields {
  readonly name: string
  readonly date?: string | null
  readonly notes?: string | null
}

export function createSetlist(
  deps: WriteDeps,
  fields: SetlistFields,
): Promise<WriteResult<string>> {
  return run(deps, async (context, newId) => {
    const name = fields.name.trim()
    if (name === '' || name.length > LIMITS.setlistName) context.invalid()
    const date = validateDate(context, fields.date)
    const notes = normalizeOptionalText(fields.notes, LIMITS.setlistNotes)
    if (notes !== null && notes.length > LIMITS.setlistNotes) context.invalid()
    const id = newId()
    context.put(
      'setlist',
      recordOf('setlist', { name, date, notes, isArchived: false }, envelope(context, id)),
    )
    return Promise.resolve(id)
  })
}

export interface UpdateSetlistInput {
  readonly setlistId: string
  readonly rev: number
  readonly patch: Partial<SetlistFields>
}

export function updateSetlist(
  deps: WriteDeps,
  input: UpdateSetlistInput,
): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const setlist = await context.live('setlist', input.setlistId)
    if (localRevOf(setlist) !== input.rev) context.changed()
    const patch: Partial<EntityBody<'setlist'>> = {}
    if (input.patch.name !== undefined) {
      const name = input.patch.name.trim()
      if (name === '' || name.length > LIMITS.setlistName) context.invalid()
      patch.name = name
    }
    if ('date' in input.patch) patch.date = validateDate(context, input.patch.date)
    if ('notes' in input.patch) {
      const notes = normalizeOptionalText(input.patch.notes, LIMITS.setlistNotes)
      if (notes !== null && notes.length > LIMITS.setlistNotes) context.invalid()
      patch.notes = notes
    }
    if (Object.keys(patch).length === 0) return
    context.put('setlist', patchSetlist(setlist, patch))
  })
}

export function setSetlistArchived(
  deps: WriteDeps,
  setlistId: string,
  isArchived: boolean,
): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const setlist = await context.live('setlist', setlistId)
    if ((setlist.isArchived ?? false) === isArchived) return
    context.put('setlist', patchSetlist(setlist, { isArchived }))
  })
}

export function duplicateSetlist(
  deps: WriteDeps,
  setlistId: string,
  name: string,
): Promise<WriteResult<string>> {
  return run(deps, async (context, newId) => {
    const trimmed = name.trim()
    if (trimmed === '' || trimmed.length > LIMITS.setlistName) context.invalid()
    const setlist = await context.live('setlist', setlistId)
    const entries = (await context.liveBy('setlistEntry', 'setlistId', setlist.id)).sort(
      byEntryOrder,
    )
    await context.verifySources([
      { type: 'setlist', id: setlist.id },
      ...entries.map(({ id }) => ({ type: 'setlistEntry' as const, id })),
    ])
    const copyId = newId()
    const copyBody: EntityBody<'setlist'> = {
      ...bodyOf('setlist', setlist),
      name: trimmed,
      isArchived: false,
    }
    context.put('setlist', recordOf('setlist', copyBody, envelope(context, copyId)))
    for (const [position, entry] of entries.entries()) {
      const entryBody: EntityBody<'setlistEntry'> = {
        ...bodyOf('setlistEntry', entry),
        setlistId: copyId,
        position,
      }
      context.put('setlistEntry', recordOf('setlistEntry', entryBody, envelope(context, newId())))
    }
    return copyId
  })
}

export function deleteSetlist(deps: WriteDeps, setlistId: string): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const setlist = await context.live('setlist', setlistId)
    const entries = await context.liveBy('setlistEntry', 'setlistId', setlist.id)
    for (const entry of entries) context.remove('setlistEntry', entry)
    context.remove('setlist', setlist)
  })
}

// Entry Operations (SET-02, SET-03, SET-04) ----------------------------------------------------

export interface AddSetlistEntryInput {
  readonly setlistId: string
  readonly arrangementId: string
  readonly keyOverride?: string | null
  readonly capoOverride?: number | null
  readonly notes?: string | null
}

export function addSetlistEntry(
  deps: WriteDeps,
  input: AddSetlistEntryInput,
): Promise<WriteResult<string>> {
  return run(deps, async (context, newId) => {
    const setlist = await context.live('setlist', input.setlistId)
    const arrangement = await context.live('arrangement', input.arrangementId)
    const song = await context.live('song', arrangement.songId)
    const keyOverride = validateKeyOverride(context, input.keyOverride ?? null)
    const capoOverride = validateCapoOverride(context, input.capoOverride ?? null)
    const notes = normalizeOptionalText(input.notes, LIMITS.entryNotes)
    if (notes !== null && notes.length > LIMITS.entryNotes) context.invalid()

    const existing = await context.liveBy('setlistEntry', 'setlistId', setlist.id)
    const maxPos = existing.reduce((max, item) => Math.max(max, item.position), -1)
    const id = newId()
    context.put(
      'setlistEntry',
      recordOf(
        'setlistEntry',
        {
          setlistId: setlist.id,
          position: maxPos + 1,
          arrangementId: arrangement.id,
          keyOverride,
          capoOverride,
          notes,
          arrangementName: arrangement.name,
          songTitle: song.title,
        },
        envelope(context, id),
      ),
    )
    return id
  })
}

/** Keeps setlist bundle entry count (1 manifest + N charts) within `MAX_ZIP_ENTRIES` (250). */
export { MAX_SETLIST_ENTRIES }

export type AddSongsToSetlistTarget =
  | { readonly kind: 'existing'; readonly setlistId: string }
  | {
      readonly kind: 'new'
      readonly name: string
      readonly date?: string | null
      readonly notes?: string | null
    }

export interface AddSongsToSetlistItem {
  readonly songId: string
  readonly arrangementId?: string
}

export interface AddSongsToSetlistInput {
  readonly target: AddSongsToSetlistTarget
  readonly items: readonly AddSongsToSetlistItem[]
}

export type AddSongsToSetlistOutcome =
  | {
      readonly kind: 'added'
      readonly setlistId: string
      readonly addedCount: number
      readonly skippedCount: number
    }
  | { readonly kind: 'empty'; readonly skippedCount: number }
  | { readonly kind: 'limit-exceeded'; readonly max: number }

/**
 * Adds one or more songs (explicit arrangement or primary via `byCreation`) to an existing or
 * newly created setlist inside a single atomic `runWrite` (E0-05, SET-02, SET-03).
 */
export function addSongsToSetlist(
  deps: WriteDeps,
  input: AddSongsToSetlistInput,
): Promise<WriteResult<AddSongsToSetlistOutcome>> {
  return run(deps, async (context, newId) => {
    let existingSetlist: SetlistRecord | null = null
    let newSetlistBody: EntityBody<'setlist'> | null = null

    if (input.target.kind === 'new') {
      const name = input.target.name.trim()
      if (name === '' || name.length > LIMITS.setlistName) context.invalid()
      const date = validateDate(context, input.target.date)
      const notes = normalizeOptionalText(input.target.notes, LIMITS.setlistNotes)
      if (notes !== null && notes.length > LIMITS.setlistNotes) context.invalid()
      newSetlistBody = { name, date, notes, isArchived: false }
    } else {
      existingSetlist = await context.live('setlist', input.target.setlistId)
    }

    const songCache = new Map<string, SongRecord | null>()
    const arrCache = new Map<string, readonly ArrangementRecord[]>()
    const resolved: Array<{ readonly song: SongRecord; readonly arrangement: ArrangementRecord }> =
      []
    let skippedCount = 0

    for (const item of input.items) {
      let song = songCache.get(item.songId)
      if (song === undefined) {
        const fetched = await context.get('song', item.songId)
        song =
          fetched?.deletedAt === null && ownsRecord(fetched, context.libraryId) ? fetched : null
        songCache.set(item.songId, song)
      }
      if (song === null) {
        skippedCount += 1
        continue
      }

      if (item.arrangementId !== undefined) {
        const arr = await context.get('arrangement', item.arrangementId)
        if (
          arr?.deletedAt !== null ||
          !ownsRecord(arr, context.libraryId) ||
          arr.songId !== song.id
        ) {
          skippedCount += 1
          continue
        }
        resolved.push({ song, arrangement: arr })
        continue
      }

      let arrangements = arrCache.get(song.id)
      if (arrangements === undefined) {
        arrangements = (await context.liveBy('arrangement', 'songId', song.id)).sort(byCreation)
        arrCache.set(song.id, arrangements)
      }
      const primary = arrangements[0]
      if (primary === undefined) {
        skippedCount += 1
        continue
      }
      resolved.push({ song, arrangement: primary })
    }

    if (resolved.length === 0) {
      return { kind: 'empty', skippedCount }
    }

    const existingEntries =
      existingSetlist === null
        ? []
        : await context.liveBy('setlistEntry', 'setlistId', existingSetlist.id)

    if (existingEntries.length + resolved.length > MAX_SETLIST_ENTRIES) {
      return { kind: 'limit-exceeded', max: MAX_SETLIST_ENTRIES }
    }

    let setlistId: string
    if (newSetlistBody !== null) {
      setlistId = newId()
      context.put('setlist', recordOf('setlist', newSetlistBody, envelope(context, setlistId)))
    } else if (existingSetlist !== null) {
      setlistId = existingSetlist.id
    } else {
      return context.changed()
    }

    const maxPos = existingEntries.reduce((max, item) => Math.max(max, item.position), -1)
    for (let i = 0; i < resolved.length; i += 1) {
      const entry = resolved[i]
      if (entry === undefined) continue
      context.put(
        'setlistEntry',
        recordOf(
          'setlistEntry',
          {
            setlistId,
            position: maxPos + 1 + i,
            arrangementId: entry.arrangement.id,
            keyOverride: null,
            capoOverride: null,
            notes: null,
            arrangementName: entry.arrangement.name,
            songTitle: entry.song.title,
          },
          envelope(context, newId()),
        ),
      )
    }

    return { kind: 'added', setlistId, addedCount: resolved.length, skippedCount }
  })
}

export interface EntryNotesVersion {
  readonly rev: number
  readonly notes: string | null
  readonly body?: EntityBody<'setlistEntry'>
}

export function entryNotesVersion(entry: SetlistEntryRecord): EntryNotesVersion {
  return { rev: localRevOf(entry), notes: entry.notes ?? null, body: bodyOf('setlistEntry', entry) }
}

export interface EntryNotesResult {
  readonly version: EntryNotesVersion
  /** Only an actual notes-only commit can advance a pending override's revision. */
  readonly writtenFrom: number | null
}

/** Return the competing version without touching either the entry or its outbox. */
export function saveEntryNotes(
  deps: WriteDeps,
  input: { setlistId: string; entryId: string; base: EntryNotesVersion; text: string },
): Promise<WriteResult<EntryNotesResult>> {
  return run(deps, async (context) => {
    await context.live('setlist', input.setlistId)
    const entry = await context.live('setlistEntry', input.entryId)
    if (entry.setlistId !== input.setlistId) context.changed()
    await context.verifySources([{ type: 'setlistEntry', id: entry.id }])
    const current = entryNotesVersion(entry)
    const notes = normalizeOptionalText(input.text, LIMITS.entryNotes)
    if (notes !== null && notes.length > LIMITS.entryNotes) context.invalid()
    // A reorder or a change to an override needn't conflict with an unchanged notes field.
    if (current.rev < input.base.rev) context.changed()
    if (current.notes !== input.base.notes || current.notes === notes) {
      return { version: current, writtenFrom: null }
    }
    const next = patchEntry(entry, { notes })
    context.put('setlistEntry', next)
    return {
      version: { ...entryNotesVersion(next), rev: current.rev + 1 },
      writtenFrom: current.rev,
    }
  })
}

export interface UpdateSetlistEntryInput {
  readonly setlistId: string
  readonly entryId: string
  readonly rev: number
  readonly patch: {
    readonly arrangementId?: string
    readonly keyOverride?: string | null
    readonly capoOverride?: number | null
    readonly notes?: string | null
  }
}

export function updateSetlistEntry(
  deps: WriteDeps,
  input: UpdateSetlistEntryInput,
): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    await context.live('setlist', input.setlistId)
    const entry = await context.live('setlistEntry', input.entryId)
    if (entry.setlistId !== input.setlistId || localRevOf(entry) !== input.rev) context.changed()

    const patch: Partial<EntityBody<'setlistEntry'>> = {}
    if (input.patch.arrangementId !== undefined) {
      const arrangement = await context.live('arrangement', input.patch.arrangementId)
      const song = await context.live('song', arrangement.songId)
      patch.arrangementId = arrangement.id
      patch.arrangementName = arrangement.name
      patch.songTitle = song.title
    }
    if ('keyOverride' in input.patch) {
      patch.keyOverride = validateKeyOverride(context, input.patch.keyOverride ?? null)
    }
    if ('capoOverride' in input.patch) {
      patch.capoOverride = validateCapoOverride(context, input.patch.capoOverride ?? null)
    }
    if ('notes' in input.patch) {
      const notes = normalizeOptionalText(input.patch.notes, LIMITS.entryNotes)
      if (notes !== null && notes.length > LIMITS.entryNotes) context.invalid()
      patch.notes = notes
    }
    if (Object.keys(patch).length === 0) return
    context.put('setlistEntry', patchEntry(entry, patch))
  })
}

export function sameEntryOrder(
  entries: readonly SetlistEntryRecord[],
  order: readonly string[],
): boolean {
  return (
    entries.length === order.length && entries.every((entry, index) => entry.id === order[index])
  )
}

async function reviewedOrder(context: WriteContext, setlistId: string, order: readonly string[]) {
  await context.live('setlist', setlistId)
  const live = (await context.liveBy('setlistEntry', 'setlistId', setlistId)).sort(byEntryOrder)
  if (!sameEntryOrder(live, order)) context.changed()
  context.protectEntryOrder(setlistId, order)
  // A removal can renumber every survivor. Ownership must still hold for the entire order.
  await context.verifySources([
    { type: 'setlist', id: setlistId },
    ...live.map(({ id }) => ({ type: 'setlistEntry' as const, id })),
  ])
  return live
}

export function reviewRemoval(
  item: ResolvedSetlistEntry,
  entries: readonly ResolvedSetlistEntry[],
) {
  return {
    entry: { ...item.entry },
    title: entryTitle(item),
    expectedOrder: entries.map(({ entry }) => entry.id),
  }
}

type Removal = ReturnType<typeof reviewRemoval>

export function sameRemovalTarget(
  reviewed: Removal,
  item: Pick<ResolvedSetlistEntry, 'entry' | 'arrangement' | 'song'>,
): boolean {
  const { entry } = item
  return (
    entry.id === reviewed.entry.id &&
    entry.libraryId === reviewed.entry.libraryId &&
    localRevOf(entry) === localRevOf(reviewed.entry) &&
    JSON.stringify(bodyOf('setlistEntry', entry)) ===
      JSON.stringify(bodyOf('setlistEntry', reviewed.entry)) &&
    entryTitle(item) === reviewed.title
  )
}

// Renames and replacements can change the displayed title without changing the order.
async function resolveEntryTarget(context: WriteContext, entry: SetlistEntryRecord) {
  const arrangement = (await context.get('arrangement', entry.arrangementId)) ?? null
  if (arrangement && arrangement.libraryId !== context.libraryId) context.changed()
  const song = arrangement ? ((await context.get('song', arrangement.songId)) ?? null) : null
  if (song && song.libraryId !== context.libraryId) context.changed()
  return { entry, arrangement, song }
}

export function removeSetlistEntry(deps: WriteDeps, reviewed: Removal): Promise<WriteResult<void>> {
  return run(deps, async (context) => {
    const { setlistId, id } = reviewed.entry
    const live = await reviewedOrder(context, setlistId, reviewed.expectedOrder)
    const entry = live.find((candidate) => candidate.id === id)
    if (!entry) return context.changed()
    if (!sameRemovalTarget(reviewed, await resolveEntryTarget(context, entry))) context.changed()
    context.remove('setlistEntry', entry)
    const remaining = live.filter((item) => item.id !== id)
    for (const [position, item] of remaining.entries()) {
      if (item.position !== position) {
        context.put('setlistEntry', patchEntry(item, { position }))
      }
    }
  })
}

export interface ReorderSetlistEntriesInput {
  readonly setlistId: string
  readonly movedEntryId: string
  readonly expectedOrder: readonly string[]
  readonly orderedIds: readonly string[]
}

export function reorderSetlistEntries(
  deps: WriteDeps,
  input: ReorderSetlistEntriesInput,
): Promise<WriteResult<{ title: string | null }>> {
  return run(deps, async (context) => {
    const live = await reviewedOrder(context, input.setlistId, input.expectedOrder)
    if (input.orderedIds.length !== live.length) context.invalid()
    const byId = new Map(live.map((entry) => [entry.id, entry]))
    const seen = new Set<string>()
    for (const id of input.orderedIds) {
      if (!byId.has(id) || seen.has(id)) context.invalid()
      seen.add(id)
    }
    const moved = byId.get(input.movedEntryId)
    if (!moved) return context.invalid()
    const title = entryTitle(await resolveEntryTarget(context, moved))
    for (const [position, id] of input.orderedIds.entries()) {
      const entry = byId.get(id)
      if (entry !== undefined && entry.position !== position) {
        context.put('setlistEntry', patchEntry(entry, { position }))
      }
    }
    return { title }
  })
}

// Atomic Setlist Bundle Import (SET-05, AM4) ---------------------------------------------------

export interface PlannedNewSong {
  readonly kind: 'create'
  readonly bundleSongId: string
  /** Target ID to write; when `preserveId` is true, must still be absent in DB. */
  readonly targetId: string
  readonly preserveId: boolean
  readonly body: EntityBody<'song'>
}

export interface PlannedExistingSong {
  readonly kind: 'existing'
  readonly bundleSongId: string
  readonly songId: string
  readonly expectedLocalRev: number
}

export type PlannedSong = PlannedNewSong | PlannedExistingSong

export type PlannedArrangement =
  | {
      readonly kind: 'reuse' | 'use-existing'
      readonly bundleArrangementId: string
      readonly arrangementId: string
      readonly expectedSongId: string
      readonly expectedLocalRev: number
      readonly expectedSource: string
    }
  | {
      readonly kind: 'create'
      readonly bundleArrangementId: string
      readonly bundleSongId: string
      readonly targetId: string
      readonly preserveId: boolean
      readonly name: string
      readonly source: string
    }

export type PlannedMissingCheck =
  | {
      readonly kind: 'link-existing'
      readonly arrangementId: string
      readonly expectedSongId: string
      readonly expectedLocalRev: number
    }
  | {
      readonly kind: 'keep-missing'
      readonly arrangementId: string
    }

export interface PlannedBundleEntry {
  readonly targetId: string
  readonly preserveId: boolean
  readonly position: number
  /** Points into `arrangements` by `bundleArrangementId`, or null for `missing: true` entries. */
  readonly bundleArrangementId: string | null
  readonly missingCheck: PlannedMissingCheck | null
  readonly keyOverride: string | null
  readonly capoOverride: number | null
  readonly notes: string | null
  readonly arrangementName: string | null
  readonly songTitle: string | null
}

export interface SetlistImportCommitPlan {
  readonly setlistTargetId: string
  readonly preserveSetlistId: boolean
  readonly setlistBody: EntityBody<'setlist'>
  readonly songs: readonly PlannedSong[]
  readonly arrangements: readonly PlannedArrangement[]
  readonly entries: readonly PlannedBundleEntry[]
}

/**
 * Commits a validated setlist bundle import in one atomic `runWrite` transaction (C1 PLAN.md §3.3,
 * AM4). Re-verifies every reused record, target song, absent preserved ID, and bidirectional
 * missing-entry expectation inside the transaction so stale previews roll back cleanly.
 */
export function importSetlistBundle(
  deps: WriteDeps,
  plan: SetlistImportCommitPlan,
): Promise<WriteResult<string>> {
  return run(deps, async (context) => {
    await context.verifySources([
      { type: 'setlist', id: plan.setlistTargetId },
      ...plan.songs.map((song) => ({
        type: 'song' as const,
        id: song.kind === 'existing' ? song.songId : song.targetId,
      })),
      ...plan.arrangements.map((arr) => ({
        type: 'arrangement' as const,
        id: arr.kind === 'create' ? arr.targetId : arr.arrangementId,
      })),
      ...plan.entries.map(({ targetId }) => ({ type: 'setlistEntry' as const, id: targetId })),
      ...plan.entries.flatMap(({ missingCheck }) =>
        missingCheck ? [{ type: 'arrangement' as const, id: missingCheck.arrangementId }] : [],
      ),
    ])
    if (plan.preserveSetlistId) {
      if ((await context.get('setlist', plan.setlistTargetId)) !== undefined) context.changed()
    }

    const songIdByBundle = new Map<string, string>()
    const existingSongsTouched = new Set<string>()

    for (const song of plan.songs) {
      if (song.kind === 'existing') {
        const liveSong = await context.live('song', song.songId)
        if (localRevOf(liveSong) !== song.expectedLocalRev) context.changed()
        songIdByBundle.set(song.bundleSongId, liveSong.id)
      } else {
        if (song.preserveId && (await context.get('song', song.targetId)) !== undefined) {
          context.changed()
        }
        context.put('song', recordOf('song', song.body, envelope(context, song.targetId)))
        songIdByBundle.set(song.bundleSongId, song.targetId)
      }
    }

    const arrangementIdByBundle = new Map<string, string>()
    for (const arr of plan.arrangements) {
      if (arr.kind === 'create') {
        const targetSongId = songIdByBundle.get(arr.bundleSongId)
        if (targetSongId === undefined) return context.invalid()
        if (arr.preserveId && (await context.get('arrangement', arr.targetId)) !== undefined) {
          context.changed()
        }
        const liveSong = await context.live('song', targetSongId)
        context.put(
          'arrangement',
          recordOf(
            'arrangement',
            {
              songId: targetSongId,
              name: arr.name,
              source: arr.source,
              createdAt: context.now,
            },
            envelope(context, arr.targetId),
          ),
        )
        if (
          plan.songs.some((s) => s.kind === 'existing' && s.songId === targetSongId) &&
          !existingSongsTouched.has(targetSongId)
        ) {
          context.touch(liveSong)
          existingSongsTouched.add(targetSongId)
        }
        arrangementIdByBundle.set(arr.bundleArrangementId, arr.targetId)
      } else {
        const liveArr = await context.live('arrangement', arr.arrangementId)
        await context.live('song', arr.expectedSongId)
        if (
          liveArr.songId !== arr.expectedSongId ||
          localRevOf(liveArr) !== arr.expectedLocalRev ||
          liveArr.source !== arr.expectedSource
        ) {
          context.changed()
        }
        arrangementIdByBundle.set(arr.bundleArrangementId, liveArr.id)
      }
    }

    context.put(
      'setlist',
      recordOf('setlist', plan.setlistBody, envelope(context, plan.setlistTargetId)),
    )

    for (const entry of plan.entries) {
      if (entry.preserveId && (await context.get('setlistEntry', entry.targetId)) !== undefined) {
        context.changed()
      }
      let resolvedArrangementId: string
      if (entry.missingCheck !== null) {
        if (entry.missingCheck.kind === 'link-existing') {
          const liveArr = await context.live('arrangement', entry.missingCheck.arrangementId)
          const liveSong = await context.live('song', entry.missingCheck.expectedSongId)
          if (
            liveArr.songId !== liveSong.id ||
            localRevOf(liveArr) !== entry.missingCheck.expectedLocalRev
          ) {
            context.changed()
          }
          resolvedArrangementId = liveArr.id
        } else {
          // Exact negation of link-existing: not live with a live parent song.
          const maybeArr = await context.get('arrangement', entry.missingCheck.arrangementId)
          if (maybeArr !== undefined && maybeArr.deletedAt === null) {
            const maybeSong = await context.get('song', maybeArr.songId)
            if (maybeSong !== undefined && maybeSong.deletedAt === null) {
              context.changed()
            }
          }
          resolvedArrangementId = entry.missingCheck.arrangementId
        }
      } else {
        const mapped =
          entry.bundleArrangementId === null
            ? undefined
            : arrangementIdByBundle.get(entry.bundleArrangementId)
        if (mapped === undefined) return context.invalid()
        resolvedArrangementId = mapped
      }

      const keyOverride = validateKeyOverride(context, entry.keyOverride)
      const capoOverride = validateCapoOverride(context, entry.capoOverride)
      context.put(
        'setlistEntry',
        recordOf(
          'setlistEntry',
          {
            setlistId: plan.setlistTargetId,
            position: entry.position,
            arrangementId: resolvedArrangementId,
            keyOverride,
            capoOverride,
            notes: entry.notes,
            arrangementName: entry.arrangementName,
            songTitle: entry.songTitle,
          },
          envelope(context, entry.targetId),
        ),
      )
    }

    return plan.setlistTargetId
  })
}
