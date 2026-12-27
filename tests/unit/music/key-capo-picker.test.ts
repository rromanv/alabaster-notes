import { describe, expect, it } from 'vitest'

import {
  canApplyAccidental,
  canonicalKeyForChroma,
  formatNaturalLetterInNotation,
  formatShapeKeyForCapo,
  parseLightKey,
  resolveKeyFromLetterAndAccidental,
  shapeKeyLabelForCapo,
  smartCapoOptions,
} from '@/music/light'

describe('key-capo-picker light music helpers', () => {
  it('parses natural, flat, sharp, Unicode, and minor keys accurately', () => {
    expect(parseLightKey('A')).toEqual({
      letter: 'A',
      accidental: '',
      mode: 'major',
      chroma: 9,
      canonical: 'A',
    })
    expect(parseLightKey('Bb')).toEqual({
      letter: 'B',
      accidental: 'b',
      mode: 'major',
      chroma: 10,
      canonical: 'Bb',
    })
    expect(parseLightKey('F♯m')).toEqual({
      letter: 'F',
      accidental: '#',
      mode: 'minor',
      chroma: 6,
      canonical: 'F#m',
    })
    expect(parseLightKey('D minor')).toEqual({
      letter: 'D',
      accidental: '',
      mode: 'minor',
      chroma: 2,
      canonical: 'Dm',
    })
    // Preserves written non-canonical single-accidental spelling while reporting canonical key
    expect(parseLightKey('C#')).toEqual({
      letter: 'C',
      accidental: '#',
      mode: 'major',
      chroma: 1,
      canonical: 'Db',
    })
    expect(parseLightKey('')).toBeNull()
    expect(parseLightKey(null)).toBeNull()
  })

  it('disables enharmonic half-step pairs (Cb, Fb, E#, B#) and resolves black-key taps canonically', () => {
    expect(canApplyAccidental('C', 'b')).toBe(false)
    expect(canApplyAccidental('F', 'b')).toBe(false)
    expect(canApplyAccidental('E', '#')).toBe(false)
    expect(canApplyAccidental('B', '#')).toBe(false)
    expect(canApplyAccidental('C', '#')).toBe(true)
    expect(canApplyAccidental('D', 'b')).toBe(true)
    expect(canApplyAccidental('G', 'b')).toBe(true)
    expect(canApplyAccidental('F', '#')).toBe(true)

    expect(resolveKeyFromLetterAndAccidental('C', 'b', 'major')).toBeNull()
    expect(resolveKeyFromLetterAndAccidental('C', '#', 'major')).toBe('Db')
    expect(resolveKeyFromLetterAndAccidental('C', '#', 'minor')).toBe('C#m')
    expect(resolveKeyFromLetterAndAccidental('G', 'b', 'major')).toBe('F#')
    expect(resolveKeyFromLetterAndAccidental('B', 'b', 'major')).toBe('Bb')
    expect(resolveKeyFromLetterAndAccidental('A', '', 'minor')).toBe('Am')
  })

  it('produces ChartBuilder CAGED guitar capo positions for Key A: 2 (G), 5 (E), 7 (D), 9 (C)', () => {
    const options = smartCapoOptions({ soundingKey: 'A', instrument: 'guitar' })
    expect(options).toEqual([
      { fret: 0, shapeKey: null, shapeKeyDisplay: null, isSmart: true },
      { fret: 2, shapeKey: 'G', shapeKeyDisplay: 'G', isSmart: true },
      { fret: 5, shapeKey: 'E', shapeKeyDisplay: 'E', isSmart: true },
      { fret: 7, shapeKey: 'D', shapeKeyDisplay: 'D', isSmart: true },
      { fret: 9, shapeKey: 'C', shapeKeyDisplay: 'C', isSmart: true },
    ])
  })

  it('produces 3 to 4 smart capo positions for every major and minor key on guitar and ukulele', () => {
    for (let chroma = 0; chroma < 12; chroma += 1) {
      for (const mode of ['major', 'minor'] as const) {
        const key = canonicalKeyForChroma(chroma, mode)
        for (const instrument of ['guitar', 'ukulele'] as const) {
          const opts = smartCapoOptions({ soundingKey: key, instrument })
          expect(opts[0]?.fret).toBe(0)
          const nonZero = opts.slice(1)
          expect(nonZero.length).toBeGreaterThanOrEqual(2)
          expect(nonZero.length).toBeLessThanOrEqual(4)
          for (const opt of nonZero) {
            expect(opt.fret).toBeGreaterThanOrEqual(1)
            expect(opt.fret).toBeLessThanOrEqual(9)
            expect(opt.shapeKey).toBe(shapeKeyLabelForCapo(key, opt.fret))
          }
        }
      }
    }
  })

  it('adapts smart capo targets to Ukulele open keys (e.g. Bb -> A, G, F, D)', () => {
    const ukeBb = smartCapoOptions({ soundingKey: 'Bb', instrument: 'ukulele' })
    expect(ukeBb.slice(1).map((o) => [o.fret, o.shapeKey])).toEqual([
      [1, 'A'],
      [3, 'G'],
      [5, 'F'],
      [8, 'D'],
    ])
  })

  it('preserves an active non-CAGED capo fret in sorted order so stored overrides stay visible', () => {
    const opts = smartCapoOptions({ soundingKey: 'A', instrument: 'guitar', activeCapo: 3 })
    expect(opts.map((o) => [o.fret, o.shapeKey, o.isSmart])).toEqual([
      [0, null, true],
      [2, 'G', true],
      [3, 'F#', false],
      [5, 'E', true],
      [7, 'D', true],
      [9, 'C', true],
    ])
  })

  it('falls back to frets 1–7 for keyless charts and preserves higher active frets', () => {
    const keyless = smartCapoOptions({ soundingKey: null, activeCapo: 10 })
    expect(keyless.map((o) => o.fret)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 10])
    expect(keyless.every((o) => o.shapeKey === null)).toBe(true)
  })

  it('formats natural letters and capo shape keys across Solfege and German notations', () => {
    expect(formatNaturalLetterInNotation('G', 'major', 'solfege')).toBe('Sol')
    expect(formatNaturalLetterInNotation('B', 'major', 'german')).toBe('H')
    expect(formatNaturalLetterInNotation('A', 'minor', 'english')).toBe('Am')
    expect(formatShapeKeyForCapo('A', 2, 'solfege')).toBe('Sol')
    expect(formatShapeKeyForCapo('C', 1, 'german')).toBe('H')
    expect(formatShapeKeyForCapo('A', 0, 'english')).toBeNull()
  })
})
