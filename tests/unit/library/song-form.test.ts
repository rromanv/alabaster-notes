import { describe, expect, it } from 'vitest'

import { validateSongForm, type SongFormValues } from '@/library/song-form'

/** The song form's rules (B2 PLAN.md §6.3; MR F2, F30), kept exactly through the Zod schema. */
const VALID: SongFormValues = {
  title: 'Luz del alba',
  alternateTitle: '',
  notes: '',
  sourceReference: '',
  newTags: '',
  artists: [],
  composers: [],
  tempo: '',
  time: '',
  duration: '',
  copyright: '',
}
const none = new Set<string>()
const changed = (...fields: string[]) => new Set(fields)

describe('validateSongForm', () => {
  it('passes a valid song', () => {
    expect(validateSongForm(VALID, none)).toEqual({})
  })

  it('always checks the title, alternate title, source and tags', () => {
    expect(validateSongForm({ ...VALID, title: '  ' }, none)).toEqual({ title: 'form.error.title' })
    expect(validateSongForm({ ...VALID, title: 'a'.repeat(301) }, none).title).toBe(
      'form.error.tooLong',
    )
    expect(validateSongForm({ ...VALID, alternateTitle: 'a'.repeat(301) }, none)).toEqual({
      alternateTitle: 'form.error.tooLong',
    })
    expect(validateSongForm({ ...VALID, sourceReference: 'a'.repeat(501) }, none)).toEqual({
      sourceReference: 'form.error.tooLong',
    })
    expect(validateSongForm({ ...VALID, newTags: `Fast, ${'a'.repeat(61)}` }, none)).toEqual({
      tags: 'form.error.tooLong',
    })
  })

  it('shows one error per field, the first rule that fails', () => {
    // Empty comes before braces; a too-long title with braces says it's too long.
    expect(validateSongForm({ ...VALID, title: '' }, changed('title')).title).toBe(
      'form.error.title',
    )
    expect(
      validateSongForm({ ...VALID, title: `{${'a'.repeat(300)}` }, changed('title')).title,
    ).toBe('form.error.tooLong')
    expect(validateSongForm({ ...VALID, title: 'Luz {x}' }, changed('title')).title).toBe(
      'form.error.braces',
    )
  })

  it('checks the other fields only once the musician changes them', () => {
    const legacy: SongFormValues = {
      ...VALID,
      notes: 'n'.repeat(5_001),
      artists: ['A'.repeat(301), 'Ana {x}'],
      composers: ['C'.repeat(301)],
      tempo: '72 bpm',
      time: 'cut time',
      copyright: 'C'.repeat(501),
    }
    // An imported chart with a legacy tempo and long credits saves after an unrelated edit.
    expect(validateSongForm(legacy, changed('title'))).toEqual({})
    expect(
      validateSongForm(
        legacy,
        changed('notes', 'artists', 'composers', 'tempo', 'time', 'copyright'),
      ),
    ).toEqual({
      notes: 'form.error.tooLong',
      artists: 'form.error.tooLong',
      composers: 'form.error.tooLong',
      tempo: 'form.error.tempo',
      time: 'form.error.time',
      copyright: 'form.error.tooLong',
    })
  })

  it('reads tempo and time as the form always has', () => {
    for (const tempo of ['1', '72', '400', '']) {
      expect(validateSongForm({ ...VALID, tempo }, changed('tempo'))).toEqual({})
    }
    for (const tempo of ['0', '401', '7.5', 'abc', '1000']) {
      expect(validateSongForm({ ...VALID, tempo }, changed('tempo')).tempo).toBe('form.error.tempo')
    }
    expect(validateSongForm({ ...VALID, time: '6/8' }, changed('time'))).toEqual({})
    expect(validateSongForm({ ...VALID, time: '6-8' }, changed('time')).time).toBe(
      'form.error.time',
    )
    expect(validateSongForm({ ...VALID, duration: '4:30' }, changed('duration'))).toEqual({})
    expect(validateSongForm({ ...VALID, duration: '1:05:00' }, changed('duration'))).toEqual({})
    expect(validateSongForm({ ...VALID, duration: '0:00' }, changed('duration')).duration).toBe(
      'form.error.duration',
    )
    expect(validateSongForm({ ...VALID, duration: '4:75' }, changed('duration')).duration).toBe(
      'form.error.duration',
    )
    expect(validateSongForm({ ...VALID, artists: ['Ana {x}'] }, changed('artists')).artists).toBe(
      'form.error.braces',
    )
    expect(validateSongForm({ ...VALID, copyright: '© {x}' }, changed('copyright')).copyright).toBe(
      'form.error.braces',
    )
  })
})
