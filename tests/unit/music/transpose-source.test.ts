import { describe, expect, it } from 'vitest'

import { MAX_CHART_CHARS, parseChart, transposeSource, type ParsedChart } from '@/music'
import { chromaOf } from '@/music/theory/keys'

import { chordTokens, fixture } from './support'

/** Masks every chord root/bass and key tonic (independent regexes, not the engine's lexer). */
function mask(source: string): string {
  return source
    .replace(
      /\[([A-G][#b♯♭]?)([^\]]*?)(?:\/([A-G][#b♯♭]?))?\]/g,
      (_m, _root, suffix: string, bass?: string) =>
        bass === undefined ? `[R${suffix}]` : `[R${suffix}/B]`,
    )
    .replace(/(\{\s*(?:meta:\s*)?key:?\s*)([A-G][#b♯♭]?)/g, '$1K')
}

function ok(parsed: ParsedChart, semitones: number): string {
  const result = transposeSource(parsed, { semitones })
  if (!result.ok) throw new Error(result.reason)
  return result.text
}

const REWRITABLE = [
  'en-basic.chordpro',
  'es-acentos.chordpro',
  'directives-unknown.chordpro',
  'slash-and-extended.chordpro',
  'key-change.chordpro',
  'no-key.chordpro',
  'unicode-accidentals.chordpro',
  'bracket-words.chordpro',
  'crlf.chordpro',
  'bom.chordpro',
  'capo-hint.chordpro',
  'html-in-lyrics.chordpro',
]

describe('T11 transposeSource', () => {
  it.each([
    ['en-basic.chordpro', { semitones: 3 }, 'golden/en-basic.plus3.chordpro'],
    ['key-change.chordpro', { semitones: 2 }, 'golden/key-change.plus2.chordpro'],
    [
      'es-acentos.chordpro',
      { toKey: { tonic: 'Bb', mode: 'major' as const } },
      'golden/es-acentos.toBb.chordpro',
    ],
  ])('%s matches its hand-written golden file', (name, request, golden) => {
    const result = transposeSource(parseChart(fixture(name)), request)
    expect(result.ok && result.text).toBe(fixture(golden))
  })

  it.each(REWRITABLE)(
    'changes only roots, basses and key tonics of %s, for every offset',
    (name) => {
      const source = fixture(name)
      const parsed = parseChart(source)
      for (let n = 1; n <= 11; n += 1) {
        const text = ok(parsed, n)
        expect(mask(text)).toBe(mask(source))
        expect(text.split(/\r\n|\n|\r/).length).toBe(source.split(/\r\n|\n|\r/).length)
        expect(text.startsWith('\uFEFF')).toBe(source.startsWith('\uFEFF'))
        expect(text.match(/\r\n/g)?.length ?? 0).toBe(source.match(/\r\n/g)?.length ?? 0)
      }
    },
  )

  it.each(REWRITABLE)('+n then −n gives back the pitches of %s', (name) => {
    const parsed = parseChart(fixture(name))
    const pitches = (chart: ParsedChart) =>
      chart.chartLines.flatMap((line) =>
        line.kind === 'lyrics'
          ? line.tokens.flatMap((t) =>
              t.kind === 'chord' && t.chord.kind === 'chord'
                ? [
                    `${String(chromaOf(t.chord.root))}/${String(t.chord.bass === null ? '' : chromaOf(t.chord.bass))}`,
                  ]
                : [],
            )
          : [],
      )
    for (let n = 1; n <= 11; n += 1) {
      const back = parseChart(ok(parseChart(ok(parsed, n)), -n))
      expect(pitches(back)).toEqual(pitches(parsed))
    }
  })

  it.each(['en-basic.chordpro', 'key-change.chordpro', 'es-acentos.chordpro'])(
    '+n then −n gives back %s exactly (spelled conventionally for its keys)',
    (name) => {
      const source = fixture(name)
      for (let n = 1; n <= 11; n += 1)
        expect(ok(parseChart(ok(parseChart(source), n)), -n)).toBe(source)
    },
  )

  it('keeps bracket words as written and reports them', () => {
    const result = transposeSource(parseChart(fixture('bracket-words.chordpro')), { semitones: 2 })
    expect(result).toMatchObject({
      ok: true,
      keptAsWritten: ['Chorus', 'x2', 'Coda', 'Riff', 'Bridge'],
    })
    expect(result.ok && chordTokens(parseChart(result.text))).toEqual([
      'Chorus',
      'A',
      'x2',
      'Coda',
      'Riff',
      'N.C.',
      'Bridge',
    ])
  })

  it('returns the source unchanged for a zero offset', () => {
    const source = fixture('malformed.chordpro')
    expect(transposeSource(parseChart(source), { semitones: 0 })).toEqual({
      ok: true,
      text: source,
      changed: 0,
      keptAsWritten: [],
    })
  })

  it.each([
    ['malformed.chordpro', 'unreadable'],
    ['transpose-directive.chordpro', 'transposeInstruction'],
    ['literal-blocks.chordpro', 'chordGrid'],
  ])('refuses %s (%s)', (name, reason) => {
    expect(transposeSource(parseChart(fixture(name)), { semitones: 2 })).toEqual({
      ok: false,
      reason,
    })
  })

  it('transposes a chart that names an Object.prototype member (B1.1 D1)', () => {
    expect(ok(parseChart('{meta: constructor x}\n[G]a'), 2)).toBe('{meta: constructor x}\n[A]a')
  })

  it.each([
    ['x'.repeat(MAX_CHART_CHARS + 1), 'unreadable'],
    ['{key: G}\n{key-es: A}\n[G]a', 'conditionalKey'],
    ['{key: G}\n[G]a\n{key: H}\n[C]b', 'invalidKey'],
  ])('refuses %# (%s)', (source, reason) => {
    expect(transposeSource(parseChart(source), { semitones: 2 })).toEqual({ ok: false, reason })
  })

  it('refuses a target key it cannot reach', () => {
    expect(transposeSource(parseChart('[G]a'), { toKey: { tonic: 'A', mode: 'major' } })).toEqual({
      ok: false,
      reason: 'noKey',
    })
    expect(
      transposeSource(parseChart('{key: G}\n[G]a'), { toKey: { tonic: 'A', mode: 'minor' } }),
    ).toEqual({
      ok: false,
      reason: 'modeMismatch',
    })
  })

  it('saves a slash chord that reloads as the same chord (PR Round 1)', () => {
    const source = '{key: Gm}\n[D/F#]x [Gm]y'
    const up = ok(parseChart(source), 1)
    expect(up).toBe('{key: G#m}\n[D#/G]x [G#m]y')
    const back = parseChart(ok(parseChart(up), -1))
    expect(chordTokens(back)).toEqual(['D/F#', 'Gm'])
  })

  it('rewrites a key written with space before the colon (PR Round 1)', () => {
    expect(ok(parseChart('{meta : key C}\n[C]word'), 2)).toBe('{meta : key D}\n[D]word')
    expect(ok(parseChart('{key : C}\n[C]word'), 2)).toBe('{key : D}\n[D]word')
  })

  it('keeps a saved Do from turning into text next to a [Solo] cue (PR Round 1)', () => {
    const up = ok(parseChart('{key: Bb}\n[Ao]and [Solo]'), 5)
    expect(up).toBe('{key: Eb}\n[Do]and [Solo]')
    expect(parseChart(up).chartLines[1]).toMatchObject({
      tokens: [{ chord: { kind: 'chord', root: 'D' } }, {}, {}],
    })
  })

  it('refuses a chart whose literal block never ends, so nothing is half-moved (PR Rounds 1–2)', () => {
    for (const source of [
      '{key: G}\n[G]lyric\n{start_of_abc}\nK:G\n[G]notes',
      '{key: G}\n{start_of_tab}\ne|--3--|\n{end_of_grid}\n[C]x',
    ]) {
      expect(transposeSource(parseChart(source), { semitones: 2 })).toEqual({
        ok: false,
        reason: 'unclosedBlock',
      })
    }
  })

  it('refuses a selector-qualified grid like any grid (PR Round 3)', () => {
    expect(
      transposeSource(parseChart('{key: G}\n{sog-guitar}\n| G C |\n{eog}\n[G]verse'), {
        semitones: 2,
      }),
    ).toEqual({ ok: false, reason: 'chordGrid' })
  })

  it('moves chords around # comments and leaves the comments as written (PR Round 3)', () => {
    expect(ok(parseChart('{key: G}\n  # [Sol] rehearsal\n[Do]x [G]verse # Wait for [D]'), 2)).toBe(
      '{key: A}\n  # [Sol] rehearsal\n[Eo]x [A]verse # Wait for [D]',
    )
  })

  it('refuses a rewrite that would read back as a different chord (PR Round 3)', () => {
    expect(transposeSource(parseChart('{key: F#}\n[F#b9sus]x'), { semitones: 1 })).toEqual({
      ok: false,
      reason: 'ambiguousChord',
    })
    expect(ok(parseChart('{key: F#}\n[F#b9sus]x'), 2)).toBe('{key: Ab}\n[Abb9sus]x')
  })

  it('moves the lyrics between two tabs only through a full, refusable parse (PR Round 3)', () => {
    const source =
      '{key: G}\n{start_of_tab}\ne|--0--|\n{end_of_tab\n[C]mid\n{start_of_tab}\ne|--1--|\n{end_of_tab}'
    expect(transposeSource(parseChart(source), { semitones: 2 })).toEqual({
      ok: false,
      reason: 'unreadable',
    })
  })

  it('moves madd9, Maj7 and spaced groups with the rest of the chart (PR Round 2)', () => {
    expect(ok(parseChart('{key: G}\n[G]a [Emadd9]b [CMaj7]c [D7(b9, #11)]d'), 2)).toBe(
      '{key: A}\n[A]a [F#madd9]b [DMaj7]c [E7(b9, #11)]d',
    )
  })

  it('leaves a short solfège progression as written (PR Round 2)', () => {
    const source = '[Do]Santo [Fa]es [Sol]Dios [Do]'
    expect(transposeSource(parseChart(source), { semitones: 2 })).toMatchObject({
      ok: true,
      text: source,
      changed: 0,
      keptAsWritten: ['Do', 'Fa', 'Sol', 'Do'],
    })
  })

  it('rewrites {meta: key …} and inline keys at their exact spans (§17 AM8)', () => {
    expect(ok(parseChart('{meta: key  G}\n[G]a {key: D} [D]b'), 2)).toBe(
      '{meta: key  A}\n[A]a {key: E} [E]b',
    )
    expect(ok(parseChart('{key: A minor}\n[Am]x'), 3)).toBe('{key: C minor}\n[Cm]x')
  })
})
