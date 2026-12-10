/**
 * Deterministic generator for Alabaster Notes PNG icons, multi-size favicon.ico,
 * and light/dark iOS/iPadOS startup splash screens from the master SVGs in `assets/`.
 *
 * Usage: node scripts/generate-brand-assets.ts
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { crc32, deflateSync, inflateSync } from 'node:zlib'

import { chromium, type Page } from '@playwright/test'

import { approved } from '../src/client/copy/en.ts'
import {
  FAVICON_ICO_SIZES,
  ICON_ASSET_SPECS,
  SPLASH_ASSET_SPECS,
  type SplashAssetSpec,
} from './brand-specs.ts'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const ASSETS_DIR = join(ROOT, 'assets')
const PUBLIC_DIR = join(ROOT, 'public')
const SPLASH_DIR = join(PUBLIC_DIR, 'splash')
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function makePngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const tag = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([tag, data])) >>> 0, 0)
  return Buffer.concat([len, tag, data, crcBuf])
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  return pb <= pc ? b : c
}

/** Losslessly re-encodes a Chromium RGBA/RGB PNG at zlib level 9, dropping alpha on opaque assets. */
function optimizePng(png: Buffer, stripAlpha: boolean): Buffer {
  if (!png.subarray(0, 8).equals(PNG_SIG)) return png
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatParts: Buffer[] = []
  let pos = 8
  while (pos + 12 <= png.length) {
    const length = png.readUInt32BE(pos)
    const type = png.toString('ascii', pos + 4, pos + 8)
    const data = png.subarray(pos + 8, pos + 8 + length)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data.readUInt8(8)
      colorType = data.readUInt8(9)
    } else if (type === 'IDAT') {
      idatParts.push(data)
    }
    pos += 12 + length
  }
  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) return png
  const srcBpp = colorType === 6 ? 4 : 3
  const dstBpp = stripAlpha ? 3 : srcBpp
  const raw = inflateSync(Buffer.concat(idatParts))
  const srcStride = width * srcBpp
  const recon = Buffer.alloc(height * srcStride)

  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (srcStride + 1)] ?? 0
    const srcRow = y * (srcStride + 1) + 1
    const dstRow = y * srcStride
    for (let x = 0; x < srcStride; x += 1) {
      const val = raw[srcRow + x] ?? 0
      const a = x >= srcBpp ? (recon[dstRow + x - srcBpp] ?? 0) : 0
      const b = y > 0 ? (recon[dstRow - srcStride + x] ?? 0) : 0
      const c = y > 0 && x >= srcBpp ? (recon[dstRow - srcStride + x - srcBpp] ?? 0) : 0
      let out = val
      if (filter === 1) out = (val + a) & 0xff
      else if (filter === 2) out = (val + b) & 0xff
      else if (filter === 3) out = (val + ((a + b) >> 1)) & 0xff
      else if (filter === 4) out = (val + paeth(a, b, c)) & 0xff
      recon[dstRow + x] = out
    }
  }

  const dstStride = width * dstBpp
  const pixels = dstBpp === srcBpp ? recon : Buffer.alloc(height * dstStride)
  if (dstBpp !== srcBpp) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const s = y * srcStride + x * 4
        const d = y * dstStride + x * 3
        pixels[d] = recon[s] ?? 0
        pixels[d + 1] = recon[s + 1] ?? 0
        pixels[d + 2] = recon[s + 2] ?? 0
      }
    }
  }

  const filtered = Buffer.alloc(height * (dstStride + 1))
  for (let y = 0; y < height; y += 1) {
    const rowOff = y * dstStride
    const outOff = y * (dstStride + 1)
    let bestFilter = 0
    let bestScore = Infinity
    for (const f of [0, 1, 2, 4] as const) {
      let score = 0
      for (let x = 0; x < dstStride; x += 1) {
        const v = pixels[rowOff + x] ?? 0
        const a = x >= dstBpp ? (pixels[rowOff + x - dstBpp] ?? 0) : 0
        const b = y > 0 ? (pixels[rowOff - dstStride + x] ?? 0) : 0
        const c = y > 0 && x >= dstBpp ? (pixels[rowOff - dstStride + x - dstBpp] ?? 0) : 0
        let diff = v
        if (f === 1) diff = (v - a) & 0xff
        else if (f === 2) diff = (v - b) & 0xff
        else if (f === 4) diff = (v - paeth(a, b, c)) & 0xff
        score += diff < 128 ? diff : 256 - diff
      }
      if (score < bestScore) {
        bestScore = score
        bestFilter = f
      }
    }
    filtered[outOff] = bestFilter
    for (let x = 0; x < dstStride; x += 1) {
      const v = pixels[rowOff + x] ?? 0
      const a = x >= dstBpp ? (pixels[rowOff + x - dstBpp] ?? 0) : 0
      const b = y > 0 ? (pixels[rowOff - dstStride + x] ?? 0) : 0
      const c = y > 0 && x >= dstBpp ? (pixels[rowOff - dstStride + x - dstBpp] ?? 0) : 0
      let diff = v
      if (bestFilter === 1) diff = (v - a) & 0xff
      else if (bestFilter === 2) diff = (v - b) & 0xff
      else if (bestFilter === 4) diff = (v - paeth(a, b, c)) & 0xff
      filtered[outOff + 1 + x] = diff
    }
  }

  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr.writeUInt8(8, 8)
  ihdr.writeUInt8(dstBpp === 3 ? 2 : 6, 9)
  ihdr.writeUInt8(0, 10)
  ihdr.writeUInt8(0, 11)
  ihdr.writeUInt8(0, 12)

  const compressed = deflateSync(filtered, { level: 9 })
  const optimized = Buffer.concat([
    PNG_SIG,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ])
  return optimized.length < png.length ? optimized : png
}

function encodeIco(entries: readonly { size: number; png: Buffer }[]): Buffer {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(entries.length, 4)

  const dir = Buffer.alloc(entries.length * 16)
  let offset = header.length + dir.length
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry === undefined) continue
    const base = i * 16
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, base)
    dir.writeUInt8(entry.size >= 256 ? 0 : entry.size, base + 1)
    dir.writeUInt8(0, base + 2)
    dir.writeUInt8(0, base + 3)
    dir.writeUInt16LE(1, base + 4)
    dir.writeUInt16LE(32, base + 6)
    dir.writeUInt32LE(entry.png.length, base + 8)
    dir.writeUInt32LE(offset, base + 12)
    offset += entry.png.length
  }
  return Buffer.concat([header, dir, ...entries.map((entry) => entry.png)])
}

function renderSvgHtml(svgMarkup: string, width: number, height: number): string {
  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>
  html, body { margin: 0; padding: 0; width: ${width}px; height: ${height}px; background: transparent; overflow: hidden; }
  svg { display: block; width: ${width}px; height: ${height}px; }
</style></head>
<body>${svgMarkup}</body>
</html>`
}

function renderSplashHtml(spec: SplashAssetSpec, iconSvg: string): string {
  const isDark = spec.theme === 'dark'
  const bg = isDark ? '#141210' : '#FCF8F3'
  const fg = isDark ? '#F5F1EB' : '#1F1917'
  const muted = isDark ? '#B5ADA3' : '#665953'
  const rule = isDark ? '#E08A5E' : '#D9A441'

  const shortSide = Math.min(spec.width, spec.height)
  const iconSize = Math.round(shortSide * 0.165)
  const titleSize = Math.round(shortSide * 0.044)
  const taglineSize = Math.round(shortSide * 0.024)
  const ruleWidth = Math.round(shortSide * 0.055)
  const ruleHeight = Math.max(3, Math.round(shortSide * 0.004))
  const gap = Math.round(shortSide * 0.024)

  return `<!doctype html>
<html>
<head><meta charset="utf-8" /><style>
  * { box-sizing: border-box; margin: 0; padding: 0; }
  html, body {
    width: ${spec.width}px;
    height: ${spec.height}px;
    background: ${bg};
    color: ${fg};
    font-family: -apple-system, BlinkMacSystemFont, "SF Pro Display", "Segoe UI", Roboto, sans-serif;
    display: flex;
    align-items: center;
    justify-content: center;
    overflow: hidden;
    -webkit-font-smoothing: antialiased;
  }
  .center {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: ${gap}px;
  }
  .mark {
    width: ${iconSize}px;
    height: ${iconSize}px;
    border-radius: ${Math.round(iconSize * 0.22)}px;
    overflow: hidden;
  }
  .mark svg { display: block; width: 100%; height: 100%; }
  .name {
    font-size: ${titleSize}px;
    font-weight: 700;
    letter-spacing: -0.02em;
    line-height: 1.15;
    margin-top: ${Math.round(gap * 0.25)}px;
  }
  .rule {
    width: ${ruleWidth}px;
    height: ${ruleHeight}px;
    border-radius: ${ruleHeight}px;
    background: ${rule};
  }
  .tagline {
    font-size: ${taglineSize}px;
    font-style: italic;
    color: ${muted};
    line-height: 1.3;
  }
</style></head>
<body>
  <div class="center">
    <div class="mark">${iconSvg}</div>
    <div class="name">${approved['app.name']}</div>
    <div class="rule"></div>
    <div class="tagline">${approved['app.tagline']}</div>
  </div>
</body>
</html>`
}

async function screenshotHtml(
  page: Page,
  html: string,
  width: number,
  height: number,
  opaque: boolean,
): Promise<Buffer> {
  await page.setViewportSize({ width, height })
  await page.setContent(html, { waitUntil: 'load' })
  const raw = await page.screenshot({ type: 'png', omitBackground: !opaque })
  return optimizePng(raw, opaque)
}

async function main(): Promise<void> {
  await mkdir(SPLASH_DIR, { recursive: true })
  const svgs = {
    'icon.svg': await readFile(join(ASSETS_DIR, 'icon.svg'), 'utf8'),
    'icon-light.svg': await readFile(join(ASSETS_DIR, 'icon-light.svg'), 'utf8'),
    'icon-dark.svg': await readFile(join(ASSETS_DIR, 'icon-dark.svg'), 'utf8'),
    'icon-maskable.svg': await readFile(join(ASSETS_DIR, 'icon-maskable.svg'), 'utf8'),
  }

  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1 })
    const page = await context.newPage()

    for (const spec of ICON_ASSET_SPECS) {
      const png = await screenshotHtml(
        page,
        renderSvgHtml(svgs[spec.source], spec.width, spec.height),
        spec.width,
        spec.height,
        spec.opaque,
      )
      await writeFile(join(PUBLIC_DIR, spec.file), png)
    }

    const icoEntries: { size: number; png: Buffer }[] = []
    for (const size of FAVICON_ICO_SIZES) {
      const png = await screenshotHtml(
        page,
        renderSvgHtml(svgs['icon-dark.svg'], size, size),
        size,
        size,
        false,
      )
      icoEntries.push({ size, png })
    }
    await writeFile(join(PUBLIC_DIR, 'favicon.ico'), encodeIco(icoEntries))

    let totalSplashBytes = 0
    for (const spec of SPLASH_ASSET_SPECS) {
      const iconSvg = spec.theme === 'dark' ? svgs['icon-dark.svg'] : svgs['icon-light.svg']
      const png = await screenshotHtml(
        page,
        renderSplashHtml(spec, iconSvg),
        spec.width,
        spec.height,
        true,
      )
      totalSplashBytes += png.length
      await writeFile(join(PUBLIC_DIR, spec.file), png)
    }

    process.stdout.write(
      `Generated ${ICON_ASSET_SPECS.length} PNG icons, favicon.ico (${FAVICON_ICO_SIZES.join('/')}px), and ${SPLASH_ASSET_SPECS.length} splash PNGs (${Math.round(totalSplashBytes / 1024)} KiB total).\n`,
    )
  } finally {
    await browser.close()
  }
}

await main()
