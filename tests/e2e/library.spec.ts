import { readFile } from 'node:fs/promises'

import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

import { format, t } from '../../src/client/copy/en.ts'

import { AccessProxy, signedIn } from './support/access-proxy.ts'
import {
  ALICE_SONGS,
  enrollAlice,
  launch,
  newProfile,
  readDatabase,
  removeProfile,
  waitForShell,
  type AppSession,
} from './support/app.ts'
import { seriousAxeViolations } from './support/axe.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

/**
 * Slice B2 in a real browser (PLAN.md §11): enroll alice online, then do everything offline —
 * create, import, search, export, archive and delete — and check what was saved and handed over.
 */
const ALICE_LIBRARY = '20000000-0000-4000-8000-000000000001'

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

test.beforeAll(async () => {
  dev = await startWranglerDev({
    name: 'b2-library',
    env: 'production',
    assets: BUILD_A.dir,
    vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
    seeds: ['tests/fixtures/d1/seed-content.sql'],
  })
  proxy = await AccessProxy.start(dev.origin)
})

test.afterAll(async () => {
  await proxy.stop()
  await dev.stop()
})

test.beforeEach(async () => {
  proxy.mode = signedIn('alice')
  proxy.overrides = []
  proxy.faults = []
  profile = await newProfile()
})

test.afterEach(async () => {
  await session?.close()
  session = undefined
  await removeProfile(profile)
})

/** Enrolls alice online, then cuts the network: everything after runs offline. */
async function enrolledOffline(): Promise<Page> {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await session.context.setOffline(true)
  return page
}

async function outboxCount(page: Page): Promise<number | undefined> {
  return (await readDatabase(page, `alabaster-library-${ALICE_LIBRARY}`))?.counts.outbox
}

async function chooseSongAction(page: Page, label: string): Promise<void> {
  await page.getByTestId('song-more').click()
  await page.getByTestId('song-menu').getByRole('menuitem', { name: label }).click()
}

async function downloadFromSong(
  page: Page,
  label: string,
): Promise<{ name: string; bytes: Buffer }> {
  await chooseSongAction(page, label)
  const panel = page.getByTestId('export-panel')
  const save = panel.getByRole('button', { name: t('export.save') })
  const [file] = await Promise.all([page.waitForEvent('download'), save.click()])
  const path = await file.path()
  return { name: file.suggestedFilename(), bytes: await readFile(path) }
}

async function download(page: Page, label: string): Promise<{ name: string; bytes: Buffer }> {
  // The panel's button text changes once the file is ready; its label attribute doesn't.
  const panel = page.locator(`[data-testid="export-panel"][data-label="${label}"]`).first()
  await panel.getByRole('button', { name: label }).click()
  const save = panel.getByRole('button', { name: t('export.save') })
  const [file] = await Promise.all([page.waitForEvent('download'), save.click()])
  const path = await file.path()
  return { name: file.suggestedFilename(), bytes: await readFile(path) }
}

const BOM_CHART = Buffer.concat([
  Buffer.from([0xef, 0xbb, 0xbf]),
  Buffer.from(
    '{title: Ñandutí del Alba}\r\n{key: G}\r\n[G]Te doy mi co[C]razón ñandutí\r\n',
    'utf8',
  ),
])

test('B2-1. offline: create, import, search, export, archive and delete, all saved on this device', async () => {
  const page = await enrolledOffline()

  // Create a song offline.
  await page
    .getByRole('link', { name: t('action.newSong') })
    .first()
    .click()
  await page.locator('input[name="title"]').fill('Canción Nueva')
  await page.locator('input[name="tempo"]').fill('90')
  expect(await seriousAxeViolations(page, 'song form')).toEqual([])
  await page.getByRole('button', { name: t('action.save') }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Canción Nueva' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('heading', { level: 1, name: 'Canción Nueva' })).toBeVisible()
  expect(await seriousAxeViolations(page, 'song screen')).toEqual([])

  // Import several files at once; two are rejected by name.
  await page.goto(`${proxy.origin}/import`)
  await page.getByTestId('import-files').setInputFiles([
    { name: 'nanduti.chordpro', mimeType: 'text/plain', buffer: BOM_CHART },
    {
      name: 'gracia.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('Verse 1:\nG     C\nGracia sublime\n'),
    },
    {
      name: 'alba.onsong',
      mimeType: 'text/plain',
      buffer: Buffer.from('Title: Alba Serena\nKey: D\n\nVerse 1:\n[D]Alba serena\n'),
    },
    { name: 'scan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    { name: 'broken.txt', mimeType: 'text/plain', buffer: Buffer.from([0xc3, 0x28]) },
  ])
  await expect(page.getByTestId('import-card')).toHaveCount(3)
  await expect(page.getByTestId('import-rejected').locator('li')).toHaveCount(2)
  expect(await seriousAxeViolations(page, 'import review')).toEqual([])
  await page.getByTestId('import-commit').click()
  await expect(page.getByTestId('import-done')).toContainText(
    format('import.done.other', { count: 3 }),
  )

  // Search finds the imported chart by an accent-free lyric.
  await page.goto(`${proxy.origin}/library`)
  await page.getByTestId('library-search').fill('nanduti')
  await expect(page.getByTestId('song-row')).toHaveCount(1)
  expect(await seriousAxeViolations(page, 'library')).toEqual([])

  // Export it: the ChordPro file is the original bytes, BOM and CRLF included.
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await expect(page.getByRole('heading', { level: 1, name: 'Ñandutí del Alba' })).toBeVisible()
  const chordpro = await downloadFromSong(page, t('export.chordpro'))
  expect(chordpro.name).toBe('Ñandutí del Alba.chordpro')
  expect(chordpro.bytes.equals(BOM_CHART)).toBe(true)
  const text = await downloadFromSong(page, t('export.plainText'))
  // `co[C]razón`: the C sits over the r, column 12.
  expect(text.bytes.toString('utf8')).toContain(`G${' '.repeat(11)}C\nTe doy mi corazón ñandutí`)

  // Archive, restore, delete — each confirmed where it should be.
  await chooseSongAction(page, t('action.archive'))
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.archive') })
    .click()
  await expect(page.getByTestId('song-status')).toHaveText(t('song.archived'))
  await chooseSongAction(page, t('action.restore'))
  await expect(page.getByTestId('song-status')).toHaveText(t('song.finished'))
  await chooseSongAction(page, t('action.deleteSong'))
  await page
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.deleteSong') })
    .click()
  await expect(page).toHaveURL(/\/library/)
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS + 3 }),
  )

  // Every change waits in the outbox for sync (C3).
  expect(await outboxCount(page)).toBeGreaterThan(0)
  expect(await session?.violations()).toEqual([])
})

test('B2-2. offline: a batch ZIP of chart files, and the licenses page', async () => {
  const page = await enrolledOffline()
  await page.getByRole('button', { name: t('library.select') }).click()
  await page
    .getByRole('button', { name: format('library.selectAll', { count: ALICE_SONGS }) })
    .click()
  const zip = await download(page, t('export.chordpro'))
  expect(zip.name).toMatch(/^alabaster-charts-\d{4}-\d{2}-\d{2}\.zip$/)
  const archive = await JSZip.loadAsync(zip.bytes)
  const names = Object.keys(archive.files)
  const chartNames = names.filter((name) => name.endsWith('.chordpro'))
  expect(chartNames.length).toBe(ALICE_SONGS)
  expect(names).toContain('charts.json')
  expect(names.length).toBe(ALICE_SONGS + 1)
  const manifestText = await archive.file('charts.json')?.async('string')
  expect(manifestText).toBeDefined()
  const parsedManifest = JSON.parse(manifestText ?? '') as {
    format: string
    schemaVersion: number
    entries: unknown[]
  }
  expect(parsedManifest.format).toBe('alabaster-charts')
  expect(parsedManifest.schemaVersion).toBe(1)
  expect(parsedManifest.entries.length).toBe(ALICE_SONGS)

  await page.goto(`${proxy.origin}/settings`)
  await page.getByTestId('notices').getByRole('link', { name: 'dexie 4.4.7 · Apache-2.0' }).click()
  await expect(page.getByTestId('license-text').first()).toContainText('Apache License')
  expect(await seriousAxeViolations(page, 'license')).toEqual([])
  expect(await session?.violations()).toEqual([])
})

test('B2-3. a cold relaunch offline: import, edit, search and a first ZIP, all from the device', async () => {
  // Enroll online, let the service worker take everything, then quit.
  session = await launch(profile)
  await enrollAlice(session.page, proxy.origin)
  await session.close()

  // Start again with no network at all: the whole songbook is still on the device.
  session = await launch(profile, { offline: true })
  const { page } = session
  await page.goto(`${proxy.origin}/library`)
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS }),
  )
  await page.goto(`${proxy.origin}/import`)
  await page.getByTestId('import-paste').fill('{title: Relaunch Song}\n[G]Sung after relunch')
  await page.getByRole('button', { name: t('action.reviewPaste') }).click()
  // Fix the typo in the card's text box, then import straight away.
  await page.getByRole('button', { name: t('action.editChartText') }).click()
  await page
    .getByTestId('import-card')
    .locator('textarea')
    .fill('{title: Relaunch Song}\n[G]Sung after relaunch')
  await page.getByTestId('import-commit').click()
  await expect(page.getByTestId('import-done')).toContainText(t('import.done.one'))

  await page.getByTestId('import-done').getByRole('link', { name: 'Relaunch Song' }).click()
  await chooseSongAction(page, t('action.editDetails'))
  await page.locator('input[name="tempo"]').fill('88')
  await page.getByRole('button', { name: t('action.save') }).click()
  await expect(page.getByRole('heading', { level: 1, name: 'Relaunch Song' })).toBeVisible()

  await page.goto(`${proxy.origin}/library`)
  await page.getByTestId('library-search').fill('relaunch')
  await expect(page.getByTestId('song-row')).toHaveCount(1)

  // The ZIP module loads for the first time here, offline.
  await page.getByRole('button', { name: t('library.select') }).click()
  await page.getByRole('button', { name: format('library.selectAll', { count: 1 }) }).click()
  const zip = await download(page, t('export.chordpro'))
  const archive = await JSZip.loadAsync(zip.bytes)
  const [entry] = Object.values(archive.files)
  expect(await entry?.async('string')).toBe(
    '{title: Relaunch Song}\n{tempo: 88}\n[G]Sung after relaunch',
  )
  expect(await session.violations()).toEqual([])
})

test('B2-4. two tabs: a song deleted in one keeps the other tab’s edits, with Export a Copy', async () => {
  const page = await enrolledOffline()
  await page.getByTestId('song-row').first().getByRole('link').first().click()
  await expect(page).toHaveURL(/\/songs\/[^/]+$/)
  const songUrl = page.url()
  await chooseSongAction(page, t('action.editDetails'))
  await page.locator('input[name="alternateTitle"]').fill('Kept in this tab')

  const other = await session?.context.newPage()
  if (other === undefined) throw new Error('no second tab')
  await other.goto(songUrl)
  await chooseSongAction(other, t('action.deleteSong'))
  await other
    .getByTestId('confirm-dialog')
    .getByRole('button', { name: t('action.deleteSong') })
    .click()
  await expect(other).toHaveURL(/\/library/)

  await expect(page.getByTestId('deleted-elsewhere')).toBeVisible()
  await expect(page.locator('input[name="alternateTitle"]')).toHaveValue('Kept in this tab')
  await expect(page.getByRole('button', { name: t('action.save') })).toBeDisabled()
  const copy = page.getByTestId('deleted-elsewhere').getByRole('button', {
    name: t('action.exportCopy'),
  })
  const [file] = await Promise.all([page.waitForEvent('download'), copy.click()])
  expect(file.suggestedFilename()).toMatch(/\.txt$/)
  await other.close()
})

test('B2-5. the switch warning counts a real edit, and offers Export Songs First', async () => {
  session = await launch(profile)
  let { page } = session
  await page.goto(`${proxy.origin}/library`)
  await waitForShell(page, 'verified')
  await expect(page.getByTestId('song-count')).toHaveText(
    format('library.count.other', { count: ALICE_SONGS }),
    { timeout: 30_000 },
  )
  // A real edit through the app: favorite the first song.
  await page.getByTestId('song-row').first().locator('[aria-pressed]').click()
  await expect(page.getByTestId('song-row').first().locator('[aria-pressed]')).toHaveAttribute(
    'aria-pressed',
    'true',
  )
  expect(await outboxCount(page)).toBe(1)
  await session.close()

  proxy.mode = signedIn('bob')
  session = await launch(profile)
  page = session.page
  await page.goto(`${proxy.origin}/settings`)
  const notice = page.getByTestId('account-notice')
  await notice
    .getByRole('button', { name: format('account.switchAction', { current: 'bob@example.test' }) })
    .click()
  const dialog = page.getByTestId('switch-dialog')
  await expect(dialog).toContainText(
    format('account.switch.unsynced', { owner: 'alice@example.test' }),
  )
  await expect(dialog.getByRole('button', { name: t('export.songsFirst') })).toBeVisible()
  await dialog.getByRole('button', { name: t('action.cancel') }).click()
  await expect(page.getByTestId('account-owner')).toHaveText(
    format('account.owner', { email: 'alice@example.test' }),
  )
})

test('B2-6. a chord in the middle of a word keeps the whole word on one baseline', async () => {
  const page = await enrolledOffline()
  await page.goto(`${proxy.origin}/import`)
  await page
    .getByTestId('import-paste')
    .fill('{title: Vamos A Cantar}\nC[Bb]antamos   par[G#]a exaltar   tu no[D#]mbre')
  await page.getByRole('button', { name: t('action.reviewPaste') }).click()
  await page.getByTestId('import-commit').click()
  await page.getByTestId('import-done').getByRole('link', { name: 'Vamos A Cantar' }).click()

  // A piece of a word with no chord above it ("C", "par", "no") sat higher than the rest.
  await expect(page.getByRole('heading', { level: 1, name: 'Vamos A Cantar' })).toBeVisible()
  const line = page.getByTestId('chart-lyrics').first()
  await expect(line.getByTestId('chart-text')).toHaveCount(8)
  const tops = await line
    .getByTestId('chart-text')
    .evaluateAll((pieces) =>
      pieces.map((piece) => [piece.textContent, piece.getBoundingClientRect().top] as const),
    )
  expect(tops.map(([text]) => text)).toEqual([
    'C',
    'antamos',
    'par',
    'a',
    'exaltar',
    'tu',
    'no',
    'mbre',
  ])
  expect(new Set(tops.map(([, top]) => top)).size).toBe(1)
})
