import { afterEach, describe, expect, it } from 'vitest'

import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import { buildBackupRestorePlan } from '@/backup/plan'
import { remapEvidence, validateEvidence } from '@/backup/evidence'
import { restoreBackup } from '@/db/library/backup-operations'
import { ACCOUNT_LOCK, type LockRequester } from '@/db/library/access'
import {
  canExportDraft,
  readFullBackupSnapshot,
  readBackupRestoreSnapshot,
  readConsent,
  readSyncSummary,
  readSetlistDetail,
  readSetlists,
} from '@/db/library/live'
import { readOutboxCount } from '@/db/library-counts'
import { readHardenedZip, buildHardenedZipBlob } from '@/archive/zip'
import {
  claimCommands,
  pinSurvivors,
  replayClaim,
  settleCommands,
  validateOutcomes,
  type Intent,
  type Pending,
} from '@/db/library/commands'
import {
  createSetlist,
  deleteSetlist,
  updateSetlist,
  reviewRemoval,
  removeSetlistEntry,
  saveEntryNotes,
  reorderSetlistEntries,
} from '@/db/library/setlist-operations'
import { bodyOf, recordOf } from '@/db/library/records'
import { runWrite } from '@/db/library/writes'
import { inspectPins, releasePin } from '@/db/library/recovery'
import {
  addTagToSongs,
  saveChart,
  deleteArrangement,
  unifyTagSpelling,
  updateSong,
} from '@/db/library/operations'
import {
  claimPushBatch,
  recordReplicaRetry,
  writeSyncMeta,
  reconcileFullSnapshot,
  resolveConflict,
} from '@/db/library/sync-operations'
import { openExistingLibrary } from '@/db/library-schema'
import { deviceTables, libraryTables } from '@/db/records'
import { readGeneration } from '@/db/write-generation'
import { captureCut, recordBackupDate } from '@/db/library/consent'
import {
  completeReplicaTurn,
  nextChanges,
  stageChanges,
  fullPayload,
} from '@/db/library/replica-pages'
import {
  V2CommandSchema,
  type V2Page,
  type V2Receipt,
  type V2Version,
} from '../../../src/shared/api/sync-v2'
import { ALICE } from '../../support/fake-api'
import { deferred } from '../../support/idb'
import {
  freshReplica as fixture,
  receipt,
  incoming,
  changes,
  arrangementReplica,
  conflictingEntry,
  conflictingSetlist,
  conflictingArrangement,
} from '../../support/replica'

const handles: { dispose(): void }[] = []
afterEach(() => {
  for (const handle of handles.splice(0)) handle.dispose()
})

async function readArchive(source: Awaited<ReturnType<typeof fixture>>) {
  const snapshot = await readFullBackupSnapshot(source.write.access, source.write.session)
  const { file } = await exportFullBackup(snapshot, { fallbackName: 'File', appVersion: '1.0.0' })
  return parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
}

const merge = {
  mode: 'merge',
  conflictStrategy: 'keep-both',
  restorePreferences: false,
  includeUnresolvedEdits: false,
  copySuffix: 'Copy',
  draftSuffix: 'Draft',
} as const

describe('fresh recovery inventory', () => {
  it('requires an exact forms declaration and enforces the encoded form boundary after escaping', async () => {
    const source = await fixture()
    const snapshot = await readFullBackupSnapshot(source.write.access, source.write.session)
    const form = {
      kind: 'setlist' as const,
      source: null,
      original: { name: '' },
      entered: { name: 'Container', date: '', notes: '\n' },
    }
    const remaining = 65536 - new TextEncoder().encode(JSON.stringify(form)).length
    form.entered.notes += 'é'.repeat(Math.floor(remaining / 2)) + 'X'.repeat(remaining % 2)
    const options = { appVersion: '1.0.0', fallbackName: 'Box', forms: [form] }
    const { file, unresolvedCount } = await exportFullBackup(snapshot, options)
    expect(unresolvedCount).toBe(1)
    const bytes = new Uint8Array(await file.blob.arrayBuffer())
    expect((await parseBackupBytes(bytes)).recovery?.[0]?.form).toEqual(form)
    const members = await readHardenedZip(bytes, { maxEntryBytes: () => 1024 * 1024 })
    const root = JSON.parse(new TextDecoder().decode(members.get('backup.json'))) as {
      extensions: unknown[]
    }
    const declaration = { kind: 'forms', version: 1, count: 1 }
    expect(root.extensions).toEqual([declaration])
    for (const extensions of [
      [],
      [{ ...declaration, count: 2 }],
      [declaration, declaration],
      [{ ...declaration, version: 2 }],
    ]) {
      const altered = await buildHardenedZipBlob(
        [...members].map(([name, data]) => ({
          name,
          text:
            name === 'backup.json'
              ? JSON.stringify({ ...root, extensions })
              : new TextDecoder().decode(data),
        })),
      )
      await expect(parseBackupBytes(new Uint8Array(await altered.arrayBuffer()))).rejects.toThrow()
    }
    form.entered.notes += 'X'
    await expect(exportFullBackup(snapshot, options)).rejects.toMatchObject({ code: 'tooLarge' })
  })
  it('keeps form versions and relationships inert and independent on repeated restore', async () => {
    const source = await fixture(),
      target = await fixture()
    const snapshot = await readFullBackupSnapshot(source.write.access, source.write.session)
    const id = crypto.randomUUID(),
      setlistId = crypto.randomUUID(),
      arrangementId = crypto.randomUUID()
    const entry = {
      version: 1,
      body: {
        setlistId,
        arrangementId,
        position: 2,
        capoOverride: null,
        keyOverride: null,
        notes: null,
      },
    }
    const forms = [
      {
        kind: 'setlist',
        source: { id: setlistId, version: 5 },
        original: { name: 'Initial' },
        entered: { name: ' ', date: 'bad date', notes: ' New ' },
      },
      {
        kind: 'entry-notes',
        id,
        base: entry,
        stored: entry,
        entered: 'Input',
        composition: null,
        title: 'First',
        number: 1,
        orphaned: true,
        conflict: false,
      },
    ] as const
    const options = { appVersion: '1.0.0', fallbackName: 'Box', forms }
    const { file } = await exportFullBackup(snapshot, options)
    const parsed = await parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
    expect(parsed.recovery).toHaveLength(2)
    for (let index = 0; index < 2; index++) {
      const plan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(target.db, target.owner),
        merge,
      )
      expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    }
    expect(await target.db.table('commands').count()).toBe(0)
    expect(await target.tables.setlists.count()).toBe(0)
    const again = await readArchive(target)
    const saved = again.recovery ?? []
    expect(saved).toHaveLength(4)
    const parents = new Set<string>()
    for (const group of saved) {
      const form = group.form
      if (form?.kind === 'setlist' && form.source) {
        parents.add(form.source.id)
        expect(form.entered).toEqual(forms[0].entered)
      }
    }
    expect(parents.size).toBe(2)
    expect(saved.filter((group) => group.form?.kind === 'entry-notes')).toHaveLength(2)
    for (const group of saved) {
      const form = group.form
      if (form?.kind !== 'entry-notes') continue
      expect(parents.has(form.base.body.setlistId)).toBe(true)
      expect(form.base).toEqual(form.stored)
      expect(form.entered).toBe('Input')
      expect(() =>
        validateEvidence([{ ...group, form: { ...form, opId: crypto.randomUUID() } }]),
      ).toThrow()
      expect(() => validateEvidence([{ ...group, outcome: 'accepted' }])).toThrow()
      form.stored.body.notes = 'Contradiction'
      expect(() => validateEvidence([group])).toThrow()
    }
    await expect(
      exportFullBackup(snapshot, {
        ...options,
        forms: [{ ...forms[0], entered: { ...forms[0].entered, notes: 'X'.repeat(65537) } }],
      }),
    ).rejects.toThrow()
  })
  it('keeps distinct draft occurrences and their original bases inert even when copies are not selected', async () => {
    const source = await fixture()
    const songId = crypto.randomUUID(),
      arrangementId = crypto.randomUUID()
    const draft = {
      kind: 'recovery' as const,
      songId,
      arrangementId,
      songTitle: 'Old title',
      arrangementName: 'Old label',
      baseRev: 123456,
      baseText: 'Prior\r\n',
      text: 'Same\r\n',
    }
    const { file } = await exportFullBackup(
      await readFullBackupSnapshot(source.write.access, source.write.session),
      {
        appVersion: '1.0.0',
        fallbackName: 'Box',
        unresolvedDrafts: [
          draft,
          { ...draft },
          { ...draft, arrangementId: null, baseRev: null, baseText: null, arrangementName: null },
        ],
      },
    )
    const parsed = await parseBackupBytes(new Uint8Array(await file.blob.arrayBuffer()))
    const groups = parsed.recovery?.filter((record) => record.kind === 'draft') ?? []
    expect(groups).toHaveLength(3)
    expect(new Set(groups.map((record) => record.ref)).size).toBe(3)
    expect(groups[0]?.draft?.base?.ref).toBeDefined()
    expect(groups[0]?.draft?.base?.ref).toBe(groups[1]?.draft?.base?.ref)
    expect(groups[0]?.draft).toMatchObject({
      title: 'Old title',
      name: 'Old label',
      base: { text: 'Prior\r\n' },
      text: 'Same\r\n',
    })
    expect(groups[2]?.draft).toMatchObject({ base: null, arrangement: null, name: null })
    expect(JSON.stringify(groups)).not.toContain(songId)
    expect(JSON.stringify(groups)).not.toContain(arrangementId)
    expect(JSON.stringify(groups)).not.toContain('baseRev')
    const target = await fixture()
    const plan = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(target.db, target.owner),
      merge,
    )
    expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    expect(await target.tables.arrangements.count()).toBe(0)
    expect(await target.db.table('commands').count()).toBe(0)
    const again = await readArchive(target)
    const saved = again.recovery?.filter((record) => record.kind === 'draft') ?? []
    expect(saved).toHaveLength(3)
    expect(saved[0]?.draft?.base?.text).toBe('Prior\r\n')
    expect(saved[0]?.draft?.base?.ref).not.toBe(groups[0]?.draft?.base?.ref)
    expect(saved[0]?.draft?.base?.ref).toBe(saved[1]?.draft?.base?.ref)
    expect(again.manifest.unresolvedEdits).toHaveLength(0)
    const base = saved[1]?.draft?.base
    if (!base) throw new Error('Missing draft base')
    base.text = 'Contradiction'
    expect(() => validateEvidence(saved)).toThrow()
  })
  it('keeps absent and null fields, sparse entry positions and cached labels across v2 restore', async () => {
    const source = await fixture()
    const { db, owner } = source
    const song = incoming(1, 'unused'),
      arrangement = incoming(2, 'unused'),
      setlist = incoming(3, 'unused'),
      entry = incoming(4, 'unused'),
      missing = incoming(5, 'unused')
    song.fact.type = 'song'
    song.body = {
      title: 'Current container',
      language: null,
      isDraft: false,
      isFavorite: true,
      isArchived: false,
      notes: null,
    }
    arrangement.fact.type = 'arrangement'
    arrangement.body = {
      songId: song.fact.id,
      name: 'Current label',
      source: '\ufeffSample\r\n',
      createdAt: 0,
    }
    setlist.fact.type = 'setlist'
    setlist.body = { name: 'Sparse', date: null }
    entry.fact.type = 'setlistEntry'
    entry.body = {
      setlistId: setlist.fact.id,
      position: 7,
      arrangementId: arrangement.fact.id,
      keyOverride: null,
      capoOverride: 0,
      notes: null,
      songTitle: 'Cached container',
      arrangementName: 'Cached label',
    }
    missing.fact.type = 'setlistEntry'
    missing.body = {
      setlistId: setlist.fact.id,
      position: 21,
      arrangementId: crypto.randomUUID(),
      keyOverride: null,
      capoOverride: null,
      songTitle: null,
    }
    const versions = [song, arrangement, setlist, entry, missing]
    expect(await stageChanges(db, await nextChanges(db, owner), changes(owner, 5, versions))).toBe(
      'complete',
    )
    await source.tables.songs.update(song.fact.id, { touchedAt: 72 })
    const archive = await readArchive(source)
    expect(archive.manifest.setlistEntries).toMatchObject([
      {
        position: 7,
        songTitle: 'Cached container',
        arrangementName: 'Cached label',
        missing: false,
      },
      { position: 21, songTitle: null, missing: true },
    ])
    const target = await fixture()
    const plan = buildBackupRestorePlan(
      archive,
      await readBackupRestoreSnapshot(target.db, target.owner),
      merge,
    )
    expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    const [restoredSong] = await target.tables.songs.toArray()
    const [restoredArr] = await target.tables.arrangements.toArray()
    const [restoredSet] = await target.tables.setlists.toArray()
    const [first, last] = (await target.tables.setlistEntries.toArray()).sort(
      (left, right) => left.position - right.position,
    )
    if (!restoredSong || !restoredArr || !restoredSet || !first || !last)
      throw new Error('Missing entity')
    expect(bodyOf('song', restoredSong)).toStrictEqual(song.body)
    expect(restoredSong).toMatchObject({ updatedAt: 1, touchedAt: 72 })
    expect(bodyOf('arrangement', restoredArr)).toStrictEqual({
      ...arrangement.body,
      songId: restoredSong.id,
    })
    expect(bodyOf('setlist', restoredSet)).toStrictEqual(setlist.body)
    expect(bodyOf('setlistEntry', first)).toStrictEqual({
      ...entry.body,
      setlistId: restoredSet.id,
      arrangementId: restoredArr.id,
    })
    expect(last.arrangementId).not.toBe(missing.body.arrangementId)
    expect(bodyOf('setlistEntry', last)).toStrictEqual({
      ...missing.body,
      setlistId: restoredSet.id,
      arrangementId: last.arrangementId,
    })
    const second = await readArchive(target)
    expect(second.manifest.setlistEntries.map((row) => row.position)).toEqual([7, 21])
  })

  it('never hands off a complete archive that its own ordinary graph reader rejects', async () => {
    const { db, owner, write } = await fixture()
    const versions = [incoming(1, 'Box'), incoming(2, 'BOX')]
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 2, versions))
    const snapshot = await readFullBackupSnapshot(write.access, write.session)
    await expect(
      exportFullBackup(snapshot, { fallbackName: 'File', appVersion: '1.0.0' }),
    ).rejects.toThrow()
  })
  it.each(['malformed', 'foreign'] as const)(
    'never treats a %s pin disposition as authority to publish incoming content',
    async (state) => {
      const target = await fixture()
      const { db, owner, write, tables } = target
      const start = incoming(1, 'Original')
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [start]))
      const { id, type } = start.fact
      await db.transaction('rw', db.tables, async () =>
        pinSurvivors(db, owner, [{ id, type }], [], 2, 'merge'),
      )
      await db
        .table('pins')
        .toCollection()
        .modify(
          state === 'malformed'
            ? { releasedAt: null }
            : { owner: { ...owner, deviceId: crypto.randomUUID() }, releasedAt: 3 },
        )
      const changed = incoming(2, 'Changed', id)
      changed.firstSeq = 1
      changed.fact.revision = 2
      expect(
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 2, [changed], 1, null, 1),
        ),
      ).toBe('held')
      expect((await tables.tags.get(id))?.label).toBe('Original')
      expect(await readSyncSummary(db, owner)).toMatchObject({
        openConflicts: [],
        ownershipBlocked: true,
      })
      await expect(inspectPins(write)).rejects.toThrow()
      await expect(readArchive(target)).rejects.toThrow()
    },
  )
  it('leaves a reviewed pin intact when account exclusion is missing, denied or delayed by a switch', async () => {
    const target = await fixture()
    const { db, owner, write, tables } = target
    const { library, registry } = write.access
    const unlocked = { session: write.session, access: { library, registry } }
    const version = incoming(1, 'Protected')
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [version]))
    const { id, type } = version.fact
    await db.transaction('rw', db.tables, async () =>
      pinSurvivors(db, owner, [{ id, type }], [], 2, 'merge'),
    )
    const pin = (await inspectPins(unlocked))[0]
    if (!pin) throw new Error('Inspection unavailable offline')
    const before = await cutToken(target)
    expect((await releasePin(unlocked, pin)).kind).toBe('failed')
    const denied: LockRequester = {
      request() {
        return Promise.reject(new DOMException('Unavailable', 'SecurityError'))
      },
    }
    expect(
      (await releasePin({ ...write, access: { library, registry, locks: denied } }, pin)).kind,
    ).toBe('failed')
    expect(await cutToken(target)).toBe(before)
    const wait = deferred<undefined>()
    const entered = deferred<undefined>()
    const locks: LockRequester = {
      async request(name, options, work) {
        expect([name, options.mode]).toEqual([ACCOUNT_LOCK, 'shared'])
        entered.resolve(undefined)
        await wait.promise
        return work()
      },
    }
    const release = releasePin({ ...write, access: { library, registry, locks } }, pin)
    await entered.promise
    expect(await cutToken(target)).toBe(before)
    const device = registry()
    if (!device) throw new Error('Missing device')
    await deviceTables(device).profiles.update(owner.userId, { deviceId: crypto.randomUUID() })
    wait.resolve(undefined)
    expect(await release).toMatchObject({ kind: 'stale', reason: 'switched' })
    expect(await cutToken(target)).toBe(before)
    expect(await tables.outbox.count()).toBe(0)
  })

  it('allows inspection and ordinary local edits but no unlocked fresh decisions or restore commits', async () => {
    const target = await conflictingSetlist()
    const { write, db, owner } = target
    const { library, registry } = write.access
    const unlocked = { session: write.session, access: { library, registry } }
    const summary = await readSyncSummary(db, owner)
    const conflict = summary.openConflicts[0]
    const snap = conflict && summary.openConflictSnapshots.get(conflict.id)
    if (!conflict || !snap) throw new Error('Missing review')
    const before = await cutToken(target)
    expect(
      (
        await resolveConflict(unlocked, {
          conflictId: conflict.id,
          choice: 'use-server',
          expectedLocalRev: snap.localRev,
          expectedLocalDeleted: snap.localDeleted,
          expectedRemoteRevision: conflict.remoteRevision ?? null,
          expectedDependentToken: snap.dependentToken,
        })
      ).kind,
    ).toBe('failed')
    expect(await cutToken(target)).toBe(before)
    const source = await fixture()
    await createSetlist(source.write, { name: 'Source' })
    const plan = buildBackupRestorePlan(
      await readArchive(source),
      await readBackupRestoreSnapshot(db, owner),
      merge,
    )
    expect((await restoreBackup(unlocked, plan)).kind).toBe('failed')
    expect(await cutToken(target)).toBe(before)
    expect((await createSetlist(unlocked, { name: 'Local only' })).kind).toBe('ok')
  })
  it('refuses a legacy claim and snapshot over a fresh journal', async () => {
    const { db, owner, write, tables } = await fixture()
    await createSetlist(write, { name: 'Box' })
    const before = await tables.outbox.toArray()
    expect(await claimPushBatch(db, owner, 4)).toEqual([])
    expect((await reconcileFullSnapshot(db, owner, [], '40', 4)).kind).toBe('blocked-owner')
    expect(await tables.outbox.toArray()).toEqual(before)
    expect(await tables.meta.get('sync')).toBeUndefined()
  })

  it('persists a large additive restore atomically and orders shared endpoint guards before children', async () => {
    const source = await fixture()
    const parent = incoming(1, 'unused')
    parent.fact.type = 'setlist'
    parent.body = { name: 'Boxes' }
    const items = [parent]
    for (let position = 0; position < 30; position++) {
      const child = incoming(position + 2, 'unused')
      child.fact.type = 'setlistEntry'
      child.body = {
        setlistId: parent.fact.id,
        position,
        arrangementId: crypto.randomUUID(),
        keyOverride: null,
        capoOverride: null,
      }
      items.push(child)
    }
    await stageChanges(
      source.db,
      await nextChanges(source.db, source.owner),
      changes(source.owner, items.length, items),
    )
    const parsed = await readArchive(source)
    for (const fault of [true, false]) {
      const target = await fixture()
      const { db, write, owner, tables, claim } = target
      const plan = buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(db, owner), merge)
      const before = await readGeneration(db)
      let writes = 0
      if (fault)
        db.table('commands').hook('creating', () => {
          if (++writes === 2) throw new DOMException('Space', 'QuotaExceededError')
        })
      const result = await restoreBackup(write, plan)
      if (fault) {
        expect(result.kind).toBe('storage-full')
        expect(await tables.setlists.count()).toBe(0)
        expect(await tables.setlistEntries.count()).toBe(0)
        expect(await db.table('intents').count()).toBe(0)
        expect(await tables.outbox.count()).toBe(0)
        expect(await readGeneration(db)).toEqual(before)
        continue
      }
      expect(result.kind).toBe('ok')
      expect(await tables.setlistEntries.count()).toBe(30)
      expect((await readGeneration(db))?.sequence).toBe((before?.sequence ?? 0) + 1)
      let seq = 0
      const positions: number[] = []
      const id = plan.setlists[0]?.id
      while (await tables.outbox.count()) {
        const next = await claim()
        const command = next.push.commands[0]
        if (!command) throw new Error('Missing batch')
        expect(next.push.commands).toHaveLength(1)
        expect(command.members.length + command.guards.length).toBeLessThanOrEqual(25)
        if (seq === 0) expect(command.members[0]).toMatchObject({ type: 'setlist', id })
        else expect(command.guards).toContainEqual({ type: 'setlist', id, base: 1 })
        const accepted = await receipt(next)
        accepted.members = accepted.members.map((fact) => ({ ...fact, seq: ++seq, editSeq: seq }))
        accepted.guards = command.guards.map((guard) =>
          guard.id === id
            ? {
                id: guard.id,
                type: guard.type,
                state: 'live',
                revision: 1,
                seq: 1,
                editSeq: 1,
                updatedAt: 20,
                deletedAt: null,
              }
            : {
                id: guard.id,
                type: guard.type,
                state: 'absent',
                revision: null,
                seq: null,
                editSeq: null,
                updatedAt: null,
                deletedAt: null,
              },
        )
        for (const member of command.members)
          if (member.type === 'setlistEntry' && member.op === 'put')
            positions.push(Number(member.body.position))
        expect(await settleCommands(db, owner, next, [accepted])).toBe(1)
      }
      expect(positions).toEqual(Array.from({ length: 30 }, (_, index) => index))
    }
  })
  it.each(['plan', 'copy', 'preference', 'journal', 'incarnation'] as const)(
    'invalidates a fresh preview on %s drift before storing evidence',
    async (change) => {
      const source = await fixture()
      await createSetlist(source.write, { name: 'Box' })
      const parsed = await readArchive(source)
      const target = await fixture()
      const snapshot = await readBackupRestoreSnapshot(target.db, target.owner)
      const plan = buildBackupRestorePlan(parsed, snapshot, merge)
      if (change === 'plan') Object.assign(plan.setlists[0] ?? {}, { name: 'Replaced' })
      if (change === 'journal')
        await target.db.table('archiveEvidence').add({ id: crypto.randomUUID() })
      if (change === 'preference') {
        const pref = {
          libraryId: target.owner.libraryId,
          key: 'app.theme',
          value: 'light',
          updatedAt: 1,
        }
        await target.tables.preferences.put(pref)
        await target.tables.preferences.delete(pref.key)
      }
      const destination = change === 'incarnation' ? await fixture() : target
      const generation = await readGeneration(destination.db)
      const count = await destination.db.table('archiveEvidence').count()
      const result = await restoreBackup(destination.write, change === 'copy' ? { ...plan } : plan)
      expect(result.kind).not.toBe('ok')
      expect(await readGeneration(destination.db)).toEqual(generation)
      expect(await destination.tables.setlists.count()).toBe(0)
      expect(await destination.db.table('commands').count()).toBe(0)
      expect(await destination.db.table('archiveEvidence').count()).toBe(count)
    },
  )

  it('pins a relied-on existing survivor but not a no-op, preference-only or unrelated record', async () => {
    const source = await fixture()
    const target = await fixture()
    const tag = incoming(1, 'Shared')
    const unrelated = incoming(2, 'Extra')
    await stageChanges(
      source.db,
      await nextChanges(source.db, source.owner),
      changes(source.owner, 1, [tag]),
    )
    await stageChanges(
      target.db,
      await nextChanges(target.db, target.owner),
      changes(target.owner, 2, [tag, unrelated]),
    )
    const apply = async () => {
      const parsed = await readArchive(source)
      const plan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(target.db, target.owner),
        { ...merge, restorePreferences: true },
      )
      return restoreBackup(target.write, plan)
    }
    const before = await readGeneration(target.db)
    await apply()
    expect(await readGeneration(target.db)).toEqual(before)
    await source.tables.preferences.put({
      key: 'app.theme',
      libraryId: source.owner.libraryId,
      value: 'light',
      updatedAt: 1,
    })
    expect((await apply()).kind).toBe('ok')
    expect(await target.db.table('pins').count()).toBe(0)
    await createSetlist(source.write, { name: 'Shelf' })
    expect((await apply()).kind).toBe('ok')
    expect(await target.db.table('pins').count()).toBe(1)
    expect(await target.db.table('pins').where('keys').equals(tag.fact.id).count()).toBe(1)
    expect(await target.db.table('pins').where('keys').equals(unrelated.fact.id).count()).toBe(0)
    expect(await target.tables.outbox.count()).toBe(1)
    const pending = await target.claim()
    expect(pending.push.commands[0]?.members.map((row) => row.type)).toEqual(['setlist'])
    const accepted = await receipt(pending)
    accepted.members = accepted.members.map((fact) => ({ ...fact, seq: 3, editSeq: 3 }))
    await settleCommands(target.db, target.owner, pending, [accepted])
    const confirmation = incoming(3, 'unused')
    confirmation.fact = accepted.members[0] ?? confirmation.fact
    const member = pending.push.commands[0]?.members[0]
    if (member?.op !== 'put') throw new Error('Missing setlist put')
    confirmation.body = member.body
    confirmation.opId = accepted.opId
    const changed = incoming(4, 'Change', tag.fact.id)
    changed.firstSeq = 1
    changed.fact.revision = 2
    expect(
      await stageChanges(
        target.db,
        await nextChanges(target.db, target.owner),
        changes(target.owner, 4, [confirmation, changed], 2, null, 2),
      ),
    ).toBe('held')
    expect((await target.tables.tags.get(tag.fact.id))?.label).toBe('Shared')
    expect(await target.db.table('alternatives').count()).toBe(1)
    expect(await readOutboxCount(target.db, target.owner)).toBe(1)
    expect((await readConsent(target.db, target.owner))?.owned).toBe(1)
    expect((await readSyncSummary(target.db, target.owner)).unsyncedCount).toBe(1)
    const exported = await readArchive(target)
    expect(exported.recovery?.find((group) => group.kind === 'pin')?.versions[0]?.body).toEqual(
      tag.body,
    )
    const second = await fixture()
    const preview = buildBackupRestorePlan(
      exported,
      await readBackupRestoreSnapshot(second.db, second.owner),
      merge,
    )
    expect((await restoreBackup(second.write, preview)).kind).toBe('ok')
    expect(await second.db.table('pins').count()).toBe(0)
    expect(
      (await readArchive(second)).recovery?.find((group) => group.kind === 'pin')?.versions[0]
        ?.body,
    ).toEqual(tag.body)
    const stale = (await inspectPins(target.write))[0]
    if (!stale) throw new Error('Missing local pin')
    expect(stale.versions[0]?.body).toEqual(tag.body)
    expect(stale.diverged).toBe(true)
    await target.tables.preferences.update('app.theme', { value: 'dark' })
    expect((await releasePin(target.write, stale)).kind).toBe('changed')
    const current = (await inspectPins(target.write))[0]
    if (!current) throw new Error('Missing refreshed pin')
    expect((await releasePin(target.write, { ...current })).kind).toBe('changed')
    expect((await releasePin(second.write, current)).kind).toBe('changed')
    expect((await releasePin(target.write, current)).kind).toBe('ok')
    expect((await releasePin(target.write, current)).kind).toBe('changed')
    expect(await inspectPins(target.write)).toEqual([])
    expect(await target.db.table('alternatives').count()).toBe(1)
    expect((await target.tables.tags.get(tag.fact.id))?.label).toBe('Shared')
    expect(await target.tables.outbox.count()).toBe(0)
    const after = await readArchive(target)
    const historic = after.recovery?.find((group) => group.kind === 'pin')
    expect(historic?.disposition).toBe('released')
    expect(historic?.versions[0]?.body).toEqual(tag.body)
  })
  it('maps a held arrangement to a standalone draft without replaying the conflicted command', async () => {
    const source = await conflictingArrangement()
    const parsed = await readArchive(source)
    const target = await fixture()
    const prepare = async () =>
      buildBackupRestorePlan(parsed, await readBackupRestoreSnapshot(target.db, target.owner), {
        ...merge,
        includeArchivedConflicts: true,
        recoveredSuffix: '(recovered)',
      })
    const plan = await prepare()
    const pair = plan.preview.archived.find((row) => row.conflict.origin === 'desired')
    expect(pair).toMatchObject({ local: 'included', remote: 'draft' })
    if (pair?.conflict.entityType !== 'arrangement' || !pair.conflict.remote)
      throw new Error('Missing archived arrangement')
    expect(plan.preview.sourceIds?.[pair.conflict.remote.songId]).toBe(parsed.manifest.songs[0]?.id)
    const draft = plan.songs.find((row) => row.isDraft)
    expect(draft?.title).toBe('Container (recovered)')
    expect(plan.arrangements.find((row) => row.source === 'Other text')?.songId).toBe(draft?.id)
    expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    expect(await target.tables.conflicts.count()).toBe(0)
    const commands = await target.db.table<Pending>('commands').toArray()
    expect(
      commands.every((row) =>
        row.command.members.every((member) => member.op === 'put' && member.base === null),
      ),
    ).toBe(true)
    expect(commands.map((row) => row.opId)).not.toContain(source.original.push.commands[0]?.opId)
    expect((await prepare()).preview.recoverableArchivedCount).toBe(0)
    const again = await readArchive(target)
    expect([...again.chartsByArrangementId.values()].sort()).toEqual(['Local text', 'Other text'])
    expect(again.recovery?.some((group) => group.kind === 'held')).toBe(true)
  })

  it('preserves optional nulls, rejects malformed comparisons and never applies historical deletion flags', async () => {
    const source = await fixture()
    await source.tables.conflicts.add({
      id: crypto.randomUUID(),
      entityId: crypto.randomUUID(),
      entityType: 'setlist',
      status: 'open',
      libraryId: source.owner.libraryId,
      baseRevision: 1,
      local: { name: 'Archive', notes: null },
      remote: null,
      remoteDeleted: true,
      createdAt: 4,
    })
    const parsed = await readArchive(source)
    const group = parsed.recovery?.[0]
    if (!group) throw new Error('Missing archived evidence')
    expect(() => validateEvidence([{ ...group, versions: group.versions.slice(1) }])).toThrow()
    const target = await fixture()
    const plan = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(target.db, target.owner),
      merge,
    )
    expect(plan.preview.archived).toMatchObject([
      { local: 'copy', remote: 'deleted', conflict: { remote: null } },
    ])
    expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    const [copy] = await target.tables.setlists.toArray()
    if (!copy) throw new Error('Missing recovered setlist')
    expect(bodyOf('setlist', copy)).toEqual({ name: 'Archive', notes: null })
    expect(
      (await readArchive(target)).recovery?.find((item) => item.kind === 'comparison')?.versions,
    ).toMatchObject([{ state: 'live' }, { state: 'tombstone', body: null }])
  })

  it('preserves comparison-only alternatives separately from the newer local row and on repeated import', async () => {
    const source = await fixture()
    const tag = incoming(1, 'Box')
    await stageChanges(
      source.db,
      await nextChanges(source.db, source.owner),
      changes(source.owner, 1, [tag]),
    )
    await source.tables.conflicts.add({
      id: crypto.randomUUID(),
      entityId: tag.fact.id,
      entityType: 'tag',
      status: 'open',
      libraryId: source.owner.libraryId,
      baseRevision: 1,
      local: { label: 'Crate' },
      remote: { label: 'Shelf' },
      createdAt: 4,
      localUpdatedAt: 2,
      remoteUpdatedAt: 3,
    })
    const parsed = await readArchive(source)
    expect(parsed.manifest.tags[0]?.label).toBe('Box')
    expect(parsed.recovery?.[0]?.versions.map((item) => item.body?.label)).toEqual([
      'Crate',
      'Shelf',
    ])
    const selected = await fixture()
    const recover = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(selected.db, selected.owner),
      merge,
    )
    expect(recover.preview.archived).toMatchObject([{ local: 'copy', remote: 'copy' }])
    expect((await restoreBackup(selected.write, recover)).kind).toBe('ok')
    expect((await selected.tables.tags.toArray()).map((row) => row.label).sort()).toEqual([
      'Box',
      'Crate',
      'Shelf',
    ])
    expect(await selected.tables.conflicts.count()).toBe(0)
    expect(await selected.tables.outbox.count()).toBe(3)
    const repeat = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(selected.db, selected.owner),
      merge,
    )
    expect(repeat.preview.includeArchivedConflicts).toBe(false)
    expect(repeat.tags).toEqual([])
    const target = await fixture()
    for (let index = 0; index < 2; index++) {
      const plan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(target.db, target.owner),
        { ...merge, includeArchivedConflicts: false },
      )
      expect(plan.preview.archived).toMatchObject([{ local: 'skipped', remote: 'skipped' }])
      expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    }
    expect(await target.tables.conflicts.count()).toBe(0)
    expect(await target.tables.outbox.count()).toBe(1)
    const copies =
      (await readArchive(target)).recovery?.filter((group) => group.kind === 'comparison') ?? []
    expect(copies).toHaveLength(2)
    expect(new Set(copies.map((group) => group.ref)).size).toBe(2)
    expect(new Set(copies.map((group) => group.versions[0]?.entity)).size).toBe(2)
    expect(copies.map((group) => group.versions.map((item) => item.body?.label))).toEqual([
      ['Crate', 'Shelf'],
      ['Crate', 'Shelf'],
    ])
  })

  it('keeps attempted, rejected and held facts plus a staged fragment inert through offline restore', async () => {
    const source = await fixture()
    const { db, owner, claim, write } = source
    const saved = await createSetlist(write, { name: 'Box' })
    if (saved.kind !== 'ok') throw new Error('Missing box')
    const first = await claim()
    expect((await readArchive(source)).recovery?.[0]?.outcome).toBe('attempted')
    const conflict: V2Receipt = {
      ...(await receipt(first)),
      reason: 'REVISION',
      status: 'conflict',
    }
    await settleCommands(db, owner, first, [conflict])
    const missing = await readArchive(source)
    const offline = await fixture()
    const incomplete = buildBackupRestorePlan(
      missing,
      await readBackupRestoreSnapshot(offline.db, offline.owner),
      merge,
    )
    expect(incomplete.preview.archived).toMatchObject([
      { local: 'included', remote: 'unavailable', conflict: { remote: null } },
    ])
    expect(incomplete.preview.recoverableArchivedCount).toBe(0)
    const remote = incoming(1, 'remote', saved.value)
    remote.fact = conflict.members[0] ?? remote.fact
    remote.body = { name: 'Other box' }
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [remote]))
    const fragment = { ...incoming(2, 'Staged'), size: 2 }
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [fragment], 1, 2, 2))
    const parsed = await readArchive(source)
    const records = parsed.recovery ?? []
    expect(records.map((group) => group.kind).sort()).toEqual(['held', 'intent', 'staged'])
    expect(records.find((group) => group.kind === 'intent')?.outcome).toBe('conflict')
    const fact = records
      .find((group) => group.kind === 'intent')
      ?.versions.find((item) => item.role === 'fact')
    const held = records.find((group) => group.kind === 'held')?.versions[0]
    if (!fact?.version || !held?.version) throw new Error('Missing materialized version aliases')
    expect(fact.version).toBe(held.version)
    expect(fact.ref).not.toBe(held.ref)
    const reimport = remapEvidence(records)
    const previous = reimport.find((group) => group.kind === 'held')?.versions[0]
    if (!previous?.version) throw new Error('Missing imported history')
    expect(previous.version).not.toBe(held.version)
    expect(previous.version).toBe(
      reimport
        .find((group) => group.kind === 'intent')
        ?.versions.find((item) => item.role === 'fact')?.version,
    )
    previous.updatedAt = 999
    expect(() => validateEvidence(reimport)).toThrow()
    expect(records.find((group) => group.kind === 'held')?.versions[0]?.body).toEqual(remote.body)
    expect(records.find((group) => group.kind === 'staged')?.versions[0]?.body).toEqual(
      fragment.body,
    )
    const recovered = await fixture()
    const selected = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(recovered.db, recovered.owner),
      merge,
    )
    expect(selected.preview.archived).toMatchObject([
      { local: 'included', remote: 'copy', conflict: { origin: 'desired', remote: remote.body } },
    ])
    expect((await restoreBackup(recovered.write, selected)).kind).toBe('ok')
    expect((await recovered.tables.setlists.toArray()).map((row) => row.name).sort()).toEqual([
      'Box',
      'Other box',
    ])
    expect(await recovered.tables.outbox.count()).toBe(2)
    expect(await recovered.db.table('staged').count()).toBe(0)
    expect((await readArchive(recovered)).recovery?.some((group) => group.kind === 'held')).toBe(
      true,
    )
    const target = await fixture()
    const plan = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(target.db, target.owner),
      { ...merge, includeArchivedConflicts: false },
    )
    expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    expect(await target.tables.tags.count()).toBe(0)
    expect(await target.db.table('staged').count()).toBe(0)
    expect(await target.db.table('alternatives').count()).toBe(0)
    expect(await target.tables.outbox.count()).toBe(1)
    expect((await readArchive(target)).recovery?.map((group) => group.kind).sort()).toEqual([
      'held',
      'intent',
      'intent',
      'staged',
    ])
    const row = await db
      .table<{ id: string }, string>('alternatives')
      .where('reason')
      .equals('incoming')
      .first()
    if (!row) throw new Error('Missing incoming alternative')
    await db
      .table('alternatives')
      .update(row.id, { owner: { ...owner, incarnation: crypto.randomUUID() } })
    await expect(readArchive(source)).rejects.toThrow()
  })

  it('retains historical endpoint versions and predecessor membership without accepting forged edges', async () => {
    const source = await fixture()
    const { write, owner } = source
    const saved = await createSetlist(write, { name: 'Old box' })
    if (saved.kind !== 'ok') throw new Error('Missing box')
    const body = {
      setlistId: saved.value,
      position: 0,
      arrangementId: crypto.randomUUID(),
      keyOverride: null,
      capoOverride: null,
    }
    expect(
      (
        await runWrite(
          write.access,
          write.session,
          (context) => {
            context.put(
              'setlistEntry',
              recordOf('setlistEntry', body, {
                id: crypto.randomUUID(),
                libraryId: owner.libraryId,
                revision: null,
                updatedAt: 3,
                deletedAt: null,
              }),
            )
            return Promise.resolve()
          },
          3,
        )
      ).kind,
    ).toBe('ok')
    await updateSetlist(write, { setlistId: saved.value, rev: 1, patch: { name: 'Changed box' } })
    const parsed = await readArchive(source)
    const groups = parsed.recovery ?? []
    const version = groups
      .flatMap((group) => group.versions)
      .find((item) => item.type === 'setlistEntry' && item.role === 'desired')
    const endpoint = groups
      .flatMap((group) => group.versions)
      .find((item) => item.ref === version?.links[0])
    expect(endpoint?.body?.name).toBe('Old box')
    if (!version?.links) throw new Error('Missing endpoint')
    const parent = groups.find((group) => group.versions.includes(version))
    const prior = parent?.versions.find(
      (item) => item.entity === endpoint?.entity && item.role === 'before',
    )
    if (!prior || !endpoint) throw new Error('Missing preimage')
    expect(endpoint.role).toBe('observed')
    version.links[0] = prior.ref
    expect(() => validateEvidence(groups, parsed.manifest)).toThrow()
    version.links[0] = endpoint.ref
    expect(endpoint.basis).toEqual({ version: null, predecessor: parent?.predecessors[0] })
    version.links[0] = crypto.randomUUID()
    expect(() => validateEvidence(groups, parsed.manifest)).toThrow()
  })
  it('binds each prior key to the exact step without losing the original revision equality', async () => {
    const source = await fixture()
    const { owner, db, write } = source
    const initial = incoming(1, 'unused')
    initial.fact.type = 'setlist'
    initial.body = { name: 'Original' }
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [initial]))
    const setlistId = initial.fact.id
    for (const [index, name] of ['Middle', 'Latest'].entries()) {
      expect(
        (await updateSetlist(write, { setlistId, rev: index + 1, patch: { name } })).kind,
      ).toBe('ok')
    }
    const independent = await createSetlist(write, { name: 'Independent' })
    expect(independent.kind).toBe('ok')
    const records = (await readArchive(source)).recovery ?? []
    const step = (name: string) =>
      records.find((group) =>
        group.versions.some((item) => item.role === 'desired' && item.body?.name === name),
      )
    const first = step('Middle'),
      next = step('Latest'),
      other = step('Independent')
    const earlier = first?.versions.find((item) => item.role === 'desired')?.basis
    const later = next?.versions.find((item) => item.role === 'desired')?.basis
    if (!earlier?.version || !first || !later || !other)
      throw new Error('Missing originating version and per-key ancestry')
    expect(earlier.predecessor).toBeNull()
    expect(later).toEqual({ version: earlier.version, predecessor: first.ref })
    const copy = remapEvidence(records)
    expect(validateEvidence(copy)).toEqual(copy)
    expect(JSON.stringify(copy)).not.toContain(earlier.version)
    next.predecessors = [other.ref]
    expect(() => validateEvidence(records)).toThrow()
    later.predecessor = other.ref
    expect(() => validateEvidence(records)).toThrow()
  })
  it('links split remote children to their exact held parent occurrence across fragment records', async () => {
    const source = await fixture()
    const { db, owner, write } = source
    const saved = await createSetlist(write, { name: 'Local' })
    if (saved.kind !== 'ok') throw new Error('Missing setlist')
    const parent = { ...incoming(1, 'unused', saved.value), size: 2 }
    parent.fact.type = 'setlist'
    parent.body = { name: 'First' }
    const child = { ...incoming(2, 'unused'), size: 2, ordinal: 1, opId: parent.opId }
    child.fact.type = 'setlistEntry'
    child.body = {
      setlistId: saved.value,
      arrangementId: crypto.randomUUID(),
      position: 1,
      keyOverride: null,
      capoOverride: null,
    }
    const later = incoming(3, 'unused', saved.value)
    later.firstSeq = 1
    later.fact.type = 'setlist'
    later.fact.revision = 2
    later.body = { name: 'Later' }
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [parent], 0, 1, 3)),
    ).toBe('more')
    expect(
      await stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, 3, [child, later], 1, null, 3),
      ),
    ).toBe('held')
    const records = remapEvidence((await readArchive(source)).recovery ?? [])
    expect(validateEvidence(records)).toEqual(records)
    const versions = records
      .filter((group) => group.kind === 'held')
      .flatMap((group) => group.versions)
    const current = versions.find(
      (item) => item.type === 'setlistEntry' && item.role === 'alternative',
    )
    const first = versions.find(
      (item) => item.body?.name === 'First' && item.role === 'alternative',
    )
    const before = versions.find((item) => item.body?.name === 'First' && item.role === 'before')
    if (!first || !before || !current) throw new Error('Missing historical graph')
    expect(first.version).toBe(before.version)
    expect(first.ref).not.toBe(before.ref)
    expect(current.links[0]).toBe(first.ref)
    current.links[0] = before.ref
    expect(() => validateEvidence(records)).toThrow()
  })
})

async function cutToken({ db, owner }: Pick<Awaited<ReturnType<typeof fixture>>, 'db' | 'owner'>) {
  const generation = await readGeneration(db)
  const cut = generation && (await captureCut(db, owner, generation))
  if (!cut) throw new Error('Missing physical cut')
  return cut.token
}

describe('ordered setlist journal', () => {
  it('uses the enrolled shadow tombstone when repairing an entry without a local chart', async () => {
    const source = await arrangementReplica()
    const { db, tables, owner, id, write, claim, arrangement } = source
    const list = incoming(3, 'unused'),
      entry = incoming(4, 'unused')
    list.fact.type = 'setlist'
    list.body = { name: 'List' }
    entry.fact.type = 'setlistEntry'
    entry.body = {
      setlistId: list.fact.id,
      arrangementId: id,
      position: 0,
      keyOverride: null,
      capoOverride: null,
    }
    const gone: V2Version = {
      ...arrangement,
      opId: crypto.randomUUID(),
      body: null,
      fact: {
        ...arrangement.fact,
        revision: 2,
        seq: 5,
        editSeq: 5,
        updatedAt: 5,
        deletedAt: 5,
        state: 'tombstone',
      },
    }
    await stageChanges(
      db,
      await nextChanges(db, owner),
      changes(owner, 5, [list, entry, gone], 2, null, 3),
    )
    // Full enrollment projects only live rows; the owning shadow still has the deletion.
    await tables.arrangements.delete(id)
    expect(
      (
        await saveEntryNotes(write, {
          entryId: entry.fact.id,
          setlistId: list.fact.id,
          base: { rev: 1, notes: null },
          text: 'Check',
        })
      ).kind,
    ).toBe('ok')
    const edit = await claim(),
      reply = await receipt(edit)
    const command = edit.push.commands[0]
    if (!command) throw new Error('No edit')
    expect(command.guards).toContainEqual({ id, type: 'arrangement', base: 2 })
    expect(JSON.stringify((await readArchive(source)).recovery)).toContain('tombstone')
    reply.guards = command.guards.map((guard) => (guard.id === id ? gone.fact : list.fact))
    for (const fact of reply.members) fact.seq = fact.editSeq = 6
    expect(await settleCommands(db, owner, edit, [reply])).toBe(1)
    expect(await tables.arrangements.get(id)).toBeUndefined()
  })
  it('admits a missing-link note guarded by an accepted tombstone before its echo', async () => {
    const source = await arrangementReplica()
    const { db, owner, write, song, arrangement, songId, id, claim } = source
    const sibling = incoming(3, 'unused'),
      list = incoming(4, 'unused'),
      entry = incoming(5, 'unused')
    sibling.fact.type = 'arrangement'
    sibling.body = { ...arrangement.body, name: 'Second' }
    list.fact.type = 'setlist'
    list.body = { name: 'Schedule' }
    const setlistId = list.fact.id
    entry.fact.type = 'setlistEntry'
    entry.body = {
      setlistId,
      arrangementId: id,
      position: 2,
      capoOverride: null,
      keyOverride: null,
    }
    await stageChanges(
      db,
      await nextChanges(db, owner),
      changes(owner, 5, [sibling, list, entry], 2, null, 3),
    )
    expect((await deleteArrangement(write, id)).kind).toBe('ok')
    const removal = await claim()
    expect(removal.push.commands[0]?.guards).toContainEqual({ id: songId, type: 'song', base: 1 })
    expect(removal.push.commands[0]?.members[1]).toEqual({
      id: sibling.fact.id,
      type: 'arrangement',
      op: 'retain',
      base: 1,
    })
    const gone = {
      ...arrangement.fact,
      state: 'tombstone' as const,
      updatedAt: 6,
      deletedAt: 6,
      seq: 6,
      editSeq: 6,
      revision: 2,
    }
    expect(
      await settleCommands(db, owner, removal, [
        {
          ...(await receipt(removal)),
          members: [gone, { ...sibling.fact, revision: 2, seq: 7 }],
          guards: [song.fact],
        },
      ]),
    ).toBe(1)
    expect(
      (
        await saveEntryNotes(write, {
          entryId: entry.fact.id,
          setlistId,
          base: { rev: 1, notes: null },
          text: 'Remember',
        })
      ).kind,
    ).toBe('ok')
    const edit = await claim(),
      reply = await receipt(edit)
    const command = edit.push.commands[0]
    if (!command) throw new Error('Missing note')
    reply.guards = command.guards.map((guard) => (guard.id === id ? gone : list.fact))
    for (const fact of reply.members) fact.seq = fact.editSeq = 8
    expect(await settleCommands(db, owner, edit, [reply])).toBe(1)
    expect((await readSetlistDetail(setlistId, owner)(db)).entries).toMatchObject([
      { status: 'missing', entry: { notes: 'Remember' } },
    ])
  })
  it.each([
    'accepted',
    'unseen child',
    'substituted order',
    'duplicate sequence',
    'skipped sequence',
    'guard clock',
    'retained edit',
    'retained clock',
  ] as const)('keeps a removal behind the exact reviewed reorder through %s', async (mode) => {
    const source = await arrangementReplica()
    const { db, owner, arrangement, claim, write, tables } = source
    const setlist = incoming(3, 'unused')
    setlist.fact.type = 'setlist'
    setlist.body = { name: 'Sequence' }
    const setlistId = setlist.fact.id
    const entries = Array.from({ length: 3 }, (_, position) => {
      const entry = incoming(4 + position, 'unused')
      entry.fact.type = 'setlistEntry'
      entry.body = {
        position,
        setlistId,
        arrangementId: arrangement.fact.id,
        keyOverride: null,
        capoOverride: null,
        notes: `Item ${position}`,
      }
      return entry
    })
    const expectedOrder = entries.map((entry) => entry.fact.id)
    const orderedIds = [...expectedOrder].reverse()
    const movedEntryId = orderedIds[0]
    if (!movedEntryId) throw new Error('Missing entry')
    await stageChanges(
      db,
      await nextChanges(db, owner),
      changes(owner, 6, [setlist, ...entries], 2, null, 4),
    )
    expect(
      (await reorderSetlistEntries(write, { setlistId, expectedOrder, orderedIds, movedEntryId }))
        .kind,
    ).toBe('ok')
    const first = await claim()
    const detail = await readSetlistDetail(setlistId, owner)(db)
    const moved = detail.entries[0]
    if (!moved) throw new Error('Missing moved entry')
    expect((await removeSetlistEntry(write, reviewRemoval(moved, detail.entries))).kind).toBe('ok')
    expect(
      (await readSetlistDetail(setlistId, owner)(db)).entries.map((item) => item.entry.id),
    ).toEqual(orderedIds.slice(1))
    const rows = await db.table<Pending>('commands').toArray()
    expect(rows).toHaveLength(2)
    expect(rows[0]?.command).toMatchObject({ order: { setlistId, entries: expectedOrder } })
    expect(rows[1]?.command).toMatchObject({ order: { setlistId, entries: orderedIds } })
    expect(rows[1]?.predecessors).toEqual([first.push.commands[0]?.opId])
    expect((await claim()).push).toEqual(first.push)
    if (mode === 'substituted order') {
      const current = rows[0]
      if (!current?.ordinal || !current.command.order) throw new Error('Missing order')
      const order = { setlistId, entries: orderedIds }
      await db.table('commands').update(current.ordinal, { 'command.order': order })
      await db.table('intents').update(current.opId, { 'desired.order': order })
      const before = await cutToken(source)
      expect(await claimCommands(db, owner, 8)).toBeNull()
      await expect(readArchive(source)).rejects.toThrow()
      expect(await cutToken(source)).toBe(before)
      return
    }
    const portable = remapEvidence((await readArchive(source)).recovery ?? [])
    const initial = portable.find((group) => group.outcome === 'attempted')
    const removal = portable.find((group) => group.outcome === 'pending')
    expect(initial?.order?.entries).toHaveLength(3)
    expect(removal?.order?.entries).toEqual(initial?.order?.entries.slice().reverse())
    expect(JSON.stringify(portable)).not.toContain(setlistId)
    expect(validateEvidence(portable)).toEqual(portable)
    removal?.order?.entries.reverse()
    expect(() => validateEvidence(portable)).toThrow()
    const heads = new Map(
      [setlist, arrangement, ...entries].map((item) => [item.fact.id, item.fact]),
    )
    let seq = 6
    const settle = async (attempt: typeof first, conflict = false) => {
      const command = attempt.push.commands[0]
      if (!command) throw new Error('Missing command')
      const result = await receipt(attempt)
      const factFor = (id: string) => {
        const found = heads.get(id)
        if (!found) throw new Error('Unexpected physical key')
        return found
      }
      result.guards = command.guards.map((item) => factFor(item.id))
      if (conflict) {
        result.status = 'conflict'
        result.reason = 'LIVE_CHILDREN'
      }
      result.members = command.members.map((member) => {
        const current = factFor(member.id)
        expect(member.base).toBe(current.revision)
        if (conflict) return current
        const next = { ...current, revision: (current.revision ?? 0) + 1, seq: ++seq }
        if (member.op !== 'retain') {
          next.editSeq = seq
          next.updatedAt = seq
        }
        if (member.op === 'delete') {
          next.deletedAt = seq
          next.state = 'tombstone'
        }
        heads.set(member.id, next)
        return next
      })
      if (mode !== 'accepted' && !conflict) {
        const forged = structuredClone(result)
        const initial = forged.members[0],
          last = forged.members.at(-1)
        if (!initial?.seq || !last?.seq) throw new Error('Missing ordered effects')
        if (attempt === first) {
          if (mode === 'duplicate sequence') last.seq = last.editSeq = initial.seq
          else if (mode === 'skipped sequence') last.seq = last.editSeq = last.seq + 1
          else if (mode === 'guard clock') {
            const guard = forged.guards.find((item) => item.id === setlistId)
            if (!guard) throw new Error('Missing list guard')
            guard.updatedAt = 91
          }
        } else if (mode === 'retained edit') last.editSeq = last.seq - 1
        else if (mode === 'retained clock') last.updatedAt = 99
        if ((attempt === first) !== mode.startsWith('retained')) {
          const cut = await cutToken(source)
          await expect(settleCommands(db, owner, attempt, [forged])).rejects.toThrow()
          expect(await cutToken(source)).toBe(cut)
        }
      }
      return settleCommands(db, owner, attempt, [result])
    }
    expect(await settle(first, mode === 'unseen child')).toBe(mode === 'unseen child' ? 0 : 1)
    if (mode === 'unseen child') {
      expect(await claimCommands(db, owner, 9)).toBeNull()
      expect(await db.table('commands').get(rows[1]?.ordinal ?? 0)).toEqual(rows[1])
      expect(
        (await readArchive(source)).recovery?.some((group) => group.reason === 'LIVE_CHILDREN'),
      ).toBe(true)
    } else {
      const next = await claim()
      expect(next.push.commands[0]?.opId).toBe(rows[1]?.opId)
      const partial = remapEvidence((await readArchive(source)).recovery ?? [])
      expect(partial.map((group) => group.outcome).sort()).toEqual(['accepted', 'attempted'])
      const predecessor = partial.find((group) => group.outcome === 'accepted')
      const successor = partial.find((group) => group.outcome === 'attempted')
      expect(successor?.predecessors).toEqual([predecessor?.ref])
      expect(successor?.order?.entries).toEqual(predecessor?.order?.entries.slice().reverse())
      expect(await settle(next)).toBe(1)
      expect(await tables.outbox.count()).toBe(0)
    }
    expect((await tables.setlistEntries.get(movedEntryId))?.deletedAt).not.toBeNull()
  })
})

describe('guarded fresh decisions', () => {
  it.each(['keep-mine', 'use-server', 'occupied'] as const)(
    'keeps an explicitly absent target missing during note recovery: %s',
    async (mode) => {
      const source = await conflictingEntry('missing')
      const { db, owner, tables, entryId, arrangementId, setlistId, claim, guardsOf, reviewEntry } =
        source
      expect((await readSetlistDetail(setlistId, owner)(db)).entries[0]?.status).toBe('missing')
      expect((await (await reviewEntry())(mode === 'keep-mine' ? mode : 'use-server')).kind).toBe(
        'ok',
      )
      const pending = await claim()
      const command = pending.push.commands[0]
      expect(command?.guards).toContainEqual({ type: 'arrangement', id: arrangementId, base: null })
      expect(command?.guards.some((item) => item.type === 'song')).toBe(false)
      const records = remapEvidence((await readArchive(source)).recovery ?? [])
      const decision = records.find((group) => group.decision)
      const missing = decision?.versions.find(
        (item) => item.type === 'arrangement' && item.role === 'observed',
      )
      expect(missing).toMatchObject({
        state: 'absent',
        body: null,
        basis: { version: null, predecessor: null },
      })
      expect(decision?.versions.find((item) => item.role === 'alternative')?.links).toContain(
        missing?.ref,
      )
      expect(validateEvidence(records)).toEqual(records)
      const original = records.find((group) => group.ref === decision?.decision?.source)
      if (!original || !missing) throw new Error('Missing archived proof')
      original.versions = original.versions.filter(
        (item) => item.entity !== missing.entity || item.role !== 'fact',
      )
      expect(() => validateEvidence(records)).toThrow()
      const ok = await receipt(pending)
      ok.guards = guardsOf(pending)
      for (const member of ok.members) member.seq = member.editSeq = 7
      if (mode === 'occupied') {
        await tables.arrangements.add({
          id: arrangementId,
          libraryId: owner.libraryId,
          songId: source.songId,
          source: 'New',
          name: 'New',
          revision: 1,
          updatedAt: 8,
          deletedAt: null,
        })
        const cut = await cutToken(source)
        await expect(settleCommands(db, owner, pending, [ok])).rejects.toThrow()
        expect(await claimCommands(db, owner, 10)).toBeNull()
        expect(await cutToken(source)).toBe(cut)
        return
      }
      expect(await settleCommands(db, owner, pending, [ok])).toBe(1)
      expect((await readSetlistDetail(setlistId, owner)(db)).entries).toMatchObject([
        {
          status: 'missing',
          entry: {
            id: entryId,
            arrangementId,
            position: 17,
            notes: mode === 'use-server' ? 'Other note' : 'Local note',
            songTitle: 'Cached container',
            arrangementName: 'Cached box',
          },
        },
      ])
      expect(await tables.arrangements.get(arrangementId)).toBeUndefined()
      expect(await db.table('commands').count()).toBe(0)
    },
  )
  it.each(['preimage', 'clock', 'key'] as const)(
    'rejects a corrupted indirect contributor %s at entry dispatch and export',
    async (fault) => {
      const source = await conflictingEntry()
      const { db, owner, reviewEntry, songId } = source
      expect((await (await reviewEntry())('keep-mine')).kind).toBe('ok')
      const queued = await db.table<Pending>('commands').where('status').equals('queued').first()
      if (!queued) throw new Error('Missing decision')
      await db
        .table<Intent>('intents')
        .where('id')
        .equals(queued.opId)
        .modify((intent) => {
          const item = intent.before.find((row) => row.target.id === songId)
          if (!item?.body) throw new Error('Missing basis')
          if (fault === 'preimage') item.body.title = 'Substituted'
          if (fault === 'clock') item.updatedAt = 99
          if (fault === 'key') item.target.type = 'tag'
        })
      const before = await cutToken(source)
      expect(await claimCommands(db, owner, 9)).toBeNull()
      await expect(readArchive(source)).rejects.toThrow()
      expect(await cutToken(source)).toBe(before)
    },
  )
  it.each(['keep-mine', 'equal', 'use-server'] as const)(
    'guards both live endpoints and the owning song for an entry note: %s',
    async (mode) => {
      const source = await conflictingEntry(mode === 'equal' ? 'equal' : undefined)
      const { db, owner, tables, entryId, claim, reviewEntry, parents, guardsOf, remote } = source
      const before = await tables.setlistEntries.get(entryId)
      const decide = await reviewEntry()
      const cut = await cutToken(source)
      expect((await decide('save-as-new')).kind).not.toBe('ok')
      expect(await cutToken(source)).toBe(cut)
      expect((await decide(mode === 'equal' ? 'keep-mine' : mode)).kind).toBe('ok')
      expect(await tables.setlistEntries.get(entryId)).toEqual(before)
      const pending = await claim()
      const command = pending.push.commands[0]
      if (!command) throw new Error('No entry command')
      for (const { fact } of parents)
        expect(command.guards).toContainEqual({ id: fact.id, type: fact.type, base: fact.revision })
      expect(command.guards).toHaveLength(mode === 'use-server' ? 4 : 3)
      if (mode === 'use-server') expect(command.kind).toBe('check')
      else
        expect(command.members).toMatchObject([
          { id: entryId, base: 2, op: mode === 'equal' ? 'retain' : 'put' },
        ])
      const records = remapEvidence((await readArchive(source)).recovery ?? [])
      const decision = records.find((group) => group.decision)
      const other = decision?.versions.find((item) => item.role === 'alternative')
      const endpoints = other?.links.map((ref) =>
        decision?.versions.find((item) => item.ref === ref),
      )
      expect(endpoints).toMatchObject([
        { type: 'setlist', role: 'observed' },
        { type: 'arrangement', role: 'observed' },
      ])
      expect(
        decision?.versions.find((item) => item.ref === endpoints?.[1]?.links[0]),
      ).toMatchObject({ type: 'song', role: 'observed' })
      expect(validateEvidence(records)).toEqual(records)
      const ok = await receipt(pending)
      ok.guards = guardsOf(pending)
      for (const fact of ok.members) {
        fact.seq = 7
        fact.editSeq = mode === 'equal' ? 6 : 7
        fact.updatedAt = mode === 'equal' ? 6 : 7
      }
      const untouched = await cutToken(source)
      for (const parent of parents) {
        const forged = structuredClone(ok)
        const guard = forged.guards.find((item) => item.id === parent.fact.id)
        if (!guard) throw new Error('Missing receipt guard')
        guard.updatedAt = 88
        await expect(settleCommands(db, owner, pending, [forged])).rejects.toThrow()
        expect(await cutToken(source)).toBe(untouched)
      }
      expect(await settleCommands(db, owner, pending, [ok])).toBe(1)
      expect(await tables.setlistEntries.get(entryId)).toMatchObject({
        ...before,
        revision: mode === 'use-server' ? 2 : 3,
        updatedAt: mode === 'use-server' ? 6 : before?.updatedAt,
        localRev: mode === 'use-server' ? 3 : 2,
        notes: mode === 'use-server' ? remote.body.notes : 'Local note',
        position: 17,
      })
      expect(await db.table('alternatives').count()).toBe(0)
      expect(await tables.outbox.count()).toBe(0)
    },
  )
  it.each(['position', 'setlist', 'arrangement'] as const)(
    'withholds entry note shortcuts on %s divergence',
    async (fault) => {
      const source = await conflictingEntry(fault)
      const { db, owner } = source
      const before = await cutToken(source)
      expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
      expect(await claimCommands(db, owner, 8)).toBeNull()
      expect(await cutToken(source)).toBe(before)
    },
  )
  it.each(['song', 'arrangement', 'setlist'] as const)(
    'blocks entry replay and settlement after %s shadow replacement',
    async (type) => {
      const source = await conflictingEntry()
      const { db, owner, parents, claim, guardsOf, reviewEntry } = source
      expect((await (await reviewEntry())('use-server')).kind).toBe('ok')
      const first = await claim(),
        retry = await claim()
      const parent = parents.find((item) => item.fact.type === type)
      if (!parent) throw new Error('Missing parent')
      await db.table('shadow').update(parent.fact.id, { incarnation: crypto.randomUUID() })
      const before = await cutToken(source)
      await expect(replayClaim(db, owner, retry, 8)).rejects.toThrow()
      await expect(
        settleCommands(db, owner, first, [{ ...(await receipt(first)), guards: guardsOf(first) }]),
      ).rejects.toThrow()
      expect(await cutToken(source)).toBe(before)
    },
  )
  it.each(['held', 'rejected'] as const)(
    'rechecks the full sibling cut after a %s copy loses a name race',
    async (origin) => {
      const source = origin === 'held' ? await arrangementReplica() : await conflictingArrangement()
      const { db, owner, id, song, songId, arrangement, review, write, claim, tables } = source
      const remote = {
        ...arrangement,
        opId: crypto.randomUUID(),
        fact: { ...arrangement.fact, revision: 2, seq: 3, editSeq: 3, updatedAt: 3 },
        body: { ...arrangement.body, source: 'Other text' },
      }
      if (origin === 'held') {
        await db.transaction('rw', db.tables, async () =>
          pinSurvivors(db, owner, [{ id, type: 'arrangement' }], [], 2, 'merge'),
        )
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 3, [remote], 2, null, 1),
        )
        const pin = (await inspectPins(write))[0]
        if (!pin) throw new Error('Missing pin')
        expect((await releasePin(write, pin)).kind).toBe('ok')
      }
      expect((await (await review())('save-as-new')).kind).toBe('ok')
      const first = await claim()
      const response = await receipt(first)
      const attempted = first.push.commands[0],
        dest = response.members[0]
      if (!attempted || !dest) throw new Error('Missing attempted copy')
      response.reason = 'REVISION'
      response.status = 'conflict'
      response.members = [
        { ...dest, state: 'absent', revision: null, updatedAt: null, seq: null, editSeq: null },
      ]
      response.guards = attempted.guards.map((guard) => (guard.id === id ? remote.fact : song.fact))
      expect(await settleCommands(db, owner, first, [response])).toBe(0)
      expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
      const sibling = incoming(4, 'unused')
      sibling.fact.type = 'arrangement'
      sibling.body = { songId, name: 'Original (copy)', source: 'Peer' }
      expect(
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 4, [sibling], 3, null, 1),
        ),
      ).toBe('held')
      const decide = await review()
      const before = await cutToken(source)
      expect((await decide('save-as-new')).kind).not.toBe('ok')
      expect(await cutToken(source)).toBe(before)
      expect((await decide('use-server')).kind).toBe('ok')
      const next = await claim()
      const command = next.push.commands[0]
      if (!command) throw new Error('Missing correction')
      expect(command.opId).not.toBe(attempted.opId)
      expect(next.pending[0]?.resolution?.supersedes).toEqual([attempted.opId])
      const records = remapEvidence((await readArchive(source)).recovery ?? [])
      const decisions = records.filter((group) => group.decision)
      expect(decisions).toHaveLength(2)
      const failed = decisions.find((group) => group.outcome === 'conflict')
      expect(decisions.find((group) => group.outcome === 'attempted')?.predecessors).toEqual([
        failed?.decision?.source,
        failed?.ref,
      ])
      const ok = await receipt(next)
      ok.guards = command.guards.map((guard) => (guard.id === id ? remote.fact : song.fact))
      expect(await settleCommands(db, owner, next, [ok])).toBe(1)
      expect(await tables.arrangements.get(dest.id)).toBeUndefined()
      expect(await db.table('alternatives').toArray()).toMatchObject([
        { entityId: sibling.fact.id, version: sibling },
      ])
      expect((await readSyncSummary(db, owner)).unsyncedCount).toBeGreaterThan(0)
    },
  )
  it.each([
    ['held', 'keep-mine'],
    ['held', 'use-server'],
    ['held', 'save-as-new'],
    ['held deletion', 'use-server'],
    ['held deletion', 'restore-mine'],
    ['rejected deletion', 'restore-mine'],
    ['rejected deletion', 'use-server'],
  ] as const)('requires an explicit choice for a %s arrangement: %s', async (origin, choice) => {
    const rejected = origin === 'rejected deletion'
    const source = rejected ? await conflictingArrangement() : await arrangementReplica()
    const { songId, id, song, arrangement, tables, db, owner, review, write, claim } = source
    const deleted = origin !== 'held'
    const seq = rejected ? 4 : 3
    const text = rejected ? 'Local text' : 'Prior'
    const copy = choice === 'restore-mine' || choice === 'save-as-new'
    if (!rejected)
      await db.transaction('rw', db.tables, async () =>
        pinSurvivors(db, owner, [{ type: 'arrangement', id }], [], 2, 'merge'),
      )
    const before = await tables.arrangements.get(id)
    const parent = await tables.songs.get(songId)
    const remote: V2Version = {
      ...arrangement,
      opId: crypto.randomUUID(),
      body: deleted ? null : { ...arrangement.body, source: 'Held' },
      fact: {
        ...arrangement.fact,
        revision: seq - 1,
        seq,
        editSeq: seq,
        updatedAt: seq,
        deletedAt: deleted ? seq : null,
        state: deleted ? 'tombstone' : 'live',
      },
    }
    expect(
      await stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, seq, [remote], seq - 1, null, 1),
      ),
    ).toBe('held')
    if (!rejected) {
      expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
      const pin = (await inspectPins(write))[0]
      if (!pin?.diverged) throw new Error('Expected protected child divergence')
      expect((await releasePin(write, pin)).kind).toBe('ok')
      expect(await claimCommands(db, owner, 4)).toBeNull()
      expect(await tables.arrangements.get(id)).toEqual(before)
      expect(await db.table('intents').count()).toBe(0)
    }
    const decide = await review()
    if (deleted) {
      const cut = await cutToken(source)
      for (const invalid of ['keep-mine', 'save-as-new', 'keep-deleted'] as const)
        expect((await decide(invalid)).kind).not.toBe('ok')
      expect(await cutToken(source)).toBe(cut)
    }
    expect((await decide(choice)).kind).toBe('ok')
    expect(await tables.arrangements.get(id)).toEqual(before)
    const pending = await claim()
    const command = pending.push.commands[0]
    if (!command) throw new Error('Missing arrangement decision')
    expect(command.guards).toContainEqual({ id: songId, type: 'song', base: 1 })
    if (choice !== 'keep-mine')
      expect(command.guards).toContainEqual({ id, type: 'arrangement', base: seq - 1 })
    if (deleted) expect(command.members.some((item) => item.id === id)).toBe(false)
    const records = remapEvidence((await readArchive(source)).recovery ?? [])
    const evidence = records.find((group) => group.decision)
    expect(records.find((group) => group.ref === evidence?.decision?.source)?.kind).toBe(
      rejected ? 'intent' : 'held',
    )
    expect(evidence?.versions.find((item) => item.role === 'alternative')?.state).toBe(
      deleted ? 'tombstone' : 'live',
    )
    expect(validateEvidence(records)).toEqual(records)
    const accepted = await receipt(pending)
    accepted.guards = command.guards.map((guard) => (guard.id === id ? remote.fact : song.fact))
    for (const member of accepted.members) member.seq = member.editSeq = seq + 1
    expect(await settleCommands(db, owner, pending, [accepted])).toBe(1)
    expect(await tables.arrangements.get(id)).toMatchObject({
      deletedAt: deleted ? seq : null,
      source: choice === 'keep-mine' || deleted ? text : 'Held',
    })
    if (copy) {
      const member = command.members[0]
      if (!member || member.id === id) throw new Error('Expected fresh destination')
      expect(await tables.arrangements.get(member.id)).toMatchObject({
        deletedAt: null,
        source: text,
        songId,
        name: 'Original (copy)',
      })
    }
    expect((await tables.songs.get(songId))?.touchRev).toBe(
      (parent?.touchRev ?? 0) + Number(choice !== 'keep-mine'),
    )
    expect(await db.table('alternatives').count()).toBe(0)
    expect(await db.table('commands').count()).toBe(0)
    expect(await tables.outbox.count()).toBe(0)
    if (!rejected)
      expect(
        (await readArchive(source)).recovery?.find((group) => group.kind === 'pin')?.disposition,
      ).toBe('released')
  })
  it.each([65536, 65537])(
    'checks the fully encoded arrangement copy at %i bytes without shortening its text',
    async (bytes) => {
      const template = {
        songId: crypto.randomUUID(),
        name: 'Original (copy)',
        source: '',
        createdAt: 1,
      }
      const length = bytes - new TextEncoder().encode(JSON.stringify(template)).length
      const text = 'é'.repeat(Math.floor(length / 2)) + 'X'.repeat(length % 2)
      const source = await conflictingArrangement(false, text)
      const before = await cutToken(source)
      const result = await (await source.review())('save-as-new')
      if (bytes === 65537) {
        expect(result.kind).not.toBe('ok')
        expect(await cutToken(source)).toBe(before)
        expect((await (await source.review())('keep-mine')).kind).toBe('ok')
        return
      }
      expect(result.kind).toBe('ok')
      const member = (await source.claim()).push.commands[0]?.members[0]
      if (member?.op !== 'put') throw new Error('Missing copy')
      expect(new TextEncoder().encode(JSON.stringify(member.body))).toHaveLength(bytes)
      expect(member.body.source).toBe(text)
      const record = (await readArchive(source)).recovery?.find((group) => group.decision)
      expect(record?.versions.find((item) => item.role === 'desired')?.body?.source).toBe(text)
    },
  )
  it.each(['held', 'displaced', 'deleted'] as const)(
    'reserves a %s sibling name before claiming a generated arrangement copy',
    async (mode) => {
      const source = await conflictingArrangement()
      const { db, owner, review, songId, tables } = source
      expect((await (await review())('save-as-new')).kind).toBe('ok')
      const sibling = incoming(4, 'unused')
      sibling.fact.type = 'arrangement'
      sibling.body = { songId, name: ' Original (COPY) ', source: 'Elsewhere' }
      const peer = [sibling]
      if (mode !== 'held')
        peer.push({
          ...sibling,
          opId: crypto.randomUUID(),
          body: mode === 'deleted' ? null : { ...sibling.body, name: 'Moved' },
          fact: {
            ...sibling.fact,
            revision: 2,
            seq: 5,
            editSeq: 5,
            updatedAt: 5,
            ...(mode === 'deleted' ? { state: 'tombstone' as const, deletedAt: 5 } : {}),
          },
        })
      expect(
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 3 + peer.length, peer, 3, null, peer.length),
        ),
      ).toBe('held')
      expect(await tables.arrangements.get(sibling.fact.id)).toBeUndefined()
      const before = await cutToken(source)
      expect(await claimCommands(db, owner, 10)).toBeNull()
      expect(await cutToken(source)).toBe(before)
      expect(
        (await readArchive(source)).recovery?.filter((group) => group.kind === 'held'),
      ).toHaveLength(1 + peer.length)
    },
  )
  it.each([
    'song incarnation',
    'song device',
    'child incarnation',
    'child parents',
    'parent pin',
    'parent alternative',
    'destination',
    'prior body',
  ] as const)(
    'preserves the uncertain arrangement and blocks replay or settlement after %s drift',
    async (fault) => {
      const source = await conflictingArrangement()
      const { db, owner, review, id, songId, song, remote, claim, tables } = source
      expect((await (await review())('save-as-new')).kind).toBe('ok')
      const dispatched = await claim()
      const status = await claim()
      expect(status.uncertain).toBe(true)
      const response = await receipt(dispatched)
      const command = dispatched.push.commands[0],
        copy = response.members[0]
      if (!command || !copy) throw new Error('Missing arrangement copy')
      copy.seq = copy.editSeq = 4
      response.guards = command.guards.map((item) => (item.id === id ? remote.fact : song.fact))
      const commit = await validateOutcomes(dispatched, owner, [response])
      if (fault === 'song incarnation')
        await db.table('shadow').update(songId, { incarnation: crypto.randomUUID() })
      if (fault === 'song device')
        await db.table('shadow').update(songId, { deviceId: crypto.randomUUID() })
      if (fault === 'child incarnation')
        await db.table('shadow').update(id, { incarnation: crypto.randomUUID() })
      if (fault === 'child parents') await db.table('shadow').update(id, { parents: [] })
      if (fault === 'parent pin')
        await db.table('pins').add({
          id: crypto.randomUUID(),
          owner,
          libraryId: owner.libraryId,
          keys: [songId],
          createdAt: 4,
          scope: 'merge',
          versions: [{ id: songId, type: 'song', body: song.body, revision: 1, updatedAt: 1 }],
        })
      if (fault === 'parent alternative')
        await db.table('alternatives').add({
          id: crypto.randomUUID(),
          owner,
          libraryId: owner.libraryId,
          entityId: songId,
          reason: 'incoming',
          version: song,
        })
      if (fault === 'destination')
        await tables.tags.add({
          id: copy.id,
          libraryId: owner.libraryId,
          label: 'Busy',
          normalizedLabel: 'busy',
          revision: 1,
          updatedAt: 3,
          deletedAt: null,
        })
      if (fault === 'prior body')
        await db
          .table('alternatives')
          .where('reason')
          .equals('incoming')
          .modify({ 'prior.body.source': 'Not reviewed' })
      const before = await cutToken(source)
      await expect(replayClaim(db, owner, status, 12)).rejects.toThrow()
      await expect(commit(db, owner)).rejects.toThrow()
      expect(await claimCommands(db, owner, 13)).toBeNull()
      expect(await cutToken(source)).toBe(before)
      const attempt = dispatched.pending[0]
      if (!attempt?.ordinal) throw new Error('Missing attempted decision')
      expect(await db.table('commands').get(attempt.ordinal)).toEqual(attempt)
    },
  )
  it('does not trust a substituted first child preimage when offering recovery', async () => {
    const source = await conflictingArrangement()
    const { db, owner } = source
    await db
      .table('alternatives')
      .where('reason')
      .equals('incoming')
      .modify({ 'prior.body.source': 'Substituted' })
    expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
  })
  it.each(['status', 'resend'] as const)(
    'preserves an attempted arrangement copy across reopen and exact %s',
    async (mode) => {
      const source = await conflictingArrangement()
      const { review, handle, deps, owner, claim, id, songId, song, remote } = source
      expect((await (await review())('save-as-new')).kind).toBe('ok')
      const first = await claim()
      const command = first.push.commands[0]
      if (!command) throw new Error('No attempted command')
      expect(command).toMatchObject({ childrenThrough: 3 })
      handle.dispose()
      const reopened = openExistingLibrary(owner.libraryId, deps, {}, true)
      handles.push(reopened)
      await reopened.open()
      const db = reopened.db
      if (!db) throw new Error('Cannot reopen replica')
      const status = await claimCommands(db, owner, 8)
      if (!status?.uncertain) throw new Error('Missing status lookup')
      expect(status.push).toEqual(first.push)
      if (mode === 'resend') expect(await settleCommands(db, owner, status, [null])).toBe(0)
      const pending = mode === 'resend' ? await replayClaim(db, owner, status, 9) : status
      expect(pending.push).toEqual(first.push)
      const ok = await receipt(first)
      const fact = ok.members[0],
        member = command.members[0]
      if (!fact || member?.op !== 'put') throw new Error('No copy')
      fact.seq = fact.editSeq = 4
      ok.guards = command.guards.map((item) => (item.id === id ? remote.fact : song.fact))
      expect(await settleCommands(db, owner, pending, [ok])).toBe(1)
      const tables = libraryTables(db)
      expect(await tables.arrangements.get(fact.id)).toMatchObject({
        name: 'Original (copy)',
        source: 'Local text',
      })
      const before = await tables.songs.get(songId)
      const echo = { opId: command.opId, fact, body: member.body, firstSeq: 4, ordinal: 0, size: 1 }
      expect(
        await stageChanges(db, await nextChanges(db, owner), changes(owner, 4, [echo], 3, null, 1)),
      ).toBe('complete')
      expect(await tables.songs.get(songId)).toEqual(before)
      expect(await tables.arrangements.count()).toBe(2)
      expect(await claimCommands(db, owner, 10)).toBeNull()
    },
  )
  it.each(['body', 'basis', 'name'] as const)(
    'rejects a substituted portable arrangement decision %s',
    async (fault) => {
      const source = await conflictingArrangement()
      expect((await (await source.review())('save-as-new')).kind).toBe('ok')
      const records = remapEvidence((await readArchive(source)).recovery ?? [])
      const record = records.find((group) => group.decision)
      const parent = record?.versions.find(
        (item) => item.role === 'observed' && item.type === 'song',
      )
      if (!parent?.body || !parent.basis || !record?.decision)
        throw new Error('Missing observed song')
      if (fault === 'body') parent.body.title = 'Not reviewed'
      if (fault === 'basis') parent.basis.version = crypto.randomUUID()
      if (fault === 'name') record.decision.copySuffix = '(another)'
      expect(() => validateEvidence(records)).toThrow()
    },
  )
  it('re-reviews a peer change on the same arrangement without losing the parent or failed choice', async () => {
    const source = await conflictingArrangement()
    const { db, owner, review, claim, remote, song, tables, id } = source
    expect((await (await review())('keep-mine')).kind).toBe('ok')
    const pending = await claim()
    const peer = {
      ...remote,
      body: { ...remote.body, source: 'Later text' },
      opId: crypto.randomUUID(),
      fact: { ...remote.fact, seq: 4, revision: 3, updatedAt: 4, editSeq: 4 },
    }
    const conflict: V2Receipt = {
      ...(await receipt(pending)),
      members: [peer.fact],
      guards: [song.fact],
      status: 'conflict',
      reason: 'REVISION',
    }
    expect(await settleCommands(db, owner, pending, [conflict])).toBe(0)
    expect((await readSyncSummary(db, owner)).openConflicts).toHaveLength(0)
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 4, [peer], 3, null, 1)),
    ).toBe('held')
    expect((await (await review())('use-server')).kind).toBe('ok')
    const next = await claim()
    expect(next.pending[0]?.resolution?.supersedes).toEqual([conflict.opId])
    const accepted = await receipt(next)
    const check = next.push.commands[0]
    if (!check) throw new Error('Missing correction')
    accepted.guards = check.guards.map((item) => (item.id === id ? peer.fact : song.fact))
    expect((await readArchive(source)).recovery?.filter((item) => item.decision)).toHaveLength(2)
    expect(await settleCommands(db, owner, next, [accepted])).toBe(1)
    expect((await tables.arrangements.get(id))?.source).toBe('Later text')
    expect(await db.table('commands').count()).toBe(0)
    expect(await db.table('alternatives').count()).toBe(0)
  })
  it('refuses a duplicate generated arrangement name at choice and after dispatch', async () => {
    const source = await conflictingArrangement()
    const { db, owner, tables, review, claim, songId, song, remote, id } = source
    const sibling = {
      id: crypto.randomUUID(),
      name: ' Original (COPY) ',
      songId,
      source: 'Different',
      revision: 1,
      localRev: 1,
      libraryId: owner.libraryId,
      updatedAt: 2,
      deletedAt: null,
    }
    await tables.arrangements.add(sibling)
    const before = await cutToken(source)
    expect((await (await review())('save-as-new')).kind).not.toBe('ok')
    expect(await cutToken(source)).toBe(before)
    await tables.arrangements.delete(sibling.id)
    expect((await (await review())('save-as-new')).kind).toBe('ok')
    const pending = await claim()
    await tables.arrangements.add(sibling)
    const cut = await cutToken(source)
    const accepted = await receipt(pending)
    const command = pending.push.commands[0],
      fact = accepted.members[0]
    if (!command || !fact) throw new Error('Missing copy command')
    fact.seq = fact.editSeq = 4
    accepted.guards = command.guards.map((guard) => (guard.id === id ? remote.fact : song.fact))
    await expect(settleCommands(db, owner, pending, [accepted])).rejects.toThrow()
    expect(await cutToken(source)).toBe(cut)
  })
  it('compares the latest offline save and retains both intents until Keep Both is accepted', async () => {
    const source = await conflictingArrangement(false, 'First offline', 'Second offline')
    const { db, tables, claim, owner, review, remote, song, id } = source
    expect((await (await review())('save-as-new')).kind).toBe('ok')
    expect(await tables.outbox.count()).toBe(3)
    const pending = await claim()
    const command = pending.push.commands[0]
    if (!command) throw new Error('Missing copy')
    expect(command.members[0]).toMatchObject({ op: 'put', body: { source: 'Second offline' } })
    const evidence = (await readArchive(source)).recovery ?? []
    expect(validateEvidence(remapEvidence(evidence))).toHaveLength(evidence.length)
    for (const text of ['First offline', 'Second offline', 'Other text'])
      expect(JSON.stringify(evidence).includes(text)).toBe(true)
    const accepted = await receipt(pending)
    accepted.guards = command.guards.map((guard) => (guard.id === id ? remote.fact : song.fact))
    for (const fact of accepted.members) fact.seq = fact.editSeq = fact.updatedAt = 4
    expect(await settleCommands(db, owner, pending, [accepted])).toBe(1)
    expect(await db.table('commands').count()).toBe(0)
    expect(await tables.outbox.count()).toBe(0)
    expect((await tables.arrangements.toArray()).map((row) => row.source).sort()).toEqual([
      'Other text',
      'Second offline',
    ])
  })
  it.each(['use-server', 'keep-mine', 'save-as-new', 'equal'] as const)(
    'guards an independent arrangement choice and verifies its exact live song: %s',
    async (action) => {
      const source = await conflictingArrangement(action === 'equal')
      const { db, tables, claim, owner, review, remote, song, id, songId } = source
      const before = await tables.songs.get(songId)
      expect((await (await review())(action === 'equal' ? 'keep-mine' : action)).kind).toBe('ok')
      expect(await db.table('commands').count()).toBe(2)
      expect(await tables.arrangements.count()).toBe(1)
      expect((await tables.arrangements.get(id))?.source).toBe('Local text')
      const pending = await claim()
      const command = pending.push.commands[0]
      if (!command) throw new Error('Missing choice')
      const member = command.members[0]
      expect(command.guards).toContainEqual({ id: songId, type: 'song', base: 1 })
      if (action === 'use-server') expect(command.kind).toBe('check')
      else if (action === 'equal')
        expect(member).toEqual({ type: 'arrangement', id, base: 2, op: 'retain' })
      else if (action === 'save-as-new') {
        expect(member?.id).not.toBe(id)
        expect(member).toMatchObject({
          base: null,
          op: 'put',
          body: { songId, source: 'Local text', name: 'Original (copy)' },
        })
      } else
        expect(member).toMatchObject({
          id,
          base: 2,
          op: 'put',
          body: { songId, source: 'Local text' },
        })
      const recovery = (await readArchive(source)).recovery ?? []
      const record = recovery.find((item) => item.decision)
      expect(
        record?.versions.some(
          (item) =>
            item.type === 'song' && item.role === 'observed' && item.body?.title === 'Container',
        ),
      ).toBe(true)
      expect(validateEvidence(remapEvidence(recovery))).toHaveLength(recovery.length)
      const accepted = await receipt(pending)
      accepted.guards = command.guards.map((guard) => (guard.id === id ? remote.fact : song.fact))
      for (const fact of accepted.members) {
        fact.seq = 4
        fact.editSeq = action === 'equal' ? 3 : 4
        fact.updatedAt = action === 'equal' ? 3 : 4
      }
      const cut = await cutToken(source)
      const forged = structuredClone(accepted)
      const parent = forged.guards.find((item) => item.id === songId)
      if (!parent) throw new Error('Missing parent guard')
      parent.updatedAt = 99
      await expect(settleCommands(db, owner, pending, [forged])).rejects.toThrow()
      expect(await cutToken(source)).toBe(cut)
      expect(await settleCommands(db, owner, pending, [accepted])).toBe(1)
      expect(await db.table('commands').count()).toBe(0)
      expect(await tables.outbox.count()).toBe(0)
      expect(await db.table('alternatives').count()).toBe(0)
      expect((await tables.arrangements.get(id))?.source).toBe(
        action === 'keep-mine' || action === 'equal' ? 'Local text' : 'Other text',
      )
      if (action === 'save-as-new' && member)
        expect(await tables.arrangements.get(member.id)).toMatchObject({
          songId,
          source: 'Local text',
          name: 'Original (copy)',
        })
      expect(await tables.arrangements.count()).toBe(action === 'save-as-new' ? 2 : 1)
      expect((await tables.songs.get(songId))?.touchRev).toBe(
        (before?.touchRev ?? 0) + Number(action === 'save-as-new' || action === 'use-server'),
      )
    },
  )
  it.each(['foreign', 'pin', 'changed body', 'deleted', 'shadow drift'] as const)(
    'withdraws a stale child choice after parent %s',
    async (fault) => {
      const source = await conflictingArrangement()
      const { db, owner, review, tables, songId } = source
      const choose = await review()
      if (fault === 'foreign') await tables.songs.update(songId, { libraryId: crypto.randomUUID() })
      if (fault === 'pin')
        await db.table('pins').add({
          id: crypto.randomUUID(),
          keys: [songId],
          owner,
          libraryId: owner.libraryId,
          scope: 'merge',
          createdAt: 2,
          versions: [
            { id: songId, type: 'song', body: source.song.body, revision: 1, updatedAt: 1 },
          ],
        })
      if (fault === 'changed body') await tables.songs.update(songId, { title: 'Newer' })
      if (fault === 'deleted') await tables.songs.update(songId, { deletedAt: 44 })
      if (fault === 'shadow drift')
        await db.table('shadow').update(songId, { 'version.body.title': 'Altered' })
      const before = await cutToken(source)
      expect((await choose('use-server')).kind).not.toBe('ok')
      expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
      expect(await cutToken(source)).toBe(before)
    },
  )
  it.each(['keep-mine', 'use-server'] as const)(
    'requires a separate %s review after releasing a diverged pin, including another peer edit',
    async (choice) => {
      const source = await fixture()
      const { db, owner, write, tables, claim } = source
      const original = incoming(1, 'Protected')
      const { id, type } = original.fact
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [original]))
      await db.transaction('rw', db.tables, async () =>
        pinSurvivors(db, owner, [{ id, type }], [], 2, 'merge'),
      )
      const changed = incoming(2, 'Second', id)
      changed.firstSeq = 1
      changed.fact.revision = 2
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 2, [changed], 1, null, 1))
      expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
      const review = (await inspectPins(write))[0]
      if (!review) throw new Error('Missing pin')
      expect((await releasePin(write, review)).kind).toBe('ok')
      expect(await claimCommands(db, owner, 4)).toBeNull()
      expect(await db.table('intents').count()).toBe(0)
      expect((await tables.tags.get(id))?.label).toBe('Protected')
      const choose = async (base: number) => {
        const summary = await readSyncSummary(db, owner)
        const conflict = summary.openConflicts[0]
        const snap = conflict && summary.openConflictSnapshots.get(conflict.id)
        if (!conflict || !snap) throw new Error('Missing held-version comparison')
        expect(conflict.remoteRevision).toBe(base)
        expect(snap.decision?.history).toHaveLength(base - 2)
        const result = await resolveConflict(write, {
          conflictId: conflict.id,
          choice,
          expectedLocalRev: snap.localRev,
          expectedLocalDeleted: false,
          expectedRemoteRevision: base,
          expectedDependentToken: snap.dependentToken,
        })
        expect(result.kind).toBe('ok')
        return claim()
      }
      const first = await choose(2)
      const newer = incoming(3, 'Third', id)
      newer.firstSeq = 1
      newer.fact.revision = 3
      const rejection: V2Receipt = {
        ...(await receipt(first)),
        status: 'conflict',
        reason: 'REVISION',
        members: choice === 'keep-mine' ? [newer.fact] : [],
        guards: choice === 'use-server' ? [newer.fact] : [],
      }
      expect(await settleCommands(db, owner, first, [rejection])).toBe(0)
      expect((await readSyncSummary(db, owner)).openConflicts).toEqual([])
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [newer], 2, null, 1))
      const retry = await choose(3)
      const records = remapEvidence((await readArchive(source)).recovery ?? [])
      expect(records.filter((item) => item.kind === 'held')).toHaveLength(2)
      const decision = records.find((item) => item.outcome === 'attempted')
      const held = records.find((item) => item.ref === decision?.decision?.source)
      expect(held?.kind).toBe('held')
      expect(held?.versions.find((item) => item.role === 'before')?.body).toEqual(original.body)
      expect((await tables.tags.get(id))?.label).toBe('Protected')
      expect((await readSyncSummary(db, owner)).unsyncedCount).toBe(3)
      const success = await receipt(retry)
      success.guards = choice === 'use-server' ? [newer.fact] : []
      success.members = success.members.map((fact) => ({ ...fact, seq: 4, editSeq: 4 }))
      expect(await settleCommands(db, owner, retry, [success])).toBe(1)
      expect((await tables.tags.get(id))?.label).toBe(
        choice === 'use-server' ? 'Third' : 'Protected',
      )
      expect(await db.table('commands').count()).toBe(0)
      expect(await db.table('alternatives').count()).toBe(0)
      expect((await readSyncSummary(db, owner)).unsyncedCount).toBe(0)
      expect(
        (await readArchive(source)).recovery?.find((item) => item.kind === 'pin')?.disposition,
      ).toBe('released')
    },
  )
  it.each([
    ['local', 'keep-deleted'],
    ['local', 'use-server'],
    ['remote', 'restore-mine'],
    ['remote', 'use-server'],
  ] as const)(
    'guards a %s deletion through %s without reviving the original key',
    async (side, choice) => {
      const source = await fixture()
      const { db, owner, write, tables, claim } = source
      const start = incoming(1, 'unused')
      start.fact.type = 'setlist'
      start.body = { name: 'First box' }
      const id = start.fact.id
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [start]))
      const localDeleted = side === 'local'
      const edit = localDeleted
        ? await deleteSetlist(write, id)
        : await updateSetlist(write, { setlistId: id, rev: 1, patch: { name: 'Local box' } })
      expect(edit.kind).toBe('ok')
      const original = await claim()
      const remote: V2Version = {
        ...start,
        opId: crypto.randomUUID(),
        body: localDeleted ? { name: 'Remote box' } : null,
        fact: {
          ...start.fact,
          state: localDeleted ? 'live' : 'tombstone',
          seq: 2,
          revision: 2,
          editSeq: 2,
          updatedAt: 20,
          deletedAt: localDeleted ? null : 20,
        },
      }
      const rejection: V2Receipt = {
        ...(await receipt(original)),
        status: 'conflict',
        reason: 'REVISION',
        members: [remote.fact],
      }
      expect(await settleCommands(db, owner, original, [rejection])).toBe(0)
      expect(
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 2, [remote], 1, null, 1),
        ),
      ).toBe('held')
      const summary = await readSyncSummary(db, owner)
      const conflict = summary.openConflicts[0]
      if (!conflict) throw new Error('Missing deletion review')
      expect(conflict).toMatchObject({
        localDeleted,
        remoteDeleted: !localDeleted,
        remoteRevision: 2,
      })
      const snapshot = summary.openConflictSnapshots.get(conflict.id)
      if (!snapshot) throw new Error('Missing review token')
      const input = {
        conflictId: conflict.id,
        expectedLocalRev: snapshot.localRev,
        expectedLocalDeleted: localDeleted,
        expectedRemoteRevision: 2,
        expectedDependentToken: snapshot.dependentToken,
      }
      const before = await cutToken(source)
      expect((await resolveConflict(write, { ...input, choice: 'keep-mine' })).kind).not.toBe('ok')
      expect(
        (await resolveConflict(write, { ...input, choice, expectedLocalDeleted: !localDeleted }))
          .kind,
      ).toBe('changed')
      expect(await cutToken(source)).toBe(before)
      const local = await tables.setlists.get(id)
      expect((await resolveConflict(write, { ...input, choice })).kind).toBe('ok')
      const decision = await claim()
      const command = decision.push.commands[0]
      if (!command) throw new Error('No guarded choice')
      expect(await tables.setlists.get(id)).toEqual(local)
      const backup = await readArchive(source)
      const saved = backup.recovery?.find((group) => group.decision)
      expect(
        saved?.versions.find((version) => version.role === 'before' && version.body),
      ).toMatchObject({
        state: localDeleted ? 'tombstone' : 'live',
        body: { name: localDeleted ? 'First box' : 'Local box' },
      })
      expect(saved?.versions.find((version) => version.role === 'alternative')).toMatchObject({
        state: remote.fact.state,
        body: remote.body,
      })
      const accepted = await receipt(decision)
      if (choice === 'keep-deleted') {
        expect(command.members).toEqual([{ type: 'setlist', id, op: 'delete', base: 2 }])
        const fact = {
          ...remote.fact,
          seq: 3,
          revision: 3,
          editSeq: 3,
          state: 'tombstone' as const,
          deletedAt: 30,
          updatedAt: 30,
        }
        accepted.members = [fact]
        await expect(
          settleCommands(db, owner, decision, [
            { ...accepted, members: [{ ...fact, seq: 1, revision: 1, editSeq: 1 }] },
          ]),
        ).rejects.toThrow()
      } else {
        expect(command.guards).toEqual([{ type: 'setlist', id, base: 2 }])
        accepted.guards = [remote.fact]
        if (choice === 'restore-mine') {
          expect(command.members).toMatchObject([
            { type: 'setlist', base: null, op: 'put', body: { name: 'Local box' } },
          ])
          expect(command.members[0]?.id).not.toBe(id)
          accepted.members = accepted.members.map((fact) => ({ ...fact, seq: 3, editSeq: 3 }))
        } else expect(command.kind).toBe('check')
        await expect(
          settleCommands(db, owner, decision, [
            {
              ...accepted,
              guards: [{ ...remote.fact, updatedAt: 21, deletedAt: localDeleted ? null : 21 }],
            },
          ]),
        ).rejects.toThrow()
      }
      expect(await tables.setlists.get(id)).toEqual(local)
      expect(await settleCommands(db, owner, decision, [accepted])).toBe(1)
      const current = await tables.setlists.get(id)
      if (choice === 'keep-deleted')
        expect(current).toMatchObject({ revision: 3, deletedAt: 30, name: 'First box' })
      else if (localDeleted)
        expect(current).toMatchObject({ revision: 2, deletedAt: null, name: 'Remote box' })
      else expect(current).toMatchObject({ revision: 2, deletedAt: 20 })
      if (choice === 'restore-mine')
        expect(await tables.setlists.get(command.members[0]?.id ?? '')).toMatchObject({
          name: 'Local box',
          deletedAt: null,
          revision: 1,
        })
      expect(await tables.setlists.count()).toBe(choice === 'restore-mine' ? 2 : 1)
      expect((await readSyncSummary(db, owner)).verifiedResolution).toBe(command.opId)
      expect(await db.table('alternatives').count()).toBe(0)
      expect(await tables.outbox.count()).toBe(0)
    },
  )
  it('counts a check independently of the original and replays only its exact bytes after reopening', async () => {
    const source = await conflictingSetlist()
    const { db, owner, handle, deps, claim, review, remote } = source
    expect((await (await review())('use-server')).kind).toBe('ok')
    const first = await claim()
    handle.dispose()
    const reopened = openExistingLibrary(owner.libraryId, deps, {}, true)
    handles.push(reopened)
    await reopened.open()
    const next = reopened.db
    if (!next) throw new Error('Missing database')
    expect(await readSyncSummary(next, owner)).toMatchObject({
      resolutionPending: true,
      pendingCount: 1,
      unsyncedCount: 2,
    })
    expect(await readOutboxCount(next, owner)).toBe(2)
    expect(await readConsent(next, owner)).toMatchObject({ owned: 2, removal: { count: 2 } })
    const status = await claimCommands(next, owner, 4)
    if (!status?.uncertain) throw new Error('Expected status lookup')
    expect(status.push).toEqual(first.push)
    expect(await settleCommands(next, owner, status, [null])).toBe(0)
    const resend = await replayClaim(next, owner, status, 5)
    expect(resend.uncertain).toBe(false)
    expect(resend.push).toEqual(first.push)
    expect(
      await settleCommands(next, owner, resend, [
        { ...(await receipt(resend)), guards: [remote.fact] },
      ]),
    ).toBe(1)
    expect((await readSyncSummary(next, owner)).unsyncedCount).toBe(0)
    expect(next).not.toBe(db)
  })

  it.each(['intent', 'receipt', 'mirror', 'alternative', 'local', 'reserved copy'] as const)(
    'holds settlement and replay on %s drift without starving another key',
    async (drift) => {
      const { db, owner, claim, review, original, remote, tables, write, id } =
        await conflictingSetlist()
      const head = original.pending[0]
      if (!head?.rows[0]?.seq) throw new Error('Missing original')
      expect((await (await review())('save-as-new')).kind).toBe('ok')
      const decision = await claim()
      const retry = await claim()
      const copyId = decision.push.commands[0]?.members[0]?.id
      if (!copyId) throw new Error('Missing copy')
      const ok = await receipt(decision)
      ok.guards = [remote.fact]
      ok.members = ok.members.map((item) => ({ ...item, seq: 2, editSeq: 2 }))
      const commit = await validateOutcomes(decision, owner, [ok])
      if (drift === 'intent')
        await db.table('intents').update(head.opId, { 'desired.members.0.body.name': 'Different' })
      if (drift === 'receipt')
        await db.table('intents').update(head.opId, { 'outcome.digest': '0'.repeat(64) })
      if (drift === 'mirror') await tables.outbox.update(head.rows[0].seq, { attempts: 9 })
      if (drift === 'alternative')
        await db
          .table('alternatives')
          .where('reason')
          .equals('incoming')
          .modify({ 'version.body.name': 'Different' })
      if (drift === 'local') await tables.setlists.update(id, { name: 'Changed after choice' })
      if (drift === 'reserved copy')
        await tables.setlists.add({
          id: copyId,
          libraryId: owner.libraryId,
          name: 'Occupied',
          revision: 1,
          updatedAt: 2,
          deletedAt: null,
        })
      const before = await cutToken({ db, owner })
      await expect(commit(db, owner)).rejects.toThrow()
      await expect(replayClaim(db, owner, retry, 10)).rejects.toThrow()
      expect(await cutToken({ db, owner })).toBe(before)
      expect(await claimCommands(db, owner, 11)).toBeNull()
      expect((await createSetlist(write, { name: 'Independent' })).kind).toBe('ok')
      expect((await claim()).push.commands[0]?.members[0]).toMatchObject({
        body: { name: 'Independent' },
      })
    },
  )

  it('refuses an unrecognized stored choice rather than exporting it as keep-both', async () => {
    const source = await conflictingSetlist()
    const { db, owner, review } = source
    expect((await (await review())('use-server')).kind).toBe('ok')
    const saved = await db.table<Pending>('commands').where('status').equals('queued').first()
    if (!saved?.ordinal) throw new Error('Missing saved choice')
    for (const [table, key] of [
      ['commands', saved.ordinal],
      ['intents', saved.opId],
    ] as const)
      await db.table(table).update(key, { 'resolution.choice': 'wrong' })
    expect(await claimCommands(db, owner, 2)).toBeNull()
    expect((await readSyncSummary(db, owner)).resolutionPending).toBe(false)
    await expect(readArchive(source)).rejects.toThrow()
  })

  it.each(['choice', 'settlement'])(
    'rolls back all data and evidence on a quota failure during %s',
    async (phase) => {
      const { db, owner, claim, review } = await conflictingSetlist()
      const choose = await review()
      const full = () => {
        throw new DOMException('Space', 'QuotaExceededError')
      }
      const before = await cutToken({ db, owner })
      if (phase === 'choice') {
        db.table('commands').hook('creating', full)
        expect((await choose('keep-mine')).kind).toBe('storage-full')
        expect(await cutToken({ db, owner })).toBe(before)
      } else {
        expect((await choose('keep-mine')).kind).toBe('ok')
        const decision = await claim()
        const ok = await receipt(decision)
        ok.members = ok.members.map((item) => ({ ...item, seq: 2, editSeq: 2 }))
        const cut = await cutToken({ db, owner })
        db.table('alternatives').hook('deleting', full)
        await expect(settleCommands(db, owner, decision, [ok])).rejects.toThrow()
        expect(await cutToken({ db, owner })).toBe(cut)
        expect((await claim()).push).toEqual(decision.push)
      }
    },
  )

  it.each(['keep-mine', 'use-server', 'save-as-new'] as const)(
    'reopens %s for review only once the newer rejection is materialized',
    async (choice) => {
      const source = await conflictingSetlist()
      const { db, owner, claim, review, remote, tables, id } = source
      const choose = await review()
      expect((await choose(choice)).kind).toBe('ok')
      const first = await claim()
      const newer = {
        ...remote,
        opId: crypto.randomUUID(),
        body: { ...remote.body, name: 'Newer box' },
        fact: { ...remote.fact, seq: 2, revision: 2, editSeq: 2, updatedAt: 30 },
      }
      const rejected = await receipt(first)
      rejected.reason = 'REVISION'
      rejected.status = 'conflict'
      rejected.members = rejected.members.map((member) =>
        member.id === id
          ? newer.fact
          : {
              ...member,
              state: 'absent',
              revision: null,
              seq: null,
              editSeq: null,
              updatedAt: null,
            },
      )
      rejected.guards = first.push.commands[0]?.guards.map(() => newer.fact) ?? []
      expect(await settleCommands(db, owner, first, [rejected])).toBe(0)
      expect(await claimCommands(db, owner, 4)).toBeNull()
      expect(await readSyncSummary(db, owner)).toMatchObject({
        resolutionPending: false,
        openConflicts: [],
      })
      expect(
        await stageChanges(
          db,
          await nextChanges(db, owner),
          changes(owner, 2, [newer], 1, null, 1),
        ),
      ).toBe('held')
      expect((await choose('use-server')).kind).toBe('changed')
      const summary = await readSyncSummary(db, owner)
      expect(summary.openConflicts).toMatchObject([
        { local: { name: 'Local box' }, remote: { name: 'Newer box' }, remoteRevision: 2 },
      ])
      expect(summary.verifiedResolution).toBeUndefined()
      expect((await (await review())('use-server')).kind).toBe('ok')
      const next = await claim()
      expect(next.push.commands[0]?.opId).not.toBe(rejected.opId)
      expect(next.push.commands[0]?.guards[0]).toMatchObject({ id, base: 2 })
      const archive = await readArchive(source)
      expect(archive.recovery?.filter((record) => record.decision)).toHaveLength(2)
      const records = archive.recovery ?? []
      const remapped = remapEvidence(remapEvidence(records))
      const correction = remapped.find((group) => group.decision && group.outcome === 'attempted')
      const failed = remapped.find((group) => group.decision && group.outcome === 'conflict')
      if (!correction?.decision || !failed?.decision) throw new Error('Missing correction chain')
      expect(correction.predecessors).toEqual([failed.decision.source, failed.ref])
      expect(correction.decision.source).toBe(failed.decision.source)
      expect(records.some((record) => record.ref === failed.ref)).toBe(false)
      expect(validateEvidence(remapped)).toEqual(remapped)
      correction.decision.source = failed.ref
      expect(() => validateEvidence(remapped)).toThrow()
      expect(
        await settleCommands(db, owner, next, [{ ...(await receipt(next)), guards: [newer.fact] }]),
      ).toBe(1)
      expect((await tables.setlists.get(id))?.name).toBe('Newer box')
      expect(await db.table('commands').count()).toBe(0)
      expect(await db.table('alternatives').count()).toBe(0)
      expect(await tables.outbox.count()).toBe(0)
      expect(await db.table('intents').get(rejected.opId)).toMatchObject({ outcome: rejected })
    },
  )
  it.each(['keep-mine', 'use-server', 'retain', 'save-as-new'] as const)(
    'preserves both sides of %s until the exact matching receipt',
    async (mode) => {
      const source = await conflictingSetlist(mode === 'retain')
      const { db, owner, claim, review, id, tables, original, remote } = source
      const before = await tables.outbox.toArray()
      const held = await db.table('alternatives').toArray()
      const choose = await review()
      expect((await choose(mode === 'retain' ? 'keep-mine' : mode)).kind).toBe('ok')
      expect((await tables.setlists.get(id))?.name).toBe('Local box')
      expect(await tables.outbox.get(before[0]?.seq ?? 0)).toEqual(before[0])
      expect(await db.table('alternatives').toArray()).toEqual(held)
      expect((await readSyncSummary(db, owner)).resolutionPending).toBe(true)
      const decision = await claim()
      const command = decision.push.commands[0]
      if (!command) throw new Error('Missing decision')
      expect(command.opId).not.toBe(original.push.commands[0]?.opId)
      if (mode === 'use-server' || mode === 'save-as-new') {
        expect(command.guards).toEqual([{ id, type: 'setlist', base: 1 }])
        if (mode === 'use-server') expect(command).toMatchObject({ kind: 'check', members: [] })
        else {
          expect(command.members[0]).toMatchObject({
            op: 'put',
            type: 'setlist',
            base: null,
            body: { name: 'Local box' },
          })
          expect(command.members[0]?.id).not.toBe(id)
        }
      } else
        expect(command.members[0]).toMatchObject({
          id,
          type: 'setlist',
          base: 1,
          op: mode === 'retain' ? 'retain' : 'put',
        })
      const retry = await claim()
      expect(retry.uncertain).toBe(true)
      expect(retry.push).toEqual(decision.push)
      const backup = await readArchive(source)
      expect(backup.recovery?.some((group) => group.outcome === 'attempted')).toBe(true)
      const preference =
        mode === 'use-server' ? 'remote' : mode === 'save-as-new' ? 'both' : 'local'
      const record = backup.recovery?.find((group) => group.decision?.preference === preference)
      expect(record?.decision?.source).toBe(
        backup.recovery?.find((group) => group.outcome === 'conflict')?.ref,
      )
      expect(record?.versions.find((version) => version.role === 'alternative')?.body).toEqual(
        remote.body,
      )
      const accepted = await receipt(retry)
      accepted.guards = command.guards.map(() => remote.fact)
      accepted.members = accepted.members.map((member) => ({
        ...member,
        seq: 2,
        editSeq: mode === 'retain' ? 1 : 2,
      }))
      await expect(
        settleCommands(db, owner, retry, [{ ...accepted, digest: '0'.repeat(64) }]),
      ).rejects.toThrow()
      expect(await db.table('alternatives').toArray()).toEqual(held)
      expect(await settleCommands(db, owner, retry, [accepted])).toBe(1)
      expect(await tables.outbox.count()).toBe(0)
      expect(await db.table('commands').count()).toBe(0)
      expect(await db.table('alternatives').count()).toBe(0)
      expect((await tables.setlists.get(id))?.name).toBe(
        mode === 'use-server' || mode === 'save-as-new' ? 'Remote box' : 'Local box',
      )
      expect(await tables.setlists.count()).toBe(mode === 'save-as-new' ? 2 : 1)
      const final = await readSyncSummary(db, owner)
      expect(final.resolutionPending).toBe(false)
      expect(final.verifiedResolution).toBe(command.opId)
      expect(final.openConflicts).toEqual([])
    },
  )

  it('refuses a stale review and an altered remote fact even for a check-only choice', async () => {
    const { db, owner, claim, review, tables, remote } = await conflictingSetlist()
    const choose = await review()
    await tables.preferences.put({
      key: 'app.theme',
      libraryId: owner.libraryId,
      value: 'light',
      updatedAt: 5,
    })
    expect((await choose('use-server')).kind).toBe('changed')
    expect(await db.table('commands').count()).toBe(1)
    expect((await (await review())('use-server')).kind).toBe('ok')
    const check = await claim()
    const bad = await receipt(check)
    bad.guards = [{ ...remote.fact, updatedAt: 99 }]
    await expect(settleCommands(db, owner, check, [bad])).rejects.toThrow()
    expect(await tables.outbox.count()).toBe(1)
    expect(await db.table('alternatives').count()).toBe(2)
    expect((await readSyncSummary(db, owner)).verifiedResolution).toBeUndefined()
  })
})

async function tagGraph(count: number) {
  const source = await fixture()
  const { db, owner } = source
  const keep = incoming(1, 'Keep')
  const drop = incoming(2, 'Drop')
  const versions = [keep, drop]
  const links: { song: string; keep: string; drop: string | null }[] = []
  for (let index = 0; index < count; index++) {
    const song = incoming(versions.length + 1, 'unused')
    song.fact.type = 'song'
    song.body = {
      title: `Container ${index}`,
      language: null,
      isFavorite: false,
      isDraft: false,
      isArchived: false,
    }
    versions.push(song)
    const link = (tagId: string) => {
      const version = incoming(versions.length + 1, 'unused')
      version.fact.type = 'songTag'
      version.body = { tagId, songId: song.fact.id }
      versions.push(version)
      return version.fact.id
    }
    links.push({
      song: song.fact.id,
      keep: link(keep.fact.id),
      drop: index % 2 === 0 ? link(drop.fact.id) : null,
    })
  }
  expect(
    await stageChanges(db, await nextChanges(db, owner), changes(owner, versions.length, versions)),
  ).toBe('complete')
  return { ...source, keep: keep.fact.id, drop: drop.fact.id, links, versions }
}

describe('tag keeper dependencies', () => {
  it('holds an incoming folded tag collision with a pending local tag and keeps both in backup', async () => {
    const source = await arrangementReplica()
    const { db, owner, write, tables, songId } = source
    expect((await addTagToSongs(write, [songId], 'Region')).kind).toBe('ok')
    const remote = incoming(3, 'Région')
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [remote], 2, null, 1)),
    ).toBe('held')
    expect(await tables.tags.count()).toBe(1)
    expect(await db.table('alternatives').count()).toBe(1)
    const archive = await readArchive(source)
    expect(archive.manifest.tags).toMatchObject([{ label: 'Region' }])
    expect(
      archive.recovery?.some(
        (record) =>
          record.kind === 'held' && record.versions.some((item) => item.body?.label === 'Région'),
      ),
    ).toBe(true)
  })
  it('verifies a protective retain against its unpulled creation after the creation queue drains', async () => {
    const source = await tagGraph(1)
    const { db, owner, write, claim, links, versions, tables, keep } = source
    expect(
      (
        await addTagToSongs(
          write,
          links.map((item) => item.song),
          'Future',
        )
      ).kind,
    ).toBe('ok')
    const creation = await claim()
    const future = await tables.tags.where('normalizedLabel').equals('future').first()
    const head = creation.push.commands[0]
    if (!head || !future) throw new Error('Missing creation')
    const created = await receipt(creation)
    const known = new Map(versions.map((version) => [version.fact.id, version.fact]))
    const factFor = (id: string) => {
      const item = known.get(id)
      if (!item) throw new Error('Missing version')
      return item
    }
    let seq = versions.length
    created.guards = head.guards.map((item) => factFor(item.id))
    for (const fact of created.members) {
      fact.seq = fact.editSeq = ++seq
      known.set(fact.id, fact)
    }
    expect(await settleCommands(db, owner, creation, [created])).toBe(1)
    expect(await db.table('commands').count()).toBe(0)
    expect(await db.table('shadow').get(future.id)).toBeUndefined()
    expect((await unifyTagSpelling(write, [keep, future.id], 'Future')).kind).toBe('ok')
    const protection = await claim()
    const command = protection.push.commands[0]
    if (!command) throw new Error('Missing protection')
    const ok = await receipt(protection)
    ok.guards = command.guards.map((item) => factFor(item.id))
    ok.members = command.members.map((member) => {
      const fact = factFor(member.id)
      const deleting = member.op === 'delete'
      return {
        ...fact,
        revision: (fact.revision ?? 0) + 1,
        seq: ++seq,
        ...(deleting
          ? { state: 'tombstone' as const, updatedAt: seq, deletedAt: seq, editSeq: seq }
          : {}),
      }
    })
    const forged = structuredClone(ok)
    const keeper = forged.members.find((item) => item.id === future.id)
    if (!keeper) throw new Error('Missing keeper')
    keeper.updatedAt = 999
    const before = await cutToken(source)
    await expect(settleCommands(db, owner, protection, [forged])).rejects.toThrow()
    expect(await cutToken(source)).toBe(before)
    expect(await settleCommands(db, owner, protection, [ok])).toBe(1)
  })
  it.each([1, 9])(
    'protects a selected not-yet-created keeper only after its exact creation (%i associations)',
    async (count) => {
      const source = await tagGraph(count)
      const { db, owner, write, claim, tables, links, keep, versions } = source
      const added = await addTagToSongs(
        write,
        links.map((item) => item.song),
        'Future',
      )
      expect(added.kind).toBe('ok')
      const future = await tables.tags.where('normalizedLabel').equals('future').first()
      if (!future) throw new Error('Missing keeper')
      const first = await claim()
      const command = first.push.commands[0]
      if (!command) throw new Error('Missing creation')
      const merged = await unifyTagSpelling(write, [keep, future.id], 'Future')
      expect(merged.kind).toBe('ok')
      const saved = await db.table<Pending>('commands').where('status').equals('queued').first()
      if (!saved) throw new Error('Missing pending protection')
      expect(saved.command.members).toContainEqual({
        op: 'retain',
        type: 'tag',
        id: future.id,
        base: null,
      })
      expect(V2CommandSchema.safeParse(saved.command).success).toBe(false)
      expect((await claim()).push).toEqual(first.push)
      const backup = await readArchive(source)
      expect(
        backup.recovery?.some(
          (group) =>
            group.outcome === 'pending' &&
            group.versions.some(
              (item) => item.role === 'retained' && item.body?.label === 'Future',
            ),
        ),
      ).toBe(true)
      const ok = await receipt(first)
      ok.guards = command.guards.map((guard) => {
        const version = versions.find((item) => item.fact.id === guard.id)
        if (!version) throw new Error('Missing song')
        return version.fact
      })
      ok.members = ok.members.map((fact, index) => ({
        ...fact,
        seq: versions.length + index + 1,
        editSeq: versions.length + index + 1,
      }))
      expect(await settleCommands(db, owner, first, [ok])).toBe(1)
      const protection = await claim()
      expect(protection.push.commands[0]?.opId).toBe(saved.opId)
      expect(protection.push.commands[0]?.members).toContainEqual({
        op: 'retain',
        type: 'tag',
        id: future.id,
        base: 1,
      })
      if (count === 1) {
        const link = command.members.find((member) => member.type === 'songTag')
        expect(protection.push.commands[0]?.members).toContainEqual({
          op: 'retain',
          type: 'songTag',
          id: link?.id,
          base: 1,
        })
      }
    },
  )
  it('keeps a queued loss dispatchable after a verified protection echo is pulled mid-chain', async () => {
    const source = await tagGraph(14)
    const { db, owner, write, claim, keep, drop, versions } = source
    expect((await unifyTagSpelling(write, [keep, drop], 'Keep')).kind).toBe('ok')
    const first = await claim()
    const ok = await receipt(first)
    const seq = versions.length + 1
    ok.members = ok.members.map((fact) => ({ ...fact, seq, editSeq: 1, updatedAt: 1 }))
    await settleCommands(db, owner, first, [ok])
    const echo = versions[0]
    if (!echo || !ok.members[0]) throw new Error('Missing protection')
    const version = { ...echo, opId: ok.opId, fact: ok.members[0] }
    expect(
      await stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, seq, [version], seq - 1, null, 1),
      ),
    ).toBe('held')
    expect(await db.table('alternatives').count()).toBe(0)
    expect((await claim()).push.commands[0]?.guards).toContainEqual({
      id: keep,
      type: 'tag',
      base: 2,
    })
  })

  it('does not let an echoed creation overwrite or strand its already queued local successor', async () => {
    const { db, owner, write, claim, tables } = await fixture()
    const saved = await createSetlist(write, { name: 'First box' })
    if (saved.kind !== 'ok') throw new Error('Missing box')
    const first = await claim()
    const member = first.push.commands[0]?.members[0]
    if (member?.op !== 'put') throw new Error('Missing put')
    expect(
      (
        await updateSetlist(write, {
          setlistId: saved.value,
          rev: 1,
          patch: { name: 'Second box' },
        })
      ).kind,
    ).toBe('ok')
    const ok = await receipt(first)
    await settleCommands(db, owner, first, [ok])
    const fact = ok.members[0]
    if (!fact) throw new Error('Missing receipt')
    const version = { ...incoming(1, 'unused'), opId: ok.opId, fact, body: member.body }
    const before = await cutToken({ db, owner })
    await expect(
      stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, 1, [{ ...version, body: { name: 'Forged' } }]),
      ),
    ).rejects.toThrow()
    expect(await cutToken({ db, owner })).toBe(before)
    expect(await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [version]))).toBe(
      'held',
    )
    expect(await db.table('alternatives').count()).toBe(0)
    expect(await tables.setlists.get(saved.value)).toMatchObject({
      name: 'Second box',
      localRev: 2,
      revision: 1,
    })
    expect((await claim()).push.commands[0]?.members[0]).toMatchObject({
      base: 1,
      body: { name: 'Second box' },
    })
  })
  it.each(['merge', 'replace'] as const)(
    'refuses %s across pending old and new folded labels, even after acknowledgment before pull',
    async (mode) => {
      const target = await tagGraph(0)
      const { db, owner, write, keep, claim } = target
      const prepare = async (label: string) => {
        const source = await fixture()
        await stageChanges(
          source.db,
          await nextChanges(source.db, source.owner),
          changes(source.owner, 1, [incoming(1, label)]),
        )
        await createSetlist(source.write, { name: 'Unrelated box' })
        return buildBackupRestorePlan(
          await readArchive(source),
          await readBackupRestoreSnapshot(db, owner),
          { ...merge, mode },
        )
      }
      const refuse = async (label: string) => {
        const plan = await prepare(label)
        const before = await cutToken(target)
        expect(await restoreBackup(write, plan)).toMatchObject({
          kind: 'changed',
          reason: 'pending-child',
        })
        expect(await cutToken(target)).toBe(before)
      }
      expect((await unifyTagSpelling(write, [keep], 'Changed')).kind).toBe('ok')
      await refuse('KEEP')
      await refuse('changed')
      const attempted = await claim()
      await refuse('keep')
      const ok = await receipt(attempted)
      ok.members = ok.members.map((item) => ({ ...item, seq: 3, editSeq: 3 }))
      await settleCommands(db, owner, attempted, [ok])
      await refuse('KEEP')
      const echo = incoming(3, 'Changed', keep)
      echo.fact = ok.members[0] ?? echo.fact
      echo.firstSeq = 1
      echo.opId = ok.opId
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [echo], 2, null, 1))
      expect((await restoreBackup(write, await prepare('Keep'))).kind).toBe('ok')
    },
  )

  it('refuses to rely on a tag with a pending unlink, but allows unrelated labels', async () => {
    const target = await tagGraph(1)
    const { db, owner, write, keep, links } = target
    const first = links[0]
    if (!first) throw new Error('Missing graph')
    const current = await target.tables.songs.get(first.song)
    expect(
      (
        await updateSong(write, {
          songId: first.song,
          songRev: current?.localRev ?? 0,
          patch: {},
          removeTagIds: [keep],
        })
      ).kind,
    ).toBe('ok')
    const prepare = async (label: string) => {
      const source = await fixture()
      await stageChanges(
        source.db,
        await nextChanges(source.db, source.owner),
        changes(source.owner, 1, [incoming(1, label)]),
      )
      await createSetlist(source.write, { name: 'Independent box' })
      return buildBackupRestorePlan(
        await readArchive(source),
        await readBackupRestoreSnapshot(db, owner),
        merge,
      )
    }
    const before = await cutToken(target)
    const plan = await prepare('KEEP')
    expect(plan.tags).toHaveLength(0)
    expect(await restoreBackup(write, plan)).toMatchObject({
      kind: 'changed',
      reason: 'pending-child',
    })
    expect(await cutToken(target)).toBe(before)
    expect((await restoreBackup(write, await prepare('Other'))).kind).toBe('ok')
  })

  it.each(['merge', 'replace'] as const)(
    'protects an acknowledged unlink before pull across replica reopen (%s)',
    async (mode) => {
      const target = await tagGraph(1)
      const { db, owner, write, keep, links, versions, handle, deps } = target
      const link = links[0]
      if (!link) throw new Error('Missing original link')
      const source = await tagGraph(1)
      const archive = await readArchive(source)
      const song = await target.tables.songs.get(link.song)
      expect(
        (
          await updateSong(write, {
            songId: link.song,
            songRev: song?.localRev ?? 0,
            patch: {},
            removeTagIds: [keep],
          })
        ).kind,
      ).toBe('ok')
      const attempted = await target.claim()
      const command = attempted.push.commands[0]
      if (!command) throw new Error('Missing unlink')
      expect(command.members).toMatchObject([{ id: link.keep, op: 'delete' }])
      const factFor = (id: string) => {
        const prior = versions.find((item) => item.fact.id === id)
        if (!prior) throw new Error('Missing prior version')
        return prior.fact
      }
      const accepted = await receipt(attempted)
      const seq = versions.length + 1
      const deleted = {
        ...factFor(link.keep),
        revision: 2,
        state: 'tombstone' as const,
        seq,
        editSeq: seq,
        deletedAt: seq,
        updatedAt: seq,
      }
      accepted.members = [deleted]
      accepted.guards = command.guards.map((guard) => factFor(guard.id))
      expect(await settleCommands(db, owner, attempted, [accepted])).toBe(1)
      handle.dispose()
      const reopened = openExistingLibrary(owner.libraryId, deps, {}, true)
      handles.push(reopened)
      await reopened.open()
      const current = reopened.db
      if (!current) throw new Error('Missing reopened library')
      const access = { ...write.access, library: () => reopened }
      const prepare = async () =>
        buildBackupRestorePlan(archive, await readBackupRestoreSnapshot(current, owner), {
          ...merge,
          mode,
        })
      expect(await current.table('commands').count()).toBe(0)
      expect(await current.table('outbox').count()).toBe(0)
      const before = await cutToken({ db: current, owner })
      const blocked = await prepare()
      expect(blocked.tagBlocked).toBe(true)
      expect(await restoreBackup({ ...write, access }, blocked)).toMatchObject({
        kind: 'changed',
        reason: 'pending-child',
      })
      expect(await cutToken({ db: current, owner })).toBe(before)
      expect(await current.table('archiveEvidence').count()).toBe(0)
      const echo = {
        ...incoming(seq, 'unused'),
        opId: command.opId,
        firstSeq: factFor(link.keep).seq ?? 0,
        fact: deleted,
        body: null,
      }
      expect(
        await stageChanges(
          current,
          await nextChanges(current, owner),
          changes(owner, seq, [echo], versions.length, null, 1),
        ),
      ).toBe('complete')
      expect((await prepare()).tagBlocked).toBeUndefined()
      expect(await libraryTables(current).songTags.get(link.keep)).toMatchObject({
        revision: 2,
        deletedAt: expect.any(Number),
      })
    },
  )

  it('rolls back the local merge and every protection when the last step cannot be stored', async () => {
    const source = await tagGraph(14)
    const { db, write, keep, drop } = source
    const before = await cutToken(source)
    db.table<Pending>('commands').hook('creating', (_key, row) => {
      if (row.command.members.some((member) => member.id === drop && member.op === 'delete'))
        throw new DOMException('Space', 'QuotaExceededError')
    })
    expect((await unifyTagSpelling(write, [keep, drop], 'Keep')).kind).toBe('storage-full')
    expect(await cutToken(source)).toBe(before)
    expect(await db.table('commands').count()).toBe(0)
  })

  it('requires the accepted live association and both endpoints at every loss after reopen', async () => {
    const source = await tagGraph(14)
    const { db, owner, write, keep, drop, links, versions, handle, deps } = source
    const unlinked = links[0]
    if (!unlinked?.drop) throw new Error('Missing pair')
    const unlink = incoming(versions.length + 1, 'unused', unlinked.keep)
    unlink.body = null
    unlink.firstSeq = versions.find((item) => item.fact.id === unlinked.keep)?.firstSeq ?? 0
    unlink.fact = {
      ...unlink.fact,
      type: 'songTag',
      revision: 2,
      state: 'tombstone',
      deletedAt: unlink.fact.updatedAt,
    }
    await stageChanges(
      db,
      await nextChanges(db, owner),
      changes(owner, versions.length + 1, [unlink], versions.length, null, 1),
    )
    expect((await unifyTagSpelling(write, [keep, drop], 'Keep')).kind).toBe('ok')
    const facts = new Map(versions.map((item) => [item.fact.id, item.fact]))
    facts.set(unlinked.keep, unlink.fact)
    const positives = new Map<string, string>()
    let current = db
    let losses = 0
    let seq = versions.length + 1
    const total = await db.table('commands').count()
    expect(total).toBe(23)
    for (let index = 0; index < total; index++) {
      if (index === 7) {
        handle.dispose()
        const reopened = openExistingLibrary(owner.libraryId, deps, {}, true)
        handles.push(reopened)
        await reopened.open()
        if (!reopened.db) throw new Error('Missing reopened graph')
        current = reopened.db
      }
      const claimed = await claimCommands(current, owner, index + 10)
      const command = claimed?.push.commands[0]
      const member = command?.members[0]
      if (!claimed || !command || !member) throw new Error(`Missing step ${index}`)
      expect(claimed.push.commands).toHaveLength(1)
      expect(command.members).toHaveLength(1)
      const ok = await receipt(claimed)
      ok.guards = command.guards.map((guard) => {
        const fact = facts.get(guard.id)
        if (!fact) throw new Error('Missing dependency')
        expect(fact).toMatchObject({ state: 'live', revision: guard.base, type: guard.type })
        return fact
      })
      const prior = facts.get(member.id)
      expect(member.base).toBe(prior?.revision ?? null)
      if (index > 0) expect(command.guards).toContainEqual({ type: 'tag', id: keep, base: 2 })
      if (member.op === 'delete') {
        expect(positives.size).toBe(links.length)
        if (member.type === 'tag') {
          expect(member.id).toBe(drop)
          expect(losses).toBe(7)
        } else {
          const pair = links.find((item) => item.drop === member.id)
          if (!pair) throw new Error('Missing pair')
          const positive = positives.get(pair.song)
          expect(command.guards).toContainEqual({
            type: 'songTag',
            id: positive,
            base: pair === unlinked ? 1 : 2,
          })
          expect(command.guards).toContainEqual({ type: 'song', id: pair.song, base: 1 })
          expect(command.guards).toContainEqual({ type: 'tag', id: drop, base: 1 })
          losses++
        }
      } else if (member.type === 'songTag') {
        const song = command.guards.find((item) => item.type === 'song')
        if (!song) throw new Error('Missing endpoint')
        positives.set(song.id, member.id)
      }
      seq++
      const effect = ok.members[0]
      if (!effect) throw new Error('Missing result')
      const accepted = {
        ...effect,
        seq,
        editSeq: member.op === 'retain' ? (prior?.editSeq ?? 0) : seq,
        updatedAt: member.op === 'retain' ? (prior?.updatedAt ?? 0) : seq,
        deletedAt: member.op === 'delete' ? seq : null,
        state: member.op === 'delete' ? ('tombstone' as const) : ('live' as const),
      }
      ok.members = [accepted]
      if (index === 1) {
        const invalid = ok.guards.map((fact) =>
          fact.id === keep
            ? { ...fact, state: 'tombstone' as const, deletedAt: fact.updatedAt, editSeq: fact.seq }
            : fact,
        )
        await expect(
          settleCommands(current, owner, claimed, [{ ...ok, guards: invalid }]),
        ).rejects.toThrow()
      }
      expect(await settleCommands(current, owner, claimed, [ok])).toBe(1)
      facts.set(member.id, accepted)
    }
    expect(await current.table('commands').count()).toBe(0)
    expect(await current.table('outbox').count()).toBe(0)
  })

  it.each(['rename', 'merge'])(
    'guards every endpoint used by the retained associations in a %s',
    async (mode) => {
      const { claim, write, keep, drop, links } = await tagGraph(2)
      const result = await unifyTagSpelling(
        write,
        mode === 'merge' ? [keep, drop] : [keep],
        mode === 'merge' ? 'Keep' : 'KEEP',
      )
      expect(result.kind).toBe('ok')
      const command = (await claim()).push.commands[0]
      if (!command) throw new Error('Missing command')
      for (const link of links) {
        expect(command.guards).toContainEqual({ type: 'song', id: link.song, base: 1 })
        expect(command.members).toContainEqual({
          type: 'songTag',
          id: link.keep,
          op: 'retain',
          base: 1,
        })
      }
      if (mode === 'merge')
        expect(command.members).toContainEqual({ type: 'tag', id: keep, op: 'retain', base: 1 })
    },
  )

  it('establishes the keeper and guards each association before a high-fanout loss', async () => {
    const source = await tagGraph(14)
    const { db, owner, write, claim, keep, drop, tables, links, versions } = source
    const before = await readGeneration(db)
    expect((await unifyTagSpelling(write, [keep, drop], 'Keep')).kind).toBe('ok')
    expect((await readGeneration(db))?.sequence).toBe((before?.sequence ?? 0) + 1)
    expect((await tables.tags.get(drop))?.deletedAt).not.toBeNull()
    const first = await claim()
    expect(first.push.commands).toHaveLength(1)
    expect(first.push.commands[0]?.members).toEqual([
      { type: 'tag', id: keep, base: 1, op: 'retain' },
    ])
    const accepted = await receipt(first)
    accepted.members = accepted.members.map((fact) => ({
      ...fact,
      seq: versions.length + 1,
      editSeq: 1,
      updatedAt: 1,
    }))
    expect(await settleCommands(db, owner, first, [accepted])).toBe(1)
    const step = await claim()
    const command = step.push.commands[0]
    if (!command) throw new Error('Missing protected step')
    expect(command.guards).toContainEqual({ type: 'tag', id: keep, base: 2 })
    const retained = command.members.find(
      (member) => member.type === 'songTag' && member.op === 'retain',
    )
    const paired = links.find((item) => item.keep === retained?.id)
    expect(paired).toBeDefined()
    expect(command.guards).toContainEqual({ type: 'song', id: paired?.song, base: 1 })
    expect(command.members.every((item) => item.op !== 'delete')).toBe(true)
    const rejected = await receipt(step)
    rejected.status = 'conflict'
    rejected.reason = 'REVISION'
    rejected.members = rejected.members.map((fact) => ({
      ...fact,
      state: 'tombstone',
      seq: versions.length + 2,
      editSeq: versions.length + 2,
      deletedAt: 20,
    }))
    rejected.guards = command.guards.map((guard) => {
      const found =
        guard.id === keep
          ? accepted.members[0]
          : versions.find((item) => item.fact.id === guard.id)?.fact
      if (!found) throw new Error('Missing guard')
      return found
    })
    expect(await settleCommands(db, owner, step, [rejected])).toBe(0)
    expect(await claimCommands(db, owner, 4)).toBeNull()
    const backup = await readArchive(source)
    expect(
      backup.recovery?.some(
        (group) =>
          group.outcome === 'accepted' &&
          group.versions.some((item) => item.role === 'retained' && item.body?.label === 'Keep'),
      ),
    ).toBe(true)
    expect(backup.recovery?.some((group) => group.outcome === 'conflict')).toBe(true)
    expect(
      backup.recovery?.some(
        (group) =>
          group.outcome === 'pending' &&
          group.versions.some(
            (item) => item.role === 'desired' && item.type === 'tag' && item.state === 'tombstone',
          ),
      ),
    ).toBe(true)
    expect((await createSetlist(write, { name: 'Independent' })).kind).toBe('ok')
    expect((await claim()).push.commands[0]?.members[0]?.type).toBe('setlist')
  })
})

describe('fresh command journal', () => {
  it.each(['substituted operation', 'substituted key', 'different time'] as const)(
    'refuses a %s at a verified receipt sequence after reopening',
    async (fault) => {
      const source = await fixture()
      const { db, write, owner, claim } = source
      expect((await createSetlist(write, { name: 'Box' })).kind).toBe('ok')
      const sent = await claim()
      const ok = await receipt(sent)
      const fact = ok.members[0],
        member = sent.push.commands[0]?.members[0]
      if (!fact || member?.op !== 'put') throw new Error('Missing version')
      expect(await settleCommands(db, owner, sent, [ok])).toBe(1)
      const version = { ...incoming(1, 'unused'), opId: ok.opId, fact, body: member.body }
      const forged = structuredClone(version)
      forged.opId = crypto.randomUUID()
      if (fault === 'substituted key') forged.fact.id = crypto.randomUUID()
      if (fault === 'different time') forged.fact.updatedAt = 33
      source.handle.suspend()
      source.handle.resume()
      expect(await source.handle.open()).toBe('open')
      const reopened = source.handle.db
      if (!reopened) throw new Error('Missing connection')
      expect(await reopened.table('intents').get(ok.opId)).toMatchObject({ acceptedSeq: [1] })
      expect(await reopened.table('intents').where('acceptedSeq').equals(1).primaryKeys()).toEqual([
        ok.opId,
      ])
      const before = await cutToken({ db: reopened, owner })
      const expected = await nextChanges(reopened, owner)
      await expect(stageChanges(reopened, expected, changes(owner, 1, [forged]))).rejects.toThrow()
      expect(await cutToken({ db: reopened, owner })).toBe(before)
      expect(await stageChanges(reopened, expected, changes(owner, 1, [version]))).toBe('complete')
    },
  )
  it.each(['invalid cursor', 'changed incarnation', 'foreign epoch', 'missing retry'] as const)(
    'does not reuse %s from fresh metadata for a claim or pull',
    async (fault) => {
      const source = await fixture()
      const { db, write, owner, tables } = source
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 0, []))
      expect((await createSetlist(write, { name: 'Local' })).kind).toBe('ok')
      const row = await tables.meta.get('sync')
      if (!row) throw new Error('Missing sync metadata')
      const value = row.value as Record<string, unknown>
      if (fault === 'invalid cursor') value.cursor = '01'
      if (fault === 'changed incarnation')
        value.replica = { ...owner, incarnation: crypto.randomUUID() }
      if (fault === 'foreign epoch') value.replica = { ...owner, epoch: crypto.randomUUID() }
      if (fault === 'missing retry') delete value.nextRetryAt
      await tables.meta.put(row)
      const before = await cutToken(source)
      expect((await readSyncSummary(db, owner)).ownershipBlocked).toBe(true)
      await expect(nextChanges(db, owner)).rejects.toThrow()
      await expect(claimCommands(db, owner, 3)).rejects.toThrow()
      expect(await cutToken(source)).toBe(before)
      expect((await readArchive(source)).manifest.setlists).toHaveLength(1)
    },
  )
  it('cannot finish an old pinned page below a verified acceptance even after the outbox drains', async () => {
    const { db, owner, write, claim, tables } = await fixture()
    const first = incoming(1, 'First')
    const second = incoming(2, 'Second')
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 2, [first], 0, 1, 2)),
    ).toBe('more')
    const saved = await createSetlist(write, { name: 'New' })
    if (saved.kind !== 'ok') throw new Error('Missing setlist')
    const sent = await claim()
    const accepted = await receipt(sent)
    const fact = accepted.members[0],
      member = sent.push.commands[0]?.members[0]
    if (!fact || member?.op !== 'put') throw new Error('Missing member')
    fact.seq = fact.editSeq = 3
    expect(await settleCommands(db, owner, sent, [accepted])).toBe(1)
    expect(await tables.outbox.count()).toBe(0)
    expect((await readSyncSummary(db, owner)).syncMeta.pullIncomplete).toBe(true)
    expect(await writeSyncMeta(db, owner, { lastSyncedAt: 29 })).toBeNull()
    const final = changes(owner, 2, [second], 1, null, 2)
    await stageChanges(db, await nextChanges(db, owner), final)
    expect(await completeReplicaTurn(db, owner, 2, 30, true)).toBe(false)
    expect((await tables.meta.get('sync'))?.value).toMatchObject({
      cursor: '2',
      pullIncomplete: true,
      lastSyncedAt: null,
    })
    const echo = { ...incoming(3, 'unused'), opId: accepted.opId, fact, body: member.body }
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [echo], 2, null, 1)),
    ).toBe('complete')
    expect(await completeReplicaTurn(db, owner, 3, 31, true)).toBe(true)
  })

  it('keeps a disputed receipt floor private without losing offline use or stamping success', async () => {
    const source = await fixture()
    const { db, owner, write, tables, claim } = source
    expect((await createSetlist(write, { name: 'Box' })).kind).toBe('ok')
    const sent = await claim()
    await settleCommands(db, owner, sent, [await receipt(sent)])
    await tables.meta.update('replica-receipt-floor', {
      value: { owner: { ...owner, incarnation: crypto.randomUUID() }, seq: 1 },
    })
    const before = await cutToken(source)
    expect((await readSyncSummary(db, owner)).ownershipBlocked).toBe(true)
    await expect(nextChanges(db, owner)).rejects.toThrow()
    await expect(claimCommands(db, owner, 5)).rejects.toThrow()
    expect(await cutToken(source)).toBe(before)
    expect((await createSetlist(write, { name: 'Independent' })).kind).toBe('ok')
    expect((await readArchive(source)).manifest.setlists).toHaveLength(2)
  })
  it.each(['device', 'enrollment', 'registration', 'cleared registration', 'incarnation'] as const)(
    'rejects a changed registry %s before writing or preparing a backup',
    async (fault) => {
      const { write, db, owner, tables } = await fixture()
      const registry = write.access.registry()
      if (!registry) throw new Error('Missing registry')
      const { profiles } = deviceTables(registry)
      if (fault === 'device') await profiles.update(owner.userId, { deviceId: crypto.randomUUID() })
      if (fault === 'enrollment') await profiles.update(owner.userId, { enrolledAt: 99 })
      if (fault === 'registration') await profiles.update(owner.userId, { deviceRegisteredAt: 99 })
      if (fault === 'cleared registration')
        await profiles.update(owner.userId, { deviceRegisteredAt: null })
      if (fault === 'incarnation')
        await db
          .table('meta')
          .update('writeGeneration', { 'value.incarnation': crypto.randomUUID() })
      const stamp = await readGeneration(db)
      expect((await createSetlist(write, { name: 'Box' })).kind).not.toBe('ok')
      await expect(readFullBackupSnapshot(write.access, write.session)).rejects.toThrow()
      expect(await tables.setlists.count()).toBe(0)
      expect(await readGeneration(db)).toEqual(stamp)
    },
  )
  it('never shortens a concurrent retry floor or writes it into another enrollment', async () => {
    const source = await fixture()
    const { db, owner } = source
    await recordReplicaRetry(db, owner, 30, 5000)
    expect(await recordReplicaRetry(db, owner, 15, 2000)).toMatchObject({
      lastAttemptAt: 30,
      nextRetryAt: 5000,
      consecutiveFailures: 2,
    })
    const before = await cutToken(source)
    expect(await recordReplicaRetry(db, { ...owner, deviceRegisteredAt: 12 }, 31, 9000)).toBeNull()
    expect(await writeSyncMeta(db, owner, { nextRetryAt: null, consecutiveFailures: 0 })).toBeNull()
    expect(await cutToken(source)).toBe(before)
  })
  it('does not stamp a clean turn when a peer writes after the final page', async () => {
    const { db, owner, write, tables } = await fixture()
    expect(await stageChanges(db, await nextChanges(db, owner), changes(owner, 0, []))).toBe(
      'complete',
    )
    const saved = await createSetlist(write, { name: 'Box' })
    expect(saved.kind).toBe('ok')
    expect(await completeReplicaTurn(db, owner, 0, 20, true)).toBe(false)
    expect((await tables.meta.get('sync'))?.value).toMatchObject({ lastSyncedAt: null })
    expect(await tables.outbox.count()).toBe(1)
  })
  it('does not accept mismatched fact clocks or an unverified outcome at settlement', async () => {
    const { db, owner, claim, write, tables } = await fixture()
    await createSetlist(write, { name: 'Tray' })
    const pending = await claim()
    const result = await receipt(pending)
    const broken = {
      ...result,
      members: result.members.map((fact) => ({ ...fact, seq: 4, editSeq: 1 })),
    }
    await expect(settleCommands(db, owner, pending, [broken])).rejects.toThrow()
    await expect(
      settleCommands(db, owner, pending, [{ ...result, digest: '0'.repeat(64) }]),
    ).rejects.toThrow()
    expect(await tables.outbox.count()).toBe(1)
  })

  it('does not let a queued parent update strand an earlier guard, or rebase from peer data', async () => {
    const { db, owner, claim, write } = await fixture()
    const saved = await createSetlist(write, { name: 'Box' })
    if (saved.kind !== 'ok') throw new Error('Missing box')
    const first = await claim()
    const result = await receipt(first)
    await settleCommands(db, owner, first, [result])
    const onServer = incoming(1, 'unused', saved.value)
    onServer.opId = result.opId
    onServer.fact = result.members[0] ?? onServer.fact
    onServer.body = { name: 'Box', date: null, notes: null, isArchived: false }
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [onServer])),
    ).toBe('complete')
    const guarded = await runWrite(
      write.access,
      write.session,
      async (context) => {
        await context.verifySources([{ type: 'setlist', id: saved.value }])
        context.put(
          'tag',
          recordOf(
            'tag',
            { label: 'Selected' },
            {
              id: crypto.randomUUID(),
              libraryId: owner.libraryId,
              revision: null,
              updatedAt: 2,
              deletedAt: null,
            },
          ),
        )
      },
      2,
    )
    expect(guarded.kind).toBe('ok')
    expect(
      (await updateSetlist(write, { setlistId: saved.value, rev: 1, patch: { name: 'New box' } }))
        .kind,
    ).toBe('ok')
    const head = await claim()
    expect(head.push.commands[0]?.guards).toEqual([{ id: saved.value, type: 'setlist', base: 1 }])
    const accepted = await receipt(head, 0)
    accepted.members = accepted.members.map((fact) => ({ ...fact, seq: 2, editSeq: 2 }))
    accepted.guards = result.members
    await settleCommands(db, owner, head, [accepted])
    expect((await claim()).push.commands[0]?.members[0]).toMatchObject({ base: 1, id: saved.value })
  })
  it('isolates an inconsistent chart successor before claim and draft export', async () => {
    const { db, owner, write, tables, songId, id } = await arrangementReplica()
    for (const rev of [1, 2])
      expect(
        (
          await saveChart(write, {
            songId,
            target: { kind: 'arrangement', id, rev },
            source: `Box ${String(rev)}`,
          })
        ).kind,
      ).toBe('ok')
    const tail = await db.table<Pending>('commands').orderBy('ordinal').last()
    if (!tail) throw new Error('No successor')
    await db.table('intents').update(tail.opId, { userId: crypto.randomUUID() })
    expect((await readSyncSummary(db, owner)).ownershipBlocked).toBe(true)
    expect(await canExportDraft(write.access, owner, songId, id)).toBe(false)
    expect(await claimCommands(db, owner, 5)).toBeNull()
    expect((await tables.outbox.toArray()).map((row) => row.attempts)).toEqual([0, 0])
  })
  it('rejects a revision-one delete without retiring a live revision-one record', async () => {
    const { db, owner, write, claim, tables } = await fixture()
    const list = incoming(1, 'unused')
    list.fact.type = 'setlist'
    list.body = { name: 'Box' }
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [list]))
    expect((await deleteSetlist(write, list.fact.id)).kind).toBe('ok')
    const pending = await claim(),
      reply = await receipt(pending)
    const fact = reply.members[0]
    if (!fact) throw new Error('No deletion')
    Object.assign(fact, { state: 'tombstone', deletedAt: 20, revision: 1, editSeq: 2, seq: 2 })
    await expect(settleCommands(db, owner, pending, [reply])).rejects.toThrow()
    expect(await tables.outbox.count()).toBe(1)
    fact.revision = 2
    fact.seq = fact.editSeq = 1
    await expect(settleCommands(db, owner, pending, [reply])).rejects.toThrow()
    fact.seq = fact.editSeq = 2
    expect(await settleCommands(db, owner, pending, [reply])).toBe(1)
  })
  it.each([
    'conflict',
    'foreign outbox',
    'foreign intent',
    'foreign command',
    'foreign successor',
  ] as const)('skips a %s and its successors without touching their attempts', async (reason) => {
    const { db, write, owner, tables, claim } = await fixture()
    const saved = await createSetlist(write, { name: 'Box' })
    if (saved.kind !== 'ok') throw new Error('Save failed')
    const first = await claim()
    const head = first.pending[0]
    if (!head?.ordinal || !head.rows[0]?.seq) throw new Error('Missing claim')
    expect(
      (await updateSetlist(write, { setlistId: saved.value, rev: 1, patch: { name: 'New box' } }))
        .kind,
    ).toBe('ok')
    const foreign = { userId: crypto.randomUUID() }
    if (reason === 'conflict') {
      const rejected: V2Receipt = {
        ...(await receipt(first)),
        status: 'conflict',
        reason: 'REVISION',
      }
      await validateOutcomes(first, owner, [rejected])
      await settleCommands(db, owner, first, [rejected])
    } else if (reason === 'foreign outbox') await tables.outbox.update(head.rows[0].seq, foreign)
    else if (reason === 'foreign intent') await db.table('intents').update(head.opId, foreign)
    else if (reason === 'foreign successor') {
      const tail = await db.table<Pending>('commands').orderBy('ordinal').last()
      if (!tail || tail.opId === head.opId) throw new Error('No successor')
      await db.table('intents').update(tail.opId, foreign)
    } else await db.table('commands').update(head.ordinal, foreign)
    const before = await tables.outbox.toArray()
    const held = await db.table('commands').toArray()
    const independent = await createSetlist(write, { name: 'Tray' })
    if (independent.kind !== 'ok') throw new Error('Independent save failed')
    const next = await claim()
    expect(next.uncertain).toBe(false)
    expect(next.push.commands.map((cmd) => cmd.members.map((member) => member.id))).toEqual([
      [independent.value],
    ])
    expect(await settleCommands(db, owner, next, [await receipt(next)])).toBe(1)
    expect(await tables.outbox.toArray()).toEqual(before)
    expect(await db.table('commands').toArray()).toEqual(held)
    expect(await claimCommands(db, owner, 5)).toBeNull()
    const summary = await readSyncSummary(db, owner)
    const consent = await readConsent(db, owner)
    const owned = reason === 'conflict' ? 2 : 0
    expect(summary.unsyncedCount).toBe(owned)
    expect(consent?.owned).toBe(owned)
    expect(await readOutboxCount(db, owner)).toBe(owned)
    expect(consent?.removal.count).toBe(2)
    if (reason !== 'conflict') {
      expect(summary.ownershipBlocked).toBe(true)
      expect(summary.setlistsById.has(saved.value)).toBe(false)
      expect((await readSetlists(db, owner)).map((item) => item.setlist.id)).toEqual([
        independent.value,
      ])
      expect((await readSetlistDetail(saved.value, owner)(db)).incomplete).toBe(true)
    }
  })

  it('holds an entire split command and linked versions, not unrelated incoming edits or later cuts', async () => {
    const { db, owner, tables, write } = await fixture()
    const saved = await createSetlist(write, { name: 'Box' })
    if (saved.kind !== 'ok') throw new Error('Save failed')
    const head = incoming(1, 'first', saved.value)
    head.fact.type = 'setlist'
    head.body = { name: 'Remote box' }
    head.size = 2
    const sibling = { ...incoming(2, 'Shelf'), opId: head.opId, size: 2, ordinal: 1 }
    const third = incoming(3, 'Tray')
    const queue = await tables.outbox.toArray()
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [head], 0, 1)),
    ).toBe('more')
    expect(
      await stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [sibling, third], 1)),
    ).toBe('held')
    expect((await tables.tags.toArray()).map((row) => row.label)).toEqual(['Tray'])
    expect((await tables.setlists.get(saved.value))?.name).toBe('Box')
    expect(await db.table('shadow').count()).toBe(3)
    expect(await db.table('alternatives').count()).toBe(2)
    const later = incoming(4, 'Shelf changed', sibling.fact.id)
    later.firstSeq = 2
    later.fact.revision = 2
    const other = incoming(5, 'Crate')
    expect(
      await stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, 5, [later, other], 3, null, 2),
      ),
    ).toBe('held')
    expect((await tables.tags.toArray()).map((row) => row.label).sort()).toEqual(['Crate', 'Tray'])
    expect(await tables.outbox.toArray()).toEqual(queue)
    expect(await db.table('alternatives').count()).toBe(3)
    expect((await tables.meta.get('sync'))?.value).toMatchObject({
      cursor: '5',
      pullIncomplete: true,
    })
  })

  it('does not accept duplicate physical members, dangling intermediate commands or deletion over a shadow child', async () => {
    const { db, owner, tables } = await fixture()
    const parent = incoming(1, 'Parent')
    parent.fact.type = 'setlist'
    parent.body = { name: 'Shelf' }
    const child = incoming(2, 'Child')
    child.fact.type = 'setlistEntry'
    child.body = {
      setlistId: parent.fact.id,
      position: 0,
      arrangementId: crypto.randomUUID(),
      keyOverride: null,
      capoOverride: null,
    }
    const duplicate = {
      ...parent,
      ordinal: 1,
      size: 2,
      fact: { ...parent.fact, seq: 2, editSeq: 2, revision: 2 },
    }
    const start = await nextChanges(db, owner)
    await expect(
      stageChanges(db, start, changes(owner, 2, [{ ...parent, size: 2 }, duplicate])),
    ).rejects.toThrow()
    const reverse = [child, parent].map((item, index) => ({
      ...item,
      firstSeq: index + 1,
      fact: { ...item.fact, seq: index + 1, editSeq: index + 1 },
    }))
    await expect(stageChanges(db, start, changes(owner, 2, reverse))).rejects.toThrow()
    expect(await stageChanges(db, start, changes(owner, 2, [parent, child]))).toBe('complete')
    const removed: V2Version = {
      ...parent,
      opId: crypto.randomUUID(),
      body: null,
      fact: {
        ...parent.fact,
        seq: 3,
        editSeq: 3,
        state: 'tombstone',
        revision: 2,
        deletedAt: 3,
        updatedAt: 3,
      },
    }
    await expect(
      stageChanges(db, await nextChanges(db, owner), changes(owner, 3, [removed], 2, null, 1)),
    ).rejects.toThrow()
    expect((await tables.meta.get('sync'))?.value).toMatchObject({ cursor: '2' })
    expect((await tables.setlists.get(parent.fact.id))?.deletedAt).toBeNull()
  })

  it('projects actual child activity once across edits, protective revisions, moves, deletion and enrollment', async () => {
    const source = await fixture()
    const { db, owner, tables } = source
    const song = (seq: number) => {
      const item = incoming(seq, 'unused')
      item.fact.type = 'song'
      item.body = {
        title: `Container ${seq}`,
        language: null,
        isDraft: false,
        isFavorite: false,
        isArchived: false,
      }
      return item
    }
    const first = song(1),
      second = song(2)
    const child = incoming(3, 'unused')
    child.fact.type = 'arrangement'
    child.body = { songId: first.fact.id, name: 'First', source: 'Original' }
    const receive = async (after: number, items: V2Version[]) =>
      stageChanges(
        db,
        await nextChanges(db, owner),
        changes(owner, after + items.length, items, after, null, items.length),
      )
    expect(await receive(0, [first, second, child])).toBe('complete')
    const read = () => tables.songs.get(first.fact.id)
    expect(await read()).toMatchObject({ updatedAt: 1, localRev: 1, touchRev: 1, touchedAt: 3 })
    const edit = {
      ...child,
      opId: crypto.randomUUID(),
      body: { ...child.body, source: 'Edited' },
      fact: { ...child.fact, revision: 2, seq: 4, editSeq: 4, updatedAt: 14 },
    }
    const protect = {
      ...edit,
      opId: crypto.randomUUID(),
      fact: { ...edit.fact, revision: 3, seq: 5 },
    }
    expect(await receive(3, [edit, protect])).toBe('complete')
    expect(await read()).toMatchObject({ updatedAt: 1, localRev: 1, touchRev: 2, touchedAt: 14 })
    const keep = {
      ...protect,
      opId: crypto.randomUUID(),
      fact: { ...protect.fact, revision: 4, seq: 6 },
    }
    expect(await receive(5, [keep])).toBe('complete')
    expect(await read()).toMatchObject({ localRev: 1, touchRev: 2, touchedAt: 14 })
    expect(await tables.arrangements.get(child.fact.id)).toMatchObject({
      revision: 4,
      localRev: 2,
      updatedAt: 14,
    })
    const move = {
      ...keep,
      opId: crypto.randomUUID(),
      body: { ...edit.body, songId: second.fact.id },
      fact: { ...keep.fact, revision: 5, seq: 7, editSeq: 7, updatedAt: 17 },
    }
    expect(await receive(6, [move])).toBe('complete')
    expect(await read()).toMatchObject({ localRev: 1, touchRev: 3, touchedAt: 17 })
    expect(await tables.songs.get(second.fact.id)).toMatchObject({
      localRev: 1,
      touchRev: 2,
      touchedAt: 17,
    })
    const drop = {
      ...move,
      opId: crypto.randomUUID(),
      body: null,
      fact: {
        ...move.fact,
        revision: 6,
        seq: 8,
        editSeq: 8,
        updatedAt: 18,
        deletedAt: 18,
        state: 'tombstone' as const,
      },
    }
    expect(await receive(7, [drop])).toBe('complete')
    expect(await tables.songs.get(second.fact.id)).toMatchObject({
      localRev: 1,
      touchRev: 3,
      touchedAt: 18,
    })
    const profile = {
      ...owner,
      email: 'local@example.test',
      libraryName: 'Box',
      enrolledAt: 1,
      deviceRegisteredAt: 1,
      lastActiveAt: 1,
    }
    const page = {
      ...changes(owner, 8, [first, second, drop], 0, null, 3),
      mode: 'full' as const,
      activity: [
        { id: first.fact.id, seq: 7, at: 17 },
        { id: second.fact.id, seq: 8, at: 18 },
      ],
    }
    const payload = fullPayload(profile, [page])
    expect(payload.records.songs).toMatchObject([
      { updatedAt: 1, touchedAt: 17 },
      { updatedAt: 2, touchedAt: 18 },
    ])
    expect(payload.records.arrangements).toHaveLength(0)
    expect(() => fullPayload(profile, [{ ...page, activity: [] }])).toThrow()
    expect(() =>
      fullPayload(profile, [
        { ...page, activity: page.activity.map((item) => ({ ...item, seq: 9 })) },
      ]),
    ).toThrow()
    const archive = await readArchive(source)
    expect(Object.values(archive.activity ?? {}).sort()).toEqual([17, 18])
  })

  it('projects a real edit followed by a protective retain exactly once', async () => {
    const { db, owner, tables } = await fixture()
    const initial = incoming(1, 'Crate')
    await stageChanges(db, await nextChanges(db, owner), changes(owner, 1, [initial]))
    const edit = incoming(2, 'Tray', initial.fact.id)
    edit.firstSeq = 1
    edit.fact.revision = 2
    const retain = {
      ...edit,
      opId: crypto.randomUUID(),
      fact: { ...edit.fact, revision: 3, seq: 3 },
    }
    await stageChanges(
      db,
      await nextChanges(db, owner),
      changes(owner, 3, [edit, retain], 1, null, 2),
    )
    expect(await tables.tags.get(initial.fact.id)).toMatchObject({
      label: 'Tray',
      revision: 3,
      localRev: 2,
      updatedAt: 2,
    })
  })

  it('allows only one exact date substitution and invalidates consent on peer change and revert', async () => {
    const { write, db, tables } = await fixture()
    const key = 'backup.lastExportedAt'
    const initial = await readGeneration(db)
    if (!initial) throw new Error('No generation')
    const before = await captureCut(db, write.session, initial)
    if (!before) throw new Error('No consent cut')
    const record = (now: number) =>
      recordBackupDate(write.access, write.session, before, () => true, now)
    const after = await record(123)
    expect(after?.contents).toBe(before.contents)
    expect(after?.generation.sequence).toBe(initial.sequence + 1)
    expect(after?.token).not.toBe(before.token)
    expect(await record(124)).toBeNull()
    expect(await tables.preferences.get(key)).toMatchObject({ value: 123, updatedAt: 123 })
    if (!after) throw new Error('Date did not commit')
    await tables.preferences.update(key, { value: 124 })
    await tables.preferences.update(key, { value: 123 })
    expect(await recordBackupDate(write.access, write.session, after, () => true, 125)).toBeNull()
    expect(await tables.preferences.get(key)).toEqual(after.date)
  })

  it('round trips an inert ZIP v2 through a fresh target and detects modified record pages', async () => {
    const source = await fixture()
    const saved = await createSetlist(source.write, { name: 'Crate\ud800' })
    if (saved.kind !== 'ok') throw new Error('Save failed')
    await updateSetlist(source.write, {
      setlistId: saved.value,
      rev: 1,
      patch: { name: 'New box' },
    })
    const original = await source.claim()
    const options = { fallbackName: 'File', appVersion: '1.0.0' }
    const archive = await exportFullBackup(
      await readFullBackupSnapshot(source.write.access, source.write.session),
      options,
    )
    const bytes = new Uint8Array(await archive.file.blob.arrayBuffer())
    const members = await readHardenedZip(bytes)
    const text = (name: string) => new TextDecoder().decode(members.get(name))
    expect(JSON.parse(text('backup.json'))).toMatchObject({
      schemaVersion: 2,
      coverage: 'complete',
      counts: { entities: 1, evidence: 2 },
    })
    for (const id of [
      source.owner.userId,
      source.owner.libraryId,
      source.owner.deviceId,
      source.owner.epoch,
      saved.value,
      original.push.commands[0]?.opId,
    ]) {
      expect([...members.keys()].map(text).join('')).not.toContain(id)
    }
    const bad = await buildHardenedZipBlob(
      [...members.keys()].map((name) => ({
        name,
        text: name.startsWith('records/') ? text(name) + ' ' : text(name),
      })),
    )
    await expect(parseBackupBytes(new Uint8Array(await bad.arrayBuffer()))).rejects.toThrow()
    const parsed = await parseBackupBytes(bytes)
    expect(parsed.recovery).toHaveLength(2)
    expect(JSON.stringify(parsed.recovery)).toContain('Crate\\ud800')
    const target = await fixture()
    const plan = buildBackupRestorePlan(
      parsed,
      await readBackupRestoreSnapshot(target.db, target.write.session),
      {
        mode: 'merge',
        conflictStrategy: 'keep-both',
        restorePreferences: false,
        includeUnresolvedEdits: false,
        copySuffix: 'Copy',
        draftSuffix: 'Draft',
      },
    )
    expect((await restoreBackup(target.write, plan)).kind).toBe('ok')
    expect(await target.tables.outbox.count()).toBe(1)
    expect(await target.db.table('commands').count()).toBe(1)
    expect(await target.db.table('archiveEvidence').count()).toBe(1)
    const local = (await target.tables.setlists.toArray())[0]
    expect(local?.id).not.toBe(parsed.manifest.setlists[0]?.id)
    expect(local?.name).toBe('New box')
    target.handle.dispose()
    const reopened = openExistingLibrary(ALICE.library, target.deps, {}, true)
    handles.push(reopened)
    await reopened.open()
    const snapshot = await readFullBackupSnapshot(
      { ...target.write.access, library: () => reopened },
      target.write.session,
    )
    const exported = await exportFullBackup(snapshot, options)
    const roundTrip = await parseBackupBytes(new Uint8Array(await exported.file.blob.arrayBuffer()))
    expect(roundTrip.recovery).toHaveLength(3)
    expect(JSON.stringify(roundTrip.recovery)).toContain('Crate\\ud800')
    const dbAfter = reopened.db
    if (!dbAfter) throw new Error('Closed')
    const pending = await claimCommands(dbAfter, target.owner, 10)
    if (!pending) throw new Error('Missing restore command')
    expect(await settleCommands(dbAfter, target.owner, pending, [await receipt(pending)])).toBe(1)
    expect(await readSyncSummary(dbAfter, target.owner)).toMatchObject({
      pendingCount: 0,
      unsyncedCount: 0,
    })
    expect(await readConsent(dbAfter, target.owner)).toMatchObject({
      owned: 0,
      removal: { count: 0, retained: true },
    })
  })

  it('does not publish a split command or advance the cursor on bad, duplicate or incomplete pages', async () => {
    const { owner, db, tables } = await fixture()
    const opId = crypto.randomUUID()
    const version = (seq: number): V2Version => ({
      opId,
      ordinal: seq - 1,
      size: 2,
      firstSeq: seq,
      body: { label: `Box ${seq}` },
      fact: {
        id: crypto.randomUUID(),
        type: 'tag',
        state: 'live',
        revision: 1,
        seq,
        editSeq: seq,
        updatedAt: 1,
        deletedAt: null,
      },
    })
    const first = version(1)
    const second = version(2)
    const page: V2Page = {
      libraryId: owner.libraryId,
      deviceId: owner.deviceId,
      epoch: owner.epoch,
      mode: 'changes',
      after: 0,
      high: 2,
      total: 2,
      next: 1,
      items: [first],
    }
    const initial = await nextChanges(db, owner)
    expect(await stageChanges(db, initial, page)).toBe('more')
    expect(await tables.tags.count()).toBe(0)
    expect(await tables.meta.get('sync')).toBeUndefined()
    await expect(stageChanges(db, initial, page)).rejects.toThrow()
    const rest = await nextChanges(db, owner)
    expect(rest.request.after).toBe(1)
    const final = { ...page, after: 1, next: null, items: [second] }
    await expect(
      stageChanges(db, rest, { ...final, items: [{ ...second, opId: crypto.randomUUID() }] }),
    ).rejects.toThrow()
    expect(await tables.tags.count()).toBe(0)
    expect(await db.table('staged').count()).toBe(1)
    expect(await stageChanges(db, rest, final)).toBe('complete')
    expect(await tables.tags.count()).toBe(2)
    expect((await tables.meta.get('sync'))?.value).toMatchObject({ cursor: '2' })
  })

  it('commits one generation per transaction and binds a queued successor only on exact acceptance', async () => {
    const { db, owner, tables, write, claim } = await fixture()
    const before = await readGeneration(db)
    const saved = await createSetlist(write, { name: 'Shelf' })
    if (saved.kind !== 'ok') throw new Error('Save failed')
    expect((await readGeneration(db))?.sequence).toBe((before?.sequence ?? 0) + 1)
    const original = await claim()
    expect(original.uncertain).toBe(false)
    expect(
      (await updateSetlist(write, { setlistId: saved.value, rev: 1, patch: { name: 'Crate' } }))
        .kind,
    ).toBe('ok')
    const attempted = await claim()
    expect(attempted.uncertain).toBe(true)
    expect(attempted.push).toEqual(original.push)
    const result = await receipt(attempted)
    await expect(
      validateOutcomes(attempted, owner, [{ ...result, digest: '0'.repeat(64) }]),
    ).rejects.toThrow()
    expect(await tables.outbox.count()).toBe(2)
    await validateOutcomes(attempted, owner, [result])
    expect(await settleCommands(db, owner, attempted, [result])).toBe(1)
    expect((await tables.setlists.get(saved.value))?.name).toBe('Crate')
    const next = await claim()
    expect(next.push.commands[0]?.members[0]).toMatchObject({ base: 1, body: { name: 'Crate' } })
    expect(next.push.commands[0]?.opId).not.toEqual(original.push.commands[0]?.opId)
  })

  it('settles a known prefix alone and keeps the missing suffix byte-identical', async () => {
    const { db, owner, tables, write, claim } = await fixture()
    for (const name of ['Box', 'Tray'])
      expect((await createSetlist(write, { name })).kind).toBe('ok')
    const pair = await claim()
    expect(pair.push.commands).toHaveLength(2)
    const retry = await claim()
    const replies = [await receipt(retry), null]
    await validateOutcomes(retry, owner, replies)
    await settleCommands(db, owner, retry, replies)
    expect(await tables.outbox.count()).toBe(1)
    const tail = await claim()
    expect(tail.uncertain).toBe(true)
    expect(tail.push.commands).toEqual(pair.push.commands.slice(1))
    const row = tail.pending[0]?.rows[0]
    if (!row?.seq) throw new Error('Missing pending row')
    await tables.outbox.update(row.seq, { userId: crypto.randomUUID() })
    await expect(claim()).rejects.toThrow()
    await expect(settleCommands(db, owner, tail, [await receipt(tail)])).rejects.toThrow()
    expect(await tables.outbox.count()).toBe(1)
  })

  it('rolls back entity, outbox, intent and stamp together', async () => {
    const { db, tables, write } = await fixture()
    const before = await readGeneration(db)
    db.table('commands').hook('creating', () => {
      throw new DOMException('Space', 'QuotaExceededError')
    })
    expect((await createSetlist(write, { name: 'Box' })).kind).toBe('storage-full')
    expect(await tables.outbox.count()).toBe(0)
    expect(await tables.setlists.count()).toBe(0)
    expect(await db.table('intents').count()).toBe(0)
    expect(await readGeneration(db)).toEqual(before)
  })
})
