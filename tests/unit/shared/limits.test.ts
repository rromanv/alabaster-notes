import { describe, expect, it } from 'vitest'

import { MAX_CHART_CHARS as IMPORT_MAX } from '@/import/read-files'
import { MAX_CHART_CHARS as ENGINE_MAX } from '@/music'

import { ArrangementBodySchema, SongBodySchema, TagBodySchema } from '../../../src/shared/entities'
import { fitUtf16, LIMITS } from '../../../src/shared/limits'

/** One set of limits for the Worker, the engine and the screens (MR PLAN-MIDREVIEW.md F30, A7). */
describe('shared limits', () => {
  it('the engine and the importer keep the synced chart limit', () => {
    // music/ keeps its own constant (its imports stay inside the engine); this keeps them equal.
    expect(ENGINE_MAX).toBe(LIMITS.chartSource)
    expect(IMPORT_MAX).toBe(LIMITS.chartSource)
  })

  it('the entity schemas accept each limit and refuse one more', () => {
    const song = (title: string) =>
      SongBodySchema.safeParse({
        title,
        language: 'en',
        isFavorite: false,
        isDraft: false,
        isArchived: false,
      }).success
    expect(song('a'.repeat(LIMITS.title))).toBe(true)
    expect(song('a'.repeat(LIMITS.title + 1))).toBe(false)
    const arrangement = (name: string) =>
      ArrangementBodySchema.safeParse({
        songId: '50000000-0000-4000-8000-000000000001',
        name,
        source: '',
      }).success
    expect(arrangement('a'.repeat(LIMITS.arrangementName))).toBe(true)
    expect(arrangement('a'.repeat(LIMITS.arrangementName + 1))).toBe(false)
    expect(TagBodySchema.safeParse({ label: 'a'.repeat(LIMITS.tag) }).success).toBe(true)
    expect(TagBodySchema.safeParse({ label: 'a'.repeat(LIMITS.tag + 1) }).success).toBe(false)
  })
})

describe('fitUtf16', () => {
  it('keeps text that fits, and trims longer text to the limit', () => {
    expect(fitUtf16('Luz', 3)).toBe('Luz')
    expect(fitUtf16('Luz del alba', 3)).toBe('Luz')
  })

  it('never ends on half of a character', () => {
    // "🎸" is two UTF-16 units; cutting through it drops the half left behind.
    expect(fitUtf16('ab🎸', 3)).toBe('ab')
    expect(fitUtf16('ab🎸', 4)).toBe('ab🎸')
    expect(fitUtf16('🎸'.repeat(200), LIMITS.title)).toHaveLength(LIMITS.title)
    expect(fitUtf16('a' + '🎸'.repeat(200), LIMITS.title)).toHaveLength(LIMITS.title - 1)
  })
})
