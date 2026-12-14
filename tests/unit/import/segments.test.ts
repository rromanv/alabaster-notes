import { describe, expect, it, vi } from 'vitest'

import { MAX_CHART_CHARS, MAX_FILE_BYTES, MAX_SOURCE_BYTES } from '@/import/read-files'
import { editSegment, queueSegments, startReview, type ReviewEntry } from '@/import/segments'

const join = (...parts: string[]) => parts.join('\n{ns}\n')
const chars = 'x'.repeat(MAX_CHART_CHARS)
const bytes = '界'.repeat(MAX_SOURCE_BYTES / 3)

describe.each(['paste', 'scan'] as const)('%s review', (kind) => {
  const source = { kind, name: 'Sample' }

  it('checks inclusive UTF-16 and UTF-8 limits before assigning capacity', async () => {
    const text = join(chars, chars + 'x', bytes, bytes + 'x', 'sample', 'bad\0input', 'end\ud800')
    const enqueue = vi.fn((entries: readonly ReviewEntry[]) => Promise.resolve(entries.length - 1))
    const result = await queueSegments(startReview(text), source, enqueue)
    expect(enqueue).toHaveBeenCalledWith(
      [
        { name: 'Sample (#1)', text: chars },
        { name: 'Sample (#3)', text: bytes },
        { name: 'Sample (#5)', text: 'sample' },
      ],
      true,
    )
    expect(result.added).toBe(2)
    expect(result.remaining.map(({ position, problem }) => [position, problem])).toEqual([
      ['2', 'tooLarge'],
      ['4', 'tooLarge'],
      ['5', 'tooMany'],
      ['6', 'unreadable'],
      ['7', 'unreadable'],
    ])
  })

  it('keeps all oversized text editable and retries only the unqueued occurrences', async () => {
    const enqueue = vi.fn(() => Promise.resolve(1))
    const first = await queueSegments(startReview(join(chars + 'x', bytes + 'x')), source, enqueue)
    expect(enqueue).not.toHaveBeenCalled()
    expect(first.remaining.map((part) => part.text)).toEqual([chars + 'x', bytes + 'x'])
    editSegment(first, join('same', 'same'))
    const second = await queueSegments(first, source, enqueue)
    expect(second.remaining.map((part) => part.position)).toEqual(['1.2', '2'])
    const third = await queueSegments(second, source, enqueue)
    expect(enqueue).toHaveBeenLastCalledWith([{ name: 'Sample (#1.2)', text: 'same' }], true)
    expect(third.remaining.map((part) => part.position)).toEqual(['2'])
  })

  it('preserves empty separators and read failures without reporting overflow', async () => {
    const enqueue = vi.fn(() => Promise.resolve(-1))
    const empty = await queueSegments(startReview('{ns}'), source, enqueue)
    expect(empty.remaining).toEqual([{ position: null, text: '{ns}', problem: 'empty' }])
    expect(enqueue).not.toHaveBeenCalled()
    const failure = await queueSegments(startReview('  sample  '), source, enqueue)
    expect(failure.remaining).toEqual([
      { position: null, text: '  sample  ', problem: 'readFailed' },
    ])
  })
})

it('keeps the whole paste intact above the pre-split byte cap', async () => {
  const enqueue = vi.fn(() => Promise.resolve(1))
  const text = join('a'.repeat(MAX_FILE_BYTES), 'tail')
  const result = await queueSegments(startReview(text), { kind: 'paste', name: 'Example' }, enqueue)
  expect(enqueue).not.toHaveBeenCalled()
  expect(result.remaining).toEqual([{ position: null, text, problem: 'pasteLimit' }])
})
