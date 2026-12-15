import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createLocalOcrSession } from '@/import/ocr/ocr-worker'
import { runScanBatch } from '@/import/ocr/pipeline'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'

const mocks = vi.hoisted(() => ({
  createWorker: vi.fn(),
  getDocument: vi.fn(),
}))
vi.mock('tesseract.js', () => ({
  createWorker: mocks.createWorker,
  OEM: { LSTM_ONLY: 1 },
  PSM: { SINGLE_BLOCK: 6 },
}))
vi.mock('pdfjs-dist', () => ({ getDocument: mocks.getDocument, GlobalWorkerOptions: {} }))

const render = vi.fn(() => ({ promise: Promise.resolve() }))
const decode = vi.fn(() => Promise.resolve({ width: 2, height: 2, close: vi.fn() }))
const recognition = {
  data: {
    blocks: [
      {
        paragraphs: [
          {
            lines: [
              {
                words: [
                  { text: 'Inventory', confidence: 99, bbox: { x0: 0, y0: 0, x1: 2, y1: 2 } },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
}
const recognize = vi.fn(() => Promise.resolve(recognition))
const terminate = vi.fn(() => Promise.resolve())
const reader = { setParameters: vi.fn(() => Promise.resolve()), terminate, recognize }
const scan = { id: 'scan', kind: 'pdf', file: new File([new Uint8Array([2])], 'two.pdf') } as const
const text = {
  id: 'text',
  kind: 'pdf',
  file: new File([new Uint8Array([0])], 'labels.pdf'),
} as const
const image = { id: 'image', kind: 'image', file: new File(['sample'], 'sample.png') } as const

function batch() {
  return {
    lang: 'eng' as const,
    registry: new TempAssetRegistry(),
    ensureOcrReady: vi.fn(() => Promise.resolve(true)),
    canScan: vi.fn(() => Promise.resolve(true)),
    onItemDone: vi.fn(),
    onItemError: vi.fn(),
    onItemWaitingAssets: vi.fn(),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('document', {
    createElement: () => ({
      getContext: () => ({
        drawImage: vi.fn(),
        fillRect: vi.fn(),
        getImageData: () => ({ data: new Uint8ClampedArray(16) }),
        putImageData: vi.fn(),
      }),
      toBlob: (callback: (blob: Blob) => void) => {
        callback(new Blob(['sample']))
      },
    }),
  })
  mocks.createWorker.mockResolvedValue(reader)
  mocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => ({
    promise: Promise.resolve({
      numPages: data[0] || 1,
      getPage: () =>
        Promise.resolve({
          getViewport: () => ({ width: 2, height: 2 }),
          getTextContent: () =>
            Promise.resolve({
              items: data[0]
                ? []
                : [
                    {
                      str: 'Office inventory labels',
                      transform: [1, 0, 0, 1, 0, 20],
                      width: 120,
                      height: 10,
                    },
                  ],
            }),
          render,
          cleanup: vi.fn(),
        }),
      cleanup: () => Promise.resolve(),
    }),
    destroy: () => Promise.resolve(),
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('latches a blocked scan before any rendering, still completes the later text PDF', async () => {
  const options = batch()
  options.canScan.mockResolvedValueOnce(false)
  await runScanBatch([scan, image, { ...scan, id: 'next' }, text], options)
  expect(options.onItemWaitingAssets.mock.calls.map(([id]) => id)).toEqual([
    'scan',
    'image',
    'next',
  ])
  expect(options.onItemDone).toHaveBeenCalledWith(
    'text',
    expect.objectContaining({ sourceKind: 'pdf-text' }),
  )
  expect(options.canScan).toHaveBeenCalledOnce()
  expect(options.ensureOcrReady).toHaveBeenCalledOnce()
  expect(decode).not.toHaveBeenCalled()
  expect(render).toHaveBeenCalledOnce()
  expect(mocks.createWorker).not.toHaveBeenCalled()
  expect(options.onItemError).not.toHaveBeenCalled()
  options.registry.revokeAll()
})

it('stops before the next scanned page when a performer enters and can retry from scratch', async () => {
  const options = batch()
  options.canScan.mockImplementation(() => Promise.resolve(recognize.mock.calls.length === 0))
  await runScanBatch([scan], options)
  expect(render).toHaveBeenCalledTimes(2)
  expect(recognize).toHaveBeenCalledOnce()
  expect(terminate).toHaveBeenCalledOnce()
  expect(options.registry.activeCount()).toBe(0)
  expect(options.onItemDone).not.toHaveBeenCalled()
  expect(options.onItemWaitingAssets).toHaveBeenCalledWith('scan', false)
  options.canScan.mockResolvedValue(true)
  await runScanBatch([scan], options)
  expect(recognize).toHaveBeenCalledTimes(3)
  expect(options.onItemDone).toHaveBeenCalledWith('scan', expect.objectContaining({ pageCount: 2 }))
  expect(terminate).toHaveBeenCalledTimes(2)
  options.registry.revokeAll()
})

it('checks before decoding another image with a reused session', async () => {
  const options = batch()
  options.canScan.mockImplementation(() => Promise.resolve(recognize.mock.calls.length === 0))
  await runScanBatch([image, { ...image, id: 'next' }], options)
  expect(decode).toHaveBeenCalledTimes(2)
  expect(recognize).toHaveBeenCalledOnce()
  expect(options.onItemWaitingAssets).toHaveBeenCalledWith('next', false)
  expect(terminate).toHaveBeenCalledOnce()
  options.registry.revokeAll()
})

it('checks again immediately before recognition after setup', async () => {
  const options = batch()
  options.canScan.mockImplementation(() =>
    Promise.resolve(reader.setParameters.mock.calls.length === 0),
  )
  await runScanBatch([image], options)
  expect(terminate).toHaveBeenCalledOnce()
  expect(recognize).not.toHaveBeenCalled()
  expect(options.onItemWaitingAssets).toHaveBeenCalledWith('image', false)
  expect(options.registry.activeCount()).toBe(0)
})

it('recovers on a language failure even if createWorker never settles', async () => {
  const options = batch()
  mocks.createWorker.mockImplementationOnce(
    (_lang: string, _mode: number, { errorHandler }: { errorHandler: () => void }) => {
      errorHandler()
      return new Promise<never>(() => {})
    },
  )
  await runScanBatch([image, scan, text], options)
  expect(options.onItemWaitingAssets).toHaveBeenCalledWith('image', true)
  expect(options.onItemWaitingAssets).toHaveBeenCalledWith('scan', false)
  expect(options.onItemDone).toHaveBeenCalledWith(
    'text',
    expect.objectContaining({ sourceKind: 'pdf-text' }),
  )
  expect(mocks.createWorker).toHaveBeenCalledOnce()
  expect(options.registry.urlsFor('image')).toEqual([])
  options.registry.revokeAll()
})

it.each(['abort', 'timeout'])(
  'bounds startup on %s and disposes late worker handles',
  async (mode) => {
    vi.useFakeTimers()
    const abort = new AbortController()
    let deliver!: (worker: typeof reader) => void
    const started = new Promise<void>((resolve) => {
      mocks.createWorker.mockImplementationOnce(
        () =>
          new Promise<typeof reader>((complete) => {
            deliver = complete
            resolve()
          }),
      )
    })
    const session = createLocalOcrSession('eng', {
      signal: abort.signal,
      beforeScan: () => Promise.resolve(),
    })
    const rejected = expect(session).rejects.toMatchObject({
      reason: mode === 'abort' ? 'cancelled' : 'startup',
    })
    await started
    if (mode === 'abort') abort.abort()
    else await vi.advanceTimersByTimeAsync(60_000)
    await rejected
    deliver(reader)
    await vi.advanceTimersByTimeAsync(0)
    expect(terminate).toHaveBeenCalledOnce()
    expect(reader.setParameters).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
  },
)
