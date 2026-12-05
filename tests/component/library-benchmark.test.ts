import { describe, expect, it } from 'vitest'

import { chart, libraryApp, song } from './library-harness'

/**
 * B2 PLAN.md §17 AM19: with 5,000 indexed songs, a search shows its rows in under a second, in
 * the DOM, from the moment the query changes.
 */
const SIZE = 5000
const WORDS = ['gracia', 'luz', 'camino', 'mercy', 'river', 'morning', 'corazón', 'alba', 'paz']

function items() {
  const out = []
  for (let i = 1; i <= SIZE; i += 1) {
    const word = WORDS[i % WORDS.length] ?? 'song'
    out.push(song(i, { title: `Song ${i} ${word}` }))
    out.push(chart(i, i, `{title: Song ${i}}\n{key: G}\n[G]Sing of ${word} and line ${i}`))
  }
  return out
}

describe('Library with 5,000 songs (AM19)', () => {
  it('shows search results in under 1,000 ms', { timeout: 180_000 }, async () => {
    const app = await libraryApp(items(), '/library')
    try {
      const deadline = Date.now() + 120_000
      expect(app.wrapper.findAll('[data-testid="song-row"]').length).toBeGreaterThan(0)
      while (!app.library.indexReady && Date.now() < deadline) await app.settle()
      expect(app.library.indexReady).toBe(true)
      expect(app.library.lists?.songs).toHaveLength(SIZE)
      expect(app.library.index()?.ids()).toHaveLength(SIZE)

      // Typed into the search box, so the input's own pause is part of the time.
      const box = app.wrapper.get('[data-testid="library-search"]')
      const started = performance.now()
      await box.setValue('mercy')
      const deadline2 = started + 5000
      const showing = () =>
        app.wrapper.findAll('[data-testid="song-row"]').every((row) => row.text().includes('mercy'))
      while (!showing() && performance.now() < deadline2) {
        await new Promise((resolve) => setTimeout(resolve, 5))
      }
      const elapsed = performance.now() - started
      console.info(`AM19: 5,000 songs, typed search to rows in ${elapsed.toFixed(0)} ms`)
      const rows = app.wrapper.findAll('[data-testid="song-row"]')
      expect(rows.length).toBeGreaterThan(0)
      expect(rows.every((row) => row.text().includes('mercy'))).toBe(true)
      // Every ninth song carries the word; the first page shows 100 of them.
      expect(app.wrapper.get('[data-testid="song-count"]').text()).toContain('556')
      expect(elapsed).toBeLessThan(1000)
    } finally {
      app.close()
    }
  })
})
