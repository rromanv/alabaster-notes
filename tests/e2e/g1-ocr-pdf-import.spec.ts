import { expect, test, type Page } from '@playwright/test'
import JSZip from 'jszip'

import { t as tEn } from '../../src/client/copy/en.ts'
import { t as tEs } from '../../src/client/copy/es.ts'

import { AccessProxy, OUTAGE, signedIn } from './support/access-proxy.ts'
import {
  ALICE_SONGS,
  enrollAlice,
  launch,
  newProfile,
  openSettings,
  removeProfile,
  type AppSession,
} from './support/app.ts'
import { auditCaches } from './support/cache-audit.ts'
import { BUILD_A } from './support/builds.ts'
import { startWranglerDev, type WranglerDev } from './support/wrangler-dev.ts'

let dev: WranglerDev
let proxy: AccessProxy
let profile: string
let session: AppSession | undefined

// An import may sync before its browser closes. Each profile needs its own seeded server too.
test.beforeEach(async () => {
  dev = await startWranglerDev({
    name: 'g1-ocr',
    env: 'production',
    assets: BUILD_A.dir,
    vars: { ENVIRONMENT: 'local', ALLOW_MOCK_AUTH: 'true' },
    seeds: ['tests/fixtures/d1/seed-content.sql'],
  })
  proxy = await AccessProxy.start(dev.origin)
  proxy.mode = signedIn('alice')
  profile = await newProfile()
})

test.afterEach(async () => {
  try {
    await session?.close()
    session = undefined
    await removeProfile(profile)
  } finally {
    await proxy.stop()
    await dev.stop()
  }
})

/** Builds a valid minimal PDF-1.4 document with selectable chords-over-lyrics text. */
function buildSelectableChordPdf(): Buffer {
  const contentStream = [
    'BT',
    '/F1 14 Tf',
    '1 0 0 1 72 720 Tm (Key: G) Tj',
    '1 0 0 1 72 680 Tm (Verse 1) Tj',
    '1 0 0 1 72 650 Tm (G              C) Tj',
    '1 0 0 1 72 632 Tm (Amazing grace how sweet) Tj',
    'ET',
  ].join('\n')
  return buildSelectablePdf(contentStream)
}

function buildSelectablePdf(contentStream: string): Buffer {
  const streamBytes = Buffer.from(contentStream, 'utf8')

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>\nendobj\n',
    `5 0 obj\n<< /Length ${streamBytes.byteLength} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ]

  return pdfObjects(objects)
}

function pdfObjects(objects: string[]): Buffer {
  let pdf = '%PDF-1.4\n'
  const offsets: number[] = [0]
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'))
    pdf += obj
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= objects.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  return Buffer.from(pdf, 'utf8')
}

// Standard ITU-T T.4 Group 3 1D Huffman tables for encoding a real CCITT scanned PDF fixture (AM5).
const WHITE_TERM: readonly string[] = [
  '00110101',
  '000111',
  '0111',
  '1000',
  '1011',
  '1100',
  '1110',
  '1111',
  '10011',
  '10100',
  '00111',
  '01000',
  '001000',
  '000011',
  '110100',
  '110101',
  '101010',
  '101011',
  '0100111',
  '0001100',
  '0001000',
  '0010111',
  '0000011',
  '0000100',
  '0101000',
  '0101011',
  '0010011',
  '0100100',
  '0011000',
  '00000010',
  '00000011',
  '00011010',
  '00011011',
  '00010010',
  '00010011',
  '00010100',
  '00010101',
  '00010110',
  '00010111',
  '00101000',
  '00101001',
  '00101010',
  '00101011',
  '00101100',
  '00101101',
  '00000100',
  '00000101',
  '00001010',
  '00001011',
  '01010010',
  '01010011',
  '01010100',
  '01010101',
  '00100100',
  '00100101',
  '01011000',
  '01011001',
  '01011010',
  '01011011',
  '01001010',
  '01001011',
  '00110010',
  '00110011',
  '00110100',
]
const BLACK_TERM: readonly string[] = [
  '0000110111',
  '010',
  '11',
  '10',
  '011',
  '0011',
  '0010',
  '00011',
  '000101',
  '000100',
  '0000100',
  '0000101',
  '0000111',
  '00000100',
  '00000111',
  '000011000',
  '0000010111',
  '0000011000',
  '0000001000',
  '00001100111',
  '00001101000',
  '00001101100',
  '00000110111',
  '00000101000',
  '00000010111',
  '00000011000',
  '000011001010',
  '000011001011',
  '000011001100',
  '000011001101',
  '000001101000',
  '000001101001',
  '000001101010',
  '000001101011',
  '000011010010',
  '000011010011',
  '000011010100',
  '000011010101',
  '000011010110',
  '000011010111',
  '000001101100',
  '000001101101',
  '000011011010',
  '000011011011',
  '000001010100',
  '000001010101',
  '000001010110',
  '000001010111',
  '000001100100',
  '000001100101',
  '000001010010',
  '000001010011',
  '000000100100',
  '000000110111',
  '000000111000',
  '000000100111',
  '000000101000',
  '000001011000',
  '000001011001',
  '000000101011',
  '000000101100',
  '000001011010',
  '000001100110',
  '000001100111',
]
const WHITE_MAKEUP: Readonly<Record<number, string>> = {
  64: '11011',
  128: '10010',
  192: '010111',
  256: '0110111',
  320: '00110110',
  384: '00110111',
  448: '01100100',
  512: '01100101',
  576: '01101000',
  640: '01100111',
  704: '011001100',
  768: '011001101',
  832: '011010010',
  896: '011010011',
  960: '011010100',
  1024: '011010101',
}
const BLACK_MAKEUP: Readonly<Record<number, string>> = {
  64: '0000001111',
  128: '000011001000',
  192: '000011001001',
  256: '000001011011',
  320: '000000110011',
  384: '000000110100',
  448: '000000110101',
  512: '0000001101100',
  576: '0000001101101',
  640: '0000001001010',
  704: '0000001001011',
  768: '0000001001100',
  832: '0000001001101',
  896: '0000001110010',
  960: '0000001110011',
  1024: '0000001110100',
}

function encodeCcittG31D(monoRows: readonly Uint8Array[], width: number): Buffer {
  const bytes: number[] = []
  let acc = 0
  let bitCount = 0
  const pushBits = (bits: string): void => {
    for (let i = 0; i < bits.length; i += 1) {
      acc = (acc << 1) | (bits[i] === '1' ? 1 : 0)
      bitCount += 1
      if (bitCount === 8) {
        bytes.push(acc)
        acc = 0
        bitCount = 0
      }
    }
  }
  const emitRun = (len: number, isBlack: boolean): void => {
    let rem = len
    const makeup = isBlack ? BLACK_MAKEUP : WHITE_MAKEUP
    const term = isBlack ? BLACK_TERM : WHITE_TERM
    while (rem >= 64) {
      const step = Math.min(1024, Math.floor(rem / 64) * 64)
      pushBits(makeup[step] ?? '')
      rem -= step
    }
    pushBits(term[rem] ?? '')
  }

  for (const row of monoRows) {
    let x = 0
    let expectingBlack = false
    while (x < width) {
      let run = 0
      const target = expectingBlack ? 1 : 0
      while (x + run < width && row[x + run] === target) run += 1
      emitRun(run, expectingBlack)
      x += run
      expectingBlack = !expectingBlack
    }
    // Byte-align each scanline (EncodedByteAlign true).
    if (bitCount > 0) {
      bytes.push(acc << (8 - bitCount))
      acc = 0
      bitCount = 0
    }
  }
  return Buffer.from(bytes)
}

/** Builds a valid scanned PDF containing ONLY a /CCITTFaxDecode bi-level image XObject (triggers jbig2.wasm). */
function buildCcittScannedPdf(
  monoRows: readonly Uint8Array[],
  width: number,
  height: number,
): Buffer {
  const ccitt = encodeCcittG31D(monoRows, width)
  const drawCmd = Buffer.from(`q\n${width} 0 0 ${height} 0 0 cm\n/Im0 Do\nQ\n`, 'utf8')

  const headObjs = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'utf8'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'utf8'),
    Buffer.from(
      `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`,
      'utf8',
    ),
    Buffer.concat([
      Buffer.from(
        `4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /K 0 /Columns ${width} /Rows ${height} /BlackIs1 true /EncodedByteAlign true >> /Length ${ccitt.byteLength} >>\nstream\n`,
        'utf8',
      ),
      ccitt,
      Buffer.from('\nendstream\nendobj\n', 'utf8'),
    ]),
    Buffer.concat([
      Buffer.from(`5 0 obj\n<< /Length ${drawCmd.byteLength} >>\nstream\n`, 'utf8'),
      drawCmd,
      Buffer.from('\nendstream\nendobj\n', 'utf8'),
    ]),
  ]

  const header = Buffer.from('%PDF-1.4\n', 'utf8')
  const parts: Buffer[] = [header]
  const offsets: number[] = [0]
  let cursor = header.byteLength
  for (const obj of headObjs) {
    offsets.push(cursor)
    parts.push(obj)
    cursor += obj.byteLength
  }
  const xrefPos = cursor
  let trailer = `xref\n0 ${headObjs.length + 1}\n0000000000 65535 f \n`
  for (let i = 1; i <= headObjs.length; i += 1) {
    trailer += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  }
  trailer += `trailer\n<< /Size ${headObjs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  parts.push(Buffer.from(trailer, 'utf8'))
  return Buffer.concat(parts)
}

/** Renders crisp printed chords-over-lyrics onto a browser Canvas and returns PNG + monochrome rows. */
async function renderChartFixture(
  page: Page,
  lines: readonly string[],
): Promise<{ png: Buffer; monoRows: Uint8Array[]; width: number; height: number }> {
  const result = await page.evaluate(async (textLines) => {
    const width = 768
    const height = 260
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d')
    if (ctx === null) throw new Error('missing 2d context')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, width, height)
    ctx.fillStyle = '#000000'
    ctx.font = 'bold 34px "Liberation Mono", "DejaVu Sans Mono", monospace'
    ctx.textBaseline = 'top'
    let y = 32
    for (const line of textLines) {
      ctx.fillText(line, 40, y)
      y += 48
    }
    const imgData = ctx.getImageData(0, 0, width, height).data
    const rows: number[][] = []
    for (let row = 0; row < height; row += 1) {
      const bits: number[] = []
      for (let col = 0; col < width; col += 1) {
        const idx = (row * width + col) * 4
        const lum = imgData[idx] ?? 255
        bits.push(lum < 128 ? 1 : 0)
      }
      rows.push(bits)
    }
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => {
        if (b === null) reject(new Error('toBlob returned null'))
        else resolve(b)
      }, 'image/png')
    })
    const pngBytes = [...new Uint8Array(await blob.arrayBuffer())]
    return { pngBytes, rows, width, height }
  }, lines)

  return {
    png: Buffer.from(result.pngBytes),
    monoRows: result.rows.map((r) => Uint8Array.from(r)),
    width: result.width,
    height: result.height,
  }
}

async function openImport(page: Page): Promise<void> {
  await page.getByRole('link', { name: tEn('action.importCharts') }).click()
  await expect(page.getByTestId('scan-import-panel')).toBeVisible()
}

const readerPath = (path: string): boolean => /^\/ocr\/(?:core|lang)-/.test(path)

for (const locale of ['en', 'es'] as const) {
  const copy = locale === 'es' ? tEs : tEn

  async function openLocalizedImport(page: Page): Promise<void> {
    await enrollAlice(page, proxy.origin)
    if (locale === 'es') {
      await openSettings(page)
      await page.getByTestId('settings-language-es').click()
      await expect(page.locator('html')).toHaveAttribute('lang', 'es')
    }
    await page.goto(`${proxy.origin}/import`)
    await page.setViewportSize({ width: 390, height: 844 })
  }

  test(`@webkit #66 ${locale}: filtered picker returns after an approved transfer`, async () => {
    session = await launch(profile)
    const { page } = session
    await openLocalizedImport(page)
    const picker = page.getByTestId('import-scan-files')
    const paste = page.getByTestId('import-paste')
    await paste.fill('Unfinished label')
    const pdf = {
      name: 'prior.pdf',
      mimeType: 'application/pdf',
      buffer: buildSelectablePdf('BT /F1 12 Tf 72 730 Td (Office inventory labels) Tj ET'),
    }
    await picker.setInputFiles(pdf)
    await page.getByTestId('scan-item-review-btn').click()
    await page.getByTestId('scan-review-textarea').fill('Corrected inventory label')
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('scan-review-dialog')).toBeHidden()
    const fixture = await renderChartFixture(page, ['Order 23', 'Office inventory'])
    await picker.setInputFiles({ name: 'active.png', mimeType: 'image/png', buffer: fixture.png })
    await expect(page.getByTestId('scan-item-waiting-assets')).toContainText('active.png')
    expect(proxy.requests(readerPath)).toEqual([])

    // Pause the first recognition read, not the picker handler or the transfer itself.
    await page.evaluate(() => {
      window.FileReader = class extends FileReader {
        override readAsArrayBuffer(blob: Blob) {
          if (blob.type !== 'image/png') {
            super.readAsArrayBuffer(blob)
            return
          }
          document.documentElement.dataset.read = 'pending'
          window.addEventListener(
            'finish-read',
            () => {
              super.readAsArrayBuffer(blob)
            },
            { once: true },
          )
        }
      }
    })
    const zip = new JSZip()
    zip.file('box.txt', 'Box 42')
    const retry = { ...pdf, name: 'retry.pdf' }
    const held = new Promise<void>((resolve) => {
      proxy.hold((path) => {
        if (!path.endsWith('.traineddata.gz')) return false
        resolve()
        return true
      })
    })
    try {
      await page.getByTestId('scan-download-confirm').click()
      await held
      const chooser = page.waitForEvent('filechooser')
      await page.getByTestId('import-scan-files-btn').click()
      const selection = await chooser
      proxy.release()
      await expect(page.locator('html')).toHaveAttribute('data-read', 'pending', { timeout: 30000 })
      await expect(page.getByTestId('scan-item-processing')).toContainText('active.png')
      await expect(page.getByTestId('import-scan-files-btn')).toBeDisabled()
      await expect(picker).toBeEnabled()
      await selection.setFiles([
        { name: 'loose.txt', mimeType: 'text/plain', buffer: Buffer.from('Order 41') },
        retry,
        { name: 'label.bin', mimeType: 'application/octet-stream', buffer: Buffer.from('label') },
        {
          name: 'boxes.zip',
          mimeType: 'application/zip',
          buffer: await zip.generateAsync({ type: 'nodebuffer' }),
        },
      ])
      const busy = page.getByTestId('import-scan-notice')
      await expect(busy).toHaveText(copy('import.route.busy'))
      await expect(busy).toHaveAttribute('role', 'status')
      await expect(busy).toBeFocused()
      await expect(page.getByTestId('import-card').locator('h2')).toHaveText([
        'loose.txt',
        'boxes.zip / box.txt',
      ])
      await expect(page.getByTestId('import-rejected').locator('li')).toHaveText([/label\.bin/])
      await expect(page.getByTestId('scan-queue')).not.toContainText(retry.name)
      await expect(page.getByTestId('scan-item-processing')).toContainText('active.png')
      await expect(paste).toHaveValue('Unfinished label')
      await page.getByTestId('scan-cancel-btn').click()
    } finally {
      proxy.release()
      await page.evaluate(() => window.dispatchEvent(new Event('finish-read')))
    }
    await expect(picker).toBeEnabled()
    await picker.setInputFiles(retry)
    await expect(page.getByTestId('import-scan-notice')).toBeEmpty()
    await expect(page.getByTestId('scan-item-ready')).toHaveCount(2)
    await expect(page.getByTestId('scan-queue')).toContainText(retry.name)
    await page
      .getByTestId('scan-item-ready')
      .filter({ hasText: pdf.name })
      .getByTestId('scan-item-review-btn')
      .click()
    await expect(page.getByTestId('scan-review-textarea')).toHaveValue('Corrected inventory label')
  })

  test(`@webkit #66 ${locale}: keyboard, denied capture, mixed picks and offline PDF retry`, async () => {
    session = await launch(profile)
    const { page, context } = session
    await openLocalizedImport(page)
    const files = page.getByTestId('import-files')
    const camera = page.getByTestId('import-scan-camera')
    const capture = page.getByTestId('import-scan-camera-btn')
    const paste = page.getByTestId('import-paste')
    const scans = page.getByTestId('import-scan-files')
    const notice = page.getByTestId('import-scan-notice')
    await expect(files).toHaveAccessibleName(copy('import.filesLabel'))
    await expect(files).not.toHaveAttribute('accept')
    await expect(files).toHaveAttribute('multiple')
    await expect(camera).toHaveAttribute('capture', 'environment')
    await expect(camera).toHaveAttribute('accept', 'image/*')
    await expect(capture).toHaveAccessibleName(copy('import.scan.takePhoto'))
    await expect(scans).toHaveAttribute('accept', 'image/*,.pdf')
    await page.getByRole('button', { name: copy('import.pasteAction'), exact: true }).press('Enter')
    await expect(paste).toBeFocused()
    await paste.fill('Retain inventory label')

    // Native pickers can fail synchronously, emit cancel, or return nothing. No device access.
    await camera.evaluate((input) => {
      Object.defineProperty(input, 'click', {
        configurable: true,
        value: () => {
          throw new DOMException('Denied', 'NotAllowedError')
        },
      })
    })
    await capture.press('Enter')
    await expect(files).toBeFocused()
    await expect(page.locator('#camera-fallback')).toHaveText(copy('import.cameraFallback'))
    await camera.evaluate((input) => Reflect.deleteProperty(input, 'click'))
    await capture.focus()
    await camera.dispatchEvent('cancel')
    await expect(files).toBeFocused()
    await expect(paste).toHaveValue('Retain inventory label')

    const documentFile = {
      name: 'inventory.PDF',
      mimeType: 'application/pdf',
      buffer: buildSelectablePdf('BT /F1 18 Tf 72 690 Td (Warehouse inventory labels) Tj ET'),
    }
    const ready = page.getByTestId('scan-item-ready')
    const cards = page.getByTestId('import-card')
    const worker = (path: string) => path.endsWith('/pdf.worker.min.mjs')
    const readerRequests: string[] = []
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (readerPath(path)) readerRequests.push(path)
    })
    // Also deny the worker at the proxy: a service worker may have its own network context.
    proxy.overrides = [{ match: worker, mode: OUTAGE }]
    try {
      await context.setOffline(true)
      await files.setInputFiles([
        documentFile,
        { name: 'labels.txt', mimeType: 'text/plain', buffer: Buffer.from('Order number 12') },
        {
          name: 'unknown.bin',
          mimeType: 'application/octet-stream',
          buffer: Buffer.from('sample'),
        },
      ])
      await expect(notice).toHaveText(copy('import.route.mixed'))
      await expect(notice).toBeFocused()
      await expect(page.locator('#camera-fallback')).toBeEmpty()
      await expect(cards).toHaveCount(1)
      await expect(page.getByTestId('import-rejected').locator('li')).toHaveText([/unknown\.bin/])
      await expect(page.getByTestId('scan-item-failed')).toContainText(
        copy('import.scan.error.pdfLoad'),
      )
      await page.getByTestId('scan-item-discard-btn').click()
    } finally {
      proxy.overrides = []
      await context.setOffline(false)
    }
    // Prime only the PDF reader online, then repeat the same pick offline.
    await files.setInputFiles(documentFile)
    await expect(notice).toHaveText(copy('import.route.scans'))
    await expect(ready).toContainText(copy('import.scan.source.pdfText'))
    await expect(ready).toContainText(documentFile.name)
    await ready.getByTestId('scan-item-discard-btn').click()
    await context.setOffline(true)
    await files.setInputFiles(documentFile)
    await expect(ready).toContainText(copy('import.scan.source.pdfText'))
    await expect(scans).toBeEnabled()
    await scans.setInputFiles({
      name: 'box.onsong',
      mimeType: '',
      buffer: Buffer.from('Title: Box 24\n\nLabel 24'),
    })
    const charts = page.getByTestId('import-chart-notice')
    await expect(charts).toHaveText(copy('import.route.charts'))
    await expect(charts).toBeFocused()
    await expect(cards).toHaveCount(2)
    await expect(ready).toHaveCount(1)
    await expect(paste).toHaveValue('Retain inventory label')
    const photo = await renderChartFixture(page, ['Inventory 23', 'Box 42'])
    await camera.setInputFiles({ name: 'box.png', mimeType: 'image/png', buffer: photo.png })
    await expect(notice).toBeFocused()
    await expect(page.getByTestId('scan-item-waiting-assets')).toContainText('box.png')
    await expect(page.getByTestId('scan-download-confirm')).toBeEnabled()
    await page.getByTestId('scan-download-cancel').click()
    await expect(ready).toHaveCount(1)
    await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '1')
    await expect(cards).toHaveCount(2)
    await files.setInputFiles([
      ...Array.from({ length: 25 }, (_, index) => ({
        name: `label-${index}.bin`,
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('label'),
      })),
      { name: 'list.csv', mimeType: 'text/csv', buffer: Buffer.from('header') },
      { name: 'export.html', mimeType: 'text/html', buffer: Buffer.from('header') },
    ])
    const summary = page.getByTestId('import-rejected').locator('li').last()
    await expect(summary).toContainText(copy('setlists.import'))
    await expect(summary).toContainText(copy('nav.setlists'))
    await expect(summary).toContainText('2')
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(readerRequests).toEqual([])
    expect(proxy.requests(readerPath)).toEqual([])
    expect(
      proxy.log.filter(({ path, method }) => path.startsWith('/ocr/') && method !== 'GET'),
    ).toEqual([])
  })
}

function officePdf(): Buffer {
  const content =
    'q /State gs 0.3 g 20 20 90 20 re f Q BT /F1 13 Tf 10 120 Td (Office inventory 42) Tj ET'
  const sheet =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 240 160] /Resources << /Font << /F1 5 0 R >> /ExtGState << /State << /TR 6 0 R >> >> /XObject << /Stamp 8 0 R >> >> /Contents 7 0 R >>'
  const stream = content + ' q 8 0 0 8 5 5 cm /Stamp Do Q'
  return pdfObjects(
    [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 2 /Kids [3 0 R 4 0 R] >>',
      sheet,
      sheet,
      '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
      '<< /FunctionType 2 /Domain [0 1] /C0 [1] /C1 [0] /N 1 >>',
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
      '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /SMask 9 0 R /Length 1 >>\nstream\nX\nendstream',
      '<< /Type /XObject /Subtype /Image /Width 2 /Height 2 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 4 >>\nstream\nZZZZ\nendstream',
    ].map((object, index) => `${index + 1} 0 obj\n${object}\nendobj\n`),
  )
}

test('@webkit #50 releases only the failed PDF resources on crash, cancel and retry', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  const picker = page.getByTestId('import-scan-files')
  const sample = { name: 'inventory.pdf', mimeType: 'application/pdf', buffer: officePdf() }
  const panel = page.getByTestId('scan-import-panel')
  const baseline = await page.evaluate(() => {
    const root = document.documentElement.dataset
    const face = new FontFace('unrelated', 'local(Arial)')
    document.fonts.add(face)
    const filter = document.createElementNS('http://www.w3.org/2000/svg', 'filter')
    document.body.append(filter)
    const measure = () => [
      document.fonts.size,
      document.querySelectorAll('filter').length,
      Number(document.fonts.has(face) && filter.isConnected),
    ]
    const base = measure()
    window.Worker = class extends Worker {
      override postMessage(packet: unknown, options?: StructuredSerializeOptions | Transferable[]) {
        if (
          typeof packet === 'object' &&
          packet !== null &&
          'action' in packet &&
          packet.action === 'GetTextContent' &&
          root.fault
        ) {
          this.pages++
          if (this.pages === 2) {
            root.rendered = JSON.stringify(measure())
            // WebKit suppresses all error dispatches after native termination.
            if (root.fault === 'crash') this.dispatchEvent(new Event('error'))
            super.terminate()
            return
          }
        }
        super.postMessage(packet, Array.isArray(options) ? { transfer: options } : options)
      }
      pages = 0
      override terminate() {
        super.terminate()
        root.cleaned = String(Number(root.cleaned ?? 0) + 1)
      }
    }
    window.addEventListener('measure-pdf', () => {
      root.counts = JSON.stringify(measure())
    })
    return base
  })
  const resources = () =>
    page.evaluate(() => {
      window.dispatchEvent(new Event('measure-pdf'))
      return document.documentElement.dataset.counts
    })
  for (const mode of ['crash', 'cancel', 'crash']) {
    await page.evaluate((value) => {
      document.documentElement.dataset.fault = value
      delete document.documentElement.dataset.rendered
    }, mode)
    await picker.setInputFiles(sample)
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.rendered))
      .toBe(JSON.stringify([(baseline[0] ?? 0) + 1, (baseline[1] ?? 0) + 1, 1]))
    if (mode === 'cancel') await page.getByTestId('scan-cancel-btn').click()
    else {
      await expect(page.getByTestId('scan-item-failed')).toContainText(
        tEn('import.scan.error.pdfLoad'),
      )
      await page.getByTestId('scan-item-discard-btn').click()
    }
    await expect.poll(resources).toBe(JSON.stringify(baseline))
    await expect(panel).toHaveAttribute('data-temp-url-count', '0')
  }
  await page.evaluate(() => {
    delete document.documentElement.dataset.fault
  })
  await picker.setInputFiles([
    sample,
    {
      ...sample,
      name: 'recoverable.pdf',
      buffer: buildSelectablePdf(
        'BT /F1 14 Tf 72 720 Td (Office inventory labels) Tj ET /Missing Do',
      ),
    },
  ])
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(2)
  expect(await resources()).toBe(JSON.stringify(baseline))
  await expect(panel).toHaveAttribute('data-temp-url-count', '3')
  await expect(page.locator('html')).toHaveAttribute('data-cleaned', '5')
  await page.getByTestId('scan-clear-all-btn').click()
  await expect(panel).toHaveAttribute('data-temp-url-count', '0')
  expect(proxy.requests(readerPath)).toHaveLength(0)
})

test('@webkit #50 cancels either stalled header read before a row and safely retries', async () => {
  session = await launch(profile)
  const { page } = session
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.name))
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  const picker = page.getByTestId('import-scan-files')
  const queue = page.getByTestId('scan-queue')
  const panel = page.getByTestId('scan-import-panel')
  for (const read of [1, 2]) {
    await picker.evaluate((input: HTMLInputElement, hold) => {
      const marker = document.documentElement.dataset
      const picked = new DataTransfer()
      const photo = new File(
        [new Uint8Array([255, 216, 255, 192, 0, 11, 8, 0, 8, 0, 8, 1, 1, 17, 0])],
        'pending.jpg',
      )
      let count = 0
      const slice = photo.slice.bind(photo)
      photo.slice = (...args) => {
        const bytes = slice(...args)
        marker.reads = String(++count)
        if (count === hold) {
          const load = bytes.arrayBuffer.bind(bytes)
          bytes.arrayBuffer = async () => {
            marker.held = String(hold)
            await new Promise<void>((resolve) => {
              window.addEventListener(
                'finish-header',
                () => {
                  resolve()
                },
                { once: true },
              )
            })
            const result = await load()
            marker.released = String(hold)
            return result
          }
        }
        return bytes
      }
      picked.items.add(photo)
      picked.items.add(new File(['%PDF-'], 'stale.pdf'))
      input.files = picked.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }, read)
    await expect(page.locator('html')).toHaveAttribute('data-held', String(read))
    await expect(queue).toHaveCount(0)
    await expect(picker).toBeDisabled()
    await page.getByTestId('scan-cancel-btn').click()
    await expect(picker).toBeEnabled()
    await picker.setInputFiles({
      name: 'healthy.pdf',
      mimeType: 'application/pdf',
      buffer: buildSelectablePdf('BT /F1 12 Tf 72 730 Td (Office order 42) Tj ET'),
    })
    await expect(page.getByTestId('scan-item-ready')).toContainText('healthy.pdf')
    await page.evaluate(() => {
      window.dispatchEvent(new Event('finish-header'))
    })
    await expect(page.locator('html')).toHaveAttribute('data-released', String(read))
    await page.getByTestId('scan-item-review-btn').click()
    await expect(page.getByTestId('scan-review-textarea')).toHaveValue(/Office order 42/)
    await page.keyboard.press('Escape')
    await expect(page.locator('html')).toHaveAttribute('data-reads', String(read))
    await expect(queue.locator('li')).toHaveCount(1)
    await expect(panel).toHaveAttribute('data-temp-url-count', '1')
    await expect(page.getByTestId('scan-failure-status')).toBeEmpty()
    await page.getByTestId('scan-clear-all-btn').click()
    await expect(panel).toHaveAttribute('data-temp-url-count', '0')
  }
  expect(errors).toEqual([])
})

test('@webkit #50 waits for a cancelled photo before opening a PDF with an embedded image', async () => {
  session = await launch(profile)
  const { page } = session
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.name))
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  const picker = page.getByTestId('import-scan-files')
  const panel = page.getByTestId('scan-import-panel')
  const root = page.locator('html')
  const ready = page.getByTestId('scan-item-ready')
  const previous = ready.filter({ hasText: 'prior.pdf' })
  const editor = page.getByTestId('scan-review-textarea')
  const preview = page.getByTestId('scan-review-image')
  await picker.setInputFiles({
    name: 'prior.pdf',
    mimeType: 'application/pdf',
    buffer: buildSelectablePdf('BT /F1 12 Tf 72 730 Td (Office order 42) Tj ET'),
  })
  await previous.getByTestId('scan-item-review-btn').click()
  await expect(editor).toHaveValue(/Office order 42/)
  const original = await preview.getAttribute('src')
  if (!original) throw new Error('Missing initial preview')
  await editor.fill('Corrected office order 43')
  await page.keyboard.press('Escape')
  expect(proxy.requests(readerPath)).toHaveLength(0)
  await page.getByTestId('scan-pack-eng-download').click()
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible({ timeout: 60_000 })
  const downloads = proxy.requests(readerPath).length
  const png = await page.evaluate(() => {
    const marker = document.documentElement.dataset
    const paper = document.createElement('canvas')
    paper.getContext('2d')?.fillRect(5, 5, 100, 100)
    const bitmap = window.createImageBitmap.bind(window)
    window.createImageBitmap = async (source: ImageBitmapSource) => {
      window.createImageBitmap = bitmap
      const photo = await bitmap(source)
      marker.photo = 'held'
      await new Promise<void>((resolve) => {
        window.addEventListener(
          'release-photo',
          () => {
            resolve()
          },
          { once: true },
        )
      })
      const close = photo.close.bind(photo)
      photo.close = () => {
        close()
        marker.photo = 'closed'
        marker.closes = String(Number(marker.closes ?? 0) + 1)
      }
      return photo
    }
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options)
        if (String(url).endsWith('/pdf.worker.min.mjs')) {
          marker.pdfStarted ??= marker.photo
          marker.pdfCount = String(Number(marker.pdfCount ?? 0) + 1)
        }
        if (String(url).endsWith('/worker.min.js')) marker.ocrStarted = 'yes'
      }
    }
    return paper.toDataURL().split(',')[1]
  })
  if (!png) throw new Error('Missing synthetic image')
  await picker.setInputFiles({
    name: 'box.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  })
  await expect(root).toHaveAttribute('data-photo', 'held')
  await page.getByTestId('scan-cancel-btn').click()
  const documentFile = { name: 'inventory.pdf', mimeType: 'application/pdf', buffer: officePdf() }
  await picker.setInputFiles(documentFile)
  const failed = page.getByTestId('scan-item-failed')
  await expect(failed).toContainText(tEn('import.scan.error.previousImage'))
  await expect(failed).toContainText(documentFile.name)
  await expect(root).not.toHaveAttribute('data-pdf-started', /.+/)
  await expect(previous).toBeVisible()
  await expect(panel).toHaveAttribute('data-temp-url-count', '1')
  await failed.getByTestId('scan-item-discard-btn').click()
  // Retry with a language that has not been downloaded. Selectable text needs no OCR.
  await page.getByTestId('scan-lang-spa').click()
  await picker.setInputFiles(documentFile)
  await expect(page.getByTestId('scan-item-processing')).toContainText(documentFile.name)
  await page.evaluate(() => window.dispatchEvent(new Event('release-photo')))
  const retried = ready.filter({ hasText: documentFile.name })
  await expect(retried).toContainText(tEn('import.scan.source.pdfText'))
  await expect(root).toHaveAttribute('data-pdf-started', 'closed')
  await expect(root).toHaveAttribute('data-pdf-count', '1')
  await expect(root).toHaveAttribute('data-closes', '1')
  await expect(root).not.toHaveAttribute('data-ocr-started', /.+/)
  await expect(page.getByTestId('scan-queue').locator('li')).toHaveCount(2)
  await expect(panel).not.toContainText('box.png')
  await expect(panel).toHaveAttribute('data-temp-url-count', '3')
  await retried.getByTestId('scan-item-review-btn').click()
  await expect(editor).toHaveValue(/Office inventory 42/)
  await page.getByRole('button', { name: tEn('import.scan.review.prevItem'), exact: true }).click()
  await expect(editor).toHaveValue('Corrected office order 43')
  await expect(preview).toHaveAttribute('src', original)
  await preview.evaluate((image: HTMLImageElement) => image.decode())
  await page.keyboard.press('Escape')
  expect(proxy.requests(readerPath)).toHaveLength(downloads)
  await page.getByTestId('scan-clear-all-btn').click()
  await expect(panel).toHaveAttribute('data-temp-url-count', '0')
  expect(errors).toEqual([])
})

test('@webkit #50 keeps both PDF review panes operable in short landscape windows', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openSettings(page)
  await page.getByTestId('settings-language-es').click()
  await expect(page.locator('html')).toHaveAttribute('lang', 'es')
  await page.goto(`${proxy.origin}/import`)
  await page.setViewportSize({ width: 667, height: 375 })
  await page.getByTestId('import-scan-files').setInputFiles(
    [1, 2].map((number) => ({
      name: `Office inventory and supplies for warehouse number ${number} December 2026 monthly labels.pdf`,
      mimeType: 'application/pdf',
      buffer: buildSelectablePdf('BT /F1 12 Tf 72 730 Td (Office order 42) Tj ET'),
    })),
  )
  const reviews = page.getByTestId('scan-item-review-btn')
  await expect(reviews).toHaveCount(2)
  await reviews.first().click()
  const dialog = page.getByTestId('scan-review-dialog')
  await expect(dialog.getByText(tEs('import.scan.pdfWarning'))).toBeInViewport()
  await expect(page.getByTestId('scan-review-batch-nav')).toBeVisible()
  const image = page.getByTestId('scan-review-image')
  const editor = page.getByTestId('scan-review-textarea')
  const modes = page.getByTestId('scan-review-mobile-pane')
  await image.scrollIntoViewIfNeeded()
  await expect(image).toBeInViewport({ ratio: 0.1 })
  await modes.getByText(tEs('import.scan.review.pane.original'), { exact: true }).click()
  await dialog.getByRole('button', { name: tEs('import.scan.review.zoomIn') }).click()
  await expect(
    dialog.getByRole('button', { name: tEs('import.scan.review.fitView') }),
  ).toBeVisible()
  await modes.getByText(tEs('import.scan.review.pane.chart')).click()
  await editor.click()
  await expect(editor).toBeInViewport({ ratio: 0.5 })
  await editor.fill('Office order 43')
  await dialog.getByRole('button', { name: tEs('import.scan.review.nextItem') }).click()
  await expect(editor).toHaveValue(/Office order 42/)
  await dialog.getByRole('button', { name: tEs('import.scan.review.prevItem') }).click()
  await expect(editor).toHaveValue('Office order 43')
  await page.getByTestId('scan-review-accept').click()
  await expect(reviews).toHaveCount(1)
})

test('@webkit #50 rejects unsafe dimensions, repeats feedback and preserves review at the limit', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  const picker = page.getByTestId('import-scan-files')
  const panel = page.getByTestId('scan-import-panel')
  const rejected = {
    name: 'large.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.from([255, 216, 255, 192, 0, 11, 8, 0x20, 1, 0, 1, 1, 1, 17, 0]),
  }
  for (const attempt of [1, 2]) {
    await picker.setInputFiles(rejected)
    await expect(page.getByTestId('scan-failure-status'), `attempt ${attempt}`).toContainText(
      tEn('import.scan.error.dimensions'),
    )
    await expect(page.getByTestId('scan-queue')).toHaveCount(0)
  }
  const sample = {
    name: 'labels.pdf',
    mimeType: 'application/pdf',
    buffer: buildSelectablePdf(
      'BT /F1 8 Tf 72 720 Td (Office labels 42) Tj 0 -20 Td /F1 6 Tf (Receipt 068) Tj ET',
    ),
  }
  await picker.setInputFiles(sample)
  await page.getByTestId('scan-item-review-btn').click()
  const editor = page.getByTestId('scan-review-textarea')
  const preview = page.getByTestId('scan-review-image')
  const original = await preview.getAttribute('src')
  if (!original) throw new Error('Missing preview')
  await expect
    .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalHeight))
    .toBeGreaterThanOrEqual(700)
  const ink = await preview.evaluate((img: HTMLImageElement) => {
    const canvas = document.createElement('canvas')
    canvas.width = 541
    canvas.height = 700
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('No context')
    ctx.drawImage(img, 0, 0, 541, 700)
    return [52, 70].map(
      (top) =>
        ctx
          .getImageData(60, top, 110, 15)
          .data.filter((value, index) => index % 4 === 0 && value < 160).length,
    )
  })
  for (const pixels of ink) expect(pixels).toBeGreaterThan(20)
  await editor.fill('Office order 123')
  await page.keyboard.press('Escape')
  // A second pick cannot displace a correction or convert the original again.
  await picker.setInputFiles(rejected)
  await expect(page.getByTestId('scan-intake-errors')).toContainText(
    tEn('import.scan.error.dimensions'),
  )
  await page.getByTestId('scan-item-review-btn').click()
  await expect(editor).toHaveValue('Office order 123')
  await expect(preview).toHaveAttribute('src', original)
  await page.getByTestId('scan-review-discard').click()
  await expect(panel).toHaveAttribute('data-temp-url-count', '0')
  expect(proxy.requests(readerPath)).toHaveLength(0)
})

test('@webkit #50 aborts a delayed PNG read, rejects failed sends and retries with the pixel fallback', async () => {
  test.setTimeout(120_000)
  session = await launch(profile)
  const { page } = session
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.name))
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  await page.getByTestId('scan-pack-eng-download').click()
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible({ timeout: 60_000 })
  const bytes = await page.evaluate(async () => {
    const paper = document.createElement('canvas')
    paper.width = 900
    paper.height = 400
    const context = paper.getContext('2d')
    if (!context) throw new Error('Missing context')
    context.fillStyle = '#fff'
    context.fillRect(0, 0, 900, 400)
    context.font = 'bold 44px sans-serif'
    context.fillStyle = '#000'
    context.fillText('Office inventory', 50, 120)
    context.fillText('Shipping labels', 50, 190)
    const png = await new Promise<Blob>((resolve, reject) => {
      paper.toBlob((blob) => {
        if (blob) resolve(blob)
        else reject(new Error('Missing photo'))
      })
    })
    const root = document.documentElement.dataset
    window.FileReader = class extends FileReader {
      override readAsArrayBuffer(blob: Blob) {
        if (root.stage === 'delay' && blob.type === 'image/png') {
          root.read = 'pending'
          window.addEventListener(
            'finish-read',
            () => {
              this.addEventListener('loadend', () => {
                root.read = 'done'
              })
              super.readAsArrayBuffer(blob)
            },
            { once: true },
          )
        } else super.readAsArrayBuffer(blob)
      }
    }
    window.addEventListener('unhandledrejection', () => {
      root.unhandled = 'yes'
    })
    window.Worker = class extends Worker {
      readonly engine: boolean
      constructor(url: string | URL, options?: WorkerOptions) {
        const pixels = String(url).includes('pixel-worker-')
        if (pixels && root.stage === 'fallback') throw new Error('Simulated pixel worker failure')
        super(url, options)
        this.engine = String(url).endsWith('/worker.min.js')
        if (pixels)
          this.addEventListener('message', () => {
            root.normalized = 'yes'
          })
      }
      override postMessage(job: unknown, options?: StructuredSerializeOptions | Transferable[]) {
        if (this.engine && typeof job === 'object' && job !== null && 'action' in job) {
          if (job.action === 'recognize') root.sent = String(Number(root.sent ?? 0) + 1)
          if (job.action === root.stage) throw new Error('Simulated worker send failure')
        }
        super.postMessage(job, Array.isArray(options) ? { transfer: options } : options)
      }
      override terminate() {
        if (this.engine) root.closed = String(Number(root.closed ?? 0) + 1)
        super.terminate()
      }
    }
    return [...new Uint8Array(await png.arrayBuffer())]
  })
  const root = page.locator('html')
  const sample = { name: 'boxes.png', mimeType: 'image/png', buffer: Buffer.from(bytes) }
  const stage = async (value: string) =>
    page.evaluate((step) => {
      document.documentElement.dataset.stage = step
    }, value)
  const picker = page.getByTestId('import-scan-files')
  await stage('load')
  await picker.setInputFiles(sample)
  await expect(page.getByTestId('scan-item-waiting-assets')).toBeVisible()
  await expect(root).toHaveAttribute('data-closed', '1')
  await stage('delay')
  await page.getByTestId('scan-retry').click()
  await expect(root).toHaveAttribute('data-read', 'pending', { timeout: 30000 })
  await expect(root).toHaveAttribute('data-normalized', 'yes')
  await page.getByTestId('scan-cancel-btn').click()
  await expect(root).toHaveAttribute('data-closed', '2')
  await page.evaluate(() => window.dispatchEvent(new Event('finish-read')))
  await expect(root).toHaveAttribute('data-read', 'done')
  await expect(root).not.toHaveAttribute('data-sent', /.+/)
  await stage('recognize')
  await picker.setInputFiles(sample)
  await expect(page.getByTestId('scan-item-failed')).toBeVisible()
  await expect(root).toHaveAttribute('data-closed', '3')
  await page.getByTestId('scan-item-discard-btn').click()
  await stage('fallback')
  await picker.setInputFiles(sample)
  await expect(page.getByTestId('scan-item-ready')).toBeVisible({ timeout: 30000 })
  await expect(root).toHaveAttribute('data-closed', '4')
  await expect(root).toHaveAttribute('data-sent', '2')
  await expect(root).not.toHaveAttribute('data-unhandled', 'yes')
  expect(errors).toEqual([])
  await page.getByTestId('scan-clear-all-btn').click()
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')
})

test('@webkit #49 dropped inventory keeps PDFs independent and retry never grants consent', async () => {
  session = await launch(profile)
  const { page } = session
  const readerRequests: string[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (readerPath(path)) readerRequests.push(path)
  })
  await enrollAlice(page, proxy.origin)
  await page.evaluate(() => {
    const worker = navigator.serviceWorker.controller
    if (!worker) throw new Error('expected controlled page')
    const post = worker.postMessage.bind(worker)
    document.documentElement.dataset.probes = '0'
    worker.postMessage = (
      message: unknown,
      options?: Transferable[] | StructuredSerializeOptions,
    ) => {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'ALABASTER_OCR_ASSETS_STATUS'
      ) {
        const root = document.documentElement
        root.dataset.probes = String(Number(root.dataset.probes) + 1)
        if (!root.dataset.allowProbe) return
      }
      if (Array.isArray(options)) post(message, options)
      else post(message, options)
    }
  })
  const textPdf = {
    name: 'labels.pdf',
    mimeType: 'application/pdf',
    buffer: buildSelectablePdf('BT /F1 18 Tf 72 690 Td (Warehouse inventory labels) Tj ET'),
  }
  const fixture = await renderChartFixture(page, ['Office inventory', 'Samples 12345'])
  const photo = { name: 'sample.png', mimeType: 'image/png', buffer: fixture.png }
  const raster = {
    name: 'sample.pdf',
    mimeType: 'application/pdf',
    buffer: buildCcittScannedPdf(fixture.monoRows, fixture.width, fixture.height),
  }
  await openImport(page)
  await expect(page.getByTestId('scan-pack-checking')).toBeVisible()
  const files = page.getByTestId('import-scan-files')
  await files.setInputFiles(textPdf)
  await expect(page.getByTestId('scan-item-ready')).toBeVisible()
  await expect(files).toBeEnabled()
  await expect(page.locator('html')).toHaveAttribute('data-probes', '1')
  await files.setInputFiles([photo, raster])
  await expect(page.getByTestId('scan-pack-timeout')).toBeVisible()
  await expect(page.getByTestId('scan-item-waiting-assets')).toHaveCount(2)
  await expect(page.getByTestId('scan-retry')).toBeEnabled()
  await expect(page.locator('html')).toHaveAttribute('data-probes', '2')
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeHidden()
  await expect(page.getByTestId('scan-download-confirm')).toBeHidden()
  await page.evaluate(() => {
    document.documentElement.dataset.allowProbe = 'yes'
  })
  await page.getByTestId('scan-retry').click()
  const prompt = page.getByTestId('scan-download-prompt')
  await expect(prompt).toContainText(/English.*[1-9].*MB/)
  await page.getByTestId('scan-lang-both').click()
  await expect(prompt).toContainText(/English \+ Español.*MB/)
  await session.context.setOffline(true)
  await page.getByTestId('scan-download-confirm').click()
  await expect(page.getByTestId('scan-banner-error')).toContainText(
    tEn('import.scan.error.offline'),
  )
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeHidden()
  await expect(page.getByTestId('scan-pack-spa-ready')).toBeHidden()
  await expect(page.getByTestId('scan-item-waiting-assets')).toHaveCount(2)
  await session.context.setOffline(false)
  await page.getByTestId('scan-download-cancel').click()
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(1)
  await expect(page.getByTestId('scan-item-waiting-assets')).toHaveCount(0)
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '1')
  expect(readerRequests).toEqual([])
  expect(proxy.requests(readerPath)).toEqual([])
  expect(
    proxy.log.filter((request) => request.path.startsWith('/ocr/') && request.method !== 'GET'),
  ).toEqual([])
  expect(await session.violations()).toEqual([])
})

test('@webkit #49 cancelling conversion leaves the approved transfer running; cached scans wait for another window', async () => {
  test.setTimeout(120_000)
  session = await launch(profile)
  const { page, context } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  const fixture = await renderChartFixture(page, ['Office inventory', 'Sample reference 12345'])
  const photo = { name: 'office.png', mimeType: 'image/png', buffer: fixture.png }
  const files = page.getByTestId('import-scan-files')
  const performer = await context.newPage()
  const perform = async () => {
    await performer.goto(`${proxy.origin}/perform/song/50000001-0000-4000-8000-000000000001`)
    await expect(performer.getByTestId('perf-timing-strip')).toBeVisible()
  }
  await perform()
  await files.setInputFiles(photo)
  await page.getByTestId('scan-download-confirm').click()
  await expect(page.getByTestId('scan-retry-prompt')).toContainText(
    tEn('import.scan.error.performing'),
  )
  expect(proxy.requests(readerPath)).toEqual([])
  await performer.goto(`${proxy.origin}/`)
  await expect(performer.getByTestId('app-shell')).toBeVisible()
  await page.getByTestId('scan-retry').click()
  await expect(page.getByTestId('scan-download-confirm')).toBeVisible()
  expect(proxy.requests(readerPath)).toEqual([])
  let held = false
  proxy.hold((path) => {
    if (!path.endsWith('/eng.traineddata.gz')) return false
    held = true
    return true
  })
  try {
    await page.getByTestId('scan-download-confirm').click()
    await expect.poll(() => held).toBe(true)
    await expect(page.getByTestId('scan-download-progress')).toContainText(
      tEn('import.scan.pack.continues'),
    )
    await page.getByTestId('scan-cancel-btn').click()
    await expect(page.getByTestId('scan-queue')).toBeHidden()
    await expect(page.getByTestId('scan-download-progress')).toBeVisible()
    await expect(page.getByTestId('scan-pack-eng-ready')).toBeHidden()
    await expect(page.getByTestId('import-scan-files-btn')).toBeEnabled()
    await expect(files).toBeEnabled()
    const authorized = proxy.requests(readerPath)
    await files.setInputFiles([
      { ...photo, name: 'new-sample.png' },
      {
        name: 'shipping.pdf',
        mimeType: 'application/pdf',
        buffer: buildSelectablePdf('BT /F1 18 Tf 72 690 Td (Warehouse shipping labels) Tj ET'),
      },
    ])
    await expect(page.getByTestId('scan-item-ready')).toContainText('shipping.pdf')
    await expect(page.getByTestId('scan-item-ready')).toContainText(
      tEn('import.scan.source.pdfText'),
    )
    await expect(page.getByTestId('scan-item-waiting-assets')).toContainText('new-sample.png')
    await expect(page.getByTestId('scan-queue')).not.toContainText('office.png')
    await expect(page.getByTestId('scan-download-progress')).toBeVisible()
    await expect(page.getByTestId('scan-pack-spa-download')).toBeDisabled()
    expect(proxy.requests(readerPath)).toEqual(authorized)
    await page.getByTestId('scan-item-ready').getByTestId('scan-item-discard-btn').click()
  } finally {
    proxy.release()
  }
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible()
  await expect(page.getByTestId('scan-retry')).toBeEnabled()
  await expect(page.getByTestId('scan-queue').locator('li')).toHaveCount(1)
  await expect(page.getByTestId('scan-item-waiting-assets')).toContainText('new-sample.png')
  await page.getByTestId('scan-retry-cancel').click()
  await expect(page.getByTestId('scan-queue')).toBeHidden()
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')
  expect(proxy.requests((path) => path.endsWith('/eng.traineddata.gz'))).toHaveLength(1)
  expect(proxy.requests((path) => path.endsWith('/spa.traineddata.gz'))).toHaveLength(0)
  proxy.log.length = 0
  await perform()
  await files.setInputFiles(photo)
  await expect(page.getByTestId('scan-retry-prompt')).toContainText(
    tEn('import.scan.error.performing'),
  )
  await expect(page.getByTestId('scan-download-prompt')).toBeHidden()
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')
  await performer.close()
  await context.setOffline(true)
  await page.getByTestId('scan-retry').click()
  await expect(page.getByTestId('scan-item-ready')).toBeVisible({ timeout: 45_000 })
  expect(proxy.requests(readerPath)).toEqual([])
  expect(await session.violations()).toEqual([])
})

test('@webkit #49 language loss after admission needs new consent, not an automatic repair', async () => {
  test.setTimeout(120_000)
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  await page.getByTestId('scan-pack-eng-download').click()
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible({ timeout: 45_000 })
  const fixture = await renderChartFixture(page, ['Reference number', 'Parcel label 45678'])
  // Evict a file after the real SW inventory, just before the first preparation check.
  await page.evaluate(() => {
    const worker = navigator.serviceWorker.controller
    if (!worker) throw new Error('expected controlled page')
    const post = worker.postMessage.bind(worker)
    worker.postMessage = (
      message: unknown,
      options?: Transferable[] | StructuredSerializeOptions,
    ) => {
      if (
        message &&
        typeof message === 'object' &&
        'type' in message &&
        message.type === 'ALABASTER_CHECK_PERFORMING' &&
        Array.isArray(options)
      ) {
        worker.postMessage = post
        void caches.open('alabaster-ocr-v1').then(async (cache) => {
          for (const key of await cache.keys())
            if (key.url.endsWith('/eng.traineddata.gz')) await cache.delete(key)
          post(message, options)
        })
      } else if (Array.isArray(options)) post(message, options)
      else post(message, options)
    }
  })
  proxy.log.length = 0
  await page.getByTestId('import-scan-files').setInputFiles([
    { name: 'parcel.png', mimeType: 'image/png', buffer: fixture.png },
    {
      name: 'note.pdf',
      mimeType: 'application/pdf',
      buffer: buildSelectablePdf('BT /F1 18 Tf 72 690 Td (Parcel label inventory) Tj ET'),
    },
  ])
  await expect(page.getByTestId('scan-retry-prompt')).toContainText(
    tEn('import.scan.error.startup'),
    { timeout: 20_000 },
  )
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(1)
  await page.getByTestId('scan-retry').click()
  await expect(page.getByTestId('scan-download-prompt')).toContainText(/English.*MB/)
  expect(proxy.requests(readerPath)).toEqual([])
  await page.getByTestId('scan-download-confirm').click()
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(2, { timeout: 45_000 })
  expect(proxy.requests(readerPath).map((request) => request.path)).toEqual([
    expect.stringMatching(/\/eng\.traineddata\.gz$/),
  ])
})

test('@webkit #46 keeps pending text and previews until retry, discard or confirmed leave', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)
  const paste = page.getByTestId('import-paste')
  const library = page.getByRole('link', { name: tEn('nav.library'), exact: true }).first()
  const confirm = page.getByTestId('confirm-dialog')
  await paste.fill('sample to keep')
  await library.click()
  await expect(confirm).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(confirm).toBeHidden()
  await expect(paste).toHaveValue('sample to keep')
  await paste.clear()

  await page.getByTestId('import-scan-files').setInputFiles({
    name: 'sample.pdf',
    mimeType: 'application/pdf',
    buffer: buildSelectablePdf('BT /F1 14 Tf 72 720 Td (Temporary test document) Tj ET'),
  })
  await page.getByTestId('scan-item-review-btn').click()
  const dialog = page.getByTestId('scan-review-dialog')
  const editor = page.getByTestId('scan-review-textarea')
  const oversized = 'x'.repeat(60001)
  await editor.fill(['first sample', oversized, 'last sample'].join('\n{ns}\n'))
  await page.getByTestId('scan-review-accept').click()
  await expect(dialog).toContainText(tEn('import.review.tooLarge'))
  await expect(editor).toHaveValue(oversized)
  const preview = page.getByTestId('scan-review-image')
  await expect(preview).toHaveAttribute('src', /^blob:/)
  const url = await preview.getAttribute('src')
  if (!url) throw new Error('Missing temporary preview')
  await editor.fill('corrected sample')
  await dialog
    .getByRole('button', { name: tEn('import.scan.review.close'), exact: true })
    .first()
    .click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('import-card')).toHaveCount(2)
  await library.click()
  await confirm.getByRole('button', { name: tEn('action.keepEditing') }).click()
  await page.getByTestId('scan-item-review-btn').click()
  await expect(editor).toHaveValue('corrected sample')
  await expect(preview).toHaveAttribute('src', url)
  await page.getByTestId('scan-review-accept').click()
  await expect(dialog).toBeHidden()
  await expect(page.getByTestId('import-card').locator('h2')).toHaveText([
    'sample.pdf (#1)',
    'sample.pdf (#3)',
    'sample.pdf (#2)',
  ])
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')
  await library.click()
  await confirm.getByRole('button', { name: tEn('action.leave') }).click()
  await expect(page.getByTestId('song-count')).toContainText(String(ALICE_SONGS))
  await openImport(page)
  await expect(page.getByTestId('import-card')).toHaveCount(0)
  await expect(paste).toHaveValue('')
})

test('@webkit zero initial OCR fetch & selectable PDF extracts locally without downloading OCR packs', async () => {
  session = await launch(profile)
  const { page } = session
  const foreignUrls: string[] = []
  const cspConsoleErrors: string[] = []
  page.on('request', (req) => {
    const u = req.url()
    if (!u.startsWith(proxy.origin) && !u.startsWith('blob:')) foreignUrls.push(u)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /content security policy/i.test(msg.text())) {
      cspConsoleErrors.push(msg.text())
    }
  })

  await enrollAlice(page, proxy.origin)
  await openImport(page)

  // IMP-08: Zero /ocr/** assets downloaded on initial visit, and alabaster-ocr-v1 absent.
  expect(proxy.log.filter((e) => e.path.startsWith('/ocr/'))).toEqual([])
  const initialCaches = await page.evaluate(async () => await caches.keys())
  expect(initialCaches).not.toContain('alabaster-ocr-v1')

  // Upload a selectable-text PDF: extracts immediately without OCR pack prompt or traineddata fetch.
  await page.getByTestId('import-scan-files').setInputFiles({
    name: 'grace-selectable.pdf',
    mimeType: 'application/pdf',
    buffer: buildSelectableChordPdf(),
  })

  await expect(page.getByTestId('scan-item-ready')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('scan-download-prompt')).toBeHidden()
  expect(proxy.log.some((e) => e.path.includes('pdf.worker.min.mjs') && e.status === 200)).toBe(
    true,
  )
  expect(proxy.log.some((e) => e.path.includes('traineddata'))).toBe(false)
  expect(proxy.log.some((e) => e.path.includes('tesseract-core'))).toBe(false)

  // Side-by-side review displays temporary blob preview and editable ChordPro.
  await page.getByTestId('scan-item-review-btn').click()
  await expect(page.getByTestId('scan-review-dialog')).toBeVisible()
  await expect(page.getByTestId('scan-review-image')).toHaveAttribute('src', /^blob:/)
  const textarea = page.getByTestId('scan-review-textarea')
  await expect(textarea).toHaveValue(/\{key: G\}/)
  await expect(textarea).toHaveValue(/\[G\]Amazing/)

  // Accept into import list -> temporary preview object URL revoked immediately (IMP-07).
  await page.getByTestId('scan-review-accept').click()
  await expect(page.getByTestId('scan-review-dialog')).toBeHidden()
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')

  // Commit text-only song to Dexie and confirm library count increments cleanly.
  await page.getByRole('button', { name: tEn('action.importOne') }).click()
  await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 15_000 })

  expect(foreignUrls).toEqual([])
  expect(cspConsoleErrors).toEqual([])
  expect(await session.violations()).toEqual([])
})

test('@webkit opt-in English download (AM1), batch PNG + CCITT scanned PDF (AM5 jbig2.wasm), discard/accept cleanup, offline OCR & zero stored scans', async () => {
  test.setTimeout(120_000)
  session = await launch(profile)
  const { page, context } = session
  const foreignUrls: string[] = []
  const cspConsoleErrors: string[] = []
  page.on('request', (req) => {
    const u = req.url()
    if (!u.startsWith(proxy.origin) && !u.startsWith('blob:')) foreignUrls.push(u)
  })
  page.on('console', (msg) => {
    if (msg.type() === 'error' && /content security policy/i.test(msg.text())) {
      cspConsoleErrors.push(msg.text())
    }
  })

  await enrollAlice(page, proxy.origin)
  await openImport(page)

  // AM1: Clicking Download on English BEFORE any PDF is opened must cache pdf (including jbig2.wasm), core, and eng!
  await page.getByTestId('scan-pack-eng-download').click()
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible({ timeout: 60_000 })
  const ocrCachedAfterDirectDownload = await page.evaluate(async () => {
    const cache = await caches.open('alabaster-ocr-v1')
    return (await cache.keys()).map((r) => new URL(r.url).pathname)
  })
  expect(ocrCachedAfterDirectDownload.some((p) => p.endsWith('/pdf.worker.min.mjs'))).toBe(true)
  expect(ocrCachedAfterDirectDownload.some((p) => p.endsWith('/jbig2.wasm'))).toBe(true)
  expect(ocrCachedAfterDirectDownload.some((p) => p.endsWith('/openjpeg.wasm'))).toBe(true)
  expect(ocrCachedAfterDirectDownload.some((p) => p.endsWith('/eng.traineddata.gz'))).toBe(true)
  expect(proxy.log.some((e) => e.path.endsWith('/jbig2.wasm') && e.status === 200)).toBe(true)

  // Remove English pack so we also verify the explicit opt-in prompt flow on batch upload.
  await page.getByTestId('scan-pack-eng-remove').click()
  await expect(page.getByTestId('scan-pack-eng-download')).toBeVisible({ timeout: 15_000 })
  proxy.log.length = 0

  // Build crisp printed fixtures right in the browser canvas.
  const pngFixture = await renderChartFixture(page, ['Verse 1', 'G       D/F#', 'Amazing grace'])
  const scannedPdfFixture = await renderChartFixture(page, ['Chorus', 'C       G', 'Holy    Lord'])
  const ccittPdfBuffer = buildCcittScannedPdf(
    scannedPdfFixture.monoRows,
    scannedPdfFixture.width,
    scannedPdfFixture.height,
  )

  // Queue a 2-file batch (1 PNG + 1 CCITT scanned PDF).
  await page.getByTestId('import-scan-files').setInputFiles([
    { name: 'paper-photo.png', mimeType: 'image/png', buffer: pngFixture.png },
    { name: 'copier-scan.pdf', mimeType: 'application/pdf', buffer: ccittPdfBuffer },
  ])

  // Explicit opt-in download prompt must appear BEFORE any Tesseract core/lang download (IMP-08).
  await expect(page.getByTestId('scan-download-prompt')).toBeVisible({ timeout: 20_000 })
  expect(proxy.log.some((e) => e.path.includes('traineddata'))).toBe(false)
  expect(proxy.log.some((e) => e.path.includes('tesseract-core'))).toBe(false)

  // Confirm opt-in download & convert.
  await page.getByTestId('scan-download-confirm').click()
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible({ timeout: 60_000 })

  // Cryptographically verify every single Shell + OCR cache entry against BUILD_A.dir.
  await auditCaches(page, proxy.origin, BUILD_A.dir)

  // Both batch items complete local OCR and become ready to review!
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(2, { timeout: 60_000 })

  // Review item 1 side by side, verify batch nav & discard releases preview without importing.
  await page.getByTestId('scan-item-review-btn').first().click()
  await expect(page.getByTestId('scan-review-dialog')).toBeVisible()
  await expect(page.getByTestId('scan-review-batch-nav')).toBeVisible()
  await expect(page.getByTestId('scan-review-image')).toHaveAttribute('src', /^blob:/)
  await expect(page.getByTestId('scan-review-textarea')).toHaveValue(/Amazing/i)
  await page.getByTestId('scan-review-discard').click()

  // Item 2 (CCITT scanned PDF decoded via jbig2.wasm + local OCR) must recognize the printed text!
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(1)
  await expect(page.getByTestId('scan-review-textarea')).toHaveValue(/Holy|Lord|Chorus/i)
  await page.getByTestId('scan-review-accept').click()
  await expect(page.getByTestId('scan-review-dialog')).toBeHidden()
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')

  await page.getByRole('button', { name: tEn('action.importOne') }).click()
  await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 15_000 })

  // Offline OCR check (OFF-01, IMP-08): disconnect network and convert another image locally.
  await context.setOffline(true)
  await page.getByTestId('import-scan-files').setInputFiles({
    name: 'offline-chart.png',
    mimeType: 'image/png',
    buffer: pngFixture.png,
  })
  await expect(page.getByTestId('scan-item-ready')).toHaveCount(1, { timeout: 45_000 })
  await page.getByTestId('scan-clear-all-btn').click()
  await expect(page.getByTestId('scan-import-panel')).toHaveAttribute('data-temp-url-count', '0')
  await context.setOffline(false)

  // Zero-stored-scan verification (IMP-07): no keyval-store DB, no binary blobs or blob: URLs in IndexedDB.
  const idbAudit = await page.evaluate(async () => {
    const dbs = (await indexedDB.databases()).map((d) => d.name ?? '')
    let binaryHits = 0
    for (const dbName of dbs) {
      if (dbName === '') continue
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(dbName)
        req.onsuccess = () => {
          resolve(req.result)
        }
        req.onerror = () => {
          reject(req.error ?? new Error('open failed'))
        }
      })
      const stores = [...db.objectStoreNames]
      if (stores.length > 0) {
        const tx = db.transaction(stores, 'readonly')
        await Promise.all(
          stores.map(
            (storeName) =>
              new Promise<void>((resolve, reject) => {
                const req = tx.objectStore(storeName).getAll()
                req.onsuccess = () => {
                  const walk = (val: unknown): void => {
                    if (
                      val instanceof Blob ||
                      val instanceof ArrayBuffer ||
                      ArrayBuffer.isView(val)
                    ) {
                      binaryHits += 1
                      return
                    }
                    if (typeof val === 'string' && val.startsWith('blob:')) {
                      binaryHits += 1
                      return
                    }
                    if (val !== null && typeof val === 'object') {
                      for (const child of Object.values(val as Record<string, unknown>)) walk(child)
                    }
                  }
                  walk(req.result)
                  resolve()
                }
                req.onerror = () => {
                  reject(req.error ?? new Error('read failed'))
                }
              }),
          ),
        )
      }
      db.close()
    }
    return { dbs, binaryHits }
  })

  expect(
    idbAudit.dbs.every(
      (name) => name === 'alabaster-device' || name.startsWith('alabaster-library-'),
    ),
  ).toBe(true)
  expect(idbAudit.dbs).not.toContain('keyval-store')
  expect(idbAudit.binaryHits).toBe(0)

  // Verify library count grew by exactly +1 (only the accepted song, never the discarded one).
  await page.getByRole('link', { name: tEn('nav.library'), exact: true }).click()
  await expect(page.getByTestId('song-count')).toContainText(String(ALICE_SONGS + 1))

  // Zero external requests & zero CSP violations on page or workers (OFF-01, AM8).
  expect(foreignUrls).toEqual([])
  expect(cspConsoleErrors).toEqual([])
  expect(await session.violations()).toEqual([])
})

test('Smart Scan happy path skips OCR packs, shows review diagnostics, and imports after edit', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)

  const captured: { payload: { image?: unknown; pageNumber?: unknown } | null } = { payload: null }
  await page.route('**/api/scan/extract', async (route) => {
    captured.payload = route.request().postDataJSON() as { image?: unknown; pageNumber?: unknown }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        source: [
          '{title: Smart Scan Grace}',
          '{key: G}',
          '{start_of_verse: Verse 1}',
          '[G]Amazing [Badd64]grace how sweet',
          '{end_of_verse}',
        ].join('\n'),
      }),
    })
  })

  await page.getByTestId('scan-mode-smart').click()
  await expect(page.getByTestId('scan-mode-hint')).toHaveText(tEn('import.scan.mode.smartHint'))

  const fixture = await renderChartFixture(page, ['Verse 1', 'G        C', 'Amazing grace'])
  await page.getByTestId('import-scan-files').setInputFiles({
    name: 'smart-chart.png',
    mimeType: 'image/png',
    buffer: fixture.png,
  })

  await expect(page.getByTestId('scan-item-ready')).toHaveCount(1, { timeout: 20_000 })
  await expect(page.getByTestId('scan-item-ready')).toContainText(tEn('import.scan.source.ai'))
  expect(proxy.requests(readerPath)).toEqual([])
  expect(captured.payload?.pageNumber).toBe(1)
  expect(captured.payload?.image).toEqual(expect.stringMatching(/^data:image\/jpeg;base64,/))

  await page.getByTestId('scan-item-review-btn').click()
  const dialog = page.getByTestId('scan-review-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText(tEn('import.scan.source.ai'))
  await expect(page.getByTestId('scan-review-ai-reminder')).toHaveText(
    tEn('import.scan.review.aiReminder'),
  )
  await expect(page.getByTestId('scan-review-parser-warnings')).toContainText('Badd64')

  // Fix the flagged chord and accept the song into the library.
  const textarea = page.getByTestId('scan-review-textarea')
  await textarea.fill((await textarea.inputValue()).replace('[Badd64]', '[C]'))
  await expect(page.getByTestId('scan-review-parser-warnings')).toBeHidden()
  await page.getByTestId('scan-review-accept').click()
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: tEn('action.importOne') }).click()
  await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 15_000 })

  await page.getByRole('link', { name: tEn('nav.library'), exact: true }).click()
  await expect(page.getByTestId('song-count')).toContainText(String(ALICE_SONGS + 1))
})

test('Smart Scan 503 degrades calmly without OCR packs and falls back when packs are ready', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)

  // Real local Worker has no remote AI binding, so /api/scan/extract responds with 503.
  const fixture = await renderChartFixture(page, ['Verse 1', 'G       C', 'Amazing grace'])
  await page.getByTestId('scan-mode-smart').click()
  await page.getByTestId('import-scan-files').setInputFiles({
    name: 'offline-smart.png',
    mimeType: 'image/png',
    buffer: fixture.png,
  })

  const failed = page.getByTestId('scan-item-failed')
  await expect(failed).toContainText(tEn('import.scan.error.smartRetry'), { timeout: 20_000 })
  await expect(failed).not.toContainText('SERVICE_UNAVAILABLE')
  await expect(failed).not.toContainText('AI_BINDING_MISSING')
  expect(proxy.requests(readerPath)).toEqual([])
  await page.getByTestId('scan-clear-all-btn').click()

  // Download English pack, then retry in Smart Scan mode against the real 503 response.
  await page.getByTestId('scan-pack-eng-download').click()
  await expect(page.getByTestId('scan-pack-eng-ready')).toBeVisible({ timeout: 60_000 })

  await page.getByTestId('import-scan-files').setInputFiles({
    name: 'fallback-smart.png',
    mimeType: 'image/png',
    buffer: fixture.png,
  })

  const ready = page.getByTestId('scan-item-ready')
  await expect(ready).toHaveCount(1, { timeout: 60_000 })
  await expect(ready).toContainText(tEn('import.scan.source.image'))
  await expect(page.getByTestId('scan-item-fallback-notice')).toHaveText(
    tEn('import.scan.status.fallbackNotice'),
  )
})

test('Combine selected images groups two PNGs into one Smart Scan song with multi-page review and metadata dedupe', async () => {
  session = await launch(profile)
  const { page } = session
  await enrollAlice(page, proxy.origin)
  await openImport(page)

  const seenPages: number[] = []
  await page.route('**/api/scan/extract', async (route) => {
    const body = route.request().postDataJSON() as { pageNumber?: number }
    const pageNum = body.pageNumber ?? 1
    seenPages.push(pageNum)
    const source =
      pageNum === 1
        ? [
            '{title: Combined Grace}',
            '{key: G}',
            '{start_of_verse: Verse 1}',
            '[G]Page one lyric',
            '{end_of_verse}',
          ].join('\n')
        : [
            '{title: Combined Grace}',
            '{key: G}',
            '{start_of_chorus: Chorus}',
            '[C]Page two chorus',
            '{end_of_chorus}',
          ].join('\n')
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ source }),
    })
  })

  await page.getByTestId('scan-mode-smart').click()
  await page.getByTestId('scan-combine-images').click()

  const page1Fixture = await renderChartFixture(page, ['Verse 1', 'G       C', 'Page one'])
  const page2Fixture = await renderChartFixture(page, ['Chorus', 'C       G', 'Page two'])
  await page.getByTestId('import-scan-files').setInputFiles([
    { name: 'combined-1.png', mimeType: 'image/png', buffer: page1Fixture.png },
    { name: 'combined-2.png', mimeType: 'image/png', buffer: page2Fixture.png },
  ])

  const ready = page.getByTestId('scan-item-ready')
  await expect(ready).toHaveCount(1, { timeout: 20_000 })
  await expect(ready).toContainText('combined-1.png')
  await expect(ready).toContainText('2 pages')
  expect(seenPages).toEqual([1, 2])

  await page.getByTestId('scan-item-review-btn').click()
  const dialog = page.getByTestId('scan-review-dialog')
  await expect(dialog).toBeVisible()
  await expect(dialog).toContainText('Page 1 of 2')
  await dialog.getByRole('button', { name: tEn('import.scan.review.nextPage') }).click()
  await expect(dialog).toContainText('Page 2 of 2')

  const text = await page.getByTestId('scan-review-textarea').inputValue()
  expect(text.match(/\{title: Combined Grace\}/g)).toHaveLength(1)
  expect(text.match(/\{key: G\}/g)).toHaveLength(1)
  expect(text).toContain('Page one lyric')
  expect(text).toContain('Page two chorus')

  await page.getByTestId('scan-review-accept').click()
  await expect(dialog).toBeHidden()

  await page.getByRole('button', { name: tEn('action.importOne') }).click()
  await expect(page.getByTestId('import-done')).toBeVisible({ timeout: 15_000 })

  await page.getByRole('link', { name: tEn('nav.library'), exact: true }).click()
  await expect(page.getByTestId('song-count')).toContainText(String(ALICE_SONGS + 1))
})
