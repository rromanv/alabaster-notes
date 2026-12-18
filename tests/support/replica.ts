import { expect, onTestFinished } from 'vitest'

import { commitBootstrap } from '@/db/bootstrap-commit'
import { createDeviceRegistry } from '@/db/device-db'
import { ACCOUNT_LOCK, type LockRequester } from '@/db/library/access'
import { claimCommands, replicaOwner, settleCommands, type Claim } from '@/db/library/commands'
import { readSyncSummary } from '@/db/library/live'
import { saveChart } from '@/db/library/operations'
import { nextChanges, stageChanges } from '@/db/library/replica-pages'
import { createSetlist, saveEntryNotes } from '@/db/library/setlist-operations'
import { resolveConflict, type ConflictResolutionChoice } from '@/db/library/sync-operations'
import { openExistingLibrary } from '@/db/library-schema'
import { libraryTables } from '@/db/records'
import type { V2Page, V2Receipt, V2Version } from '../../src/shared/api/sync-v2'
import { fingerprint } from '../../src/shared/lossless-json'
import { ALICE, totalsOf } from './fake-api'
import { freshIndexedDb } from './idb'
import { profileFor } from './library-session'

export async function freshReplica() {
  const { deps } = freshIndexedDb()
  const session = { userId: ALICE.id, libraryId: ALICE.library }
  const registry = createDeviceRegistry(deps, {}, true)
  onTestFinished(() => {
    registry.dispose()
  })
  await registry.open()
  await profileFor(registry, ALICE)
  const replica = {
    epoch: crypto.randomUUID(),
    enrolledAt: 1,
    deviceRegisteredAt: 1,
    deviceId: '30000000-0000-4000-8000-000000000001',
    versions: [],
  }
  const result = await commitBootstrap(
    {
      ...session,
      cursor: '0',
      totals: totalsOf([]),
      records: {
        songs: [],
        arrangements: [],
        tags: [],
        songTags: [],
        setlists: [],
        setlistEntries: [],
      },
      replica,
    },
    deps,
    1,
  )
  expect(result.kind).toBe('committed')
  const handle = openExistingLibrary(ALICE.library, deps, {}, true)
  onTestFinished(() => {
    handle.dispose()
  })
  await handle.open()
  const db = handle.db
  if (!db) throw new Error('Missing fresh library')
  const locks: LockRequester = {
    request(name, options, work) {
      expect([name, options.mode]).toEqual([ACCOUNT_LOCK, 'shared'])
      return work()
    },
  }
  const access = { registry: () => registry.db, library: () => handle, locks }
  const owner = await replicaOwner(db, session)
  const claim = async () => {
    const result = await claimCommands(db, owner, 2)
    if (!result) throw new Error('Missing command')
    return result
  }
  return { db, owner, tables: libraryTables(db), write: { access, session }, claim, handle, deps }
}

export async function receipt(claim: Claim, index = 0): Promise<V2Receipt> {
  const { libraryId, epoch, deviceId, commands } = claim.push
  const command = commands[index]
  if (!command) throw new Error('Expected command')
  const digest = await fingerprint({ libraryId, epoch, deviceId, command }, (text) =>
    crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)),
  )
  return {
    opId: command.opId,
    digest,
    reason: null,
    status: 'already-applied',
    guards: [],
    members: command.members.map((member) => ({
      id: member.id,
      type: member.type,
      seq: index + 1,
      editSeq: index + 1,
      revision: (member.base ?? 0) + 1,
      updatedAt: 20,
      deletedAt: null,
      state: 'live',
    })),
  }
}

export function incoming(seq: number, label: string, id: string = crypto.randomUUID()): V2Version {
  return {
    opId: crypto.randomUUID(),
    ordinal: 0,
    size: 1,
    firstSeq: seq,
    body: { label },
    fact: {
      id,
      type: 'tag',
      state: 'live',
      revision: 1,
      seq,
      editSeq: seq,
      updatedAt: seq,
      deletedAt: null,
    },
  }
}

export function changes(
  owner: Omit<Claim['push'], 'commands'>,
  high: number,
  items: V2Version[],
  after = 0,
  next: number | null = null,
  total = high,
): V2Page {
  const { libraryId, deviceId, epoch } = owner
  return { libraryId, deviceId, epoch, mode: 'changes', high, items, after, next, total }
}

export async function arrangementReplica() {
  const source = await freshReplica()
  const { write, owner, db } = source
  const song = incoming(1, 'unused'),
    arrangement = incoming(2, 'unused')
  const songId = song.fact.id,
    id = arrangement.fact.id
  song.fact.type = 'song'
  song.body = {
    title: 'Container',
    language: null,
    isDraft: false,
    isFavorite: false,
    isArchived: false,
  }
  arrangement.fact.type = 'arrangement'
  arrangement.body = { songId, name: 'Original', source: 'Prior', createdAt: 1 }
  expect(
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 2, [song, arrangement])),
  ).toBe('complete')
  const review = async () => {
    const summary = await readSyncSummary(db, owner)
    const pair = summary.openConflicts.find((item) => item.entityId === id)
    const snap = pair && summary.openConflictSnapshots.get(pair.id)
    if (!pair || !snap?.decision) throw new Error('Missing verified arrangement comparison')
    return (choice: ConflictResolutionChoice) =>
      resolveConflict(write, {
        choice,
        conflictId: pair.id,
        expectedLocalRev: snap.localRev,
        expectedLocalDeleted: snap.localDeleted,
        expectedRemoteRevision: pair.remoteRevision ?? null,
        expectedDependentToken: snap.dependentToken,
        copySuffix: '(copy)',
      })
  }
  return { ...source, song, arrangement, id, songId, review }
}

export async function conflictingArrangement(
  equal = false,
  localText = 'Local text',
  later?: string,
) {
  const source = await arrangementReplica()
  const { write, owner, db, claim, song, arrangement, id, songId } = source
  expect(
    (
      await saveChart(write, {
        songId,
        target: { kind: 'arrangement', id, rev: 1 },
        source: localText,
      })
    ).kind,
  ).toBe('ok')
  if (later)
    expect(
      (
        await saveChart(write, {
          songId,
          target: { kind: 'arrangement', id, rev: 2 },
          source: later,
        })
      ).kind,
    ).toBe('ok')
  const original = await claim()
  const remote = {
    ...arrangement,
    opId: crypto.randomUUID(),
    body: { ...arrangement.body, source: equal ? localText : 'Other text' },
    fact: { ...arrangement.fact, seq: 3, editSeq: 3, revision: 2, updatedAt: 3 },
  }
  const rejected: V2Receipt = {
    ...(await receipt(original)),
    reason: 'REVISION',
    status: 'conflict',
    members: [remote.fact],
    guards: [song.fact],
  }
  expect(await settleCommands(db, owner, original, [rejected])).toBe(0)
  expect(
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [remote], 2, null, 1)),
  ).toBe('held')
  return { ...source, original, remote }
}

export async function conflictingEntry(
  fault?: 'position' | 'arrangement' | 'setlist' | 'equal' | 'missing',
) {
  const source = await arrangementReplica()
  const { db, owner, write, claim, song, arrangement } = source
  const setlist = incoming(3, 'unused'),
    entry = incoming(4, 'unused')
  const setlistId = setlist.fact.id,
    entryId = entry.fact.id
  setlist.fact.type = 'setlist'
  setlist.body = { name: 'Schedule' }
  entry.fact.type = 'setlistEntry'
  const arrangementId = fault === 'missing' ? crypto.randomUUID() : arrangement.fact.id
  entry.body = {
    setlistId,
    arrangementId,
    position: 17,
    keyOverride: null,
    capoOverride: null,
    songTitle: 'Cached container',
    arrangementName: 'Cached box',
  }
  const second = incoming(5, 'unused')
  second.fact.type = 'setlist'
  second.body = { name: 'Separate' }
  expect(
    await stageChanges(
      db,
      await nextChanges(db, owner),
      changes(owner, 5, [setlist, entry, second], 2, null, 3),
    ),
  ).toBe('complete')
  expect(
    (
      await saveEntryNotes(write, {
        setlistId,
        entryId,
        base: { rev: 1, notes: null },
        text: 'Local note',
      })
    ).kind,
  ).toBe('ok')
  const first = await claim()
  const remote = {
    ...entry,
    opId: crypto.randomUUID(),
    body: {
      ...entry.body,
      notes: fault === 'equal' ? 'Local note' : 'Other note',
      ...(fault === 'position' ? { position: 42 } : {}),
      ...(fault === 'arrangement' ? { arrangementId: crypto.randomUUID() } : {}),
      ...(fault === 'setlist' ? { setlistId: second.fact.id } : {}),
    },
    fact: { ...entry.fact, seq: 6, editSeq: 6, revision: 2, updatedAt: 6 },
  }
  const parents = [song, arrangement, setlist]
  const guardsOf = (attempt: Claim) => {
    const command = attempt.push.commands[0]
    if (!command) throw new Error('Missing entry command')
    return command.guards.map((guard) => {
      if (fault === 'missing' && guard.id === arrangementId)
        return {
          id: arrangementId,
          type: 'arrangement' as const,
          state: 'absent' as const,
          revision: null,
          updatedAt: null,
          deletedAt: null,
          seq: null,
          editSeq: null,
        }
      const found = [...parents, remote].find((item) => item.fact.id === guard.id)
      if (!found) throw new Error('Unrecognized endpoint')
      return found.fact
    })
  }
  const conflict: V2Receipt = {
    ...(await receipt(first)),
    status: 'conflict',
    reason: 'REVISION',
    members: [remote.fact],
    guards: guardsOf(first),
  }
  expect(await settleCommands(db, owner, first, [conflict])).toBe(0)
  expect(
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 6, [remote], 5, null, 1)),
  ).toBe('held')
  const reviewEntry = async () => {
    const summary = await readSyncSummary(db, owner)
    const pair = summary.openConflicts.find((item) => item.entityId === entryId)
    const snap = pair && summary.openConflictSnapshots.get(pair.id)
    if (!pair || !snap?.decision) throw new Error('Missing verified entry comparison')
    expect(snap.decision.copyAllowed).toBe(false)
    return (choice: ConflictResolutionChoice) =>
      resolveConflict(write, {
        choice,
        conflictId: pair.id,
        expectedLocalRev: snap.localRev,
        expectedLocalDeleted: false,
        expectedRemoteRevision: pair.remoteRevision ?? null,
        expectedDependentToken: snap.dependentToken,
      })
  }
  return { ...source, entryId, setlistId, arrangementId, parents, remote, guardsOf, reviewEntry }
}

export async function conflictingSetlist(equal = false) {
  const source = await freshReplica()
  const { write, claim, db, owner } = source
  const saved = await createSetlist(write, { name: 'Local box' })
  if (saved.kind !== 'ok') throw new Error('Missing setlist')
  const original = await claim()
  const conflict: V2Receipt = {
    ...(await receipt(original)),
    status: 'conflict',
    reason: 'REVISION',
  }
  expect(await settleCommands(db, owner, original, [conflict])).toBe(0)
  const remote = incoming(1, 'unused', saved.value)
  remote.fact = conflict.members[0] ?? remote.fact
  remote.body = {
    name: equal ? 'Local box' : 'Remote box',
    date: null,
    notes: null,
    isArchived: false,
  }
  expect(await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [remote]))).toBe(
    'held',
  )
  const review = async () => {
    const summary = await readSyncSummary(db, owner)
    const pair = summary.openConflicts[0]
    if (!pair) throw new Error('Missing verified comparison')
    const snapshot = summary.openConflictSnapshots.get(pair.id)
    if (!snapshot) throw new Error('No reviewed cut')
    return (choice: ConflictResolutionChoice) =>
      resolveConflict(write, {
        conflictId: pair.id,
        choice,
        expectedLocalRev: snapshot.localRev,
        expectedLocalDeleted: snapshot.localDeleted,
        expectedRemoteRevision: pair.remoteRevision ?? null,
        expectedDependentToken: snapshot.dependentToken,
      })
  }
  return { ...source, original, remote, review, id: saved.value }
}
