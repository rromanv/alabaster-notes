import { describe, expect, it, vi } from 'vitest'

import {
  alignPagesToChordPro,
  hasSelectablePdfText,
  ocrFlagsFromTokens,
  pdfItemsToPositionedPage,
} from '@/import/ocr/align'
import { flatFieldNormalizePixels } from '@/import/ocr/pixels'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'
import type { PositionedPage, PositionedToken } from '@/import/ocr/types'
import { downloadOcrPacks } from '@/pwa/ocr-assets'

function tok(
  text: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  options?: { confidence?: number; source?: 'pdf-text' | 'ocr' },
): PositionedToken {
  return {
    text,
    bbox: { x0, y0, x1, y1 },
    confidence: options?.confidence ?? 95,
    source: options?.source ?? 'ocr',
  }
}

describe('PDF text extraction & selectable heuristic (G1 IMP-05)', () => {
  it('maps bottom-up PDF coordinates to top-down boxes and splits multi-word runs proportionally', () => {
    const page = pdfItemsToPositionedPage(1, 612, 792, [
      // Bottom-up ty=700 on a 792pt page => top-down y1=92, y0=80.
      { str: 'G       C', transform: [1, 0, 0, 1, 72, 700], width: 90, height: 12 },
      { str: 'Amazing grace', transform: [1, 0, 0, 1, 72, 682], width: 130, height: 12 },
    ])
    expect(page.tokens).toHaveLength(4)
    expect(page.tokens[0]?.text).toBe('G')
    expect(page.tokens[0]?.bbox.y0).toBe(80)
    expect(page.tokens[1]?.text).toBe('C')
    expect(page.tokens[1]?.bbox.x0).toBeGreaterThan(140)
    expect(page.tokens[2]?.text).toBe('Amazing')
    expect(page.tokens[3]?.text).toBe('grace')
    expect(hasSelectablePdfText(page.tokens)).toBe(true)
  })

  it('rejects sparse page-number or watermark text as non-selectable so OCR runs', () => {
    const sparse = pdfItemsToPositionedPage(1, 612, 792, [
      { str: '1', transform: [1, 0, 0, 1, 300, 40], width: 8, height: 10 },
      { str: 'Page', transform: [1, 0, 0, 1, 260, 40], width: 25, height: 10 },
    ])
    expect(hasSelectablePdfText(sparse.tokens)).toBe(false)
  })
})

describe('Bounding-box chord-to-lyric alignment & uncertainty flagging (G1 IMP-06)', () => {
  it('anchors chords above lyrics with start-of-word snap, mid-word anchor, trailing chord, skew tolerance & sections', () => {
    const page: PositionedPage = {
      pageNumber: 1,
      width: 1000,
      height: 1400,
      tokens: [
        // Metadata near top of page 1
        tok('Key:', 50, 40, 100, 60, { source: 'pdf-text' }),
        tok('G', 110, 40, 130, 60, { source: 'pdf-text' }),
        tok('Tempo:', 50, 70, 120, 90, { source: 'pdf-text' }),
        tok('76', 130, 70, 160, 90, { source: 'pdf-text' }),

        // Intro standalone chord row
        tok('Intro:', 50, 130, 120, 150, { source: 'pdf-text' }),
        tok('G', 50, 165, 70, 185, { source: 'pdf-text' }),
        tok('C', 140, 165, 160, 185, { source: 'pdf-text' }),
        tok('Em', 230, 165, 265, 185, { source: 'pdf-text' }),
        tok('D', 330, 165, 350, 185, { source: 'pdf-text' }),

        // Verse 1 section with slightly skewed baseline (+3px)
        tok('Verse', 50, 230, 110, 250, { source: 'pdf-text' }),
        tok('1', 118, 232, 130, 252, { source: 'pdf-text' }),

        // Chord row above lyric row:
        // G near start of "Amazing" (snap to index 0), C mid-word in "Hallelujah" (index 5 = x0 250), D trailing past end
        tok('G', 60, 270, 80, 290, { source: 'pdf-text' }),
        tok('C', 250, 273, 270, 293, { source: 'pdf-text' }),
        tok('D', 430, 271, 450, 291, { source: 'pdf-text' }),

        tok('Amazing', 50, 300, 150, 320, { source: 'pdf-text' }),
        tok('Hallelujah', 180, 302, 320, 322, { source: 'pdf-text' }),
      ],
    }

    const result = alignPagesToChordPro([page])
    expect(result.uncertainTokens).toEqual([])
    expect(result.source).toBe(
      [
        '{key: G}',
        '{tempo: 76}',
        '',
        '{start_of_intro: Intro}',
        '[G] [C] [Em] [D]',
        '{end_of_intro}',
        '',
        '{start_of_verse: Verse 1}',
        '[G]Amazing Halle[C]lujah [D]',
        '{end_of_verse}',
      ].join('\n'),
    )
  })

  it('flags slash chords, accidentals, handwritten marks, low confidence, ambiguous & Spanish solfege chords', () => {
    const page: PositionedPage = {
      pageNumber: 1,
      width: 1000,
      height: 1200,
      tokens: [
        // Section in Spanish
        tok('Coro', 50, 80, 110, 100),

        // OCR chord row with slash chord (confidence 80), accidental (confidence 75), malformed chord, stray scribble
        tok('D/F#', 50, 130, 110, 150, { confidence: 80 }),
        tok('F#m', 190, 130, 240, 150, { confidence: 75 }),
        tok('G/7', 310, 130, 360, 150, { confidence: 88 }),
        tok('~', 410, 130, 425, 150, { confidence: 30 }),

        // Lyric row with one low-confidence word
        tok('Santo', 50, 160, 140, 180, { confidence: 92 }),
        tok('eres', 190, 160, 260, 180, { confidence: 52 }),
        tok('Señor', 310, 160, 390, 180, { confidence: 94 }),

        // Solfege chord row above Spanish lyric
        tok('Sol', 50, 230, 95, 250, { confidence: 93 }),
        tok('Mim', 190, 230, 245, 250, { confidence: 91 }),
        tok('Cantamos', 50, 260, 170, 280, { confidence: 95 }),
        tok('hoy', 190, 260, 240, 280, { confidence: 95 }),
      ],
    }

    const result = alignPagesToChordPro([page])
    expect(result.source).toContain('{start_of_chorus: Coro}')
    expect(result.source).toContain('[D/F#]Santo [F#m]eres [G/7]Señor')
    expect(result.source).not.toContain('~')
    expect(result.source).toContain('[Sol]Cantamos [Mim]hoy')

    const reasons = result.uncertainTokens.map((item) => [item.token, item.reason])
    expect(reasons).toContainEqual(['D/F#', 'slashChord'])
    expect(reasons).toContainEqual(['F#m', 'accidental'])
    expect(reasons).toContainEqual(['G/7', 'slashChord'])
    expect(reasons).toContainEqual(['~', 'handwrittenMark'])
    expect(reasons).toContainEqual(['eres', 'lowConfidence'])
    expect(reasons).toContainEqual(['Sol', 'ambiguousChord'])
    expect(reasons).toContainEqual(['Mim', 'ambiguousChord'])

    // Every normalized bounding box stays within [0, 1] and flags deduplicate cleanly by line.
    for (const item of result.uncertainTokens) {
      expect(item.normalizedBbox.x0).toBeGreaterThanOrEqual(0)
      expect(item.normalizedBbox.x1).toBeLessThanOrEqual(1)
      expect(item.normalizedBbox.y0).toBeGreaterThanOrEqual(0)
      expect(item.normalizedBbox.y1).toBeLessThanOrEqual(1)
    }
    const flags = ocrFlagsFromTokens(result.uncertainTokens)
    expect(flags).toEqual([
      { line: 2, code: 'ocrUncertain' },
      { line: 3, code: 'ocrUncertain' },
    ])
  })

  it('keeps lyric sentences starting with "A" as lyrics rather than chord rows', () => {
    const page: PositionedPage = {
      pageNumber: 1,
      width: 800,
      height: 600,
      tokens: [
        tok('A', 50, 100, 68, 120, { source: 'pdf-text' }),
        tok('mighty', 76, 100, 160, 120, { source: 'pdf-text' }),
        tok('fortress', 170, 100, 260, 120, { source: 'pdf-text' }),
      ],
    }
    expect(alignPagesToChordPro([page]).source).toBe('A mighty fortress')
  })
})

describe('TempAssetRegistry cleanup contract (G1 IMP-07)', () => {
  it('tracks and revokes temporary object URLs per item and idempotently on revokeAll', () => {
    let seq = 0
    const revoked: string[] = []
    const registry = new TempAssetRegistry({
      createObjectURL: () => `blob:test/${++seq}`,
      revokeObjectURL: (url) => {
        revoked.push(url)
      },
    })

    const blob = new Blob(['x'], { type: 'image/png' })
    const size = { width: 1, height: 1 }
    const u1 = registry.register('scan-1', blob, size)
    const u2 = registry.register('scan-1', blob, size)
    const u3 = registry.register('scan-2', blob, size)

    expect(registry.activeCount()).toBe(3)
    expect(registry.urlsFor('scan-1')).toEqual([u1, u2])

    expect(registry.revokeItem('scan-1')).toBe(2)
    expect(registry.activeCount()).toBe(1)
    expect(registry.revokeItem('scan-1')).toBe(0)

    expect(registry.revokeAll()).toBe(1)
    expect(registry.activeCount()).toBe(0)
    expect(registry.revokeAll()).toBe(0)
    expect(revoked).toEqual([u1, u2, u3])
  })
})

describe('OCR asset download abort & flat-field normalization', () => {
  it('downloadOcrPacks returns status: null on abort so cached pack state is not overwritten', async () => {
    const controller = new AbortController()
    controller.abort()
    const postMessage = vi.fn()
    const result = await downloadOcrPacks(
      { postMessage } as unknown as ServiceWorker,
      ['pdf', 'core', 'spa'],
      controller.signal,
      vi.fn(),
    )
    expect(result).toEqual({ ok: false, reason: 'cancelled', status: null })
    expect(postMessage).not.toHaveBeenCalled()
  })

  it('flatFieldNormalizePixels rescues uneven shadows, paper on dark music stands, and dim photos', () => {
    const w = 100
    const h = 80
    const fillScene = (pixelAt: (x: number, y: number) => number): Uint8ClampedArray => {
      const rgba = new Uint8ClampedArray(w * h * 4)
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const v = pixelAt(x, y)
          const p = (y * w + x) * 4
          rgba[p] = v
          rgba[p + 1] = v
          rgba[p + 2] = v
          rgba[p + 3] = 255
        }
      }
      flatFieldNormalizePixels(rgba, w, h)
      return rgba
    }

    // 1. Uneven shadow across paper (left 140, right 225, ink 35).
    const shadowed = fillScene((x, y) => {
      if ((x === 15 || x === 80) && y >= 30 && y <= 50) return 35
      return x < 50 ? 140 : 225
    })
    expect(shadowed[(10 * w + 10) * 4]).toBe(255)
    expect(shadowed[(10 * w + 85) * 4]).toBe(255)
    expect(shadowed[(40 * w + 15) * 4]).toBe(0)
    expect(shadowed[(40 * w + 80) * 4]).toBe(0)

    // 2. Paper covering < 50% (40%) of a dark music stand (stand 20, paper 180, ink 35).
    const onDarkStand = fillScene((x, y) => {
      const onPaper = x >= 25 && x < 75 && y >= 8 && y < 72
      if (!onPaper) return 20
      return x === 50 && y >= 30 && y <= 50 ? 35 : 180
    })
    expect(onDarkStand[(40 * w + 40) * 4]).toBe(255)
    expect(onDarkStand[(40 * w + 50) * 4]).toBe(0)

    // 3. Dim full-frame capture (paper 95, ink 25).
    const dimPhoto = fillScene((x, y) => (x === 50 && y >= 30 && y <= 50 ? 25 : 95))
    expect(dimPhoto[(10 * w + 10) * 4]).toBe(255)
    expect(dimPhoto[(40 * w + 50) * 4]).toBe(0)
  })
})
