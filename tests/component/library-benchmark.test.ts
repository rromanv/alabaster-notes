import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import ChartView from '@/components/music/ChartView.vue'
import { layoutChart, parseChart } from '@/music'

import { chart, libraryApp, song } from './library-harness'

/**
 * Representative 5,000-song performance benchmarks (B2 AM19, Milestone D AM8, PRD §7).
 * Note: runs in jsdom/Node as automated regression evidence; physical iPhone/iPad/Mac
 * cold-launch and search timings are verified in docs/device-verification.md §I.
 */
const SIZE = 5000
const WORDS = ['gracia', 'luz', 'camino', 'mercy', 'river', 'morning', 'corazón', 'alba', 'paz']
const CORPUS_DIR = resolve(process.cwd(), 'tests/fixtures/chordpro/public-domain')

const HEADER_DIRECTIVE_RE =
  /^\s*\{\s*(?:title|t|subtitle|st|artist|composer|lyricist|key|tempo|time|capo|meta|copyright|x_[\w-]+|diagrams|columns|colb|image)\b[^}]*\}\s*$/i

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted[mid] ?? 0
}

function buildCleanBody(raw: string, targetBytes = 2800): string {
  const cleaned = raw
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => !HEADER_DIRECTIVE_RE.test(line))
    .join('\n')
    .trim()
  const sections: string[] = []
  for (const match of cleaned.matchAll(/\{start_of_([a-z]+)[^}]*\}[\s\S]*?\{end_of_\1\}/gi)) {
    const block = match[0].trim()
    if (block.length > 0) sections.push(block)
  }
  const encoder = new TextEncoder()
  const parts = [cleaned]
  let idx = 0
  while (sections.length > 0 && encoder.encode(parts.join('\n\n')).byteLength < targetBytes) {
    const next = sections[idx % sections.length]
    if (next === undefined) break
    parts.push(next)
    idx += 1
  }
  return parts.join('\n\n')
}

function realisticTemplates(): readonly string[] {
  const names = [
    'amazing-grace.chordpro',
    'holy-holy-holy.chordpro',
    'santo-santo-santo.chordpro',
    'castillo-fuerte.chordpro',
  ]
  return names.map((name) => buildCleanBody(readFileSync(resolve(CORPUS_DIR, name), 'utf8')))
}

function items() {
  const templates = realisticTemplates()
  const out = []
  for (let i = 1; i <= SIZE; i += 1) {
    const word = WORDS[i % WORDS.length] ?? 'song'
    const base = templates[i % templates.length] ?? ''
    const source = [
      `{title: Song ${i} ${word}}`,
      '{key: G}',
      '',
      base,
      '',
      '{start_of_verse: Tag}',
      `[G]Sing of ${word} and line ${i}`,
      '{end_of_verse}',
      '',
    ].join('\n')
    out.push(song(i, { title: `Song ${i} ${word}` }))
    out.push(chart(i, i, source))
  }
  return out
}

describe('Library with 5,000 realistic ~3 KB songs (AM19, Milestone D AM8)', () => {
  it(
    'meets DOM search (<1,000 ms), index query (<300 ms), and typical chart render (<250 ms) targets',
    { timeout: 180_000 },
    async () => {
      const generated = items()
      const app = await libraryApp(generated, '/library')
      try {
        const deadline = Date.now() + 120_000
        expect(app.wrapper.findAll('[data-testid="song-row"]').length).toBeGreaterThan(0)
        while (!app.library.indexReady && Date.now() < deadline) await app.settle()
        expect(app.library.indexReady).toBe(true)
        expect(app.library.lists?.songs).toHaveLength(SIZE)
        const index = app.library.index()
        expect(index?.ids()).toHaveLength(SIZE)

        // 1. Warmed-up median-of-5 in-memory index query (< 300 ms).
        if (index === null) throw new Error('expected search index')
        index.search('mercy')
        const queryTimes: number[] = []
        for (const q of ['mercy', 'gracia', 'corazon', 'morning', 'alba']) {
          const t0 = performance.now()
          const ids = index.search(q)
          queryTimes.push(performance.now() - t0)
          expect(ids.length).toBeGreaterThan(0)
        }
        const medianQueryMs = median(queryTimes)
        console.info(
          `MD-AM8: 5,000 songs (~3 KB each), median index query = ${medianQueryMs.toFixed(1)} ms`,
        )
        expect(medianQueryMs).toBeLessThan(300)

        // 2. Typed DOM search round-trip (< 1,000 ms).
        const box = app.wrapper.get('[data-testid="library-search"]')
        const started = performance.now()
        await box.setValue('mercy')
        const deadline2 = started + 5000
        const showing = () =>
          app.wrapper
            .findAll('[data-testid="song-row"]')
            .every((row) => row.text().includes('mercy'))
        while (!showing() && performance.now() < deadline2) {
          await new Promise((resolve) => setTimeout(resolve, 5))
        }
        const domElapsed = performance.now() - started
        console.info(
          `AM19: 5,000 songs (~3 KB each), typed DOM search to rows = ${domElapsed.toFixed(0)} ms`,
        )
        const rows = app.wrapper.findAll('[data-testid="song-row"]')
        expect(rows.length).toBeGreaterThan(0)
        expect(rows.every((row) => row.text().includes('mercy'))).toBe(true)
        expect(app.wrapper.get('[data-testid="song-count"]').text()).toContain('556')
        expect(domElapsed).toBeLessThan(1000)

        // 3. Warmed-up median-of-5 typical chart render on amazing-grace.chordpro (< 250 ms).
        const typicalSource = readFileSync(resolve(CORPUS_DIR, 'amazing-grace.chordpro'), 'utf8')
        const warmParsed = parseChart(typicalSource)
        const warmWrapper = mount(ChartView, { props: { layout: layoutChart(warmParsed) } })
        warmWrapper.unmount()

        const renderTimes: number[] = []
        for (let run = 0; run < 5; run += 1) {
          const t0 = performance.now()
          const parsed = parseChart(typicalSource)
          const layout = layoutChart(parsed, { transpose: { semitones: run } })
          const rendered = mount(ChartView, { props: { layout } })
          expect(rendered.findAll('[data-testid="chart-chord"]').length).toBeGreaterThan(0)
          renderTimes.push(performance.now() - t0)
          rendered.unmount()
        }
        const medianRenderMs = median(renderTimes)
        console.info(
          `MD-AM8: typical chart render (amazing-grace.chordpro), median = ${medianRenderMs.toFixed(1)} ms`,
        )
        expect(medianRenderMs).toBeLessThan(250)
      } finally {
        app.close()
      }
    },
  )
})
