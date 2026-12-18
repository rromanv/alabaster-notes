import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'

import { buildHardenedZipBlob, MAX_ZIP_ENTRIES, readHardenedZip } from '@/archive/zip'
import { exportFullBackup, parseBackupBytes } from '@/backup/archive'
import { buildBackupRestorePlan, type BackupRestoreOptions } from '@/backup/plan'
import { BACKUP_FORMAT, BACKUP_SCHEMA_VERSION } from '@/backup/schema'
import { restoreBackup } from '@/db/library/backup-operations'
import { readBackupRestoreSnapshot, readFullBackupSnapshot } from '@/db/library/live'
import {
  addArrangement,
  createSong,
  deleteArrangement,
  deleteSong,
  updateSong,
} from '@/db/library/operations'
import { readPreference, writePreference } from '@/db/library/preferences'
import { addSetlistEntry, createSetlist, updateSetlistEntry } from '@/db/library/setlist-operations'
import { libraryTables } from '@/db/records'
import { keep, resetUnsaved, snapshotUnresolvedDrafts } from '@/editor/unsaved'

import { ALICE, BOB } from '../../support/fake-api'
import { enrolledLibrary } from '../../support/library-session'

const DEFAULT_OPTIONS: BackupRestoreOptions = {
  mode: 'merge',
  conflictStrategy: 'keep-both',
  restorePreferences: true,
  includeUnresolvedEdits: false,
  copySuffix: '(from backup)',
  draftSuffix: '(unsaved draft)',
}

const songFields = (title: string, notes: string | null = null) => ({
  title,
  alternateTitle: null,
  language: 'en',
  notes,
  sourceReference: null,
})

function must<T>(value: T | null | undefined, label = 'value'): T {
  if (value === null || value === undefined) throw new Error(`missing ${label}`)
  return value
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer())
}

describe('Slice C2: full backup export, validation & atomic restore (BAK-02–BAK-04)', () => {
  it('exports full library with zero credentials/account IDs, portable charts (near 65 KiB), owner-scoped drafts & projected conflicts', async () => {
    resetUnsaved()
    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      const deps = { access, session: env.session }
      const db = must(handle.db, 'db')

      // Near-64 KiB UTF-8 valid saved chart (<= LIMITS.chartSource 60,000 chars AND <= MAX_BODY_BYTES 65,536 bytes).
      const bigChart = `{title: Big Chart}\n{key: G}\n${'[G]Canción de paz '.repeat(3300)}`
      const created = await createSong(deps, {
        fields: songFields('Amazing Grace', 'Lead softly'),
        draft: false,
        tags: ['Hymn', 'Sunday'],
        arrangementName: 'Acoustic',
        source: '{title: Amazing Grace}\n{key: G}\n[G]Amazing [C]grace',
      })
      expect(created.kind).toBe('ok')
      if (created.kind !== 'ok') return
      const songId = created.value
      const arr = must(
        await libraryTables(db).arrangements.where('songId').equals(songId).first(),
        'arr',
      )

      const bigCreated = await createSong(deps, {
        fields: songFields('Big Chart'),
        draft: false,
        tags: [],
        arrangementName: 'Original',
        source: bigChart,
      })
      expect(bigCreated.kind).toBe('ok')
      if (bigCreated.kind !== 'ok') return
      const bigArr = must(
        await libraryTables(db).arrangements.where('songId').equals(bigCreated.value).first(),
        'bigArr',
      )

      const sl = await createSetlist(deps, {
        name: 'Sunday Morning',
        date: '2026-12-13',
        notes: 'Warmup 8:30',
      })
      expect(sl.kind).toBe('ok')
      if (sl.kind !== 'ok') return
      const setlistId = sl.value

      const added = await addSetlistEntry(deps, {
        setlistId,
        arrangementId: arr.id,
      })
      expect(added.kind).toBe('ok')
      if (added.kind !== 'ok') return
      await updateSetlistEntry(deps, {
        setlistId,
        entryId: added.value,
        rev: 1,
        patch: {
          keyOverride: 'A',
          capoOverride: 2,
          notes: 'Capo 2 in G shapes',
        },
      })

      // Preferences: portable settings + device-local backup.lastExportedAt (must be excluded!).
      await writePreference(access, env.session, 'instrument', 'piano')
      await writePreference(access, env.session, 'perf.fontSize', 22)
      await writePreference(access, env.session, 'backup.lastExportedAt', 1700000000000)

      // Open conflict with extra internal/envelope keys that MUST be stripped by projection.
      await libraryTables(db).conflicts.put({
        id: '70000000-0000-4000-8000-000000000001',
        libraryId: env.session.libraryId,
        entityType: 'song',
        entityId: songId,
        baseRevision: 1,
        status: 'open',
        createdAt: 1000,
        local: {
          title: 'Amazing Grace (Local)',
          language: 'en',
          isFavorite: false,
          isDraft: false,
          isArchived: false,
          userId: ALICE.id,
          libraryId: ALICE.library,
          token: 'secret-token-should-strip',
        },
        remote: {
          title: 'Amazing Grace (Remote)',
          language: 'en',
          isFavorite: true,
          isDraft: false,
          isArchived: false,
          email: ALICE.email,
        },
      })

      // In-memory recoveries for BOTH Alice (included) and Bob (MUST NOT leak!).
      keep({
        owner: env.session,
        songId,
        title: 'Amazing Grace',
        arrangementId: arr.id,
        baseRev: 1,
        baseText: 'old',
        text: '[G]Alice unsaved recovery draft',
      })
      keep({
        owner: { userId: BOB.id, libraryId: BOB.library },
        songId: '50000000-0000-4000-8000-000000000099',
        title: 'Bob Secret Song',
        arrangementId: null,
        baseRev: null,
        baseText: null,
        text: '[C]Bob secret text',
      })

      const snapshot = await readFullBackupSnapshot(access, env.session)
      const drafts = snapshotUnresolvedDrafts(env.session)
      expect(drafts).toHaveLength(1)

      const exported = await exportFullBackup(snapshot, {
        fallbackName: 'Untitled',
        appVersion: '0.2.0',
        unresolvedDrafts: drafts,
        now: new Date('2026-12-08T10:00:00.000Z'),
      })
      expect(exported.file.name).toBe('alabaster-backup-2026-12-08.zip')
      expect(exported.songCount).toBe(2)
      expect(exported.arrangementCount).toBe(2)
      expect(exported.setlistCount).toBe(1)
      expect(exported.tagCount).toBe(2)
      expect(exported.unresolvedCount).toBe(1)

      const bytes = await blobBytes(exported.file.blob)
      const parsed = await parseBackupBytes(bytes)
      expect(parsed.manifest.format).toBe(BACKUP_FORMAT)
      expect(parsed.manifest.schemaVersion).toBe(BACKUP_SCHEMA_VERSION)
      expect(parsed.preferences).toEqual({ instrument: 'piano', 'perf.fontSize': 22 })
      expect(Object.hasOwn(parsed.manifest.preferences, 'backup.lastExportedAt')).toBe(false)
      expect(parsed.manifest.openConflicts).toHaveLength(1)
      expect(parsed.manifest.unresolvedEdits).toHaveLength(1)
      expect(parsed.chartsByArrangementId.get(bigArr.id)).toBe(bigChart)

      // Zero credentials, tokens, userId, libraryId, email, deviceId, or Bob's draft anywhere!
      const rawJsonText = JSON.stringify(parsed.manifest)
      for (const forbidden of [
        ALICE.id,
        ALICE.library,
        ALICE.email,
        BOB.id,
        BOB.library,
        'Bob Secret',
        'secret-token',
        '30000000-0000-4000-8000-000000000001',
        'backup.lastExportedAt',
      ]) {
        expect(rawJsonText).not.toContain(forbidden)
      }
    } finally {
      resetUnsaved()
      env.close()
    }
  })

  it('exports and restores >250 charts (260 charts) into a fresh library while C1 default cap stays 250', async () => {
    const src = await enrolledLibrary()
    const dst = await enrolledLibrary([], BOB)
    try {
      const { access: srcAccess, handle: srcHandle } = await src.connection()
      const srcDb = must(srcHandle.db, 'srcDb')
      const songs = []
      const arrs = []
      for (let i = 1; i <= 260; i++) {
        const songId = `50000000-0000-4000-8000-${String(i).padStart(12, '0')}`
        const arrId = `60000000-0000-4000-8000-${String(i).padStart(12, '0')}`
        songs.push({
          id: songId,
          libraryId: src.session.libraryId,
          revision: 1,
          localRev: 1,
          touchRev: 1,
          title: `Song ${i}`,
          normalizedTitle: `song ${i}`,
          titleSort: `song ${i}`,
          language: 'en',
          isFavorite: 0 as const,
          isDraft: 0 as const,
          isArchived: 0 as const,
          updatedAt: 100,
          touchedAt: 100,
          deletedAt: null,
        })
        arrs.push({
          id: arrId,
          libraryId: src.session.libraryId,
          songId,
          revision: 1,
          localRev: 1,
          name: 'Original',
          source: `{title: Song ${i}}\n[G]Praise ${i}`,
          updatedAt: 100,
          deletedAt: null,
        })
      }
      await libraryTables(srcDb).songs.bulkPut(songs)
      await libraryTables(srcDb).arrangements.bulkPut(arrs)

      const snapshot = await readFullBackupSnapshot(srcAccess, src.session)
      const exported = await exportFullBackup(snapshot, {
        fallbackName: 'Untitled',
        appVersion: '0.2.0',
      })
      const bytes = await blobBytes(exported.file.blob)

      // Default C1 readHardenedZip cap (250 entries) still rejects 261 entries!
      expect(MAX_ZIP_ENTRIES).toBe(250)
      await expect(readHardenedZip(bytes)).rejects.toThrow()

      // Full backup parser accepts and restores all 260 songs + 260 arrangements into fresh dst!
      const parsed = await parseBackupBytes(bytes)
      const { access: dstAccess, handle: dstHandle } = await dst.connection()
      const dstDb = must(dstHandle.db, 'dstDb')
      const dstSnap = await readBackupRestoreSnapshot(dstDb, dst.session)
      const plan = buildBackupRestorePlan(parsed, dstSnap, DEFAULT_OPTIONS)
      expect(plan.preview.localEmpty).toBe(true)
      expect(plan.preview.backupCounts.songs).toBe(260)

      const committed = await restoreBackup({ access: dstAccess, session: dst.session }, plan)
      expect(committed).toEqual({ kind: 'ok', value: undefined })

      const dstSongs = await libraryTables(dstDb).songs.toArray()
      const dstArrs = await libraryTables(dstDb).arrangements.toArray()
      const dstOutbox = await libraryTables(dstDb).outbox.toArray()
      expect(dstSongs.filter((s) => s.deletedAt === null)).toHaveLength(260)
      expect(dstArrs.filter((a) => a.deletedAt === null)).toHaveLength(260)
      expect(dstOutbox).toHaveLength(520)
    } finally {
      src.close()
      dst.close()
    }
  })

  it('handles merge conflict strategies, cohesive setlists, tombstones, tag dedupe, AM15/AM16 missing entries & Replace soft-deletes', async () => {
    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      const deps = { access, session: env.session }
      const db = must(handle.db, 'db')

      const s1 = await createSong(deps, {
        fields: songFields('Holy Forever'),
        draft: false,
        tags: ['Worship'],
        arrangementName: 'Original',
        source: '[G]A thousand generations',
      })
      const s2 = await createSong(deps, {
        fields: songFields('Only In Backup'),
        draft: false,
        tags: [],
        arrangementName: 'Original',
        source: '[C]Old version',
      })
      expect(s1.kind === 'ok' && s2.kind === 'ok').toBe(true)
      if (s1.kind !== 'ok' || s2.kind !== 'ok') return
      const s1Id = s1.value
      const s2Id = s2.value
      const a1 = must(
        await libraryTables(db).arrangements.where('songId').equals(s1Id).first(),
        'a1',
      )
      const a2 = must(
        await libraryTables(db).arrangements.where('songId').equals(s2Id).first(),
        'a2',
      )

      const sl = await createSetlist(deps, { name: 'Main Set', date: '2026-12-20' })
      expect(sl.kind).toBe('ok')
      if (sl.kind !== 'ok') return
      const setlistId = sl.value
      await addSetlistEntry(deps, { setlistId, arrangementId: a1.id })
      await addSetlistEntry(deps, { setlistId, arrangementId: a2.id })

      // Export backup snapshot BEFORE local divergence.
      await writePreference(access, env.session, 'instrument', 'piano')
      const exported = await exportFullBackup(await readFullBackupSnapshot(access, env.session), {
        fallbackName: 'Untitled',
        appVersion: '0.2.0',
        unresolvedDrafts: [
          {
            kind: 'unsaved',
            songId: s1Id,
            songTitle: 'Holy Forever',
            arrangementId: a1.id,
            text: '[G]Extra bridge draft',
          },
        ],
      })
      const parsed = await parseBackupBytes(await blobBytes(exported.file.blob))

      // Mutate local state: edit s1 title, delete s2 (tombstone!), add local-only s3, change instrument back to guitar.
      await updateSong(deps, {
        songId: s1Id,
        songRev: 1,
        patch: { title: 'Holy Forever (Edited Local)' },
        addTags: ['worship'],
      })
      await deleteSong(deps, s2Id)
      const s3 = await createSong(deps, {
        fields: songFields('Local Only Song'),
        draft: false,
        tags: ['LocalTag'],
        arrangementName: 'Original',
        source: '[D]Local only',
      })
      expect(s3.kind).toBe('ok')
      await writePreference(access, env.session, 'instrument', 'guitar')

      // 1. Merge with keep-both + opt-in unresolved draft: never resurrects s2 tombstone!
      const snap1 = await readBackupRestoreSnapshot(db, env.session)
      const mergeKeepBoth = buildBackupRestorePlan(parsed, snap1, {
        ...DEFAULT_OPTIONS,
        mode: 'merge',
        conflictStrategy: 'keep-both',
        restorePreferences: false,
        includeUnresolvedEdits: true,
      })
      expect(mergeKeepBoth.preview.conflicts.songs).toBe(1)
      expect(mergeKeepBoth.preview.effect.unresolvedDraftsAdded).toBe(1)

      const resMerge = await restoreBackup(deps, mergeKeepBoth)
      expect(resMerge).toEqual({ kind: 'ok', value: undefined })

      const oldS2 = await libraryTables(db).songs.get(s2Id)
      expect(oldS2?.deletedAt).not.toBeNull()
      const allLiveSongs = (await libraryTables(db).songs.toArray()).filter(
        (s) => s.deletedAt === null,
      )
      expect(allLiveSongs.map((s) => s.title)).toContain('Holy Forever (Edited Local)')
      expect(allLiveSongs.map((s) => s.title)).toContain('Holy Forever (from backup)')
      expect(allLiveSongs.map((s) => s.title)).toContain('Only In Backup')
      expect(allLiveSongs.map((s) => s.title)).toContain('Local Only Song')
      expect(await readPreference(db, env.session.libraryId, 'instrument')).toBe('guitar')
      const liveTags = (await libraryTables(db).tags.toArray()).filter((t) => t.deletedAt === null)
      expect(liveTags.filter((t) => t.normalizedLabel === 'worship')).toHaveLength(1)

      // 2. Replace mode: soft-deletes Local Only Song & copies, restores instrument='piano' atomically.
      const snap2 = await readBackupRestoreSnapshot(db, env.session)
      const replacePlan = buildBackupRestorePlan(parsed, snap2, {
        ...DEFAULT_OPTIONS,
        mode: 'replace',
        restorePreferences: true,
        includeUnresolvedEdits: false,
      })
      expect(replacePlan.deletes.songs.length).toBeGreaterThanOrEqual(2)
      const outboxBefore = await libraryTables(db).outbox.count()
      const resReplace = await restoreBackup(deps, replacePlan)
      expect(resReplace).toEqual({ kind: 'ok', value: undefined })

      const postSongs = (await libraryTables(db).songs.toArray()).filter(
        (s) => s.deletedAt === null,
      )
      expect(postSongs.map((s) => s.title).sort()).toEqual(['Holy Forever', 'Only In Backup'])
      expect(await readPreference(db, env.session.libraryId, 'instrument')).toBe('piano')
      const outboxEntries = await libraryTables(db).outbox.toArray()
      expect(outboxEntries.length).toBeGreaterThan(outboxBefore)

      // 3. Stale-preview check: modify s1 AFTER building plan -> restoreBackup rejects with 'changed' and rolls back!
      const snap3 = await readBackupRestoreSnapshot(db, env.session)
      const stalePlan = buildBackupRestorePlan(parsed, snap3, {
        ...DEFAULT_OPTIONS,
        mode: 'replace',
        restorePreferences: true,
      })
      const curS1 = must(await libraryTables(db).songs.get(s1Id), 'curS1')
      await updateSong(deps, {
        songId: s1Id,
        songRev: curS1.localRev ?? 1,
        patch: { title: 'Concurrent Edit' },
      })
      const staleRes = await restoreBackup(deps, stalePlan)
      expect(staleRes).toEqual({ kind: 'changed' })
      expect((await libraryTables(db).songs.get(s1Id))?.title).toBe('Concurrent Edit')

      // 4. Child tombstone under live parent stays tombstoned in Merge; keep-existing & replace-existing work cleanly.
      const extraArr = await addArrangement(deps, a1.id, 'Electric')
      expect(extraArr.kind).toBe('ok')
      if (extraArr.kind !== 'ok') return
      const backupWithTwoArrs = await parseBackupBytes(
        await blobBytes(
          (
            await exportFullBackup(await readFullBackupSnapshot(access, env.session), {
              fallbackName: 'Untitled',
              appVersion: '0.2.0',
            })
          ).file.blob,
        ),
      )
      // Delete Electric (child tombstone under live s1) and mutate s1 title.
      await deleteArrangement(deps, extraArr.value)
      const s1BeforeKeep = must(await libraryTables(db).songs.get(s1Id), 's1BeforeKeep')
      await updateSong(deps, {
        songId: s1Id,
        songRev: s1BeforeKeep.localRev ?? 1,
        patch: { title: 'Keep Existing Winner' },
      })

      const keepExistingPlan = buildBackupRestorePlan(
        backupWithTwoArrs,
        await readBackupRestoreSnapshot(db, env.session),
        { ...DEFAULT_OPTIONS, mode: 'merge', conflictStrategy: 'keep-existing' },
      )
      expect(keepExistingPlan.preview.conflicts.items.some((i) => i.kind === 'song')).toBe(true)
      expect(await restoreBackup(deps, keepExistingPlan)).toEqual({ kind: 'ok', value: undefined })
      // Child tombstone Electric stayed tombstoned and was NOT resurrected!
      expect((await libraryTables(db).arrangements.get(extraArr.value))?.deletedAt).not.toBeNull()
      expect((await libraryTables(db).songs.get(s1Id))?.title).toBe('Keep Existing Winner')

      // Merge replace-existing overwrites title in place AND catches concurrent setlist entry addition!
      const replaceExistingPlan = buildBackupRestorePlan(
        backupWithTwoArrs,
        await readBackupRestoreSnapshot(db, env.session),
        { ...DEFAULT_OPTIONS, mode: 'merge', conflictStrategy: 'replace-existing' },
      )
      // Mutate setlist concurrently AFTER preview -> MUST fail with 'changed' (Sol R1 #2)!
      await addSetlistEntry(deps, { setlistId, arrangementId: a1.id })
      expect(await restoreBackup(deps, replaceExistingPlan)).toEqual({ kind: 'changed' })

      // Fresh preview after concurrent setlist mutation succeeds and overwrites s1 title cleanly.
      const replaceExistingPlan2 = buildBackupRestorePlan(
        backupWithTwoArrs,
        await readBackupRestoreSnapshot(db, env.session),
        { ...DEFAULT_OPTIONS, mode: 'merge', conflictStrategy: 'replace-existing' },
      )
      expect(await restoreBackup(deps, replaceExistingPlan2)).toEqual({
        kind: 'ok',
        value: undefined,
      })
      expect((await libraryTables(db).songs.get(s1Id))?.title).toBe('Concurrent Edit')

      // 5. Replace soft-deleting a child arrangement bumps surviving parent's touchRev (Sol R1 #5).
      const tempArr = await addArrangement(deps, a1.id, 'Temporary Extra')
      expect(tempArr.kind).toBe('ok')
      // Match s1's exact title to backupWithTwoArrs so s1 itself is unchanged during Replace.
      const s1Snap = must(await libraryTables(db).songs.get(s1Id), 's1Snap')
      const touchRevBefore = s1Snap.touchRev ?? 0
      const replaceDropChild = buildBackupRestorePlan(
        backupWithTwoArrs,
        await readBackupRestoreSnapshot(db, env.session),
        { ...DEFAULT_OPTIONS, mode: 'replace', restorePreferences: false },
      )
      expect(replaceDropChild.preview.effect.arrangementsRemoved).toBeGreaterThanOrEqual(1)
      expect(await restoreBackup(deps, replaceDropChild)).toEqual({ kind: 'ok', value: undefined })
      const s1After = must(await libraryTables(db).songs.get(s1Id), 's1After')
      expect(s1After.touchRev ?? 0).toBeGreaterThan(touchRevBefore)
    } finally {
      env.close()
    }
  })

  it('preserves backed-up timestamps on fresh restore, handles AM15/AM16 missing entries, and rolls back atomically on mid-tx quota failure', async () => {
    // 1. Fresh restore preserves backed-up updatedAt timestamps (Sol R1 #5) & AM15/AM16 missing entries (Opus B3).
    const missingArrId = '60000000-0000-4000-8000-000000000999'
    const songId = '50000000-0000-4000-8000-000000000888'
    const arrId = '60000000-0000-4000-8000-000000000888'
    const setlistId = '80000000-0000-4000-8000-000000000888'
    const entryId = '90000000-0000-4000-8000-000000000888'
    const manifestZip = await buildHardenedZipBlob([
      {
        name: 'backup.json',
        text: JSON.stringify({
          format: BACKUP_FORMAT,
          schemaVersion: BACKUP_SCHEMA_VERSION,
          exportedAt: '2026-12-08T00:00:00.000Z',
          appVersion: '0.2.0',
          songs: [
            {
              id: songId,
              title: 'Stamped Song',
              alternateTitle: null,
              language: 'en',
              notes: null,
              sourceReference: null,
              isFavorite: false,
              isDraft: false,
              isArchived: false,
              updatedAt: 1000,
            },
          ],
          arrangements: [
            {
              id: arrId,
              songId,
              name: 'Original',
              chart: 'charts/stamped.chordpro',
              updatedAt: 1000,
            },
          ],
          setlists: [
            {
              id: setlistId,
              name: 'Missing Target Set',
              date: null,
              notes: null,
              isArchived: false,
              updatedAt: 1000,
            },
          ],
          setlistEntries: [
            {
              id: entryId,
              setlistId,
              position: 0,
              arrangementId: missingArrId,
              missing: true,
              keyOverride: null,
              capoOverride: null,
              notes: null,
              arrangementName: 'Old Chart',
              songTitle: 'Old Song',
              updatedAt: 1000,
            },
          ],
          tags: [],
          songTags: [],
          preferences: { instrument: 'piano' },
          unresolvedEdits: [],
          openConflicts: [],
        }),
      },
      { name: 'charts/stamped.chordpro', text: '[G]Stamped' },
    ])
    const parsed = await parseBackupBytes(await blobBytes(manifestZip))

    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      const deps = { access, session: env.session, now: () => 2000 }
      const db = must(handle.db, 'db')

      // Fresh restore preserves updatedAt = 1000 (not 2000)!
      const freshPlan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(db, env.session),
        DEFAULT_OPTIONS,
      )
      expect(await restoreBackup(deps, freshPlan)).toEqual({ kind: 'ok', value: undefined })
      expect((await libraryTables(db).songs.get(songId))?.updatedAt).toBe(1000)
      expect(await readPreference(db, env.session.libraryId, 'instrument')).toBe('piano')

      // Seed a live local arrangement matching `missingArrId` to test AM15 (Merge links) vs AM16 (Replace keeps missing).
      const liveTargetSongId = '50000000-0000-4000-8000-000000000999'
      await libraryTables(db).songs.put({
        id: liveTargetSongId,
        libraryId: env.session.libraryId,
        revision: 1,
        localRev: 1,
        touchRev: 1,
        title: 'Live Target',
        titleSort: 'live target',
        language: 'en',
        isFavorite: 0,
        isDraft: 0,
        isArchived: 0,
        updatedAt: 500,
        touchedAt: 500,
        deletedAt: null,
      })
      await libraryTables(db).arrangements.put({
        id: missingArrId,
        libraryId: env.session.libraryId,
        songId: liveTargetSongId,
        revision: 1,
        localRev: 1,
        name: 'Live Chart',
        source: '[C]Live',
        updatedAt: 500,
        deletedAt: null,
      })

      // Merge mode records linkedTargets check on identical setlist (Sol R1 #2, AM15); editing target trips 'changed'!
      const mergePlan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(db, env.session),
        {
          ...DEFAULT_OPTIONS,
          mode: 'merge',
        },
      )
      expect(
        mergePlan.preconditions.linkedTargets.some((l) => l.arrangementId === missingArrId),
      ).toBe(true)
      await libraryTables(db).arrangements.update(missingArrId, { localRev: 2 })
      expect(await restoreBackup(deps, mergePlan)).toEqual({ kind: 'changed' })

      // Replace mode marks missingArrId as 'absent-or-removed' (soft-deleted at expectedLiveRev = 2, AM16).
      const replacePlan = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(db, env.session),
        {
          ...DEFAULT_OPTIONS,
          mode: 'replace',
          restorePreferences: true,
        },
      )
      expect(
        replacePlan.preconditions.missingTargets.some(
          (m) =>
            m.arrangementId === missingArrId &&
            m.kind === 'absent-or-removed' &&
            m.expectedLiveRev === 2,
        ),
      ).toBe(true)

      // Inject a mid-transaction QuotaExceededError on preferences.put -> ENTIRE tx rolls back (entities, outbox & prefs)!
      expect(replacePlan.preferences).toBeNull()
      await writePreference(access, env.session, 'instrument', 'guitar')
      expect(await restoreBackup(deps, replacePlan)).toEqual({ kind: 'changed' })
      const retry = buildBackupRestorePlan(
        parsed,
        await readBackupRestoreSnapshot(db, env.session),
        {
          ...DEFAULT_OPTIONS,
          mode: 'replace',
          restorePreferences: true,
        },
      )
      expect(retry.preferences).toEqual({ instrument: 'piano' })
      const songsBefore = (await libraryTables(db).songs.toArray()).filter(
        (s) => s.deletedAt === null,
      )
      const outboxBefore = await libraryTables(db).outbox.count()
      const origPut = libraryTables(db).preferences.put.bind(libraryTables(db).preferences)
      libraryTables(db).preferences.put = () =>
        Promise.reject(new DOMException('Quota exceeded', 'QuotaExceededError')) as never
      try {
        const failRes = await restoreBackup(deps, retry)
        expect(failRes).toEqual({ kind: 'storage-full' })
      } finally {
        libraryTables(db).preferences.put = origPut
      }
      // Every table rolled back cleanly!
      expect(
        (await libraryTables(db).songs.toArray()).filter((s) => s.deletedAt === null),
      ).toHaveLength(songsBefore.length)
      expect(await libraryTables(db).outbox.count()).toBe(outboxBefore)
      expect(await readPreference(db, env.session.libraryId, 'instrument')).toBe('guitar')
    } finally {
      env.close()
    }
  })

  it('rejects setlist bundles, unsupported schemaVersion > 2, zip-slip, smuggled files & body-overflowing drafts cleanly', async () => {
    const setlistZip = await buildHardenedZipBlob([
      { name: 'setlist.json', text: JSON.stringify({ format: 'alabaster-setlist', version: 1 }) },
    ])
    await expect(parseBackupBytes(await blobBytes(setlistZip))).rejects.toMatchObject({
      name: 'BackupError',
      code: 'setlistBundle',
    })

    const futureZip = await buildHardenedZipBlob([
      {
        name: 'backup.json',
        text: JSON.stringify({ format: BACKUP_FORMAT, schemaVersion: 3 }),
      },
    ])
    await expect(parseBackupBytes(await blobBytes(futureZip))).rejects.toMatchObject({
      name: 'BackupError',
      code: 'unsupportedVersion',
    })

    const smuggled = await buildHardenedZipBlob([
      {
        name: 'backup.json',
        text: JSON.stringify({
          format: BACKUP_FORMAT,
          schemaVersion: BACKUP_SCHEMA_VERSION,
          exportedAt: '2026-12-08T00:00:00.000Z',
          appVersion: '0.2.0',
          songs: [],
          arrangements: [],
          setlists: [],
          setlistEntries: [],
          tags: [],
          songTags: [],
          preferences: {},
          unresolvedEdits: [],
          openConflicts: [],
        }),
      },
      { name: 'charts/smuggled.chordpro', text: 'sneaky' },
    ])
    await expect(parseBackupBytes(await blobBytes(smuggled))).rejects.toMatchObject({
      name: 'BackupError',
      code: 'unsafePath',
    })

    const zipSlip = new JSZip()
    zipSlip.file('../evil.txt', 'nope', { createFolders: false })
    const slipBytes = await zipSlip.generateAsync({ type: 'uint8array' })
    await expect(parseBackupBytes(slipBytes)).rejects.toMatchObject({
      name: 'BackupError',
      code: 'unsafePath',
    })

    // Draft parity (Sol R2 #3): a draft whose fitted "Canto (backup draft)" arrangement body
    // is <= 65,536 bytes (e.g. 65,511 bytes) exports, parses, and restores cleanly, while a draft
    // that overflows MAX_BODY_BYTES even with minimal naming rejects at export with draftTooLarge!
    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      const db = must(handle.db, 'db')
      const snapshot = await readFullBackupSnapshot(access, env.session)
      const exactFitDraft = 'á'.repeat(32_706) // JSON body with "Canto (backup draft)" = 65,511 bytes <= 65,536!
      const fitExport = await exportFullBackup(snapshot, {
        fallbackName: 'Untitled',
        appVersion: '0.2.0',
        draftSuffix: '(backup draft)',
        unresolvedDrafts: [
          {
            kind: 'unsaved',
            songId: '50000000-0000-4000-8000-000000000001',
            songTitle: 'Canto',
            arrangementId: null,
            text: exactFitDraft,
          },
        ],
      })
      const fitParsed = await parseBackupBytes(await blobBytes(fitExport.file.blob))
      const fitPlan = buildBackupRestorePlan(
        fitParsed,
        await readBackupRestoreSnapshot(db, env.session),
        {
          ...DEFAULT_OPTIONS,
          includeUnresolvedEdits: true,
          draftSuffix: '(backup draft)',
        },
      )
      expect(await restoreBackup({ access, session: env.session }, fitPlan)).toEqual({
        kind: 'ok',
        value: undefined,
      })

      const overflowingDraft = 'á'.repeat(32_745) // > 65,536 bytes even with 1-char arrangement name!
      await expect(
        exportFullBackup(snapshot, {
          fallbackName: 'Untitled',
          appVersion: '0.2.0',
          draftSuffix: '(backup draft)',
          unresolvedDrafts: [
            {
              kind: 'unsaved',
              songId: '50000000-0000-4000-8000-000000000001',
              songTitle: 'Canto',
              arrangementId: null,
              text: overflowingDraft,
            },
          ],
        }),
      ).rejects.toMatchObject({ name: 'BackupError', code: 'draftTooLarge' })
    } finally {
      env.close()
    }
  })
})
