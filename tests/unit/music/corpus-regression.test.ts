import { readdirSync, readFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { blocksText, project } from '@/editor/visual/project'
import { plainText } from '@/export/plain-text'
import { convert } from '@/import/convert'
import { detectFormat } from '@/import/detect'
import type { ImportExtension } from '@/import/read-files'
import { guitar, layoutChart, parseChart, piano } from '@/music'

const CORPUS_DIR = resolve(process.cwd(), 'tests/fixtures/chordpro/public-domain')
const SOURCES_PATH = join(CORPUS_DIR, 'SOURCES.md')

const ALLOWED_EXTENSIONS = new Set<string>([
  '.chordpro',
  '.cho',
  '.chopro',
  '.crd',
  '.txt',
  '.onsong',
])

function fixtureFiles(): string[] {
  return readdirSync(CORPUS_DIR)
    .filter((name) => name !== 'SOURCES.md')
    .sort()
}

function parseSourceFilenames(markdown: string): string[] {
  const names: string[] = []
  for (const line of markdown.split(/\r?\n/)) {
    const match = /^\|\s*`([^`]+)`\s*\|/.exec(line)
    if (match?.[1] !== undefined) names.push(match[1])
  }
  return names.sort()
}

describe('Real-world public-domain English & Spanish corpus regression (Milestone D AM3)', () => {
  it('SOURCES.md matches the public-domain fixture directory 1:1 with pre-1929 provenance', () => {
    const files = fixtureFiles()
    expect(files).toHaveLength(12)
    for (const file of files) {
      expect(ALLOWED_EXTENSIONS.has(extname(file).toLowerCase())).toBe(true)
    }
    const sourcesMd = readFileSync(SOURCES_PATH, 'utf8')
    expect(parseSourceFilenames(sourcesMd)).toEqual(files)
    expect(sourcesMd).toContain('pre-1929')
  })

  it('every corpus chart converts, parses, transposes through 12 keys + capos, round-trips Visual projection, validates chords, and exports plain text', () => {
    const files = fixtureFiles()
    for (const file of files) {
      const raw = readFileSync(join(CORPUS_DIR, file), 'utf8')
      const ext = extname(file).toLowerCase() as ImportExtension
      const format = detectFormat(raw, ext)
      if (file === 'roca-de-la-eternidad.txt') {
        expect(format).toBe('lyricsOnly')
      } else if (file === 'it-is-well-with-my-soul.txt') {
        expect(format).toBe('chordsOverLyrics')
      } else if (ext === '.onsong') {
        expect(format).toBe('onsong')
      } else {
        expect(format).toBe('chordpro')
      }

      const converted = convert(raw, format, { extension: ext })
      expect(converted.source.length).toBeGreaterThan(0)
      if (ext === '.onsong') {
        expect(converted.flags.filter((flag) => flag.code === 'headerValue')).toEqual([])
      }

      const parsed = parseChart(converted.source)
      expect(parsed.mode).toBe('structured')

      // All 12 chromatic transpositions + capo 0..7 + lyrics-only must render cleanly without throwing.
      for (let semitones = 0; semitones < 12; semitones += 1) {
        const capo = semitones % 8
        const layout = layoutChart(parsed, {
          transpose: { semitones },
          capo,
        })
        expect(layout.blocks.length).toBeGreaterThan(0)
        for (const block of layout.blocks) {
          for (const line of block.lines) {
            if (line.kind !== 'lyrics') continue
            for (const item of line.items) {
              if (item.kind !== 'unit') continue
              for (const segment of item.segments) {
                const sounding = segment.mark?.sounding
                if (sounding === null || sounding === undefined) continue
                const ctx = { capo, regionKey: segment.mark?.regionKey ?? null }
                const g = guitar.diagram(sounding, ctx)
                const p = piano.diagram(sounding, ctx)
                expect(g.status === 'unavailable' || g.frets.some((fret) => fret >= 0)).toBe(true)
                expect(p.status === 'unavailable' || p.keys.length > 0).toBe(true)
              }
            }
          }
        }
      }

      const lyricsOnly = layoutChart(parsed, { show: 'lyricsOnly' })
      expect(lyricsOnly.blocks.length).toBeGreaterThan(0)

      // Visual projection round-trip (pure `project()` / `blocksText()`, zero Tiptap dependency).
      const projected = project(converted.source, parsed)
      expect(projected).not.toBeNull()
      if (projected !== null) {
        expect(blocksText(projected)).toBe(converted.source)
      }

      // Plain-text export preserves readable content for every chart.
      const exported = plainText(converted.source, converted.title ?? file)
      expect(exported.trim().length).toBeGreaterThan(0)
    }
  })

  it('preserves UTF-8 BOM, CRLF, missing-header fallback, Spanish accents, and untrusted directives safely', () => {
    const santoRaw = readFileSync(join(CORPUS_DIR, 'santo-santo-santo.chordpro'), 'utf8')
    expect(santoRaw.startsWith('\uFEFF')).toBe(true)
    const santoParsed = parseChart(santoRaw)
    expect(santoParsed.metadata.language).toBe('es')
    expect(santoParsed.metadata.capo).toBe(2)

    const fountRaw = readFileSync(join(CORPUS_DIR, 'come-thou-fount.onsong'), 'utf8')
    expect(fountRaw.includes('\r\n')).toBe(true)
    const fountConv = convert(fountRaw, 'onsong', { extension: '.onsong' })
    expect(fountConv.source).toContain('{key: D}')

    const headerlessRaw = readFileSync(join(CORPUS_DIR, 'headerless-hymn.chordpro'), 'utf8')
    const headerlessParsed = parseChart(headerlessRaw)
    expect(headerlessParsed.metadata.title).toEqual([])
    expect(headerlessParsed.metadata.artist).toEqual([])
    expect(headerlessParsed.metadata.key).toBeNull()

    const joyfulRaw = readFileSync(join(CORPUS_DIR, 'joyful-joyful.chordpro'), 'utf8')
    const joyfulParsed = parseChart(joyfulRaw)
    expect(joyfulParsed.source).toContain('https://example.invalid/joy.jpg')
    const joyfulLayout = layoutChart(joyfulParsed)
    const serialized = JSON.stringify(joyfulLayout.blocks)
    // `{image}` is kept/ignored formatting, never rendered as an image tag or active script.
    expect(serialized).not.toContain('example.invalid/joy.jpg')
  })
})
