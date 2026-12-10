import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { FAVICON_ICO_SIZES, ICON_ASSET_SPECS, SPLASH_ASSET_SPECS } from '../../../scripts/brand-specs.ts'
import { scanTags } from '../../../scripts/html-checks.ts'

const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
const PUBLIC_DIR = join(ROOT, 'public')
const ASSETS_DIR = join(ROOT, 'assets')
const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])

function readPngHeader(buf: Buffer): { width: number; height: number; colorType: number } {
  expect(buf.subarray(0, 8).equals(PNG_SIG)).toBe(true)
  expect(buf.toString('ascii', 12, 16)).toBe('IHDR')
  return {
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
    colorType: buf.readUInt8(25),
  }
}

describe('brand icons and splash assets', () => {
  it('ships valid, clean Alabaster Vessel SVGs without legacy teal or inline <style>', () => {
    const svgFiles = [
      join(ASSETS_DIR, 'icon.svg'),
      join(ASSETS_DIR, 'icon-light.svg'),
      join(ASSETS_DIR, 'icon-dark.svg'),
      join(ASSETS_DIR, 'icon-maskable.svg'),
      join(PUBLIC_DIR, 'icon.svg'),
      join(PUBLIC_DIR, 'icon-light.svg'),
      join(PUBLIC_DIR, 'icon-dark.svg'),
    ]
    for (const file of svgFiles) {
      const text = readFileSync(file, 'utf8')
      expect(text, file).toContain('<svg')
      expect(text, file).not.toMatch(/<style|<script|0d9488|>AN</i)
    }
  })

  it('ships every PWA and Apple Touch PNG icon with exact dimensions and expected opacity', () => {
    for (const spec of ICON_ASSET_SPECS) {
      const buf = readFileSync(join(PUBLIC_DIR, spec.file))
      const header = readPngHeader(buf)
      expect(header.width, spec.file).toBe(spec.width)
      expect(header.height, spec.file).toBe(spec.height)
      expect(header.colorType, spec.file).toBe(spec.opaque ? 2 : 6)
    }
  })

  it('ships a multi-size PNG-in-ICO favicon.ico covering 16, 32, and 48px', () => {
    const buf = readFileSync(join(PUBLIC_DIR, 'favicon.ico'))
    expect(buf.readUInt16LE(0)).toBe(0)
    expect(buf.readUInt16LE(2)).toBe(1)
    const count = buf.readUInt16LE(4)
    expect(count).toBe(FAVICON_ICO_SIZES.length)

    const sizes: number[] = []
    for (let i = 0; i < count; i += 1) {
      const base = 6 + i * 16
      const w = buf.readUInt8(base) || 256
      const h = buf.readUInt8(base + 1) || 256
      const bytes = buf.readUInt32LE(base + 8)
      const offset = buf.readUInt32LE(base + 12)
      const png = buf.subarray(offset, offset + bytes)
      const header = readPngHeader(png)
      expect(w).toBe(h)
      expect(header.width).toBe(w)
      expect(header.height).toBe(h)
      sizes.push(w)
    }
    expect(sizes).toEqual([...FAVICON_ICO_SIZES])
  })

  it('ships every iOS/iPadOS light and dark splash PNG and wires it 1:1 in index.html', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8')
    const tags = scanTags(html)

    const startupLinks = tags.filter(
      (tag) => tag.name === 'link' && tag.attrs.get('rel') === 'apple-touch-startup-image',
    )
    expect(startupLinks).toHaveLength(SPLASH_ASSET_SPECS.length)

    const byHref = new Map(startupLinks.map((tag) => [tag.attrs.get('href'), tag.attrs.get('media')]))
    for (const spec of SPLASH_ASSET_SPECS) {
      const href = `/${spec.file}`
      expect(byHref.get(href), href).toBe(spec.media)
      const buf = readFileSync(join(PUBLIC_DIR, spec.file))
      const header = readPngHeader(buf)
      expect(header.width, spec.file).toBe(spec.width)
      expect(header.height, spec.file).toBe(spec.height)
      expect(header.colorType, spec.file).toBe(2)
    }
  })

  it('wires adaptive light/dark favicons, Apple PWA meta tags, and the cold-boot splash in index.html', () => {
    const html = readFileSync(join(ROOT, 'index.html'), 'utf8')
    const tags = scanTags(html)

    const lightIcon = tags.find(
      (tag) => tag.name === 'link' && tag.attrs.get('data-theme-icon') === 'light',
    )
    const darkIcon = tags.find(
      (tag) => tag.name === 'link' && tag.attrs.get('data-theme-icon') === 'dark',
    )
    expect(lightIcon?.attrs.get('href')).toBe('/icon-light.svg')
    expect(lightIcon?.attrs.get('media')).toBe('(prefers-color-scheme: light)')
    expect(darkIcon?.attrs.get('href')).toBe('/icon-dark.svg')
    expect(darkIcon?.attrs.get('media')).toBe('(prefers-color-scheme: dark)')

    const capable = tags.find(
      (tag) => tag.name === 'meta' && tag.attrs.get('name') === 'apple-mobile-web-app-capable',
    )
    expect(capable?.attrs.get('content')).toBe('yes')
    expect(html).toContain('class="boot-splash"')
    expect(html).toContain('srcset="/icon-dark.svg"')
    expect(html).toContain('src="/icon-light.svg"')
  })
})
