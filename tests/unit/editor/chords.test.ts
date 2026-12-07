import { describe, expect, it } from 'vitest'

import { t } from '@/copy/en'
import { chordsInSong, keyAt, paletteLists, readChordEntry } from '@/editor/chords'
import { chartCopy } from '@/editor/export'
import { spacingFor } from '@/editor/visual/spacing'
import { parseChart } from '@/music'

/** The palette's checks and lists (B3 PLAN.md §6), and chord label spacing (§3.5). */
describe('chord entry', () => {
  it.each(['G', 'Em7', 'Dsus4', 'Bdim', 'Caug', 'C/E', 'F#m7b5', 'F♯m', 'N.C.'])(
    'accepts %s',
    (name) => {
      expect(readChordEntry(name).ok).toBe(true)
    },
  )
  it.each(['Chorus', 'x2', '', '  ', '[G]', '{G}', 'G\nC'])('refuses %j', (name) => {
    expect(readChordEntry(name).ok).toBe(false)
  })
})

describe('palette lists', () => {
  it('suggests from the key in effect at the cursor', () => {
    const parsed = parseChart('{key: G}\n[G]a\n{key: D}\n[D]b')
    expect(keyAt(parsed, 1)).toEqual({ tonic: 'G', mode: 'major' })
    expect(keyAt(parsed, 3)).toEqual({ tonic: 'D', mode: 'major' })
    const lists = paletteLists(keyAt(parsed, 1))
    expect(lists.keyName).toBe('G')
    expect(lists.triads.map((entry) => entry.symbol)).toContain('Em')
    expect(paletteLists(null).triads).toEqual([])
    expect(chordsInSong(parsed)).toEqual(['G', 'D'])
  })
})

describe('chord label spacing', () => {
  it('adds space only where labels would overlap on one row', () => {
    const spacing = spacingFor(
      [
        { x: 0, top: 0, labelWidth: 40 },
        { x: 10, top: 0, labelWidth: 20 },
        { x: 100, top: 0, labelWidth: 20 },
      ],
      500,
    )
    expect(spacing.before).toEqual([0, 34, 0])
    expect(spacing.after).toEqual([0, 0, 0])
  })

  it('keeps rows apart and makes room for a long label at the end', () => {
    const spacing = spacingFor(
      [
        { x: 0, top: 0, labelWidth: 50 },
        { x: 0, top: 30, labelWidth: 20 },
        { x: 290, top: 30, labelWidth: 30 },
      ],
      300,
    )
    expect(spacing.before).toEqual([0, 0, 0])
    expect(spacing.after).toEqual([0, 0, 20])
  })
})

describe('Export a Copy (§18 AM11)', () => {
  it('names the file for the song, safely, and keeps the text exactly', async () => {
    const file = chartCopy('Luz: del/Alba?', '\uFEFF{title: Luz}\r\n[G]Hola')
    expect(file.name).toBe('Luz delAlba.chordpro')
    expect(new Uint8Array(await file.blob.arrayBuffer())).toEqual(
      new TextEncoder().encode('\uFEFF{title: Luz}\r\n[G]Hola'),
    )
    expect(chartCopy('', 'x').name).toBe(`${t('name.untitled')}.chordpro`)
  })
})
