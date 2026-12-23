import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { runScanBatch } from '@/import/ocr/pipeline'
import {
  canFallbackToLocalOcr,
  extractSmartScanPage,
  scanErrorForSmartOutcome,
  stitchSmartScanPages,
} from '@/import/ocr/smart-scan'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'

const mocks = vi.hoisted(() => ({
  createWorker: vi.fn(),
  getDocument: vi.fn(),
}))

vi.mock('tesseract.js', () => ({
  createWorker: mocks.createWorker,
  OEM: { LSTM_ONLY: 1 },
  PSM: { AUTO: '3', SINGLE_BLOCK: '6' },
}))

const imageFile = new File(
  [new Uint8Array([255, 216, 255, 192, 0, 11, 8, 0, 2, 0, 2, 1, 1, 17, 0])],
  'chart.jpg',
  { type: 'image/jpeg' },
)

const recognize = vi.fn(() =>
  Promise.resolve({
    data: {
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  words: [
                    { text: 'Fallback', confidence: 95, bbox: { x0: 0, y0: 0, x1: 60, y1: 16 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  }),
)
const reader = {
  setParameters: vi.fn(() => Promise.resolve()),
  terminate: vi.fn(() => Promise.resolve()),
  recognize,
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(() => Promise.resolve({ width: 2, height: 2, close: vi.fn() })),
  )
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        width: 0,
        height: 0,
        getContext: (): object => ({
          canvas,
          drawImage: vi.fn(),
          fillRect: vi.fn(),
          getImageData: (_l: number, _t: number, width: number, height: number) => ({
            data: new Uint8ClampedArray(width * height * 4),
          }),
          putImageData: vi.fn(),
        }),
        toBlob: (cb: (blob: Blob | null) => void, type?: string) => {
          cb(new Blob(['jpeg-bytes'], { type: type ?? 'image/png' }))
        },
      }
      return canvas
    },
  })
  mocks.createWorker.mockResolvedValue(reader)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('Smart Scan client helpers', () => {
  it('deduplicates repeated song-level metadata across pages 2+ while preserving genuine key changes', () => {
    const page1 = [
      '{title: Amazing Grace}',
      '{artist: John Newton}',
      '{key: G}',
      '{tempo: 72}',
      '{start_of_verse: Verse 1}',
      '[G]Amazing grace',
      '{end_of_verse}',
    ].join('\n')

    const page2 = [
      '{title: Amazing Grace}',
      '{artist: John Newton}',
      '{key: G}',
      '{key: A}',
      '{start_of_chorus: Chorus}',
      '[A]My chains are gone',
      '{end_of_chorus}',
    ].join('\n')

    expect(stitchSmartScanPages([page1, page2])).toBe(
      [
        '{title: Amazing Grace}',
        '{artist: John Newton}',
        '{key: G}',
        '{tempo: 72}',
        '{start_of_verse: Verse 1}',
        '[G]Amazing grace',
        '{end_of_verse}',
        '',
        '{key: A}',
        '{start_of_chorus: Chorus}',
        '[A]My chains are gone',
        '{end_of_chorus}',
      ].join('\n'),
    )
  })

  it('classifies HTTP outcomes and fallback eligibility accurately', async () => {
    expect(canFallbackToLocalOcr('offline')).toBe(true)
    expect(canFallbackToLocalOcr('retry')).toBe(true)
    expect(canFallbackToLocalOcr('server-error')).toBe(true)
    expect(canFallbackToLocalOcr('auth-required')).toBe(false)
    expect(scanErrorForSmartOutcome('auth-required')).toBe('smart-auth')
    expect(scanErrorForSmartOutcome('offline')).toBe('smart-offline')
    expect(scanErrorForSmartOutcome('retry')).toBe('smart-retry')
    expect(scanErrorForSmartOutcome('server-error')).toBe('smart-failed')

    const blob = new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' })
    const res401 = await extractSmartScanPage(
      {
        fetch: () =>
          Promise.resolve(
            new Response(JSON.stringify({ error: { code: 'AUTH_REQUIRED', message: 'Sign in' } }), {
              status: 401,
              headers: { 'Content-Type': 'application/json' },
            }),
          ),
        online: () => true,
        now: () => 0,
      },
      blob,
    )
    expect(res401).toEqual({ ok: false, kind: 'auth-required' })

    const res429 = await extractSmartScanPage(
      {
        fetch: () =>
          Promise.resolve(new Response('', { status: 429, headers: { 'Retry-After': '10' } })),
        online: () => true,
        now: () => 0,
      },
      blob,
    )
    expect(res429).toEqual({ ok: false, kind: 'retry' })
  })
})

describe('runScanBatch Smart Scan mode & graceful fallback', () => {
  it('succeeds without downloading Tesseract packs when Smart Scan returns ChordPro', async () => {
    const registry = new TempAssetRegistry()
    const ensureOcrReady = vi.fn(() => Promise.resolve(false))
    const onItemDone = vi.fn()
    const smartScanExtractor = vi.fn(() =>
      Promise.resolve({
        ok: true as const,
        source: '{start_of_verse: Verse 1}\n[G]Hello\n{end_of_verse}',
      }),
    )
    try {
      await runScanBatch([{ id: 's1', kind: 'image', file: imageFile }], {
        lang: 'eng',
        mode: 'smart',
        registry,
        ensureOcrReady,
        canScan: () => Promise.resolve(true),
        smartScanExtractor,
        onItemDone,
      })
      expect(ensureOcrReady).not.toHaveBeenCalled()
      expect(mocks.createWorker).not.toHaveBeenCalled()
      expect(onItemDone).toHaveBeenCalledWith(
        's1',
        expect.objectContaining({
          sourceKind: 'ai',
          source: '{start_of_verse: Verse 1}\n[G]Hello\n{end_of_verse}',
          pageCount: 1,
        }),
      )
    } finally {
      registry.revokeAll()
    }
  })

  it('automatically falls back to on-device OCR with usedFallback: true when Smart Scan is offline and packs are available', async () => {
    const registry = new TempAssetRegistry()
    const onItemDone = vi.fn()
    try {
      await runScanBatch([{ id: 's2', kind: 'image', file: imageFile }], {
        lang: 'eng',
        mode: 'smart',
        registry,
        ensureOcrReady: () => Promise.resolve(true),
        canScan: () => Promise.resolve(true),
        isLocalFallbackReady: () => Promise.resolve(true),
        smartScanExtractor: () => Promise.resolve({ ok: false, kind: 'offline' }),
        onItemDone,
      })
      expect(mocks.createWorker).toHaveBeenCalledOnce()
      expect(onItemDone).toHaveBeenCalledWith(
        's2',
        expect.objectContaining({
          sourceKind: 'ocr',
          source: 'Fallback',
          usedFallback: true,
        }),
      )
    } finally {
      registry.revokeAll()
    }
  })

  it('surfaces smart-offline without starting Tesseract when local fallback packs are not ready', async () => {
    const registry = new TempAssetRegistry()
    const onItemError = vi.fn()
    try {
      await runScanBatch([{ id: 's3', kind: 'image', file: imageFile }], {
        lang: 'eng',
        mode: 'smart',
        registry,
        ensureOcrReady: () => Promise.resolve(false),
        canScan: () => Promise.resolve(true),
        isLocalFallbackReady: () => Promise.resolve(false),
        smartScanExtractor: () => Promise.resolve({ ok: false, kind: 'offline' }),
        onItemError,
      })
      expect(mocks.createWorker).not.toHaveBeenCalled()
      expect(onItemError).toHaveBeenCalledWith('s3', 'smart-offline', undefined)
    } finally {
      registry.revokeAll()
    }
  })

  it('stops cleanly with smart-auth on 401 without falling back', async () => {
    const registry = new TempAssetRegistry()
    const onItemError = vi.fn()
    const isLocalFallbackReady = vi.fn(() => Promise.resolve(true))
    try {
      await runScanBatch([{ id: 's4', kind: 'image', file: imageFile }], {
        lang: 'eng',
        mode: 'smart',
        registry,
        ensureOcrReady: () => Promise.resolve(true),
        canScan: () => Promise.resolve(true),
        isLocalFallbackReady,
        smartScanExtractor: () => Promise.resolve({ ok: false, kind: 'auth-required' }),
        onItemError,
      })
      expect(isLocalFallbackReady).not.toHaveBeenCalled()
      expect(mocks.createWorker).not.toHaveBeenCalled()
      expect(onItemError).toHaveBeenCalledWith('s4', 'smart-auth', undefined)
    } finally {
      registry.revokeAll()
    }
  })
})
