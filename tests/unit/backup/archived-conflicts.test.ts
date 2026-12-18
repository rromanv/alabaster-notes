import { describe, expect, it, onTestFinished } from 'vitest'

import { buildHardenedZipBlob, readHardenedZip } from '@/archive/zip'
import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import { recoveredTitle } from '@/backup/archived-conflicts'
import { buildBackupRestorePlan, type BackupRestoreOptions } from '@/backup/plan'
import type { BackupOpenConflict, ParsedBackup } from '@/backup/schema'
import { restoreBackup } from '@/db/library/backup-operations'
import {
  readBackupRestoreSnapshot,
  readCatalogAuditSnapshot,
  readFullBackupSnapshot,
  readSetlistDetail,
} from '@/db/library/live'
import {
  addTagToSongs,
  deleteSong,
  keepOneTagLink,
  unifyTagSpelling,
  updateSong,
} from '@/db/library/operations'
import { localRevOf, recordOf } from '@/db/library/records'
import {
  applyPullPage,
  applyPushReceipts,
  claimPushBatch,
  readSyncMeta,
  resolveConflict,
} from '@/db/library/sync-operations'
import { libraryTables } from '@/db/records'
import { auditCatalog } from '@/library/catalog-audit'
import { exportSetlistBundle } from '@/setlists/bundle'

import {
  ChangesResponseSchema,
  PushReceiptSchema,
  type ChangeItem,
} from '../../../src/shared/api/sync'
import { ALICE, BOB, enrolledLibrary } from '../../support/library-session'

const options: BackupRestoreOptions = {
  mode: 'merge',
  conflictStrategy: 'keep-both',
  restorePreferences: false,
  includeUnresolvedEdits: false,
  includeArchivedConflicts: true,
  copySuffix: '(from backup)',
  draftSuffix: '(backup draft)',
  recoveredSuffix: '(recovered)',
}

const exportOptions = { fallbackName: 'File', appVersion: '1.9.0' }
const uuid = () => crypto.randomUUID()
const lowerTagId = '40000000-0000-4000-8000-000000000001'
const higherTagId = '40000000-0000-4000-8000-000000000002'
const identity = () => ({ id: uuid(), entityId: uuid(), createdAt: 1 })
const metadata = (title: string, notes = 'Entry') => ({
  title,
  notes,
  language: null,
  isDraft: false,
  isFavorite: false,
  isArchived: false,
})

async function setup(account = ALICE) {
  const env = await enrolledLibrary([], account)
  onTestFinished(() => {
    env.close()
  })
  const { access, handle } = await env.connection()
  if (!handle.db) throw new Error('Missing test database')
  const db = handle.db
  const deps = { access, session: env.session }
  const envelope = (id: string) => ({
    id,
    libraryId: account.library,
    revision: 1,
    updatedAt: 1,
    deletedAt: null,
  })
  const snapshot = () => readBackupRestoreSnapshot(db, env.session)
  const prepare = async (parsed: ParsedBackup, changes: Partial<BackupRestoreOptions> = {}) =>
    buildBackupRestorePlan(parsed, await snapshot(), { ...options, ...changes })
  const exportPairs = async (pairs: BackupOpenConflict[]) => {
    const rows = await readFullBackupSnapshot(access, env.session)
    return exportFullBackup(
      {
        ...rows,
        openConflicts: pairs.map((pair) => ({
          ...pair,
          status: 'open' as const,
          libraryId: account.library,
          baseRevision: 42,
          remoteRevision: 43,
        })),
      },
      exportOptions,
    )
  }
  const backup = async (pairs: BackupOpenConflict[]) => {
    const exported = await exportPairs(pairs)
    return parseBackupBytes(new Uint8Array(await exported.file.blob.arrayBuffer()))
  }
  return {
    env,
    handle,
    deps,
    envelope,
    tables: libraryTables(db),
    db,
    prepare,
    backup,
    exportPairs,
  }
}

describe('archived conflict recovery', () => {
  it('reserves the active remote tag through use-server resolution and re-export', async () => {
    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      if (!handle.db) throw new Error('Missing test database')
      const db = handle.db
      const tables = libraryTables(db)
      const { session } = env
      const entityId = crypto.randomUUID()
      const conflict = {
        id: crypto.randomUUID(),
        entityType: 'tag',
        entityId,
        libraryId: session.libraryId,
        baseRevision: 1,
        remoteRevision: 2,
        createdAt: 1,
        status: 'open' as const,
        local: { label: 'Alpha' },
        remote: { label: 'Beta' },
      }
      await tables.tags.put({
        id: entityId,
        libraryId: session.libraryId,
        label: 'Alpha',
        normalizedLabel: 'alpha',
        revision: 1,
        localRev: 1,
        updatedAt: 1,
        deletedAt: null,
      })
      await tables.conflicts.put(conflict)
      const snapshot = await readFullBackupSnapshot(access, session)
      const additional = {
        ...conflict,
        id: crypto.randomUUID(),
        entityId: crypto.randomUUID(),
        localDeleted: true,
        remote: { label: 'Gamma' },
      }
      const backup = await exportFullBackup(
        { ...snapshot, openConflicts: [...snapshot.openConflicts, additional] },
        exportOptions,
      )
      const parsed = await parseBackupBytes(new Uint8Array(await backup.file.blob.arrayBuffer()))
      const local = await readBackupRestoreSnapshot(db, session)
      const plan = buildBackupRestorePlan(parsed, local, options)
      expect((await restoreBackup({ access, session }, plan)).kind).toBe('ok')
      expect(await tables.conflicts.get(conflict.id)).toEqual(conflict)
      const resolved = await resolveConflict(
        { access, session },
        {
          conflictId: conflict.id,
          choice: 'use-server',
          expectedLocalRev: 1,
          expectedLocalDeleted: false,
          expectedRemoteRevision: 2,
        },
      )
      expect(resolved.kind).toBe('ok')
      const again = await exportFullBackup(
        await readFullBackupSnapshot(access, session),
        exportOptions,
      )
      const restored = await parseBackupBytes(new Uint8Array(await again.file.blob.arrayBuffer()))
      expect(restored.manifest.tags.map((tag) => tag.label).sort()).toEqual(['Beta', 'Gamma'])
      expect(await tables.tags.where('normalizedLabel').equals('beta').count()).toBe(1)
      expect(plan.preview.archived[0]?.remote).toBe('reserved')
    } finally {
      env.close()
    }
  })

  it('pins all active remote tag reservations, including unrelated IDs and folded spellings', async () => {
    const target = await setup()
    const pair = {
      ...identity(),
      entityType: 'tag' as const,
      local: { label: 'ALPHA' },
      remote: { label: 'Béta' },
    }
    const parsed = await target.backup([pair])
    const active = {
      ...identity(),
      entityType: 'tag',
      libraryId: ALICE.library,
      baseRevision: 2,
      status: 'open' as const,
      local: { label: 'Delta' },
      remote: { label: 'beta' },
    }
    const before = await target.prepare(parsed)
    await target.tables.conflicts.put(active)
    expect((await restoreBackup(target.deps, before)).kind).toBe('changed')
    const pinned = await target.prepare(parsed)
    expect(pinned.preview.archived[0]?.remote).toBe('reserved')
    expect(pinned.tags.map((item) => item.label)).toEqual(['ALPHA'])
    for (const update of [
      { remote: { label: 'Other' } },
      { remoteDeleted: true },
      { status: 'resolved' as const },
    ]) {
      await target.tables.conflicts.put({ ...active, ...update })
      expect((await restoreBackup(target.deps, pinned)).kind).toBe('changed')
      expect((await target.prepare(parsed)).tags).toHaveLength(2)
    }
    await target.tables.conflicts.delete(active.id)
    expect((await restoreBackup(target.deps, pinned)).kind).toBe('changed')
    expect(await target.tables.tags.count()).toBe(0)
    expect(await target.tables.outbox.count()).toBe(0)
  })

  it('blocks an ordinary tag and its links until a conflicting remote label is resolved', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const songId = uuid()
    const pair = {
      ...identity(),
      entityType: 'tag' as const,
      local: { label: 'Béta' },
      remote: { label: 'Gamma' },
    }
    await origin.tables.tags.put(recordOf('tag', pair.local, origin.envelope(pair.entityId)))
    await origin.tables.songs.put(recordOf('song', metadata('Folder'), origin.envelope(songId)))
    await origin.tables.songTags.put(
      recordOf('songTag', { songId, tagId: pair.entityId }, origin.envelope(uuid())),
    )
    const parsed = await origin.backup([pair])
    const ordinary = await origin.backup([])
    const active = {
      ...identity(),
      entityType: 'tag',
      libraryId: BOB.library,
      baseRevision: 1,
      remoteRevision: 2,
      status: 'open' as const,
      local: { label: 'Alpha' },
      remote: { label: 'Beta' },
    }
    await target.tables.tags.put({
      ...recordOf('tag', active.local, target.envelope(active.entityId)),
      localRev: 1,
    })
    const stale = await target.prepare(ordinary)
    await target.tables.conflicts.put(active)
    expect((await restoreBackup(target.deps, stale)).kind).toBe('changed')
    for (const mode of ['merge', 'replace'] as const) {
      for (const includeArchivedConflicts of [true, false]) {
        const blocked = await target.prepare(parsed, { mode, includeArchivedConflicts })
        expect(blocked.preview.blockedByTagConflict).toBe(true)
        expect(blocked.preview.archived[0]?.local).toBe('reserved')
        expect((await restoreBackup(target.deps, blocked)).kind).toBe('invalid')
      }
    }
    expect((await target.prepare(ordinary)).preview.blockedByTagConflict).toBe(true)
    expect(await target.tables.songs.count()).toBe(0)
    expect(await target.tables.songTags.count()).toBe(0)
    expect(await target.tables.outbox.count()).toBe(0)
    expect(await target.tables.conflicts.get(active.id)).toEqual(active)
    const resolved = await resolveConflict(target.deps, {
      conflictId: active.id,
      choice: 'use-server',
      expectedLocalRev: 1,
      expectedLocalDeleted: false,
      expectedRemoteRevision: 2,
    })
    expect(resolved.kind).toBe('ok')
    const retry = await target.prepare(parsed)
    expect(retry.preview.blockedByTagConflict).toBe(false)
    expect((await restoreBackup(target.deps, retry)).kind).toBe('ok')
    const restored = await target.backup([])
    expect(restored.manifest.tags.map((tag) => tag.label).sort()).toEqual(['Beta', 'Gamma'])
    expect(restored.manifest.songTags).toMatchObject([{ songId, tagId: active.entityId }])
  })

  it.each(['(copy)', '(copia)'])(
    'reserves the active tag’s Save as New Copy name %s',
    async (copySuffix) => {
      const origin = await setup()
      const target = await setup(BOB)
      const active = {
        ...identity(),
        entityType: 'tag',
        libraryId: BOB.library,
        baseRevision: 1,
        remoteRevision: 2,
        status: 'open' as const,
        local: { label: 'Alpha' },
        remote: { label: 'Beta' },
      }
      const archived = {
        ...identity(),
        entityType: 'tag' as const,
        local: { label: 'Gamma' },
        remote: { label: `ÁLPHA ${copySuffix}` },
      }
      const parsed = await origin.backup([archived])
      await target.tables.tags.put({
        ...recordOf('tag', active.local, target.envelope(active.entityId)),
        localRev: 1,
      })
      const stale = await target.prepare(parsed)
      await target.tables.conflicts.put(active)
      expect((await restoreBackup(target.deps, stale)).kind).toBe('changed')
      const plan = await target.prepare(parsed)
      expect(plan.preview.archived[0]).toMatchObject({ local: 'copy', remote: 'reserved' })
      expect(plan.tags.map((tag) => tag.label)).toEqual(['Gamma'])
      await origin.tables.tags.put(recordOf('tag', archived.remote, origin.envelope(uuid())))
      const ordinary = await target.prepare(await origin.backup([]))
      expect(ordinary.preview.blockedByTagConflict).toBe(true)
      expect((await restoreBackup(target.deps, ordinary)).kind).toBe('invalid')
      expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
      const resolved = await resolveConflict(target.deps, {
        conflictId: active.id,
        choice: 'save-as-new',
        copySuffix,
        expectedLocalRev: 1,
        expectedLocalDeleted: false,
        expectedRemoteRevision: 2,
      })
      expect(resolved.kind).toBe('ok')
      const restored = await target.backup([])
      expect(restored.manifest.tags.map((tag) => tag.label).sort()).toEqual([
        `Alpha ${copySuffix}`,
        'Beta',
        'Gamma',
      ])
    },
  )

  it('reserves the fitted copy label after replacement and rechecks the live tag revision', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const active = {
      ...identity(),
      entityType: 'tag',
      libraryId: BOB.library,
      baseRevision: 1,
      remoteRevision: 2,
      status: 'open' as const,
      local: { label: 'Alpha' },
      remote: { label: 'Beta' },
    }
    await target.tables.tags.put({
      ...recordOf('tag', active.local, target.envelope(active.entityId)),
      localRev: 1,
    })
    await target.tables.conflicts.put(active)
    const label = 'x'.repeat(56)
    await origin.tables.tags.put(recordOf('tag', { label }, origin.envelope(active.entityId)))
    const pair = {
      ...identity(),
      entityType: 'tag' as const,
      localDeleted: true,
      local: { label: 'Old' },
      remote: { label: `${label} (co` },
    }
    const parsed = await origin.backup([pair])
    const merge = await target.prepare(parsed)
    expect(merge.preview.archived[0]?.remote).toBe('copy')
    const replace = await target.prepare(parsed, { mode: 'replace' })
    expect(replace.preview.archived[0]?.remote).toBe('reserved')
    expect((await restoreBackup(target.deps, replace)).kind).toBe('ok')
    expect((await restoreBackup(target.deps, merge)).kind).toBe('changed')
    expect((await target.prepare(parsed)).preview.archived[0]?.remote).toBe('reserved')
    const resolved = await resolveConflict(target.deps, {
      conflictId: active.id,
      choice: 'save-as-new',
      copySuffix: '(copia)',
      expectedLocalRev: 2,
      expectedLocalDeleted: false,
      expectedRemoteRevision: 2,
    })
    expect(resolved.kind).toBe('ok')
    const restored = await target.backup([])
    expect(restored.manifest.tags.map((tag) => tag.label).sort()).toEqual([
      'Beta',
      pair.remote.label,
    ])
  })

  it.each([
    ['survivor', '(copy)'],
    ['survivor', '(copia)'],
    ['own remote', '(copy)'],
    ['own remote', '(copia)'],
    ['other remote', '(copy)'],
    ['removed', '(copia)'],
  ] as const)(
    'checks a replacement’s new copy name against %s %s',
    async (scenario, copySuffix) => {
      const origin = await setup()
      const target = await setup(BOB)
      const collision = `Béta ${copySuffix}`
      const active = {
        ...identity(),
        entityType: 'tag',
        libraryId: BOB.library,
        baseRevision: 1,
        remoteRevision: 2,
        status: 'open' as const,
        local: { label: 'Alpha' },
        remote: { label: scenario === 'own remote' ? collision : 'Delta' },
      }
      const other = {
        ...active,
        ...identity(),
        local: { label: scenario === 'other remote' ? 'Other' : collision },
        remote: { label: collision },
      }
      await target.tables.tags.put({
        ...recordOf('tag', active.local, target.envelope(active.entityId)),
        localRev: 1,
      })
      await target.tables.conflicts.put(active)
      await origin.tables.tags.put(
        recordOf('tag', { label: 'Beta' }, origin.envelope(active.entityId)),
      )
      if (scenario !== 'own remote') {
        await target.tables.tags.put(recordOf('tag', other.local, target.envelope(other.entityId)))
        if (scenario !== 'removed') {
          await origin.tables.tags.put(
            recordOf('tag', other.local, origin.envelope(other.entityId)),
          )
        }
        if (scenario === 'other remote') await target.tables.conflicts.put(other)
      }
      const parsed = await origin.backup([])
      expect((await target.prepare(parsed)).preview.blockedByTagConflict).toBe(false)
      const replace = await target.prepare(parsed, {
        mode: 'replace',
        includeArchivedConflicts: false,
      })
      const blocked = scenario !== 'removed'
      expect(replace.preview.blockedByTagConflict).toBe(blocked)
      const before = await target.tables.tags.toArray()
      expect((await restoreBackup(target.deps, replace)).kind).toBe(blocked ? 'invalid' : 'ok')
      if (blocked) {
        expect(await target.tables.tags.toArray()).toEqual(before)
        expect(await target.tables.outbox.count()).toBe(0)
      }
      const resolved = await resolveConflict(target.deps, {
        conflictId: active.id,
        choice: 'save-as-new',
        copySuffix,
        expectedLocalRev: blocked ? 1 : 2,
        expectedLocalDeleted: false,
        expectedRemoteRevision: 2,
      })
      expect(resolved.kind).toBe('ok')
      if (scenario === 'other remote') {
        const accepted = await resolveConflict(target.deps, {
          conflictId: other.id,
          choice: 'use-server',
          expectedLocalRev: 0,
          expectedLocalDeleted: false,
          expectedRemoteRevision: 2,
        })
        expect(accepted.kind).toBe('ok')
      }
      const labels = (await target.backup([])).manifest.tags.map((tag) => tag.label)
      expect(labels).toContain(`${blocked ? 'Alpha' : 'Beta'} ${copySuffix}`)
      if (blocked) {
        expect(labels).toContain(collision)
        expect((await restoreBackup(target.deps, replace)).kind).toBe('changed')
        const retry = await target.prepare(parsed, { mode: 'replace' })
        expect(retry.preview.blockedByTagConflict).toBe(false)
        expect((await restoreBackup(target.deps, retry)).kind).toBe('ok')
        expect((await target.backup([])).manifest.tags.map((tag) => tag.label)).toContain('Beta')
      }
    },
  )

  it.each([true, false])('recognizes an exact surviving tag (exact first: %s)', async (first) => {
    const origin = await setup()
    const target = await setup(BOB)
    const ids: [string, string] = [uuid(), uuid()]
    ids.sort()
    const entityId = ids[first ? 0 : 1]
    const pair = {
      ...identity(),
      entityId,
      entityType: 'tag' as const,
      local: { label: 'Alpha' },
      remote: { label: 'Álpha' },
    }
    await origin.tables.tags.put(recordOf('tag', pair.local, origin.envelope(entityId)))
    await target.tables.tags.put(recordOf('tag', pair.local, target.envelope(entityId)))
    await target.tables.tags.put(
      recordOf('tag', { label: 'ALPHA' }, target.envelope(ids[first ? 1 : 0])),
    )
    const plan = await target.prepare(await origin.backup([pair]))
    expect(plan.preview.archived[0]).toMatchObject({ local: 'included', remote: 'spelling' })
    expect(plan.tags).toHaveLength(0)
  })

  it('stops an unreadable export after reconnect until duplicate tags are unified', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const pair = {
      ...identity(),
      entityType: 'tag' as const,
      local: { label: 'Gamma' },
      remote: { label: 'Beta' },
    }
    await origin.tables.tags.put(recordOf('tag', pair.local, origin.envelope(pair.entityId)))
    await target.tables.tags.put(
      recordOf('tag', { label: 'Alpha' }, target.envelope(pair.entityId)),
    )
    const plan = await target.prepare(await origin.backup([pair]))
    expect(plan.preview.archived[0]).toMatchObject({ local: 'keptExisting', remote: 'copy' })
    expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
    const batch = await claimPushBatch(target.db, target.env.session, 3000)
    expect(batch).toHaveLength(1)
    const operation = batch[0]?.operation
    if (!operation) throw new Error('Missing recovery operation')
    const { entityId, entityType, opId } = operation
    expect(entityId).not.toBe(pair.entityId)
    const receipt = PushReceiptSchema.parse({
      entityId,
      entityType,
      opId,
      status: 'accepted',
      seq: '3',
      revision: 1,
      updatedAt: 3001,
      deletedAt: null,
    })
    const accepted = await applyPushReceipts(
      target.db,
      target.env.session,
      [receipt],
      3002,
      batch,
      uuid,
    )
    expect(accepted.acceptedCount).toBe(1)
    const update = {
      type: 'tag',
      changeType: 'upsert',
      data: JSON.stringify(pair.remote),
      deletedAt: null,
    }
    const page = ChangesResponseSchema.parse({
      libraryId: BOB.library,
      head: '3',
      cursor: '3',
      hasMore: false,
      items: [
        { ...update, id: pair.entityId, revision: 2, seq: '2', lastOpId: uuid(), updatedAt: 2000 },
        { ...update, id: entityId, revision: 1, seq: '3', lastOpId: opId, updatedAt: 3001 },
      ],
    })
    expect(await applyPullPage(target.db, target.env.session, page, 3003)).toMatchObject({
      kind: 'ok',
      appliedCount: 2,
      conflictCount: 0,
    })
    await expect(target.exportPairs([])).rejects.toMatchObject({ code: 'duplicateTags' })
    expect(await target.tables.tags.count()).toBe(2)
    expect(await target.tables.outbox.count()).toBe(0)
    const audit = auditCatalog(await readCatalogAuditSnapshot(target.db, target.env.session))
    const group = audit.tagGroups[0]
    if (!group) throw new Error('Missing duplicate tag group')
    expect([...group.tagIds].sort()).toEqual([entityId, pair.entityId].sort())
    expect((await unifyTagSpelling(target.deps, group.tagIds, group.suggested)).kind).toBe('ok')
    const { manifest } = await target.backup([])
    expect(manifest.tags).toMatchObject([{ label: 'Beta' }])
    const legacy = await buildHardenedZipBlob([
      {
        name: 'backup.json',
        text: JSON.stringify({
          ...manifest,
          tags: [...manifest.tags, { id: uuid(), label: 'BÉTA', updatedAt: 4 }],
        }),
      },
    ])
    await expect(
      parseBackupBytes(new Uint8Array(await legacy.arrayBuffer())),
    ).rejects.toMatchObject({
      code: 'invalidManifest',
    })
  })

  it.each([
    ['C', 'c', 'C++'],
    ['x'.repeat(59) + ' ', 'X'.repeat(59) + ' ', 'x'.repeat(59)],
  ] as const)(
    'cleans up only the folded duplicate of "%s" and retains other links',
    async (label, variant, distinct) => {
      const target = await setup()
      async function addLinkedTag(name: string, tagId: string) {
        const tag = recordOf('tag', { label: name }, target.envelope(tagId))
        const song = recordOf('song', metadata('Folder'), target.envelope(uuid()))
        const link = recordOf(
          'songTag',
          { songId: song.id, tagId: tag.id },
          target.envelope(uuid()),
        )
        await target.tables.tags.put(tag)
        await target.tables.songs.put(song)
        await target.tables.songTags.put(link)
        return { tag, link }
      }
      const keep = await addLinkedTag(variant, lowerTagId)
      const duplicate = await addLinkedTag(label, higherTagId)
      const other = await addLinkedTag(distinct, uuid())
      await expect(target.exportPairs([])).rejects.toMatchObject({ code: 'duplicateTags' })
      const audit = auditCatalog(await readCatalogAuditSnapshot(target.db, target.env.session))
      const group = audit.tagGroups.find((item) => item.tagIds.includes(keep.tag.id))
      if (!group) throw new Error('Missing duplicate tag group')
      expect([...group.tagIds].sort()).toEqual([keep.tag.id, duplicate.tag.id].sort())
      expect(group.duplicate).toBe(true)
      expect(await unifyTagSpelling(target.deps, group, label)).toMatchObject({
        kind: 'ok',
        value: { keeperTagId: keep.tag.id, mergedTagCount: 1 },
      })
      expect(await target.tables.tags.get(other.tag.id)).toEqual(other.tag)
      expect(await target.tables.songTags.get(other.link.id)).toEqual(other.link)
      const { manifest } = await target.backup([])
      expect(manifest.tags.map((tag) => tag.label).sort()).toEqual([label, distinct].sort())
      expect(manifest.songTags).toHaveLength(3)
      expect(manifest.songTags).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ songId: other.link.songId, tagId: other.tag.id }),
          expect.objectContaining({ songId: duplicate.link.songId, tagId: keep.tag.id }),
        ]),
      )
    },
  )

  it.each([
    [true, false, 'Beta', 'Béta'],
    [true, true, 'Beta', 'Béta'],
    [false, false, 'Beta', 'Béta'],
    [false, true, 'Beta', 'Béta'],
    [true, false, 'Beta', 'Beta'],
    [false, true, 'Béta', 'Béta'],
  ] as const)(
    'preserves a shared link after offline cleanup (recovered ID first: %s, reverse push: %s, %s vs %s)',
    async (recoveredFirst, reverse, firstChoice, secondChoice) => {
      const origin = await setup()
      const first = await setup(BOB)
      const second = await setup(BOB)
      const songId = uuid()
      const originalId = recoveredFirst ? higherTagId : lowerTagId
      const recoveredId = recoveredFirst ? lowerTagId : higherTagId
      const oldLink = { songId, tagId: originalId }
      const oldLinkId = uuid()
      const original = { label: 'Alpha' }
      for (const device of [first, second]) {
        await device.tables.songs.put(recordOf('song', metadata('Folder'), device.envelope(songId)))
        await device.tables.tags.put(recordOf('tag', original, device.envelope(originalId)))
        await device.tables.songTags.put(recordOf('songTag', oldLink, device.envelope(oldLinkId)))
      }
      const parsed = await origin.backup([
        {
          ...identity(),
          entityId: originalId,
          entityType: 'tag',
          local: original,
          remote: { label: 'Beta' },
        },
      ])
      const plan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(first.db, first.env.session),
        options,
        () => recoveredId,
      )
      expect(plan.tags).toMatchObject([{ id: recoveredId, label: 'Beta' }])
      expect((await restoreBackup(first.deps, plan)).kind).toBe('ok')
      expect(await addTagToSongs(first.deps, [songId], 'Beta')).toMatchObject({
        kind: 'ok',
        value: { taggedCount: 1 },
      })

      const newLink = await first.tables.songTags.where('tagId').equals(recoveredId).first()
      if (!newLink) throw new Error('Missing recovered association')
      const newLinkId = newLink.id
      const bodies = new Map<string, { body: unknown; revision: number }>()
      const changes = new Map<string, ChangeItem>()
      let seq = 1
      async function push(device: typeof first) {
        for (let pass = 0; pass < 2; pass++) {
          const batch = await claimPushBatch(device.db, device.env.session, 100 + seq)
          const receipts = batch.map(({ operation }) => {
            const { entityType, entityId, opId, mutation, baseRevision } = operation
            const deleted = mutation.op === 'delete'
            let change = changes.get(entityId)
            if (change) {
              // A second delete of the same entity converges at the first tombstone.
              expect(deleted).toBe(true)
              expect(change.changeType).toBe('delete')
            } else {
              const previous = bodies.get(entityId)
              expect(baseRevision).toBe(previous?.revision ?? null)
              if (entityType === 'tag' && deleted) {
                expect(
                  changes.get(entityId === originalId ? oldLinkId : newLinkId)?.changeType,
                ).toBe('delete')
              }
              seq++
              change = {
                id: entityId,
                type: entityType,
                lastOpId: opId,
                seq: String(seq),
                revision: (baseRevision ?? 0) + 1,
                updatedAt: seq,
                changeType: deleted ? 'delete' : 'upsert',
                deletedAt: deleted ? seq : null,
                data: JSON.stringify(deleted ? previous?.body : mutation.body),
              }
              changes.set(entityId, change)
            }
            const { revision, updatedAt, deletedAt } = change
            return PushReceiptSchema.parse({
              status: 'accepted',
              opId,
              entityId,
              entityType,
              seq: change.seq,
              revision,
              updatedAt,
              deletedAt,
            })
          })
          expect(
            await applyPushReceipts(
              device.db,
              device.env.session,
              receipts,
              200 + seq,
              batch,
              uuid,
            ),
          ).toMatchObject({
            acceptedCount: batch.length,
            conflictCount: 0,
            rejectedCount: 0,
            invalidBatch: false,
          })
        }
        expect(await device.tables.outbox.count()).toBe(0)
      }
      async function pullBoth() {
        const page = ChangesResponseSchema.parse({
          libraryId: BOB.library,
          head: String(seq),
          cursor: String(seq),
          hasMore: false,
          items: [...changes.values()],
        })
        for (const device of [first, second]) {
          expect(await applyPullPage(device.db, device.env.session, page, 300 + seq)).toMatchObject(
            {
              kind: 'ok',
              appliedCount: changes.size,
              conflictCount: 0,
            },
          )
        }
        changes.clear()
      }
      await push(first)
      expect(changes.size).toBe(2)
      const renamed = { label: 'Béta' }
      seq++
      changes.set(originalId, {
        type: 'tag',
        id: originalId,
        revision: 2,
        seq: String(seq),
        updatedAt: seq,
        deletedAt: null,
        changeType: 'upsert',
        data: JSON.stringify(renamed),
        lastOpId: uuid(),
      })
      await pullBoth()
      bodies.set(originalId, { body: renamed, revision: 2 })
      bodies.set(recoveredId, { body: { label: 'Beta' }, revision: 1 })
      bodies.set(oldLinkId, { body: oldLink, revision: 1 })
      bodies.set(newLinkId, { body: { songId, tagId: recoveredId }, revision: 1 })
      for (const [device, label] of [
        [first, firstChoice],
        [second, secondChoice],
      ] as const) {
        const snapshot = await readCatalogAuditSnapshot(device.db, device.env.session)
        const group = auditCatalog(snapshot).tagGroups[0]
        if (!group?.duplicate) throw new Error('Missing folded duplicate group')
        expect(snapshot.songTags).toHaveLength(2)
        expect(await unifyTagSpelling(device.deps, group, label)).toMatchObject({
          kind: 'ok',
          value: { keeperTagId: lowerTagId },
        })
        const local = await device.backup([])
        expect(local.manifest.tags).toMatchObject([{ id: lowerTagId, label }])
        expect(local.manifest.songTags).toHaveLength(1)
      }
      for (const device of reverse ? [second, first] : [first, second]) await push(device)
      expect(changes.get(higherTagId)?.changeType).toBe('delete')
      expect(changes.get(recoveredFirst ? oldLinkId : newLinkId)?.changeType).toBe('delete')
      if (firstChoice !== secondChoice) {
        expect(changes.get(lowerTagId)?.changeType).toBe('upsert')
      }
      await pullBoth()
      const label = recoveredFirst ? secondChoice : firstChoice
      for (const device of [first, second]) {
        const { manifest } = await device.backup([])
        expect(manifest.tags).toMatchObject([{ id: lowerTagId, label }])
        expect(manifest.songTags).toMatchObject([
          { id: recoveredFirst ? newLinkId : oldLinkId, songId, tagId: lowerTagId },
        ])
        expect(await device.tables.conflicts.count()).toBe(0)
        expect(await device.tables.outbox.count()).toBe(0)
      }
    },
  )

  it.each([false, true])(
    'refuses a mixed-path cleanup into a duplicate pair (reverse sync: %s)',
    async (reverse) => {
      const origin = await setup()
      const first = await setup(BOB)
      const second = await setup(BOB)
      const devices = [first, second]
      const songId = uuid()
      const linked = [
        { id: higherTagId, label: 'Alpha', linkId: uuid() },
        { id: uuid(), label: 'Project-Notes', linkId: uuid() },
        { id: uuid(), label: 'Project/Notes', linkId: uuid() },
      ]
      for (const device of devices) {
        await device.tables.songs.put(recordOf('song', metadata('Folder'), device.envelope(songId)))
        for (const { id, label, linkId } of linked) {
          await device.tables.tags.put(recordOf('tag', { label }, device.envelope(id)))
          await device.tables.songTags.put(
            recordOf('songTag', { songId, tagId: id }, device.envelope(linkId)),
          )
        }
      }
      const parsed = await origin.backup([
        {
          ...identity(),
          entityId: higherTagId,
          entityType: 'tag',
          local: { label: 'Alpha' },
          remote: { label: 'Project Notes' },
        },
      ])
      const plan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(first.db, first.env.session),
        options,
        () => lowerTagId,
      )
      expect((await restoreBackup(first.deps, plan)).kind).toBe('ok')
      expect(await addTagToSongs(first.deps, [songId], 'Project Notes')).toMatchObject({
        kind: 'ok',
        value: { taggedCount: 1 },
      })

      // Deliver the real outbox operations as validated receipts and incremental changes.
      let seq = 1
      const changes: ChangeItem[] = []
      async function push(device: typeof first) {
        for (let step = 0; step < 2; step++) {
          const batch = await claimPushBatch(device.db, device.env.session, 100 + seq)
          expect(batch).toHaveLength(1)
          const operation = batch[0]?.operation
          if (!operation) throw new Error('Expected parent and child in separate batches')
          const { entityType, entityId, opId, mutation, baseRevision } = operation
          const deleted = mutation.op === 'delete'
          expect(entityType).toBe(deleted === (step === 0) ? 'songTag' : 'tag')
          expect(baseRevision).toBe(deleted ? (entityId === higherTagId ? 2 : 1) : null)
          const row =
            entityType === 'tag'
              ? await device.tables.tags.get(entityId)
              : await device.tables.songTags.get(entityId)
          if (!row) throw new Error('Missing sync record')
          const data =
            'label' in row ? { label: row.label } : { songId: row.songId, tagId: row.tagId }
          if (mutation.op === 'put') expect(mutation.body).toEqual(data)
          const updatedAt = ++seq
          const version = {
            seq: String(seq),
            revision: (baseRevision ?? 0) + 1,
            updatedAt,
            deletedAt: deleted ? updatedAt : null,
          }
          changes.push({
            ...version,
            type: entityType,
            id: entityId,
            changeType: deleted ? 'delete' : 'upsert',
            lastOpId: opId,
            data: JSON.stringify(data),
          })
          const receipt = PushReceiptSchema.parse({
            ...version,
            status: 'accepted',
            opId,
            entityId,
            entityType,
          })
          expect(
            await applyPushReceipts(
              device.db,
              device.env.session,
              [receipt],
              200 + seq,
              batch,
              uuid,
            ),
          ).toMatchObject({
            acceptedCount: 1,
            conflictCount: 0,
            rejectedCount: 0,
            invalidBatch: false,
          })
        }
        expect(await device.tables.outbox.count()).toBe(0)
      }
      async function pull() {
        const page = ChangesResponseSchema.parse({
          libraryId: BOB.library,
          head: String(seq),
          cursor: String(seq),
          hasMore: false,
          items: changes,
        })
        for (const device of devices) {
          expect(await applyPullPage(device.db, device.env.session, page, 300 + seq)).toMatchObject(
            {
              kind: 'ok',
              appliedCount: changes.length,
              conflictCount: 0,
            },
          )
        }
        changes.length = 0
      }
      await push(first)
      const recoveredLink = changes.find((row) => row.type === 'songTag')
      if (!recoveredLink) throw new Error('Missing recovered association')
      changes.push({
        type: 'tag',
        id: higherTagId,
        seq: String(++seq),
        revision: 2,
        updatedAt: seq,
        deletedAt: null,
        changeType: 'upsert',
        lastOpId: uuid(),
        data: JSON.stringify({ label: 'project notes' }),
      })
      await pull()
      const snapshot = (device: typeof first) =>
        readCatalogAuditSnapshot(device.db, device.env.session)
      const duplicates = auditCatalog(await snapshot(first)).tagGroups.find(
        (group) => group.duplicate,
      )
      const before = await snapshot(second)
      const ordinary = auditCatalog(before).tagGroups.find((group) => !group.duplicate)
      if (!duplicates || !ordinary) throw new Error('Expected both cleanup paths')
      expect(before.songTags).toHaveLength(4)
      expect((await unifyTagSpelling(first.deps, duplicates, 'Project Notes')).kind).toBe('ok')
      for (const name of ['project notes', '  PRÓJECT NOTES  ']) {
        expect((await unifyTagSpelling(second.deps, ordinary, name)).kind).toBe('changed')
        expect(await snapshot(second)).toEqual(before)
        expect(await second.tables.outbox.count()).toBe(0)
      }
      // The owner can still choose a spelling within the ordinary group while offline.
      expect((await unifyTagSpelling(second.deps, ordinary, 'Project-Notes')).kind).toBe('ok')
      for (const device of reverse ? [second, first] : devices) await push(device)
      expect(new Set(changes.map((change) => change.id)).size).toBe(4)
      await pull()
      const dash = linked.find((tag) => tag.label === 'Project-Notes')
      if (!dash) throw new Error('Missing ordinary tag')
      for (const device of devices) {
        const { manifest } = await device.backup([])
        expect(manifest.tags).toHaveLength(2)
        expect(manifest.tags.map((tag) => tag.label).sort()).toEqual([
          'Project Notes',
          'Project-Notes',
        ])
        expect(manifest.songTags).toHaveLength(2)
        expect(manifest.songTags).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ id: recoveredLink.id, songId, tagId: lowerTagId }),
            expect.objectContaining({ id: dash.linkId, songId, tagId: dash.id }),
          ]),
        )
        expect(await device.tables.conflicts.count()).toBe(0)
        expect(await device.tables.outbox.count()).toBe(0)
      }
    },
  )

  it.each([false, true])(
    'refuses asymmetric Replace before a peer cleanup can erase both recovered tags (reverse IDs: %s)',
    async (reverse) => {
      const origin = await setup()
      const local = await setup(BOB)
      const peer = await setup(BOB)
      const songId = uuid()
      const localId = reverse ? higherTagId : lowerTagId
      const peerId = reverse ? lowerTagId : higherTagId
      const archive = await origin.backup([
        {
          ...identity(),
          entityType: 'tag',
          localDeleted: true,
          local: { label: 'Old' },
          remote: { label: 'Beta' },
        },
      ])
      for (const [device, id] of [
        [local, localId],
        [peer, peerId],
      ] as const) {
        await device.tables.songs.put(recordOf('song', metadata('Folder'), device.envelope(songId)))
        const recovery = buildBackupRestorePlan(
          archive,
          await readBackupRestoreSnapshot(device.db, device.env.session),
          options,
          () => id,
        )
        expect((await restoreBackup(device.deps, recovery)).kind).toBe('ok')
        expect(await addTagToSongs(device.deps, [songId], 'Beta')).toMatchObject({
          kind: 'ok',
          value: { taggedCount: 1 },
        })
      }
      const backup = await peer.backup([])
      const localLink = (await local.backup([])).manifest.songTags[0]
      if (!localLink) throw new Error('Missing original association')
      // Only the cleanup device has seen both independently recovered IDs.
      await peer.tables.tags.put(recordOf('tag', { label: 'Beta' }, peer.envelope(localId)))
      await peer.tables.songTags.put(
        recordOf('songTag', { songId, tagId: localId }, peer.envelope(localLink.id)),
      )
      const group = auditCatalog(
        await readCatalogAuditSnapshot(peer.db, peer.env.session),
      ).tagGroups.find((item) => item.duplicate)
      if (!group) throw new Error('Missing duplicate group')
      expect(await unifyTagSpelling(peer.deps, group, 'Beta')).toMatchObject({
        kind: 'ok',
        value: { keeperTagId: lowerTagId },
      })
      const plan = await local.prepare(backup, { mode: 'replace' })
      expect(plan.preview.blockedByTagConflict).toBe(false)
      expect(plan.preview.replaceBlocker).toBe('tagIdentityConflict')
      const state = () =>
        Promise.all([
          readBackupRestoreSnapshot(local.db, local.env.session),
          local.tables.outbox.toArray(),
        ])
      const before = await state()
      expect(before[1]).toHaveLength(2)
      const forced = { ...plan, preview: { ...plan.preview, replaceBlocker: null } }
      for (const attempt of [
        plan,
        forced,
        { ...forced, mode: 'merge' as const },
        { ...forced, tags: plan.tags.map((tag) => ({ ...tag, tombstoneId: localId })) },
      ]) {
        expect((await restoreBackup(local.deps, attempt)).kind).toBe('invalid')
        expect(await state()).toEqual(before)
      }
      const merge = await local.prepare(backup)
      expect(merge.preview.replaceBlocker).toBeNull()
      expect((await restoreBackup(local.deps, merge)).kind).toBe('ok')
      const { manifest } = await local.backup([])
      expect(manifest.tags).toMatchObject([{ id: localId }])
      expect(manifest.songTags).toMatchObject([{ id: localLink.id, tagId: localId, songId }])
    },
  )

  it.each([
    ['replace', 'tag'],
    ['merge', 'tag'],
    ['replace', 'songTag'],
    ['merge', 'songTag'],
  ] as const)(
    'refuses %s across an outstanding %s deletion under another ID',
    async (mode, type) => {
      const local = await setup(BOB)
      const peer = await setup(BOB)
      const songId = uuid()
      const oldLink = '50000000-0000-4000-8000-000000000001'
      const incomingLink = '50000000-0000-4000-8000-000000000002'
      const incomingTag = type === 'tag' ? higherTagId : lowerTagId
      const song = recordOf('song', metadata('Folder'), local.envelope(songId))
      for (const device of [local, peer]) await device.tables.songs.put(song)
      const songOnly = await local.backup([])
      const tag = recordOf('tag', { label: 'Béta' }, local.envelope(lowerTagId))
      const link = recordOf('songTag', { songId, tagId: lowerTagId }, local.envelope(oldLink))
      await local.tables.tags.put(tag)
      await local.tables.songTags.put(link)
      const original = await local.backup([])
      await peer.tables.tags.put(
        type === 'tag' ? recordOf('tag', { label: 'BETA' }, peer.envelope(incomingTag)) : tag,
      )
      await peer.tables.songTags.put(
        recordOf('songTag', { songId, tagId: incomingTag }, peer.envelope(incomingLink)),
      )
      const backup = await peer.backup([])
      // Only the peer has pulled both identities, and cleanup picks the lower ID.
      await peer.tables.tags.put(tag)
      await peer.tables.songTags.put(link)
      const audit = auditCatalog(await readCatalogAuditSnapshot(peer.db, peer.env.session))
      if (type === 'tag') {
        const group = audit.tagGroups.find((item) => item.duplicate)
        if (!group) throw new Error('Missing duplicate tags')
        expect(await unifyTagSpelling(peer.deps, group, tag.label)).toMatchObject({
          kind: 'ok',
          value: { keeperTagId: lowerTagId },
        })
        const first = await local.prepare(songOnly, { mode: 'replace' })
        expect((await restoreBackup(local.deps, first)).kind).toBe('ok')
      } else {
        const group = audit.duplicateTagLinks[0]
        if (!group) throw new Error('Missing duplicate links')
        expect((await keepOneTagLink(peer.deps, group)).kind).toBe('ok')
        const removal = await updateSong(local.deps, {
          songId,
          songRev: localRevOf(song),
          patch: {},
          removeTagIds: [lowerTagId],
        })
        expect(removal.kind).toBe('ok')
      }
      expect((await peer.backup([])).manifest.songTags).toMatchObject([{ id: oldLink }])
      const prepare = () => local.prepare(backup, { mode })
      const pending = await local.tables.outbox.toArray()
      expect(pending).toHaveLength(type === 'tag' ? 2 : 1)
      const state = () => Promise.all(Object.values(local.tables).map((table) => table.toArray()))
      const before = await state()
      const plan = await prepare()
      expect(plan.songTags).toMatchObject([{ id: incomingLink, tagId: incomingTag, songId }])
      expect(plan.preview.pendingDeletion).toEqual({ type, label: tag.label })
      expect((await restoreBackup(local.deps, plan)).kind).toBe('invalid')
      const forced = { ...plan, preview: { ...plan.preview, pendingDeletion: null } }
      expect((await restoreBackup(local.deps, forced)).kind).toBe('invalid')
      const bypass = {
        ...forced,
        preconditions: { ...plan.preconditions, blockedByDeletion: false },
      }
      expect((await restoreBackup(local.deps, bypass)).kind).toBe('invalid')
      const fakeCopy =
        type === 'tag'
          ? { ...bypass, tags: plan.tags.map((item) => ({ ...item, tombstoneId: lowerTagId })) }
          : {
              ...bypass,
              songTags: plan.songTags.map((item) => ({ ...item, tombstoneId: oldLink })),
            }
      expect((await restoreBackup(local.deps, fakeCopy)).kind).toBe('invalid')
      expect(await state()).toEqual(before)
      // A genuine fresh copy of the deleted identity does not revive it or consume its delete.
      const own = await local.prepare(original, { mode: 'replace' })
      expect(own.preview.pendingDeletion).toBeNull()
      expect((await restoreBackup(local.deps, own)).kind).toBe('ok')
      const restored = await local.backup([])
      expect(restored.manifest.songTags).toHaveLength(1)
      expect(restored.manifest.songTags[0]?.id).not.toBe(oldLink)
      expect((await local.tables.songTags.get(oldLink))?.deletedAt).toBeTypeOf('number')
      if (type === 'tag') {
        expect(restored.manifest.tags[0]?.id).not.toBe(lowerTagId)
        expect((await local.tables.tags.get(lowerTagId))?.deletedAt).toBeTypeOf('number')
      }
      expect(await local.tables.outbox.toArray()).toEqual(expect.arrayContaining(pending))
    },
  )

  it.each(['tag', 'songTag'] as const)(
    'a copy exemption cannot hide another outstanding %s deletion',
    async (type) => {
      const local = await setup(BOB)
      const songId = uuid()
      const linkId = uuid()
      const tag = recordOf('tag', { label: 'Beta' }, local.envelope(lowerTagId))
      const link = recordOf('songTag', { songId, tagId: tag.id }, local.envelope(linkId))
      await local.tables.songs.put(recordOf('song', metadata('Folder'), local.envelope(songId)))
      await local.tables.tags.put(tag)
      if (type === 'songTag') await local.tables.songTags.put(link)
      const original = await local.backup([])
      for (const id of [type === 'tag' ? tag.id : link.id, uuid()]) {
        if (type === 'tag') await local.tables.tags.put({ ...tag, id, deletedAt: 2 })
        else await local.tables.songTags.put({ ...link, id, deletedAt: 2 })
        await local.tables.outbox.add({
          ...local.deps.session,
          entityType: type,
          entityId: id,
          opId: uuid(),
          baseRevision: 1,
          mutation: { op: 'delete' },
          status: 'pending',
          attempts: 0,
          createdAt: 2,
        })
      }
      const plan = await local.prepare(original, { mode: 'replace' })
      expect(plan.preview.pendingDeletion).toEqual({ type, label: tag.label })
      const before = await local.tables.outbox.toArray()
      expect((await restoreBackup(local.deps, plan)).kind).toBe('invalid')
      expect(await local.tables.outbox.toArray()).toEqual(before)
    },
  )

  it.each(['tag', 'songTag'] as const)(
    'rechecks owned %s deletes after preview without invalidating unrelated queue edits',
    async (type) => {
      const local = await setup(BOB)
      const peer = await setup()
      const songId = uuid()
      const removedId = uuid()
      const label = 'ÁLPHA'
      for (const device of [local, peer]) {
        await device.tables.songs.put(recordOf('song', metadata('Box'), device.envelope(songId)))
      }
      await peer.tables.tags.put(recordOf('tag', { label: 'alpha' }, peer.envelope(higherTagId)))
      await peer.tables.songTags.put(
        recordOf('songTag', { songId, tagId: higherTagId }, peer.envelope(uuid())),
      )
      const backup = await peer.backup([])
      const deleted = { ...local.envelope(removedId), deletedAt: 2 }
      if (type === 'tag') {
        await local.tables.tags.put(recordOf('tag', { label }, deleted))
      } else {
        // Merge must compare the mapped pair, not just the IDs inside the ZIP.
        await local.tables.tags.put(recordOf('tag', { label }, local.envelope(lowerTagId)))
        await local.tables.songTags.put(recordOf('songTag', { songId, tagId: lowerTagId }, deleted))
      }
      const prepare = () => local.prepare(backup)
      const clean = await prepare()
      const deletion = {
        ...local.deps.session,
        entityType: type,
        entityId: removedId,
        opId: uuid(),
        baseRevision: 1,
        mutation: { op: 'delete' },
        status: 'pending' as const,
        attempts: 0,
        createdAt: 2,
      }
      const seq = await local.tables.outbox.add({ ...deletion })
      const state = () => Promise.all(Object.values(local.tables).map((table) => table.toArray()))
      for (const status of ['pending', 'in-flight', 'failed'] as const) {
        await local.tables.outbox.update(seq, { status, attempts: status === 'pending' ? 0 : 1 })
        const before = await state()
        expect((await restoreBackup(local.deps, clean)).kind).toBe('changed')
        expect((await prepare()).preview.pendingDeletion).toEqual({ type, label })
        expect(await state()).toEqual(before)
      }
      const blocked = await prepare()
      // Re-read the record behind the delete too. Neither the queue nor live revisions change.
      if (type === 'tag') {
        await local.tables.tags.update(removedId, { label: 'Other', normalizedLabel: 'other' })
      } else {
        await local.tables.songTags.update(removedId, { songId: uuid() })
      }
      const moved = await state()
      expect((await prepare()).preview.pendingDeletion).toBeNull()
      expect((await restoreBackup(local.deps, blocked)).kind).toBe('changed')
      expect(await state()).toEqual(moved)
      if (type === 'tag') {
        await local.tables.tags.update(removedId, { label, normalizedLabel: 'alpha' })
      } else {
        await local.tables.songTags.update(removedId, { songId })
      }
      const restored = await state()
      expect((await restoreBackup(local.deps, clean)).kind).toBe('changed')
      expect(await state()).toEqual(restored)
      await local.tables.outbox.delete(seq)
      const after = await state()
      expect((await restoreBackup(local.deps, blocked)).kind).toBe('changed')
      expect(await state()).toEqual(after)
      const retry = await prepare()
      expect(retry.preview.pendingDeletion).toBeNull()
      await local.tables.outbox.bulkAdd([
        { ...deletion, userId: ALICE.id },
        { ...deletion, opId: uuid(), libraryId: ALICE.library },
        { ...deletion, opId: uuid(), entityId: uuid() },
        {
          ...deletion,
          opId: uuid(),
          mutation: { op: 'put', body: type === 'tag' ? { label } : { songId, tagId: lowerTagId } },
        },
      ])
      const unrelated = await local.tables.outbox.toArray()
      expect((await prepare()).preview.pendingDeletion).toBeNull()
      expect((await restoreBackup(local.deps, retry)).kind).toBe('ok')
      expect(await local.tables.outbox.toArray()).toEqual(expect.arrayContaining(unrelated))
      expect((await local.backup([])).manifest.songTags).toMatchObject([
        { songId, tagId: type === 'tag' ? higherTagId : lowerTagId },
      ])
    },
  )

  it.each(['merge', 'replace'] as const)(
    'protects a pending unlink across equivalent tags even without a tag write (%s)',
    async (mode) => {
      const local = await setup(BOB)
      const peer = await setup(BOB)
      const songId = uuid()
      for (const device of [local, peer]) {
        await device.tables.songs.add(recordOf('song', metadata('Folder'), device.envelope(songId)))
        await device.tables.tags.add(
          recordOf('tag', { label: 'Beta' }, device.envelope(higherTagId)),
        )
      }
      await local.tables.tags.add(recordOf('tag', { label: 'Béta' }, local.envelope(lowerTagId)))
      await local.tables.songTags.add(
        recordOf('songTag', { songId, tagId: lowerTagId }, local.envelope(uuid())),
      )
      await peer.tables.songTags.add(
        recordOf('songTag', { songId, tagId: higherTagId }, peer.envelope(uuid())),
      )
      const backup = await peer.backup([])
      const earlier = await local.prepare(backup, { mode })
      expect(
        (
          await updateSong(local.deps, {
            songId,
            songRev: 0,
            patch: {},
            removeTagIds: [lowerTagId],
          })
        ).kind,
      ).toBe('ok')
      const state = () => Promise.all(Object.values(local.tables).map((table) => table.toArray()))
      const before = await state()
      expect((await restoreBackup(local.deps, earlier)).kind).toBe('changed')
      const plan = await local.prepare(backup, { mode })
      expect(plan.tags).toEqual([])
      expect(plan.songTags).toMatchObject([{ songId, tagId: higherTagId }])
      expect(plan.preview.pendingDeletion).toEqual({ type: 'songTag', label: 'Beta' })
      expect((await restoreBackup(local.deps, plan)).kind).toBe('invalid')
      expect(await state()).toEqual(before)
    },
  )

  it('never folds a pending rename of a synced tag into a Replace deletion', async () => {
    const local = await setup(BOB)
    const peer = await setup(BOB)
    const label = 'Project-Notes'
    await local.tables.tags.add(recordOf('tag', { label }, local.envelope(lowerTagId)))
    await peer.tables.tags.add(recordOf('tag', { label }, peer.envelope(higherTagId)))
    const backup = await peer.backup([])
    expect((await unifyTagSpelling(local.deps, [lowerTagId], 'Project Notes')).kind).toBe('ok')
    const pending = await local.tables.outbox.toArray()
    expect(pending).toMatchObject([
      {
        entityId: lowerTagId,
        baseRevision: 1,
        mutation: { op: 'put', body: { label: 'Project Notes' } },
      },
    ])
    const plan = await local.prepare(backup, { mode: 'replace' })
    expect(plan.preview.replaceBlocker).toBeNull()
    expect(plan.tagBlocked).toBe(true)
    expect(await restoreBackup(local.deps, plan)).toMatchObject({
      kind: 'changed',
      reason: 'pending-child',
    })
    expect((await restoreBackup(local.deps, { ...plan, tagBlocked: false })).kind).toBe('invalid')
    expect(await local.tables.outbox.toArray()).toEqual(pending)
    expect((await local.backup([])).manifest.tags).toMatchObject([
      { id: lowerTagId, label: 'Project Notes' },
    ])
  })

  it.each(['merge', 'replace'] as const)(
    'keeps an accepted unlink protected through offline reopen until pull (%s)',
    async (mode) => {
      const local = await setup(BOB)
      const peer = await setup(BOB)
      const songId = uuid()
      const link = { songId, tagId: lowerTagId }
      const removed = uuid()
      const incoming = uuid()
      for (const device of [local, peer]) {
        await device.tables.songs.add(recordOf('song', metadata('Folder'), device.envelope(songId)))
        await device.tables.tags.add(
          recordOf('tag', { label: 'Beta' }, device.envelope(lowerTagId)),
        )
        await device.tables.songTags.add(
          recordOf('songTag', link, device.envelope(device === local ? removed : incoming)),
        )
      }
      const backup = await peer.backup([])
      expect(
        (
          await updateSong(local.deps, {
            songId,
            songRev: 0,
            patch: {},
            removeTagIds: [lowerTagId],
          })
        ).kind,
      ).toBe('ok')
      const batch = await claimPushBatch(local.db, local.env.session, 100)
      const opId = batch[0]?.operation.opId
      const accepted = PushReceiptSchema.parse({
        status: 'accepted',
        opId,
        entityType: 'songTag',
        entityId: removed,
        seq: '3',
        revision: 2,
        updatedAt: 101,
        deletedAt: 101,
      })
      expect(
        (await applyPushReceipts(local.db, local.env.session, [accepted], 102, batch))
          .acceptedCount,
      ).toBe(1)
      local.handle.dispose()
      const { access, handle } = await local.env.connection()
      const db = handle.db
      if (!db) throw new Error('Missing reopened library')
      const session = local.env.session
      const tables = libraryTables(db)
      const prepare = async () =>
        buildBackupRestorePlan(backup, await readBackupRestoreSnapshot(db, session), {
          ...options,
          mode,
        })
      const plan = await prepare()
      expect(await tables.outbox.count()).toBe(0)
      expect((await readSyncMeta(db, session))?.cursor).toBe('1')
      expect(plan.tagBlocked).toBe(true)
      expect(plan.songTags).toMatchObject([{ id: incoming }])
      const state = () => Promise.all(Object.values(tables).map((table) => table.toArray()))
      const before = await state()
      expect(await restoreBackup({ access, session }, plan)).toMatchObject({
        kind: 'changed',
        reason: 'pending-child',
      })
      expect(await state()).toEqual(before)
      const page = ChangesResponseSchema.parse({
        libraryId: session.libraryId,
        head: '3',
        cursor: '3',
        hasMore: false,
        items: [
          {
            type: 'songTag',
            id: incoming,
            changeType: 'upsert',
            data: JSON.stringify(link),
            seq: '2',
            revision: 1,
            updatedAt: 100,
            deletedAt: null,
            lastOpId: uuid(),
          },
          {
            type: 'songTag',
            id: removed,
            changeType: 'delete',
            data: JSON.stringify(link),
            seq: '3',
            revision: 2,
            updatedAt: 101,
            deletedAt: 101,
            lastOpId: opId,
          },
        ],
      })
      expect((await applyPullPage(db, session, page, 103)).kind).toBe('ok')
      const retry = await prepare()
      expect(retry.tagBlocked).toBeUndefined()
      expect(retry.songTags).toEqual([])
      expect((await readCatalogAuditSnapshot(db, session)).songTags).toMatchObject([
        { id: incoming },
      ])
      expect((await tables.songTags.get(removed))?.deletedAt).not.toBeNull()
    },
  )

  it('leaves a protected optional tag in the file while restoring an independent song', async () => {
    const local = await setup(BOB)
    const source = await setup()
    await source.tables.songs.add(recordOf('song', metadata('Folder'), source.envelope(uuid())))
    const backup = await source.backup([
      {
        ...identity(),
        entityType: 'tag',
        localDeleted: true,
        local: { label: 'Prior' },
        remote: { label: 'BETA' },
      },
    ])
    await local.tables.tags.add(
      recordOf('tag', { label: 'Béta' }, { ...local.envelope(lowerTagId), deletedAt: 2 }),
    )
    await local.tables.outbox.add({
      ...local.env.session,
      opId: uuid(),
      entityId: lowerTagId,
      entityType: 'tag',
      baseRevision: 1,
      status: 'pending',
      attempts: 0,
      createdAt: 2,
      mutation: { op: 'delete' },
    })
    const pending = await local.tables.outbox.toArray()
    const plan = await local.prepare(backup)
    expect(plan.preview.archived).toMatchObject([{ local: 'deleted', remote: 'protected' }])
    expect(plan.tags).toEqual([])
    expect((await restoreBackup(local.deps, plan)).kind).toBe('ok')
    expect(await local.tables.outbox.toArray()).toEqual(expect.arrayContaining(pending))
    expect((await local.backup([])).manifest.songs).toMatchObject([{ title: 'Folder' }])
    expect((await local.tables.tags.get(lowerTagId))?.deletedAt).toBe(2)
  })

  it.each(['new', 'existing'] as const)(
    'rechecks a folded tag identity collision (%s backup ID)',
    async (kind) => {
      const origin = await setup()
      const target = await setup(BOB)
      await origin.tables.tags.put(recordOf('tag', { label: 'BÉTA' }, origin.envelope(higherTagId)))
      const backup = await origin.backup([])
      if (kind === 'existing') {
        await target.tables.tags.put(
          recordOf('tag', { label: 'Other' }, target.envelope(higherTagId)),
        )
      }
      const label = (name: string) => recordOf('tag', { label: name }, target.envelope(lowerTagId))
      await target.tables.tags.put(label('Different'))
      const replace = () => target.prepare(backup, { mode: 'replace' })
      const clean = await replace()
      expect(clean.preview.replaceBlocker).toBeNull()
      // Prove the write guard reads the current label, not just the preview flag or revision.
      await target.tables.tags.put(label('beta'))
      const before = await target.tables.tags.toArray()
      expect((await restoreBackup(target.deps, clean)).kind).toBe('changed')
      const blocked = await replace()
      expect(blocked.preview.replaceBlocker).toBe('tagIdentityConflict')
      expect((await restoreBackup(target.deps, blocked)).kind).toBe('invalid')
      expect(await target.tables.tags.toArray()).toEqual(before)
      expect(await target.tables.outbox.count()).toBe(0)
      await target.tables.tags.update(lowerTagId, { localRev: 2 })
      expect((await restoreBackup(target.deps, clean)).kind).toBe('changed')
      expect(await target.tables.outbox.count()).toBe(0)
      await target.tables.tags.update(lowerTagId, { deletedAt: 2 })
      const retry = await replace()
      expect(retry.preview.replaceBlocker).toBeNull()
      expect((await restoreBackup(target.deps, retry)).kind).toBe('ok')
      expect((await target.backup([])).manifest.tags).toMatchObject([
        { id: higherTagId, label: 'BÉTA' },
      ])
      expect((await target.tables.tags.get(lowerTagId))?.deletedAt).toBe(2)
    },
  )

  it('pins a fresh copy of a deleted tag without reusing an arriving or foreign ID', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    await origin.tables.tags.put(recordOf('tag', { label: 'Beta' }, origin.envelope(higherTagId)))
    const backup = await origin.backup([])
    await target.tables.tags.put(recordOf('tag', { label: 'Béta' }, target.envelope(lowerTagId)))
    const deleted = recordOf(
      'tag',
      { label: 'Beta' },
      { ...target.envelope(higherTagId), deletedAt: 2 },
    )
    await target.tables.tags.put(deleted)
    const replace = () => target.prepare(backup, { mode: 'replace' })
    const retry = await replace()
    expect(retry.preview.replaceBlocker).toBeNull()
    const copy = retry.tags[0]
    if (!copy) throw new Error('Missing fresh tag copy')
    expect([lowerTagId, higherTagId]).not.toContain(copy.id)
    await target.tables.tags.put({ ...deleted, id: copy.id })
    const before = await target.tables.tags.toArray()
    expect((await restoreBackup(target.deps, retry)).kind).toBe('changed')
    expect(await target.tables.tags.toArray()).toEqual(before)
    await target.tables.tags.update(higherTagId, { libraryId: ALICE.library })
    await expect(replace()).rejects.toThrow('Restore ownership unavailable')
    const current = await target.tables.tags.toArray()
    expect((await restoreBackup(target.deps, retry)).kind).toBe('failed')
    expect(await target.tables.tags.toArray()).toEqual(current)
    expect(await target.tables.outbox.count()).toBe(0)
  })

  it('checks destination duplicates even when Replace would discard them, unlike Merge', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const backup = await origin.backup([])
    const songId = uuid()
    await target.tables.songs.put(recordOf('song', metadata('Folder'), target.envelope(songId)))
    const addTag = (label: string) =>
      target.tables.tags.put(recordOf('tag', { label }, target.envelope(uuid())))
    const tagId = await addTag('Alpha')
    const other = await addTag('Álpha')
    const addLink = () =>
      target.tables.songTags.put(recordOf('songTag', { songId, tagId }, target.envelope(uuid())))
    await addLink()
    await addLink()
    const replace = () => target.prepare(backup, { mode: 'replace' })
    for (const reason of ['duplicateTags', 'duplicateTagLinks'] as const) {
      const plan = await replace()
      expect(plan.preview.replaceBlocker).toBe(reason)
      expect(plan.deletes.songTags).toHaveLength(2)
      const before = await readBackupRestoreSnapshot(target.db, target.env.session)
      expect((await restoreBackup(target.deps, plan)).kind).toBe('invalid')
      const merge = await target.prepare(backup)
      expect(merge.preview.replaceBlocker).toBeNull()
      expect((await restoreBackup(target.deps, merge)).kind).toBe('ok')
      expect(await readBackupRestoreSnapshot(target.db, target.env.session)).toEqual(before)
      expect(await target.tables.outbox.count()).toBe(0)
      if (reason === 'duplicateTags') await target.tables.tags.update(other, { deletedAt: 2 })
    }
    // Export and catalog cleanup exclude associations without a live parent.
    await target.tables.songs.update(songId, { deletedAt: 2 })
    await addTag('Project-Notes')
    await addTag('Project/Notes')
    expect((await target.backup([])).manifest.songTags).toHaveLength(0)
    const clean = await replace()
    expect(clean.preview.replaceBlocker).toBeNull()
    expect((await restoreBackup(target.deps, clean)).kind).toBe('ok')
  })

  for (const reason of ['duplicateTags', 'duplicateTagLinks'] as const) {
    for (const scenario of ['higher backup', 'lower backup', 'both clean up'] as const) {
      it.each([false, true])(
        `keeps the association across cleanup and Replace: ${reason}, ${scenario}, reverse sync: %s`,
        async (reverse) => {
          const first = await setup(BOB)
          const second = await setup(BOB)
          const devices = [first, second]
          const songId = uuid()
          const tagIds = [lowerTagId, higherTagId] as const
          const linkIds = [
            '50000000-0000-4000-8000-000000000001',
            '50000000-0000-4000-8000-000000000002',
          ] as const
          const duplicateTags = reason === 'duplicateTags'
          const original = scenario === 'lower backup' ? 0 : 1
          const tagId = (slot: 0 | 1) => tagIds[duplicateTags ? slot : 0]
          const changes = new Map<string, ChangeItem>()
          let seq = 1
          async function add(slot: 0 | 1) {
            const link = linkIds[slot]
            for (const device of devices) {
              if (duplicateTags || slot === original) {
                await device.tables.tags.put(
                  recordOf(
                    'tag',
                    { label: duplicateTags && slot ? 'Álpha' : 'Alpha' },
                    device.envelope(tagId(slot)),
                  ),
                )
              }
              await device.tables.songTags.put(
                recordOf('songTag', { songId, tagId: tagId(slot) }, device.envelope(link)),
              )
            }
          }
          for (const device of devices) {
            await device.tables.songs.put(
              recordOf('song', metadata('Folder'), device.envelope(songId)),
            )
          }
          await add(original)
          const backup = await second.backup([])
          const replace = () =>
            second.prepare(backup, { mode: 'replace', includeArchivedConflicts: false })
          const clean = await replace()
          await add(original === 0 ? 1 : 0)
          const state = () =>
            Promise.all([
              readBackupRestoreSnapshot(second.db, second.env.session),
              second.tables.outbox.toArray(),
              second.tables.conflicts.toArray(),
            ])
          const before = await state()
          expect((await restoreBackup(second.deps, clean)).kind).toBe('changed')
          expect(await state()).toEqual(before)
          const blocked = await replace()
          expect(blocked.preview.replaceBlocker).toBe(reason)
          expect(blocked.preview.blockedByTagConflict).toBe(false)
          expect((await second.prepare(backup)).preview.replaceBlocker).toBeNull()
          // A caller bypassing the preview still cannot commit a destructive plan.
          expect(
            (await restoreBackup(second.deps, { ...blocked, preview: clean.preview })).kind,
          ).toBe('invalid')
          expect(await state()).toEqual(before)

          for (const device of devices) {
            await expect(device.exportPairs([])).rejects.toMatchObject({ code: reason })
            const audit = auditCatalog(
              await readCatalogAuditSnapshot(device.db, device.env.session),
            )
            if (duplicateTags) {
              const group = audit.tagGroups.find((item) => item.duplicate)
              if (!group) throw new Error('Missing duplicate tags')
              expect(await unifyTagSpelling(device.deps, group, 'Alpha')).toMatchObject({
                kind: 'ok',
                value: { keeperTagId: lowerTagId },
              })
            } else {
              const group = audit.duplicateTagLinks[0]
              if (!group) throw new Error('Missing duplicate links')
              expect((await keepOneTagLink(device.deps, group)).kind).toBe('ok')
            }
            const { manifest } = await device.backup([])
            expect(manifest.tags).toMatchObject([{ id: lowerTagId }])
            expect(manifest.songTags).toMatchObject([{ id: linkIds[0], songId, tagId: lowerTagId }])
          }
          const cleaned = await state()
          expect((await restoreBackup(second.deps, blocked)).kind).toBe('changed')
          expect(await state()).toEqual(cleaned)

          // Both devices must delete exactly the same rows. A second delete converges
          // on the first tombstone, with a receipt for each device's own operation.
          for (const device of reverse ? [second, first] : devices) {
            const expected = duplicateTags ? [linkIds[1], higherTagId] : [linkIds[1]]
            for (const id of expected) {
              const batch = await claimPushBatch(device.db, device.env.session, 100 + seq)
              expect(batch).toHaveLength(1)
              const op = batch[0]?.operation
              if (!op) throw new Error('Missing cleanup operation')
              expect(op).toMatchObject({
                entityId: id,
                baseRevision: 1,
                mutation: { op: 'delete' },
              })
              let change = changes.get(op.entityId)
              if (!change) {
                seq++
                change = {
                  type: op.entityType,
                  id: op.entityId,
                  lastOpId: op.opId,
                  revision: 2,
                  seq: String(seq),
                  updatedAt: seq,
                  deletedAt: seq,
                  changeType: 'delete',
                  data: JSON.stringify(
                    id === higherTagId ? { label: 'Álpha' } : { songId, tagId: tagId(1) },
                  ),
                }
                changes.set(op.entityId, change)
              }
              const receipt = PushReceiptSchema.parse({
                status: 'accepted',
                opId: op.opId,
                entityType: op.entityType,
                entityId: op.entityId,
                revision: 2,
                seq: change.seq,
                updatedAt: change.updatedAt,
                deletedAt: change.deletedAt,
              })
              expect(
                await applyPushReceipts(
                  device.db,
                  device.env.session,
                  [receipt],
                  200 + seq,
                  batch,
                  uuid,
                ),
              ).toMatchObject({
                acceptedCount: 1,
                rejectedCount: 0,
                conflictCount: 0,
                invalidBatch: false,
              })
            }
          }
          const page = ChangesResponseSchema.parse({
            libraryId: BOB.library,
            head: String(seq),
            cursor: String(seq),
            hasMore: false,
            items: [...changes.values()],
          })
          for (const device of devices) {
            expect(await applyPullPage(device.db, device.env.session, page, 300)).toMatchObject({
              kind: 'ok',
              conflictCount: 0,
            })
            expect((await readSyncMeta(device.db, device.env.session))?.cursor).toBe(page.head)
            expect(await device.tables.conflicts.count()).toBe(0)
            expect(await device.tables.outbox.count()).toBe(0)
            const { manifest } = await device.backup([])
            expect(manifest.songs).toMatchObject([{ id: songId }])
            expect(manifest.tags).toMatchObject([{ id: lowerTagId }])
            expect(manifest.songTags).toMatchObject([{ id: linkIds[0], songId, tagId: lowerTagId }])
          }
          if (scenario !== 'both clean up') {
            const retry = await replace()
            expect(retry.preview.replaceBlocker).toBeNull()
            expect((await restoreBackup(second.deps, retry)).kind).toBe('ok')
            const { manifest } = await second.backup([])
            expect(manifest.tags).toHaveLength(1)
            expect(manifest.songTags).toMatchObject([{ songId, tagId: manifest.tags[0]?.id }])
            expect((await second.tables.songTags.get(linkIds[1]))?.deletedAt).toBeTypeOf('number')
            if (scenario === 'higher backup') {
              expect(linkIds).not.toContain(manifest.songTags[0]?.id)
              if (duplicateTags) expect(tagIds).not.toContain(manifest.tags[0]?.id)
            } else {
              expect(manifest.songTags[0]?.id).toBe(linkIds[0])
              expect(manifest.tags[0]?.id).toBe(lowerTagId)
            }
          }
        },
      )
    }
  }

  it('blocks duplicate tag links after independent offline cleanup on two devices', async () => {
    const origin = await setup()
    const first = await setup(BOB)
    const second = await setup(BOB)
    const devices = [first, second]
    const songId = uuid()
    // Force the standalone recovered tag to survive even though only the other tag has links.
    const tagId = higherTagId
    const linkId = uuid()
    const oldLink = { songId, tagId }
    const original = { label: 'Alpha' }
    for (const device of devices) {
      await device.tables.songs.put(recordOf('song', metadata('Folder'), device.envelope(songId)))
      await device.tables.tags.put(recordOf('tag', original, device.envelope(tagId)))
      await device.tables.songTags.put(recordOf('songTag', oldLink, device.envelope(linkId)))
    }
    const pair = {
      ...identity(),
      entityId: tagId,
      entityType: 'tag' as const,
      local: original,
      remote: { label: 'Beta' },
    }
    const parsed = await origin.backup([pair])
    const restore = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(first.db, first.env.session),
      options,
      () => lowerTagId,
    )
    expect((await restoreBackup(first.deps, restore)).kind).toBe('ok')
    const batch = await claimPushBatch(first.db, first.env.session, 100)
    const recovered = batch[0]?.operation
    if (!recovered) throw new Error('Missing recovered tag')
    const receipt = PushReceiptSchema.parse({
      opId: recovered.opId,
      entityId: recovered.entityId,
      entityType: 'tag',
      status: 'accepted',
      seq: '3',
      revision: 1,
      updatedAt: 103,
      deletedAt: null,
    })
    expect(
      (await applyPushReceipts(first.db, first.env.session, [receipt], 104, batch, uuid))
        .acceptedCount,
    ).toBe(1)
    const renamed = { label: 'Béta' }
    const update = { type: 'tag', changeType: 'upsert', deletedAt: null }
    const page = ChangesResponseSchema.parse({
      libraryId: BOB.library,
      head: '3',
      cursor: '3',
      hasMore: false,
      items: [
        {
          ...update,
          id: tagId,
          seq: '2',
          revision: 2,
          updatedAt: 102,
          lastOpId: uuid(),
          data: JSON.stringify(renamed),
        },
        {
          ...update,
          id: recovered.entityId,
          seq: '3',
          revision: 1,
          updatedAt: 103,
          lastOpId: recovered.opId,
          data: JSON.stringify(pair.remote),
        },
      ],
    })
    for (const device of devices) {
      expect((await applyPullPage(device.db, device.env.session, page, 105)).appliedCount).toBe(2)
      const { tagGroups } = auditCatalog(
        await readCatalogAuditSnapshot(device.db, device.env.session),
      )
      const group = tagGroups[0]
      if (!group) throw new Error('Missing synced duplicates')
      expect(await unifyTagSpelling(device.deps, group, 'Beta')).toMatchObject({
        kind: 'ok',
        value: { keeperTagId: recovered.entityId },
      })
    }

    // The server converges repeat deletes at the first tombstone, but each new link has its own ID.
    const changes = new Map<string, ChangeItem>()
    for (const device of devices) {
      for (const size of [2, 1]) {
        const claimed = await claimPushBatch(device.db, device.env.session, 200)
        expect(claimed).toHaveLength(size)
        const receipts = claimed.map(({ operation }) => {
          const { entityType, entityId, opId, mutation, baseRevision } = operation
          const deleted = mutation.op === 'delete'
          const time = 204 + changes.size
          const change: ChangeItem = changes.get(entityId) ?? {
            type: entityType,
            id: entityId,
            seq: String(4 + changes.size),
            lastOpId: opId,
            revision: (baseRevision ?? 0) + 1,
            updatedAt: time,
            deletedAt: deleted ? time : null,
            changeType: deleted ? 'delete' : 'upsert',
            data: JSON.stringify(
              deleted ? (entityType === 'tag' ? renamed : oldLink) : mutation.body,
            ),
          }
          changes.set(entityId, change)
          const { seq, revision, updatedAt, deletedAt } = change
          return PushReceiptSchema.parse({
            opId,
            entityType,
            entityId,
            status: 'accepted',
            seq,
            revision,
            updatedAt,
            deletedAt,
          })
        })
        const result = await applyPushReceipts(
          device.db,
          device.env.session,
          receipts,
          210,
          claimed,
          uuid,
        )
        expect(result.acceptedCount).toBe(size)
      }
    }
    const reconciled = ChangesResponseSchema.parse({
      libraryId: BOB.library,
      head: '7',
      cursor: '7',
      hasMore: false,
      items: [...changes.values()],
    })
    let deletion: ChangeItem | undefined
    for (const device of devices) {
      expect(await applyPullPage(device.db, device.env.session, reconciled, 211)).toMatchObject({
        kind: 'ok',
        appliedCount: 4,
        conflictCount: 0,
      })
      const snapshot = await readCatalogAuditSnapshot(device.db, device.env.session)
      expect(snapshot.tags).toHaveLength(1)
      expect(snapshot.songTags).toHaveLength(2)
      const audit = auditCatalog(snapshot)
      expect(audit.tagGroups).toEqual([])
      await expect(device.exportPairs([])).rejects.toMatchObject({ code: 'duplicateTagLinks' })
      expect(await device.tables.outbox.count()).toBe(0)
      expect((await readCatalogAuditSnapshot(device.db, device.env.session)).songTags).toEqual(
        snapshot.songTags,
      )
      expect(audit.duplicateTagLinks).toHaveLength(1)
      const group = audit.duplicateTagLinks[0]
      if (!group) throw new Error('Missing duplicated link')
      expect(group).toMatchObject({
        songId,
        tagId: recovered.entityId,
        title: 'Folder',
        label: 'Beta',
      })
      expect((await keepOneTagLink(device.deps, group)).kind).toBe('ok')
      expect((await keepOneTagLink(device.deps, group)).kind).toBe('changed')
      const { manifest } = await device.backup([])
      const [kept, removed] = snapshot.songTags.map((link) => link.id).sort()
      if (!kept || !removed) throw new Error('Missing original links')
      expect(manifest.songTags).toMatchObject([{ id: kept, songId, tagId: recovered.entityId }])
      expect(await device.tables.outbox.toArray()).toMatchObject([
        { entityId: removed, entityType: 'songTag', mutation: { op: 'delete' }, baseRevision: 1 },
      ])
      const legacy = await buildHardenedZipBlob([
        {
          name: 'backup.json',
          text: JSON.stringify({
            ...manifest,
            songTags: [
              ...manifest.songTags,
              { id: removed, songId, tagId: recovered.entityId, updatedAt: 1 },
            ],
          }),
        },
      ])
      await expect(
        parseBackupBytes(new Uint8Array(await legacy.arrayBuffer())),
      ).rejects.toMatchObject({ code: 'invalidManifest' })
      const cleanup = await claimPushBatch(device.db, device.env.session, 300)
      const op = cleanup[0]?.operation
      const prior = changes.get(removed)
      if (!op || !prior) throw new Error('Expected a synced link to be removed')
      deletion ??= {
        ...prior,
        seq: '8',
        changeType: 'delete',
        revision: 2,
        updatedAt: 301,
        deletedAt: 301,
        lastOpId: op.opId,
      }
      expect(op.entityId).toBe(deletion.id)
      const acknowledged = PushReceiptSchema.parse({
        status: 'accepted',
        opId: op.opId,
        entityType: 'songTag',
        entityId: deletion.id,
        revision: deletion.revision,
        seq: deletion.seq,
        updatedAt: 301,
        deletedAt: 301,
      })
      expect(
        await applyPushReceipts(device.db, device.env.session, [acknowledged], 302, cleanup, uuid),
      ).toMatchObject({ acceptedCount: 1 })
    }
    const finalPage = ChangesResponseSchema.parse({
      libraryId: BOB.library,
      head: '8',
      cursor: '8',
      hasMore: false,
      items: [deletion],
    })
    for (const device of devices) {
      expect(await applyPullPage(device.db, device.env.session, finalPage, 303)).toMatchObject({
        appliedCount: 1,
        conflictCount: 0,
      })
      expect(await device.tables.outbox.count()).toBe(0)
      expect((await device.backup([])).manifest.songTags).toMatchObject([
        { songId, tagId: recovered.entityId },
      ])
    }
  })

  it('rechecks duplicate links and their parents before removing only reviewed extras', async () => {
    const target = await setup()
    const songId = uuid()
    const tagId = uuid()
    const tag = recordOf('tag', { label: 'Comma, space ' }, target.envelope(tagId))
    const song = recordOf(
      'song',
      { ...metadata('Folder'), isArchived: true },
      target.envelope(songId),
    )
    await target.tables.tags.put(tag)
    await target.tables.songs.put(song)
    const link = () => recordOf('songTag', { songId, tagId }, target.envelope(uuid()))
    const first = link()
    const second = link()
    const removed = { ...link(), deletedAt: 1 }
    const otherTag = recordOf('tag', { label: 'Other' }, target.envelope(uuid()))
    const other = { ...link(), tagId: otherTag.id }
    await target.tables.tags.put(otherTag)
    await target.tables.songTags.bulkPut([first, second, removed, other])
    const review = async () => {
      const audit = auditCatalog(await readCatalogAuditSnapshot(target.db, target.env.session))
      const group = audit.duplicateTagLinks[0]
      if (!group) throw new Error('Missing review')
      return group
    }
    const before = await review()
    await target.tables.tags.update(tagId, { label: 'Changed' })
    expect((await keepOneTagLink(target.deps, before)).kind).toBe('changed')
    await target.tables.tags.put(tag)
    await target.tables.songTags.update(second.id, { localRev: 2 })
    expect((await keepOneTagLink(target.deps, before)).kind).toBe('changed')
    const next = await review()
    await target.tables.songTags.put(link())
    expect((await keepOneTagLink(target.deps, next)).kind).toBe('changed')
    expect(await target.tables.outbox.count()).toBe(0)
    const final = await review()
    expect(final.links).toHaveLength(3)
    const beforeCleanup = await target.tables.songTags.toArray()
    const wrongOwner = { ...target.deps, session: { userId: BOB.id, libraryId: BOB.library } }
    expect((await keepOneTagLink(wrongOwner, final)).kind).toBe('stale')
    // Force the second outbox insertion to violate its unique operation ID constraint.
    const repeatedId = uuid()
    const failed = await keepOneTagLink({ ...target.deps, newId: () => repeatedId }, final)
    expect(failed.kind).toBe('failed')
    expect(await target.tables.songTags.toArray()).toEqual(beforeCleanup)
    expect(await target.tables.outbox.count()).toBe(0)
    expect((await keepOneTagLink(target.deps, final)).kind).toBe('ok')
    expect(await target.tables.outbox.count()).toBe(2)
    expect(await target.tables.songTags.get(other.id)).toEqual(other)
    expect(await target.tables.songTags.get(removed.id)).toEqual(removed)
    const { manifest } = await target.backup([])
    expect(manifest.songTags).toHaveLength(2)
    expect(manifest.tags.map((row) => row.label)).toContain(tag.label)
  })

  it('keeps duplicate groups independent and rejects changes to reviewed labels or membership', async () => {
    const target = await setup()
    const tag = (label: string) => recordOf('tag', { label }, target.envelope(uuid()))
    const first = tag('C')
    const second = tag('c')
    await target.tables.tags.bulkPut([
      first,
      second,
      tag('C++'),
      tag('c++'),
      tag('A-B'),
      tag('A B'),
    ])
    const { tagGroups } = auditCatalog(
      await readCatalogAuditSnapshot(target.db, target.env.session),
    )
    expect(tagGroups.map((group) => group.duplicate)).toEqual([true, true, false])
    expect(new Set(tagGroups.map((group) => group.key)).size).toBe(3)
    const group = tagGroups.find((item) => item.tagIds.includes(first.id))
    if (!group) throw new Error('Missing duplicate tags')
    const unify = (label: string) => unifyTagSpelling(target.deps, group, label)
    expect((await unify('C++')).kind).toBe('changed')
    const arrival = tag('Ć')
    await target.tables.tags.put(arrival)
    expect((await unify('C')).kind).toBe('changed')
    expect((await unify('Custom')).kind).toBe('changed')
    await target.tables.tags.delete(arrival.id)
    await target.tables.tags.put(recordOf('tag', { label: 'Renamed' }, target.envelope(second.id)))
    expect((await unify('C')).kind).toBe('changed')
    expect(await target.tables.outbox.count()).toBe(0)
    expect(await target.tables.tags.get(first.id)).toEqual(first)
    expect(await target.tables.tags.get(second.id)).toMatchObject({
      label: 'Renamed',
      deletedAt: null,
    })
    await target.tables.tags.put(second)
    expect((await unify('Custom')).kind).toBe('ok')
    expect(await target.tables.tags.where('normalizedLabel').equals('custom').count()).toBe(1)
  })

  it('makes non-alphanumeric folded collisions reviewable before export', async () => {
    const target = await setup()
    for (const label of ['#', '#\u0301', '\u0300', '\u0301']) {
      await target.tables.tags.put(recordOf('tag', { label }, target.envelope(uuid())))
    }
    const audit = auditCatalog(await readCatalogAuditSnapshot(target.db, target.env.session))
    expect(audit.tagGroups.map((group) => group.tagIds.length)).toEqual([2, 2])
    await expect(target.exportPairs([])).rejects.toMatchObject({ code: 'duplicateTags' })
    for (const group of audit.tagGroups) {
      expect((await unifyTagSpelling(target.deps, group.tagIds, group.suggested)).kind).toBe('ok')
    }
    expect((await target.backup([])).manifest.tags).toHaveLength(2)
  })

  it.each([false, true])(
    'uses a direct survivor only for its own archived entity (direct first: %s)',
    async (directFirst) => {
      const origin = await setup()
      const target = await setup(BOB)
      const folder = metadata('Folder')
      const group = { name: 'Group' }
      const item = { name: 'Item', source: 'Same text', songId: uuid() }
      const direct = [
        { ...identity(), entityType: 'song', localDeleted: true, local: folder, remote: folder },
        { ...identity(), entityType: 'setlist', localDeleted: true, local: group, remote: group },
        { ...identity(), entityType: 'arrangement', localDeleted: true, local: item, remote: item },
      ] as const satisfies readonly BackupOpenConflict[]
      await target.tables.songs.put(recordOf('song', folder, target.envelope(direct[0].entityId)))
      await target.tables.setlists.put(
        recordOf('setlist', group, target.envelope(direct[1].entityId)),
      )
      await target.tables.songs.put(
        recordOf(
          'song',
          { ...metadata('Item (recovered)'), isDraft: true },
          target.envelope(item.songId),
        ),
      )
      await target.tables.arrangements.put(
        recordOf('arrangement', item, target.envelope(direct[2].entityId)),
      )
      const missing = direct.map((pair) => ({ ...pair, ...identity() }))
      const parsed = await origin.backup(
        directFirst ? [...direct, ...missing] : [...missing, ...direct],
      )
      const plan = await target.prepare(parsed)
      const outcomes = new Map(
        plan.preview.archived.map((row) => [row.conflict.entityId, row.remote]),
      )
      expect(direct.map((pair) => outcomes.get(pair.entityId))).toEqual([
        'included',
        'included',
        'included',
      ])
      expect(missing.map((pair) => outcomes.get(pair.entityId))).toEqual(['copy', 'copy', 'draft'])
      expect(plan.preview.recoverableArchivedCount).toBe(3)
      expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
      expect(await target.tables.outbox.count()).toBe(4)
      expect((await target.prepare(parsed)).preview.recoverableArchivedCount).toBe(0)
    },
  )

  it('does not count unrelated parents with children as standalone recovery copies', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const song = {
      ...identity(),
      entityType: 'song' as const,
      local: metadata('Folder A'),
      remote: metadata('Folder B'),
    }
    const list = {
      ...identity(),
      entityType: 'setlist' as const,
      local: { name: 'Group A' },
      remote: { name: 'Group B' },
    }
    for (const side of ['local', 'remote'] as const) {
      const songId = side === 'local' ? song.entityId : uuid()
      const setlistId = side === 'local' ? list.entityId : uuid()
      const arrangementId = uuid()
      await origin.tables.songs.put(recordOf('song', song[side], origin.envelope(songId)))
      await origin.tables.setlists.put(recordOf('setlist', list[side], origin.envelope(setlistId)))
      await origin.tables.arrangements.put(
        recordOf(
          'arrangement',
          { songId, name: 'Item', source: side },
          origin.envelope(arrangementId),
        ),
      )
      await origin.tables.setlistEntries.put(
        recordOf(
          'setlistEntry',
          { setlistId, arrangementId, position: 0, keyOverride: null, capoOverride: null },
          origin.envelope(uuid()),
        ),
      )
    }
    const parsed = await origin.backup([song, list])
    const plan = await target.prepare(parsed, { includeArchivedConflicts: undefined })
    expect(plan.preview.archived.map(({ local, remote }) => [local, remote])).toEqual([
      ['included', 'copy'],
      ['included', 'copy'],
    ])
    expect(plan.preview.recoverableArchivedCount).toBe(2)
    expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
    expect(await target.tables.songs.count()).toBe(3)
    expect(await target.tables.setlists.count()).toBe(3)
    expect(await target.tables.arrangements.count()).toBe(2)
    expect(await target.tables.setlistEntries.count()).toBe(2)
    expect((await target.prepare(parsed)).preview.recoverableArchivedCount).toBe(0)
    expect(
      (await target.prepare(parsed, { mode: 'replace' })).preview.recoverableArchivedCount,
    ).toBe(2)
    // The standalone copy is no longer equivalent once another tab adds a child or link.
    const copy = plan.songs.find((row) => !parsed.manifest.songs.some((item) => item.id === row.id))
    const listCopy = plan.setlists.find(
      (row) => !parsed.manifest.setlists.some((item) => item.id === row.id),
    )
    const entry = plan.setlistEntries[0]
    if (!copy || !listCopy || !entry) throw new Error('Expected standalone copies and an entry')
    const tagId = uuid()
    await target.tables.tags.put(recordOf('tag', { label: 'Flag' }, target.envelope(tagId)))
    const repeated = await target.prepare(parsed)
    await target.tables.songTags.put(
      recordOf('songTag', { songId: copy.id, tagId }, target.envelope(uuid())),
    )
    expect((await restoreBackup(target.deps, repeated)).kind).toBe('changed')
    expect((await target.prepare(parsed)).preview.recoverableArchivedCount).toBe(1)
    await target.tables.setlistEntries.put(
      recordOf(
        'setlistEntry',
        {
          setlistId: listCopy.id,
          arrangementId: entry.arrangementId,
          position: 0,
          keyOverride: null,
          capoOverride: null,
        },
        target.envelope(uuid()),
      ),
    )
    expect((await target.prepare(parsed)).preview.recoverableArchivedCount).toBe(2)
  })

  it('keeps distinct draft parents for identical alternatives and reuses them on repeat', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const pairs: BackupOpenConflict[] = []
    for (const title of ['Folder A', 'Folder B']) {
      const songId = uuid()
      const local = { songId, name: 'Record', source: title }
      const pair = {
        ...identity(),
        entityType: 'arrangement' as const,
        local,
        remote: { ...local, source: 'Same text' },
      }
      await origin.tables.songs.put(recordOf('song', metadata(title), origin.envelope(songId)))
      await origin.tables.arrangements.put(
        recordOf('arrangement', local, origin.envelope(pair.entityId)),
      )
      pairs.push(pair)
    }
    const parsed = await origin.backup(pairs)
    const plan = await target.prepare(parsed)
    expect(plan.preview.archived.map((pair) => pair.remote)).toEqual(['draft', 'draft'])
    expect(plan.preview.recoverableArchivedCount).toBe(2)
    const drafts = plan.songs.filter((row) => row.isDraft)
    expect(drafts.map((row) => row.title).sort()).toEqual([
      'Folder A (recovered)',
      'Folder B (recovered)',
    ])
    for (const draft of drafts) {
      expect(plan.arrangements.filter((row) => row.songId === draft.id)).toMatchObject([
        { name: 'Record', source: 'Same text' },
      ])
    }
    expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
    expect((await target.prepare(parsed)).preview.recoverableArchivedCount).toBe(0)
    const switched = await target.prepare(parsed, { recoveredSuffix: '(recuperado)' })
    expect(switched.preview.recoverableArchivedCount).toBe(0)
    const first = drafts[0]
    if (!first) throw new Error('Missing draft')
    await target.tables.songs.update(first.id, { deletedAt: 3 })
    const retry = await target.prepare(parsed)
    expect(retry.preview.recoverableArchivedCount).toBe(1)
    expect(retry.songs.map((row) => row.title)).toEqual([first.title])
  })

  it('matches specific draft titles before shared truncated titles across languages', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const prefix = 'x'.repeat(287)
    const pairs: BackupOpenConflict[] = []
    for (const end of ['A', 'B']) {
      const songId = uuid()
      const local = { songId, name: 'Record', source: 'Original' }
      const pair = {
        ...identity(),
        entityType: 'arrangement' as const,
        local,
        remote: { ...local, source: 'Alternate' },
      }
      await origin.tables.songs.put(
        recordOf('song', metadata(prefix + end), origin.envelope(songId)),
      )
      await origin.tables.arrangements.put(
        recordOf('arrangement', local, origin.envelope(pair.entityId)),
      )
      pairs.push(pair)
    }
    const parsed = await origin.backup(pairs)
    const first = await target.prepare(parsed)
    expect((await restoreBackup(target.deps, first)).kind).toBe('ok')
    const draft = first.songs.find((song) => song.title === `${prefix}B (recovered)`)
    if (!draft) throw new Error('Missing distinct English draft')
    expect((await deleteSong(target.deps, draft.id)).kind).toBe('ok')
    const repair = await target.prepare(parsed, { recoveredSuffix: '(recuperado)' })
    expect(repair.songs.map((row) => row.title)).toEqual([`${prefix} (recuperado)`])
    expect((await restoreBackup(target.deps, repair)).kind).toBe('ok')
    for (const recoveredSuffix of ['(recuperado)', '(recovered)']) {
      const repeat = await target.prepare(parsed, { recoveredSuffix })
      expect(repeat.preview.recoverableArchivedCount).toBe(0)
      expect(repeat.songs).toEqual([])
      expect(repeat.arrangements).toEqual([])
    }
  })

  it('round trips fresh copies and a Unicode draft across owners, reopen and repeated merge', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const song = {
      ...identity(),
      entityType: 'song' as const,
      local: metadata('Box', 'red'),
      remote: metadata('Box', 'blue'),
    }
    const list = {
      ...identity(),
      entityType: 'setlist' as const,
      local: { name: 'Desk' },
      remote: { name: 'Desk', notes: 'Extra', isArchived: true },
    }
    const source = 'x'.repeat(16383) + '\u{10400}'
    const alternative = { songId: uuid(), name: 'Index\ud800', source, createdAt: 22 }
    const arr = {
      ...identity(),
      entityType: 'arrangement' as const,
      localDeleted: true,
      local: alternative,
      remote: alternative,
    }
    const tag = {
      ...identity(),
      entityType: 'tag' as const,
      local: { label: 'Beta' },
      remote: { label: 'BÉTA' },
    }
    await origin.tables.songs.put(recordOf('song', song.local, origin.envelope(song.entityId)))
    await origin.tables.setlists.put(
      recordOf('setlist', list.local, origin.envelope(list.entityId)),
    )
    const parsed = await origin.backup([song, list, arr, tag])
    const plan = await target.prepare(parsed, { includeArchivedConflicts: undefined })
    expect(plan.preview.includeArchivedConflicts).toBe(true)
    expect(plan.preview.recoverableArchivedCount).toBe(4)
    expect(plan.preview.archived.map(({ local, remote }) => [local, remote])).toEqual([
      ['included', 'copy'],
      ['included', 'copy'],
      ['deleted', 'draft'],
      ['copy', 'spelling'],
    ])
    expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
    target.handle.dispose()
    const { access, handle } = await target.env.connection()
    if (!handle.db) throw new Error('Reopen failed')
    const tables = libraryTables(handle.db)
    const reopened = await readFullBackupSnapshot(access, target.env.session)
    expect(
      [...reopened.songs.values()]
        .filter((item) => item.title === 'Box')
        .map((item) => item.notes)
        .sort(),
    ).toEqual(['blue', 'red'])
    expect([...reopened.setlists.values()]).toContainEqual(
      expect.objectContaining({ notes: 'Extra', isArchived: true }),
    )
    const [draft] = [...reopened.arrangements.values()]
    if (!draft) throw new Error('Missing draft')
    expect(draft.id).not.toBe(arr.entityId)
    expect(draft.songId).not.toBe(alternative.songId)
    expect(reopened.songs.get(draft.songId)?.isDraft).toBe(1)
    expect(draft).toMatchObject({ source, createdAt: 22, name: alternative.name })
    expect(await tables.conflicts.count()).toBe(0)
    const outbox = await tables.outbox.toArray()
    expect(outbox).toHaveLength(7)
    expect(new Set(outbox.map((entry) => entry.opId)).size).toBe(7)
    for (const entry of outbox) {
      expect(entry).toMatchObject({
        userId: BOB.id,
        libraryId: BOB.library,
        baseRevision: null,
        status: 'pending',
        attempts: 0,
        mutation: { op: 'put' },
      })
      expect(parsed.manifest.openConflicts.map((pair) => pair.id)).not.toContain(entry.opId)
    }
    const file = await exportFullBackup(reopened, exportOptions)
    const again = await parseBackupBytes(new Uint8Array(await file.file.blob.arrayBuffer()))
    expect(again.chartsByArrangementId.get(draft.id)).toBe(source)
    expect(again.manifest.arrangements[0]?.name).toBe(alternative.name)
    expect(again.manifest.tags).toHaveLength(1)
    const repeated = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(handle.db, target.env.session),
      options,
    )
    expect(repeated.preview.recoverableArchivedCount).toBe(0)
    expect((await restoreBackup({ access, session: target.env.session }, repeated)).kind).toBe('ok')
    expect(await tables.outbox.toArray()).toEqual(outbox)
    expect(await tables.songs.count()).toBe(3)
  })

  it('keeps a real conflict distinct from a resolved pair and never counts an orphan as included', async () => {
    const target = await setup()
    const body = { name: 'Card', songId: uuid(), source: 'data' }
    const pair = {
      ...identity(),
      entityType: 'arrangement' as const,
      localDeleted: true,
      local: body,
      remote: body,
    }
    const parsed = await target.backup([pair])
    const history = {
      ...pair,
      status: 'resolved' as const,
      baseRevision: 1,
      libraryId: ALICE.library,
    }
    await target.tables.conflicts.put(history)
    const prior = await target.prepare(parsed, { includeArchivedConflicts: undefined })
    expect(prior.preview.includeArchivedConflicts).toBe(false)
    expect(prior.preview.archived[0]).toMatchObject({ known: 'resolved', remote: 'skipped' })
    await target.tables.conflicts.put({ ...history, id: uuid(), status: 'open' })
    expect((await restoreBackup(target.deps, prior)).kind).toBe('changed')
    await target.tables.songs.put(
      recordOf('song', metadata('Removed'), { ...target.envelope(body.songId), deletedAt: 2 }),
    )
    await target.tables.arrangements.put(
      recordOf('arrangement', body, target.envelope(pair.entityId)),
    )
    const recovery = await target.prepare(parsed)
    expect(recovery.preview.archived[0]).toMatchObject({ known: 'open', remote: 'draft' })
    expect(recovery.arrangements[0]?.songId).not.toBe(body.songId)
    expect((await restoreBackup(target.deps, recovery)).kind).toBe('ok')
    expect((await target.tables.songs.get(body.songId))?.deletedAt).toBe(2)
    expect(await target.tables.conflicts.count()).toBe(2)
  })

  it('keeps supplementary characters intact at the manifest chunk boundary', async () => {
    const prefix = '{"value":"'
    const text = `${prefix}${'x'.repeat(16383 - prefix.length)}\u{10400}"}`
    const blob = await buildHardenedZipBlob([{ name: 'backup.json', text }])
    const files = await readHardenedZip(new Uint8Array(await blob.arrayBuffer()))
    expect(new TextDecoder('utf-8', { fatal: true }).decode(files.get('backup.json'))).toBe(text)
  })

  it('honors ordinary merge decisions, keeps the surviving original, and checks the serialized copy budget', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const body = metadata('version', 'é'.repeat(32718))
    expect(new TextEncoder().encode(JSON.stringify(body))).toHaveLength(65536)
    const pair = {
      ...identity(),
      entityType: 'song' as const,
      local: body,
      remote: metadata('Other'),
    }
    await origin.tables.songs.put(recordOf('song', body, origin.envelope(pair.entityId)))
    await target.tables.songs.put(recordOf('song', pair.remote, target.envelope(pair.entityId)))
    const parsed = await origin.backup([pair])
    const keep = await target.prepare(parsed, { conflictStrategy: 'keep-existing' })
    expect(keep.songs).toHaveLength(0)
    expect(keep.preview.archived[0]).toMatchObject({ local: 'keptExisting', remote: 'included' })
    const replace = await target.prepare(parsed, { conflictStrategy: 'replace-existing' })
    expect(replace.songs.map((row) => row.kind)).toEqual(['update', 'create'])
    const both = await target.prepare(parsed)
    expect(both.preview.archived[0]).toMatchObject({ local: 'ordinaryCopy', remote: 'included' })
    expect(both.songs.map((row) => row.title)).toEqual(['version'])
    expect((await restoreBackup(target.deps, both)).kind).toBe('ok')
    const replaceAll = await target.prepare(parsed, { mode: 'replace' })
    expect(replaceAll.deletes.songs).toHaveLength(1)
    expect((await restoreBackup(target.deps, replaceAll)).kind).toBe('ok')
    const live = (await target.tables.songs.toArray()).filter((row) => row.deletedAt === null)
    expect(live.map((row) => row.title).sort()).toEqual(['Other', 'version'])
  })

  it('never turns a skipped child tombstone or deleted side into a draft', async () => {
    const origin = await setup()
    const target = await setup(BOB)
    const songId = uuid()
    const body = { name: 'Index', songId, source: 'Record' }
    const pair = {
      ...identity(),
      entityType: 'arrangement' as const,
      local: body,
      remote: body,
      remoteDeleted: true,
    }
    for (const context of [origin, target]) {
      await context.tables.songs.put(recordOf('song', metadata('Box'), context.envelope(songId)))
      await context.tables.arrangements.put(
        recordOf('arrangement', body, {
          ...context.envelope(pair.entityId),
          deletedAt: context === target ? 8 : null,
        }),
      )
    }
    const parsed = await origin.backup([pair])
    const plan = await target.prepare(parsed)
    expect(plan.preview.archived[0]).toMatchObject({ local: 'skippedDeleted', remote: 'deleted' })
    expect(plan.preview.recoverableArchivedCount).toBe(0)
    expect((await restoreBackup(target.deps, plan)).kind).toBe('ok')
    expect(await target.tables.arrangements.get(pair.entityId)).toMatchObject({ deletedAt: 8 })
    expect(await target.tables.songs.count()).toBe(1)
    expect(await target.tables.outbox.count()).toBe(0)
  })

  it('invalidates two competing fresh previews, fresh tombstones and new IDs before any writes', async () => {
    const target = await setup()
    const pair = {
      ...identity(),
      entityType: 'song' as const,
      localDeleted: true,
      local: metadata('Deleted'),
      remote: metadata('Saved'),
    }
    const parsed = await target.backup([pair])
    const first = await target.prepare(parsed)
    const second = await target.prepare(parsed)
    expect(first.songs[0]?.id).not.toEqual(second.songs[0]?.id)
    expect((await restoreBackup(target.deps, first)).kind).toBe('ok')
    expect((await restoreBackup(target.deps, second)).kind).toBe('changed')
    expect(await target.tables.songs.count()).toBe(1)
    expect(await target.tables.outbox.count()).toBe(1)
    expect(
      (await target.prepare(parsed, { includeArchivedConflicts: undefined })).preview
        .includeArchivedConflicts,
    ).toBe(false)
    const other = await setup(BOB)
    const fresh = await other.prepare(parsed)
    await other.tables.tags.put(
      recordOf('tag', { label: 'Old' }, { ...other.envelope(uuid()), deletedAt: 4 }),
    )
    expect((await restoreBackup(other.deps, fresh)).kind).toBe('changed')
    const existing = await other.prepare(parsed)
    const generatedId = existing.songs[0]?.id
    if (!generatedId) throw new Error('No recovered copy')
    await other.tables.songs.put(
      recordOf('song', metadata('Retired'), { ...other.envelope(generatedId), deletedAt: 8 }),
    )
    expect((await restoreBackup(other.deps, existing)).kind).toBe('changed')
    const pending = await other.prepare(parsed)
    await other.tables.songs.put(recordOf('song', pair.remote, other.envelope(pair.entityId)))
    expect((await restoreBackup(other.deps, pending)).kind).toBe('changed')
    expect(await other.tables.outbox.count()).toBe(0)
  })

  it('previews relationships without creating links and distinguishes selection from duplicates', async () => {
    const target = await setup()
    const link = { songId: uuid(), tagId: uuid() }
    const entry = {
      setlistId: uuid(),
      arrangementId: uuid(),
      keyOverride: null,
      capoOverride: null,
      position: 3,
    }
    const parsed = await target.backup([
      { ...identity(), entityType: 'songTag', local: link, remote: { ...link, tagId: uuid() } },
      {
        ...identity(),
        entityType: 'setlistEntry',
        local: entry,
        remote: { ...entry, position: 9 },
      },
      {
        ...identity(),
        entityType: 'setlist',
        local: { name: 'Page' },
        remote: { name: 'Page', date: null, isArchived: false },
      },
    ])
    const plan = await target.prepare(parsed)
    expect(plan.preview.archived.map((pair) => pair.remote)).toEqual([
      'relationship',
      'relationship',
      'duplicate',
    ])
    expect(plan.preview.recoverableArchivedCount).toBe(1)
    expect(plan.setlists).toHaveLength(1)
    expect(plan.setlistEntries).toHaveLength(0)
    expect(plan.songTags).toHaveLength(0)
    const off = await target.prepare(parsed, { includeArchivedConflicts: false })
    expect(off.preview.recoverableArchivedCount).toBe(1)
    expect(off.setlists).toHaveLength(0)
    expect(off.preview.archived[2]?.remote).toBe('skipped')
  })

  it('rejects unsafe conflict content symmetrically and never silently changes ZIP member text', async () => {
    const target = await setup()
    const empty = await target.backup([])
    const body = { songId: uuid(), name: 'Label', source: 'Text' }
    const pair = { ...identity(), entityType: 'arrangement' as const, local: body, remote: body }
    const badPairs = ['a\u0000b', 'a\ud800b', 'é'.repeat(40000)].map((source) => [
      { ...pair, remote: { ...body, source } },
    ])
    badPairs.push([pair, { ...pair, id: uuid() }], [pair, { ...pair, entityId: uuid() }])
    for (const openConflicts of badPairs) {
      await expect(target.exportPairs(openConflicts)).rejects.toMatchObject({
        code: 'invalidConflict',
      })
      const zip = await buildHardenedZipBlob([
        { name: 'backup.json', text: JSON.stringify({ ...empty.manifest, openConflicts }) },
      ])
      await expect(parseBackupBytes(new Uint8Array(await zip.arrayBuffer()))).rejects.toMatchObject(
        { code: 'invalidConflict' },
      )
    }
    const setlistId = uuid()
    const arrangementId = uuid()
    await target.tables.songs.put(
      recordOf('song', metadata('Title\ud800'), target.envelope(body.songId)),
    )
    await target.tables.arrangements.put(
      recordOf('arrangement', body, target.envelope(arrangementId)),
    )
    await target.tables.setlists.put(
      recordOf('setlist', { name: 'List' }, target.envelope(setlistId)),
    )
    await target.tables.setlistEntries.put(
      recordOf(
        'setlistEntry',
        { setlistId, arrangementId, position: 0, keyOverride: null, capoOverride: null },
        target.envelope(uuid()),
      ),
    )
    for (const source of ['a\u0000b', 'a\ud800b']) {
      await target.tables.arrangements.update(arrangementId, { source })
      await expect(target.exportPairs([])).rejects.toMatchObject({ code: 'invalidChart' })
      const detail = await readSetlistDetail(setlistId, target.env.session)(target.db)
      await expect(exportSetlistBundle(detail, 'File')).rejects.toMatchObject({
        code: 'invalidText',
      })
      await expect(buildHardenedZipBlob([{ name: 'item', text: source }])).rejects.toMatchObject({
        code: 'invalidText',
      })
    }
    await target.tables.arrangements.update(arrangementId, { source: 'Text' })
    const valid = await target.backup([])
    expect(valid.manifest.songs[0]?.title).toBe('Title\ud800')
    expect(valid.chartsByArrangementId.get(arrangementId)).toBe('Text')
    expect(await target.tables.outbox.count()).toBe(0)
  })

  it('reserves suffix space without splitting supplementary characters', () => {
    expect(recoveredTitle('a'.repeat(300), '(copy)')).toBe(`${'a'.repeat(293)} (copy)`)
    expect(recoveredTitle('\u{10400}', 'z'.repeat(298))).toBe('z'.repeat(298))
    expect(recoveredTitle('Long', 'z'.repeat(301))).toBe('z'.repeat(300))
  })
})
