import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseChart } from '@/music'
import {
  DEFAULT_BPM,
  DEFAULT_TIME_SIGNATURE,
  formatDuration,
  lyricsOf,
  parseDurationSeconds,
  parseTempoBpm,
  parseTimeSignature,
  readHeader,
  resolveChartTiming,
  updateDirectives,
  type DirectiveChange,
} from '@/music/light'

import { fixture, fixtureNames } from './support'

const MUSIC = fileURLToPath(new URL('../../../src/client/music/', import.meta.url))

function edit(source: string, ...changes: DirectiveChange[]): string {
  const result = updateDirectives(source, changes)
  if (!result.ok) throw new Error(`refused: ${result.reason}`)
  return result.source
}

describe('readHeader', () => {
  it('reads the first value of single fields and every value of list fields', () => {
    const header = readHeader(
      '{title: Luz}\n{t: Second}\n{artist: Ana}\n{meta: artist Beto}\n{composer: C}\n{key: G}\n{tempo: 76}\n{time: 4/4}\n{duration: 4:30}\n{copyright: 2026 Ana}\n{meta: language es}\n[G]Luz\n{key: A}',
    )
    expect(header).toEqual({
      title: 'Luz',
      subtitle: null,
      artists: ['Ana', 'Beto'],
      composers: ['C'],
      lyricists: [],
      key: 'G',
      tempo: '76',
      time: '4/4',
      duration: '4:30',
      copyright: '2026 Ana',
      language: 'es',
    })
  })

  it('takes the key from the first key event, including {meta: key …}', () => {
    expect(readHeader('{meta: key Eb}\n[Eb]x\n{key: F}').key).toBe('Eb')
    expect(readHeader('[C]intro\n{key: D}\n[D]x').key).toBe('D')
  })

  it('ignores literal blocks, selector-qualified directives and comments', () => {
    const header = readHeader(
      '{title-es: Luz}\n# {title: Comment}\n{start_of_tab}\n{title: In tab}\n{end_of_tab}\n{title: Real}',
    )
    expect(header.title).toBe('Real')
  })

  it('reads a chart that starts with a BOM', () => {
    expect(readHeader('\uFEFF{title: Con BOM}\n[G]x').title).toBe('Con BOM')
  })

  it.each(fixtureNames())('agrees with parseChart on %s', (name) => {
    const source = fixture(name)
    const parsed = parseChart(source)
    if (parsed.mode !== 'structured') return
    const header = readHeader(source)
    const metadata = parsed.metadata
    expect(header.title).toBe(metadata.title[0] ?? null)
    expect(header.artists).toEqual(metadata.artist)
    expect(header.composers).toEqual(metadata.composer)
    expect(header.tempo).toBe(metadata.tempo)
    expect(header.time).toBe(metadata.time)
    expect(header.duration).toBe(metadata.duration[0] ?? null)
    expect(header.copyright).toBe(metadata.copyright[0] ?? null)
    expect(header.language).toBe(metadata.language)
    if (metadata.key !== null) expect(header.key).not.toBeNull()
  })

  it('parses and formats {duration} values in M:SS, H:MM:SS, and integer seconds', () => {
    expect(parseDurationSeconds('4:30')).toBe(270)
    expect(parseDurationSeconds('0:45')).toBe(45)
    expect(parseDurationSeconds('1:05:30')).toBe(3930)
    expect(parseDurationSeconds('270')).toBe(270)
    expect(parseDurationSeconds('0:00')).toBeNull()
    expect(parseDurationSeconds('0')).toBeNull()
    expect(parseDurationSeconds('4:65')).toBeNull()
    expect(parseDurationSeconds('-10')).toBeNull()
    expect(parseDurationSeconds('slow')).toBeNull()
    expect(parseDurationSeconds('99999')).toBeNull()
    expect(formatDuration(270)).toBe('4:30')
    expect(formatDuration(45)).toBe('0:45')
    expect(formatDuration(3930)).toBe('1:05:30')
  })

  it('parses {tempo} and {time} including compound worship meters and resolves chart timing', () => {
    expect(parseTempoBpm('76')).toBe(76)
    expect(parseTempoBpm('72 bpm')).toBe(72)
    expect(parseTempoBpm('120.6 BPM')).toBe(121)
    expect(parseTempoBpm('Slow')).toBeNull()
    expect(parseTempoBpm('0')).toBeNull()
    expect(parseTempoBpm('400')).toBeNull()

    expect(parseTimeSignature('4/4')).toMatchObject({
      beatsPerBar: 4,
      stepsPerBar: 4,
      subdivisionsPerBeat: 1,
      isCompound: false,
      label: '4/4',
    })
    expect(parseTimeSignature('C')).toEqual(DEFAULT_TIME_SIGNATURE)
    expect(parseTimeSignature('6/8')).toMatchObject({
      beatsPerBar: 2,
      stepsPerBar: 6,
      subdivisionsPerBeat: 3,
      isCompound: true,
      label: '6/8',
    })
    expect(parseTimeSignature('12/8')).toMatchObject({
      beatsPerBar: 4,
      stepsPerBar: 12,
      subdivisionsPerBeat: 3,
      isCompound: true,
    })
    expect(parseTimeSignature('4/3')).toBeNull()

    expect(resolveChartTiming({ tempo: 'Slow', time: null })).toEqual({
      bpm: DEFAULT_BPM,
      hasChartTempo: false,
      rawTempo: 'Slow',
      timeSignature: DEFAULT_TIME_SIGNATURE,
      hasChartTime: false,
    })
  })
})

describe('lyricsOf', () => {
  it('keeps sung words and drops chords, directives, comments and tabs', () => {
    expect(
      lyricsOf(
        '{title: X}\n# note\n{start_of_verse}\nA[G]mazing [C]grace\n[*x2] how sweet\n{start_of_tab}\ne|--0--|\n{end_of_tab}\n{c: Slowly}',
      ),
    ).toBe('Amazing grace\nhow sweet')
  })

  it('keeps accented text exactly as written', () => {
    expect(lyricsOf('[G]Corazón [D]ñandú')).toBe('Corazón ñandú')
  })
})

describe('updateDirectives', () => {
  it('replaces only the value span and keeps the directive form', () => {
    expect(edit('{t:Old}\r\n{meta: key G}\r\n[G]x', { field: 'title', op: { set: 'New' } })).toBe(
      '{t:New}\r\n{meta: key G}\r\n[G]x',
    )
    expect(edit('{meta: key G}\n[G]x', { field: 'key', op: { set: 'A' } })).toBe(
      '{meta: key A}\n[G]x',
    )
  })

  it('fills empty directives without doubling the separator', () => {
    expect(edit('{key}\nx', { field: 'key', op: { set: 'G' } })).toBe('{key: G}\nx')
    expect(edit('{key:}\nx', { field: 'key', op: { set: 'G' } })).toBe('{key: G}\nx')
    expect(edit('{meta: key}\nx', { field: 'key', op: { set: 'G' } })).toBe('{meta: key G}\nx')
  })

  it('edits only the first key event, never a later key change', () => {
    expect(edit('{key: G}\n[G]x\n{key: A}\n[A]y', { field: 'key', op: { set: 'F' } })).toBe(
      '{key: F}\n[G]x\n{key: A}\n[A]y',
    )
  })

  it('inserts after the header, which includes {key} and {capo} but stops at sections', () => {
    const prd = '{title: A New Song}\n{key: G}\n{capo: 2}\n\n{start_of_verse: Verse 1}\n[G]x'
    expect(edit(prd, { field: 'tempo', op: { set: '76' } })).toBe(
      '{title: A New Song}\n{key: G}\n{capo: 2}\n{tempo: 76}\n\n{start_of_verse: Verse 1}\n[G]x',
    )
    expect(edit('[G]lyrics first\n{key: G}', { field: 'artist', op: { add: 'Ana' } })).toBe(
      '{artist: Ana}\n[G]lyrics first\n{key: G}',
    )
  })

  it('writes language as {meta: language …} and keeps a leading BOM first', () => {
    expect(edit('\uFEFF[G]x', { field: 'language', op: { set: 'es' } })).toBe(
      '\uFEFF{meta: language es}\n[G]x',
    )
  })

  it('edits, adds and removes list entries by index, keeping their order', () => {
    const source = '{title: X}\n{artist: Ana}\n{artist: Beto}\n[G]x'
    expect(edit(source, { field: 'artist', op: { setAt: 1, value: 'Bea' } })).toBe(
      '{title: X}\n{artist: Ana}\n{artist: Bea}\n[G]x',
    )
    expect(edit(source, { field: 'artist', op: { add: 'Caro' } })).toBe(
      '{title: X}\n{artist: Ana}\n{artist: Beto}\n{artist: Caro}\n[G]x',
    )
    expect(edit(source, { field: 'artist', op: { removeAt: 0 } })).toBe(
      '{title: X}\n{artist: Beto}\n[G]x',
    )
  })

  it('removes only the directive span on a shared line', () => {
    expect(edit('{title: X} {key: G}\nx', { field: 'key', op: { set: null } })).toBe(
      '{title: X} \nx',
    )
    expect(edit('{title: X}\n{key: G}', { field: 'key', op: { set: null } })).toBe('{title: X}')
  })

  it('never touches literal blocks or selector-qualified directives', () => {
    const source = '{start_of_tab}\n{key: E}\n{end_of_tab}\n{key-es: D}\n[G]x'
    expect(edit(source, { field: 'key', op: { set: 'G' } })).toBe(`{key: G}\n${source}`)
  })

  it('refuses values that would break a directive, and missing entries', () => {
    expect(updateDirectives('x', [{ field: 'title', op: { set: 'a}b' } }])).toEqual({
      ok: false,
      reason: 'invalidValue',
    })
    expect(updateDirectives('x', [{ field: 'title', op: { set: 'a\nb' } }]).ok).toBe(false)
    expect(updateDirectives('x', [{ field: 'artist', op: { removeAt: 0 } }])).toEqual({
      ok: false,
      reason: 'noSuchEntry',
    })
  })

  it.each(['es-acentos.chordpro', 'crlf.chordpro', 'bom.chordpro'])(
    'adding then removing a field gives back %s byte for byte',
    (name) => {
      const source = fixture(name)
      expect(readHeader(source).copyright).toBeNull()
      const added = edit(source, { field: 'copyright', op: { set: '2026 Ana' } })
      expect(readHeader(added).copyright).toBe('2026 Ana')
      expect(edit(added, { field: 'copyright', op: { set: null } })).toBe(source)
    },
  )
})

describe('the light entry', () => {
  it('never reaches the full parser or Tonal through its imports (B1.1 §6.4)', () => {
    const seen = new Set<string>()
    const pending = [join(MUSIC, 'light.ts')]
    while (pending.length > 0) {
      const file = pending.pop()
      if (file === undefined || seen.has(file)) continue
      seen.add(file)
      const text = readFileSync(file, 'utf8')
      for (const match of text.matchAll(/(?:import|export)[^'"]*?from\s+'([^']+)'/g)) {
        const source = match[1] ?? ''
        expect(source).not.toMatch(/^@tonaljs\//)
        if (source.startsWith('.')) pending.push(`${resolve(dirname(file), source)}.ts`)
      }
    }
    expect(seen.size).toBeGreaterThan(3)
    for (const engine of ['parse-chart.ts', 'tag.ts', 'line-view.ts']) {
      expect(seen).not.toContain(join(MUSIC, 'parse', engine))
    }
    expect(seen).toContain(join(MUSIC, 'parse', 'directives.ts'))
  })
})

describe('updateDirectives indexes entries the way readHeader shows them', () => {
  it('skips an empty {artist} when removing or replacing by index (Round 1)', () => {
    const source = '{artist}\n{artist: Bob}\n{artist: Cleo}\n[G]Hi'
    expect(readHeader(source).artists).toEqual(['Bob', 'Cleo'])
    expect(edit(source, { field: 'artist', op: { removeAt: 0 } })).toBe(
      '{artist}\n{artist: Cleo}\n[G]Hi',
    )
    expect(edit(source, { field: 'artist', op: { setAt: 1, value: 'Dana' } })).toBe(
      '{artist}\n{artist: Bob}\n{artist: Dana}\n[G]Hi',
    )
  })

  it('sets a single field on its first non-empty entry, which is the one shown', () => {
    const source = '{tempo}\n{tempo: 72}\n[G]Hi'
    expect(readHeader(source).tempo).toBe('72')
    const next = edit(source, { field: 'tempo', op: { set: '80' } })
    expect(next).toBe('{tempo}\n{tempo: 80}\n[G]Hi')
    expect(readHeader(next).tempo).toBe('80')
  })
})
