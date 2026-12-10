import { describe, expect, it } from 'vitest'

import {
  buildSongMap,
  expandDisplaySections,
  sectionHeading,
  sectionTone,
} from '@/library/section-map'

describe('sectionHeading & sectionTone', () => {
  it('returns explicit label verbatim and falls back to known section kind headings', () => {
    expect(sectionHeading({ kind: 'verse', label: 'Verse 1' })).toBe('Verse 1')
    expect(sectionHeading({ kind: 'chorus', label: null })).toBe('Chorus')
    expect(sectionHeading({ kind: 'bridge', label: null })).toBe('Bridge')
  })

  it('returns null for unknown kinds and Object.prototype keys without a label', () => {
    expect(sectionHeading({ kind: null, label: null })).toBeNull()
    expect(sectionHeading({ kind: 'part', label: null })).toBeNull()
    expect(sectionHeading({ kind: 'constructor', label: null })).toBeNull()
    expect(sectionHeading({ kind: 'toString', label: null })).toBeNull()
  })

  it('assigns chorus, bridge, verse, and muted tones across English and Spanish headings', () => {
    expect(sectionTone({ kind: 'chorus', label: null })).toBe('chorus')
    expect(sectionTone({ kind: null, label: 'Pre-Chorus' })).toBe('chorus')
    expect(sectionTone({ kind: null, label: 'Pre-Coro' })).toBe('chorus')
    expect(sectionTone({ kind: 'bridge', label: null })).toBe('bridge')
    expect(sectionTone({ kind: null, label: 'Puente' })).toBe('bridge')
    expect(sectionTone({ kind: 'verse', label: null })).toBe('verse')
    expect(sectionTone({ kind: null, label: 'Estrofa 2' })).toBe('verse')
    expect(sectionTone({ kind: 'intro', label: null })).toBe('muted')
    expect(sectionTone({ kind: 'outro', label: null })).toBe('muted')
    expect(sectionTone({ kind: null, label: 'Tag' })).toBe('muted')
    expect(sectionTone({ kind: 'part', label: 'Puente' })).toBe('bridge')
    expect(sectionTone({ kind: 'part', label: 'Chorus' })).toBe('chorus')
  })
})

describe('buildSongMap', () => {
  it('abbreviates English and Spanish sections and omits headerless / unknown blocks', () => {
    const entries = buildSongMap([
      { kind: null, label: null },
      { kind: 'intro', label: null },
      { kind: 'verse', label: 'Estrofa 1' },
      { kind: null, label: 'Pre-Coro' },
      { kind: 'chorus', label: 'Coro' },
      { kind: 'part', label: null },
      { kind: 'verse', label: 'Estrofa 2' },
      { kind: 'chorus', label: 'Coro' },
      { kind: 'bridge', label: 'Puente' },
      { kind: 'instrumental', label: 'Interludio' },
      { kind: 'outro', label: 'Final' },
      { kind: null, label: 'Especial' },
    ])

    expect(entries).toEqual([
      { blockIndex: 1, label: 'Intro', shortCode: 'I', ariaLabel: 'I, Intro', tone: 'muted' },
      {
        blockIndex: 2,
        label: 'Estrofa 1',
        shortCode: 'V1',
        ariaLabel: 'V1, Estrofa 1',
        tone: 'verse',
      },
      {
        blockIndex: 3,
        label: 'Pre-Coro',
        shortCode: 'PC',
        ariaLabel: 'PC, Pre-Coro',
        tone: 'chorus',
      },
      { blockIndex: 4, label: 'Coro', shortCode: 'C', ariaLabel: 'C, Coro', tone: 'chorus' },
      {
        blockIndex: 6,
        label: 'Estrofa 2',
        shortCode: 'V2',
        ariaLabel: 'V2, Estrofa 2',
        tone: 'verse',
      },
      { blockIndex: 7, label: 'Coro', shortCode: 'C', ariaLabel: 'C, Coro (2)', tone: 'chorus' },
      { blockIndex: 8, label: 'Puente', shortCode: 'B', ariaLabel: 'B, Puente', tone: 'bridge' },
      {
        blockIndex: 9,
        label: 'Interludio',
        shortCode: 'Inst',
        ariaLabel: 'Inst, Interludio',
        tone: 'muted',
      },
      { blockIndex: 10, label: 'Final', shortCode: 'O', ariaLabel: 'O, Final', tone: 'muted' },
      {
        blockIndex: 11,
        label: 'Especial',
        shortCode: 'Espec',
        ariaLabel: 'Espec, Especial',
        tone: 'muted',
      },
    ])
  })

  it('numbers multiple unnumbered verses sequentially while leaving a lone verse as V', () => {
    expect(buildSongMap([{ kind: 'verse', label: null }])[0]?.shortCode).toBe('V')
    expect(
      buildSongMap([
        { kind: 'verse', label: null },
        { kind: 'chorus', label: null },
        { kind: 'verse', label: null },
      ]).map((e) => e.shortCode),
    ).toEqual(['V1', 'C', 'V2'])
  })

  it('promotes EN/ES {comment} section headers inside headerless blocks into unified display cards and Song Map chips', () => {
    const blocks = [
      {
        kind: null,
        label: null,
        lines: [{ kind: 'comment', style: 'plain', text: 'Intro' }, { kind: 'lyrics' }],
      },
      {
        kind: 'chorus',
        label: null,
        lines: [{ kind: 'lyrics' }],
      },
      {
        kind: null,
        label: null,
        lines: [
          { kind: 'lyrics' },
          { kind: 'spacer' },
          { kind: 'comment', style: 'plain', text: 'Verse 1:' },
          { kind: 'comment', style: 'plain', text: 'Play softly on piano' },
          { kind: 'lyrics' },
          { kind: 'spacer' },
          { kind: 'comment', style: 'plain', text: 'Chorus' },
        ],
      },
    ]

    const expanded = expandDisplaySections(blocks)
    expect(expanded.map((b) => [b.kind, b.label, b.lines.length])).toEqual([
      [null, 'Intro', 1],
      ['chorus', null, 1],
      [null, null, 1],
      [null, 'Verse 1', 2],
      [null, null, 1],
    ])
    expect(buildSongMap(blocks).map((e) => [e.blockIndex, e.shortCode, e.label, e.tone])).toEqual([
      [0, 'I', 'Intro', 'muted'],
      [1, 'C', 'Chorus', 'chorus'],
      [3, 'V1', 'Verse 1', 'verse'],
    ])
  })
})
