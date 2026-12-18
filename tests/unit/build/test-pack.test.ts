import { describe, expect, it } from 'vitest'

import { parseBackupBytes } from '@/backup/archive'
import { buildBackupRestorePlan, type BackupRestoreOptions } from '@/backup/plan'
import { BACKUP_ZIP_LIMITS, MAX_BACKUP_MANIFEST_BYTES } from '@/backup/schema'
import { restoreBackup } from '@/db/library/backup-operations'
import { readBackupRestoreSnapshot } from '@/db/library/live'
import { readFiles } from '@/import/read-files'
import { parseChart } from '@/music'

import {
  buildManifestArrangementsZip,
  buildPublicDomainChartsZip,
  buildRepresentativeBackupZip,
} from '../../../scripts/generate-test-pack.ts'
import { ALICE, enrolledLibrary } from '../../support/library-session'

const RESTORE_OPTIONS: BackupRestoreOptions = {
  mode: 'merge',
  conflictStrategy: 'keep-both',
  restorePreferences: true,
  includeUnresolvedEdits: false,
  copySuffix: '(from backup)',
  draftSuffix: '(unsaved draft)',
}

function zipInput(name: string, bytes: Uint8Array) {
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return {
    name,
    size: copy.byteLength,
    arrayBuffer: (): Promise<ArrayBuffer> => Promise.resolve(copy.buffer),
  }
}

describe('Physical-device test-pack generator (Milestone D AM7, AM14)', () => {
  it('public-domain-charts.zip imports all 12 mixed-format charts with zero rejections', async () => {
    const bytes = await buildPublicDomainChartsZip()
    const results = await readFiles([zipInput('public-domain-charts.zip', bytes)])
    expect(results.filter((entry) => entry.kind === 'rejected')).toEqual([])
    expect(results.filter((entry) => entry.kind === 'text')).toHaveLength(12)
  })

  it('public-domain-arrangements.zip imports root .chordpro charts 1:1 with charts.json multi-arrangement groups', async () => {
    const bytes = await buildManifestArrangementsZip()
    const results = await readFiles([zipInput('public-domain-arrangements.zip', bytes)])
    expect(results.filter((entry) => entry.kind === 'rejected')).toEqual([])
    const texts = results.filter((entry) => entry.kind === 'text')
    expect(texts).toHaveLength(5)
    const groupedTitles = new Set(texts.map((entry) => entry.songTitleHint).filter(Boolean))
    expect(groupedTitles.has('Amazing Grace')).toBe(true)
    expect(groupedTitles.has('¡Santo! ¡Santo! ¡Santo!')).toBe(true)
    const amazingGroup = texts.filter((entry) => entry.songTitleHint === 'Amazing Grace')
    expect(amazingGroup).toHaveLength(2)
    expect(amazingGroup[0]?.groupKey).toBeDefined()
    expect(amazingGroup[0]?.groupKey).toBe(amazingGroup[1]?.groupKey)
  })

  it(
    'representative-5000-backup.zip stays within BACKUP_ZIP_LIMITS, contains clean balanced ~2.5-3.5 KB charts, and matches documented §I.3 search examples',
    { timeout: 60_000 },
    async () => {
      const built = await buildRepresentativeBackupZip(5000)
      expect(built.entryCount).toBe(5001)
      expect(built.entryCount).toBeLessThanOrEqual(BACKUP_ZIP_LIMITS.maxEntries)
      expect(built.bytes.byteLength).toBeLessThanOrEqual(BACKUP_ZIP_LIMITS.maxArchiveBytes)
      expect(built.expandedBytes).toBeLessThanOrEqual(BACKUP_ZIP_LIMITS.maxExpandedBytes)
      expect(built.manifestBytes).toBeLessThanOrEqual(MAX_BACKUP_MANIFEST_BYTES)

      const parsed = await parseBackupBytes(built.bytes)
      expect(parsed.manifest.songs).toHaveLength(5000)
      expect(parsed.manifest.arrangements).toHaveLength(5000)
      expect(parsed.manifest.setlists).toHaveLength(10)
      expect(parsed.manifest.setlistEntries).toHaveLength(50)
      expect(parsed.chartsByArrangementId.size).toBe(5000)

      // Worship Hymn 1 (the §I.3 example chart) is a finished (non-draft) song.
      expect(parsed.manifest.songs[0]?.title).toBe('Worship Hymn 1')
      expect(parsed.manifest.songs[0]?.isDraft).toBe(false)

      // Verify documented §I.3 search terms ("grace" & "santo") match hundreds of songs and no <script> text leaks.
      let graceMatches = 0
      let santoMatches = 0
      for (const source of parsed.chartsByArrangementId.values()) {
        const lower = source.toLowerCase()
        if (lower.includes('grace')) graceMatches += 1
        if (lower.includes('santo')) santoMatches += 1
        expect(source).not.toContain('<script>')
      }
      expect(graceMatches).toBeGreaterThan(500)
      expect(santoMatches).toBeGreaterThan(500)

      const emptyLocal = {
        songs: new Map(),
        arrangements: new Map(),
        setlists: new Map(),
        setlistEntries: new Map(),
        tags: new Map(),
        songTags: new Map(),
        preferences: [],
        conflictChecks: [],
        tagDeletes: { libraryId: ALICE.library, tags: new Set<string>(), songTags: new Set<string>(), renames: new Set<string>(), awaitingPull: false },
      }
      const plan = buildBackupRestorePlan(parsed, emptyLocal, RESTORE_OPTIONS)
      expect(plan.preview.localEmpty).toBe(true)
      expect(plan.preview.backupCounts.songs).toBe(5000)
      expect(plan.preview.backupCounts.arrangements).toBe(5000)
      expect(plan.preview.backupCounts.setlists).toBe(10)
    },
  )

  it('every generated representative chart parses cleanly with single title, zero issues, realistic ~2.5-4 KB size, and restores end-to-end into fake-indexeddb', async () => {
    const built = await buildRepresentativeBackupZip(50)
    const parsed = await parseBackupBytes(built.bytes)
    const encoder = new TextEncoder()

    for (const arr of parsed.manifest.arrangements) {
      const source = parsed.chartsByArrangementId.get(arr.id)
      expect(source).toBeDefined()
      if (source === undefined) continue
      const bytes = encoder.encode(source).byteLength
      expect(bytes).toBeGreaterThanOrEqual(2_400)
      expect(bytes).toBeLessThanOrEqual(4_200)
      const chart = parseChart(source)
      expect(chart.mode).toBe('structured')
      expect(chart.metadata.title).toHaveLength(1)
      expect(chart.issues).toEqual([])
    }

    const env = await enrolledLibrary()
    try {
      const { access, handle } = await env.connection()
      if (handle.db === null) throw new Error('expected open library db')
      const localBefore = await readBackupRestoreSnapshot(handle.db, env.session)
      const plan = buildBackupRestorePlan(parsed, localBefore, RESTORE_OPTIONS)
      const res = await restoreBackup({ access, session: env.session }, plan)
      expect(res).toEqual({ kind: 'ok', value: undefined })
      const localAfter = await readBackupRestoreSnapshot(handle.db, env.session)
      expect(localAfter.songs.size).toBe(50)
      expect(localAfter.arrangements.size).toBe(50)
      expect(localAfter.tags.size).toBe(8)
      expect(localAfter.songTags.size).toBe(50)
      expect(localAfter.setlists.size).toBe(10)
      expect(localAfter.setlistEntries.size).toBe(50)
    } finally {
      env.close()
    }
  })
})
