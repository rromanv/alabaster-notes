/**
 * Dev-only CLI & pure archive builders for Milestone D physical-device testing (PLAN.md §1.5).
 * Imports ONLY node:* and jszip so it runs cleanly under NodeNext / Node TS stripping.
 *
 * Usage: pnpm test-packs
 */
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import JSZip from 'jszip'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const CORPUS_DIR = join(ROOT, 'tests', 'fixtures', 'chordpro', 'public-domain')
const OUT_DIR = join(ROOT, '.test-packs')

const AMAZING_GRACE_KEY_D = `{title: Amazing Grace}
{artist: John Newton}
{composer: Traditional (New Britain)}
{key: D}
{tempo: 72}
{time: 3/4}
{meta: language en}
{copyright: Public Domain}

{comment: Acoustic arrangement in D (no capo)}

{start_of_verse: Verse 1}
A[D]mazing [D/F#]grace, how [Gadd9]sweet the [D]sound
That [D]saved a [Bm7]wretch like [A]me
I [D]once was [D7]lost, but [G]now am [D]found
Was [Bm7]blind, but [A/C#]now I [D]see
{end_of_verse}

{start_of_verse: Verse 2}
'Twas [D]grace that [D/F#]taught my [Gadd9]heart to [D]fear
And [D]grace my [Bm7]fears re[A]lieved
How [D]precious [D7]did that [G]grace ap[D]pear
The [Bm7]hour I [A7]first be[D]lieved
{end_of_verse}
`

const SANTO_KEY_C = `{title: ¡Santo! ¡Santo! ¡Santo!}
{artist: Reginald Heber (trad. Juan B. Cabrera)}
{composer: John Bacchus Dykes}
{key: C}
{tempo: 88}
{time: 4/4}
{meta: language es}
{copyright: Dominio público}

{comment: Arreglo acústico en Do (C)}

{start_of_verse: Estrofa 1}
¡[C]Santo! ¡[Am7]Santo! ¡[G]Santo! Se[C]ñor [F]Omnipo[C]tente,
[G]Siempre el labio [C]mío [Am]lo[G]ores te da[D7]rá;[G]
¡[C]Santo! ¡[Am7]Santo! ¡[G]Santo! Te a[C]doro [F]reveren[C]te,
[Am7]Dios en tres Per[F]sonas, ben[G7]dita Trini[C]dad.
{end_of_verse}
`

function deterministicUuid(prefixHex: number, index: number): string {
  const head = prefixHex.toString(16).padStart(8, '0')
  const tail = index.toString(16).padStart(12, '0')
  return `${head}-0000-4000-8000-${tail}`
}

async function readAppVersion(): Promise<string> {
  const raw = await readFile(join(ROOT, 'package.json'), 'utf8')
  const parsed = JSON.parse(raw) as { version?: string }
  return parsed.version ?? '0.5.1'
}

/** Mixed-format public-domain import ZIP (all 12 fixtures, no partial charts.json). */
export async function buildPublicDomainChartsZip(): Promise<Uint8Array> {
  const entries = (await readdir(CORPUS_DIR)).filter((name) => name !== 'SOURCES.md').sort()
  const zip = new JSZip()
  for (const name of entries) {
    const bytes = await readFile(join(CORPUS_DIR, name))
    zip.file(name, bytes, { createFolders: false })
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

/** Root-level `.chordpro`-only multi-arrangement pack paired 1:1 with `charts.json`. */
export async function buildManifestArrangementsZip(): Promise<Uint8Array> {
  const amazingG = await readFile(join(CORPUS_DIR, 'amazing-grace.chordpro'), 'utf8')
  const santoD = (await readFile(join(CORPUS_DIR, 'santo-santo-santo.chordpro'), 'utf8')).replace(
    /^\uFEFF/,
    '',
  )
  const holy = await readFile(join(CORPUS_DIR, 'holy-holy-holy.chordpro'), 'utf8')

  const files: readonly {
    readonly file: string
    readonly songIndex: number
    readonly songTitle: string
    readonly arrangementName: string
    readonly text: string
  }[] = [
    {
      file: 'amazing-grace-original.chordpro',
      songIndex: 0,
      songTitle: 'Amazing Grace',
      arrangementName: 'Original (G)',
      text: amazingG,
    },
    {
      file: 'amazing-grace-acoustic-d.chordpro',
      songIndex: 0,
      songTitle: 'Amazing Grace',
      arrangementName: 'Acoustic (D)',
      text: AMAZING_GRACE_KEY_D,
    },
    {
      file: 'santo-santo-santo-original.chordpro',
      songIndex: 1,
      songTitle: '¡Santo! ¡Santo! ¡Santo!',
      arrangementName: 'Original (D)',
      text: santoD,
    },
    {
      file: 'santo-santo-santo-acoustic-c.chordpro',
      songIndex: 1,
      songTitle: '¡Santo! ¡Santo! ¡Santo!',
      arrangementName: 'Acústico (C)',
      text: SANTO_KEY_C,
    },
    {
      file: 'holy-holy-holy.chordpro',
      songIndex: 2,
      songTitle: 'Holy, Holy, Holy',
      arrangementName: 'Original',
      text: holy,
    },
  ]

  const manifest = {
    format: 'alabaster-charts',
    schemaVersion: 1,
    kind: 'chordpro',
    entries: files.map(({ file, songIndex, songTitle, arrangementName }) => ({
      file,
      songIndex,
      songTitle,
      arrangementName,
    })),
  }

  const zip = new JSZip()
  zip.file('charts.json', JSON.stringify(manifest, null, 2), { createFolders: false })
  for (const item of files) {
    zip.file(item.file, item.text, { createFolders: false })
  }
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
}

export interface BuiltRepresentativeBackup {
  readonly bytes: Uint8Array
  readonly entryCount: number
  readonly manifestBytes: number
  readonly expandedBytes: number
}

const BACKUP_TAGS = [
  'Worship',
  'Adoración',
  'Hymns',
  'Acoustic',
  'Fast',
  'Slow',
  'Spanish',
  'Sunday',
] as const

const KEY_OVERRIDES = ['G', 'A', 'C', 'D', 'E', 'F', 'Bb', 'Em'] as const

/**
 * Valid C2 `alabaster-backup` v1 ZIP with `songCount` songs × 1 arrangement each (`songCount + 1`
 * entries, staying strictly within `BACKUP_ZIP_LIMITS`), deterministic UUIDs, ~2.5–3.5 KB charts,
 * 8 tags, songTags, and 10 setlists with 5 entries each.
 */
export async function buildRepresentativeBackupZip(
  songCount = 5000,
): Promise<BuiltRepresentativeBackup> {
  const appVersion = await readAppVersion()
  const baseTemplates = await Promise.all(
    [
      'amazing-grace.chordpro',
      'holy-holy-holy.chordpro',
      'joyful-joyful.chordpro',
      'santo-santo-santo.chordpro',
      'castillo-fuerte.chordpro',
    ].map(async (name) => {
      const raw = (await readFile(join(CORPUS_DIR, name), 'utf8')).replace(/^\uFEFF/, '')
      return `${raw}\n\n{start_of_verse: Reprise}\n${raw.slice(0, 1100)}\n{end_of_verse}\n`
    }),
  )

  const baseTs = 1_767_225_600_000
  const tags = BACKUP_TAGS.map((label, index) => ({
    id: deterministicUuid(0xd9000000, index + 1),
    label,
    updatedAt: baseTs + index,
  }))

  const songs = []
  const arrangements = []
  const songTags = []
  const zip = new JSZip()
  const encoder = new TextEncoder()
  let expandedBytes = 0
  let songTagCounter = 0

  for (let i = 1; i <= songCount; i += 1) {
    const songId = deterministicUuid(0xd5000000, i)
    const arrId = deterministicUuid(0xd6000000, i)
    const isSpanish = i % 3 === 0
    const title = isSpanish ? `Himno de Alabanza ${i}` : `Worship Hymn ${i}`
    const template = baseTemplates[i % baseTemplates.length] ?? ''
    const source = `{title: ${title}}\n{meta: language ${isSpanish ? 'es' : 'en'}}\n${template}`
    const chartPath = `charts/${arrId}.chordpro`

    songs.push({
      id: songId,
      title,
      alternateTitle: i % 10 === 0 ? `Alt Title ${i}` : null,
      language: isSpanish ? 'es' : 'en',
      notes: null,
      sourceReference: 'Public Domain Benchmark Pack',
      isFavorite: i % 25 === 0,
      isDraft: i <= Math.min(20, Math.floor(songCount / 10)),
      isArchived: false,
      updatedAt: baseTs + i,
    })

    arrangements.push({
      id: arrId,
      songId,
      name: 'Original',
      chart: chartPath,
      createdAt: baseTs + i,
      updatedAt: baseTs + i,
    })

    zip.file(chartPath, source, { createFolders: false })
    expandedBytes += encoder.encode(source).byteLength

    const primaryTag = tags[i % tags.length]
    if (primaryTag !== undefined) {
      songTagCounter += 1
      songTags.push({
        id: deterministicUuid(0xdb000000, songTagCounter),
        songId,
        tagId: primaryTag.id,
        updatedAt: baseTs + i,
      })
    }
  }

  const setlists = []
  const setlistEntries = []
  let entryCounter = 0
  const setlistCount = 10
  const entriesPerSetlist = Math.min(5, songCount)
  for (let s = 1; s <= setlistCount; s += 1) {
    const setlistId = deterministicUuid(0xd7000000, s)
    setlists.push({
      id: setlistId,
      name: `Sunday Service ${s}`,
      date: `2026-12-${String(Math.min(28, 10 + s)).padStart(2, '0')}`,
      notes: `Representative Milestone D setlist ${s}`,
      isArchived: false,
      updatedAt: baseTs + s,
    })
    for (let pos = 0; pos < entriesPerSetlist; pos += 1) {
      const targetIndex = ((s - 1) * entriesPerSetlist + pos) % songCount
      const targetArr = arrangements[targetIndex]
      const targetSong = songs[targetIndex]
      if (targetArr === undefined || targetSong === undefined) continue
      entryCounter += 1
      setlistEntries.push({
        id: deterministicUuid(0xd8000000, entryCounter),
        setlistId,
        position: pos,
        arrangementId: targetArr.id,
        missing: false,
        keyOverride: KEY_OVERRIDES[(s + pos) % KEY_OVERRIDES.length] ?? null,
        capoOverride: pos % 2 === 0 ? 2 : null,
        notes: pos === 0 ? 'Acoustic intro' : null,
        arrangementName: targetArr.name,
        songTitle: targetSong.title,
        updatedAt: baseTs + entryCounter,
      })
    }
  }

  const manifest = {
    format: 'alabaster-backup',
    schemaVersion: 1,
    exportedAt: '2026-12-09T00:00:00.000Z',
    appVersion,
    songs,
    arrangements,
    setlists,
    setlistEntries,
    tags,
    songTags,
    preferences: {},
    unresolvedEdits: [],
    openConflicts: [],
  }
  const manifestJson = JSON.stringify(manifest)
  const manifestBytes = encoder.encode(manifestJson).byteLength
  zip.file('backup.json', manifestJson, { createFolders: false })
  expandedBytes += manifestBytes

  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  return {
    bytes,
    entryCount: songCount + 1,
    manifestBytes,
    expandedBytes,
  }
}

async function main(): Promise<void> {
  await mkdir(OUT_DIR, { recursive: true })
  const [chartsZip, arrangementsZip, backup] = await Promise.all([
    buildPublicDomainChartsZip(),
    buildManifestArrangementsZip(),
    buildRepresentativeBackupZip(5000),
  ])
  const chartsPath = join(OUT_DIR, 'public-domain-charts.zip')
  const arrangementsPath = join(OUT_DIR, 'public-domain-arrangements.zip')
  const backupPath = join(OUT_DIR, 'representative-5000-backup.zip')
  await Promise.all([
    writeFile(chartsPath, chartsZip),
    writeFile(arrangementsPath, arrangementsZip),
    writeFile(backupPath, backup.bytes),
  ])
  process.stdout.write(
    `Generated test packs in ${OUT_DIR}:\n` +
      `- public-domain-charts.zip (${chartsZip.byteLength} bytes)\n` +
      `- public-domain-arrangements.zip (${arrangementsZip.byteLength} bytes)\n` +
      `- representative-5000-backup.zip (${backup.bytes.byteLength} bytes, ${backup.entryCount} entries, manifest ${backup.manifestBytes} bytes, expanded ${backup.expandedBytes} bytes)\n`,
  )
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main()
}
