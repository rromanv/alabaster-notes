import { describe, expect, it } from 'vitest'

import { splitLines } from '@/music/source/lines'
import type { SourceLine } from '@/music/types'

import { fixture, fixtureNames } from './support'

/** Joins split lines back with their own terminators: the byte-for-byte round-trip oracle. */
const join = (lines: readonly SourceLine[]) =>
  lines.map((line) => line.text + line.terminator).join('')

describe('T1 lines keep their exact terminators', () => {
  it.each([
    ['', ['']],
    ['a', ['a']],
    ['a\n', ['a', '']],
    ['a\r\nb', ['a', 'b']],
    ['a\rb\nc\r\n', ['a', 'b', 'c', '']],
    ['\n\n', ['', '', '']],
  ])('%j splits into N + 1 records', (source, texts) => {
    const lines = splitLines(source)
    expect(lines.map((line) => line.text)).toEqual(texts)
    expect(join(lines)).toBe(source)
  })

  it('records each terminator and start offset', () => {
    expect(splitLines('a\r\nbc\rd')).toEqual([
      { text: 'a', terminator: '\r\n', start: 0 },
      { text: 'bc', terminator: '\r', start: 3 },
      { text: 'd', terminator: '', start: 6 },
    ])
  })

  it('keeps a BOM on the first line', () => {
    expect(splitLines('\uFEFFa\nb')[0]?.text).toBe('\uFEFFa')
  })

  it.each(fixtureNames())('round-trips %s byte for byte', (name) => {
    const source = fixture(name)
    expect(join(splitLines(source))).toBe(source)
  })

  it('reads the CRLF fixture with CRLF endings (kept by .gitattributes)', () => {
    expect(fixture('crlf.chordpro')).toContain('\r\n')
  })
})
