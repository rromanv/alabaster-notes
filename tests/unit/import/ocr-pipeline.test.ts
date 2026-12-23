import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { createLocalOcrSession } from '@/import/ocr/ocr-worker'
import { capturePdfCleanup, PDF_VERSION } from '@/import/ocr/pdf-lifetime'
import { runScanBatch } from '@/import/ocr/pipeline'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'
import { MAX_PREVIEW_BYTES, PREVIEW_SHARE } from '@/import/ocr/types'

import { deferred } from '../../support/idb'

const mocks = vi.hoisted(() => ({
  createWorker: vi.fn(),
  getDocument: vi.fn(),
}))
vi.mock('tesseract.js', () => ({
  createWorker: mocks.createWorker,
  OEM: { LSTM_ONLY: 1 },
  PSM: { AUTO: '3', SINGLE_BLOCK: '6' },
}))
vi.mock('pdfjs-dist', () => ({
  getDocument: mocks.getDocument,
  version: '6.5.438',
  PDFWorker: { create: () => ({ destroy: vi.fn() }) },
}))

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
const image = {
  id: 'image',
  kind: 'image',
  file: new File(
    [new Uint8Array([255, 216, 255, 192, 0, 11, 8, 0, 2, 0, 2, 1, 1, 17, 0])],
    'sample.jpg',
  ),
} as const
const ports: Port[] = []
class Port extends EventTarget {
  terminate = vi.fn()
  constructor() {
    super()
    ports.push(this)
  }
}
const release = vi.fn()
const destroy = vi.fn(() => Promise.resolve())
const readText = vi.fn(() => Promise.resolve())
const pageSize = vi.fn(() => ({ width: 2, height: 2 }))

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
  ports.length = 0
  vi.stubGlobal('Worker', Port)
  vi.stubGlobal('createImageBitmap', decode)
  vi.stubGlobal('document', {
    createElement: () => {
      const canvas = {
        getContext: (): object => ({
          canvas,
          drawImage: vi.fn(),
          fillRect: vi.fn(),
          getImageData: (_left: number, _top: number, width: number, height: number) => ({
            data: new Uint8ClampedArray(width * height * 4),
          }),
          putImageData: vi.fn(),
        }),
        toBlob: (callback: (blob: Blob) => void) => {
          callback(new Blob(['sample']))
        },
      }
      return canvas
    },
  })
  mocks.createWorker.mockResolvedValue(reader)
  mocks.getDocument.mockImplementation(({ data }: { data: Uint8Array }) => {
    const filterFactory = { destroy: release }
    const transport: {
      loadingTask?: object
      filterFactory: typeof filterFactory
      fontLoader: { clear: typeof release }
      commonObjs: { clear: typeof release }
      messageHandler: { destroy: typeof release }
    } = {
      filterFactory,
      fontLoader: { clear: release },
      commonObjs: { clear: release },
      messageHandler: { destroy: release },
    }
    const task = {
      _transport: transport,
      promise: Promise.resolve({
        _transport: transport,
        filterFactory,
        numPages: data[0] || 1,
        getPage: () =>
          Promise.resolve({
            getViewport: ({ scale }: { scale: number }) => {
              const { width, height } = pageSize()
              return { width: width * scale, height: height * scale }
            },
            getTextContent: async () => {
              await readText()
              return {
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
              }
            },
            render,
            cleanup: vi.fn(),
          }),
        cleanup: () => Promise.resolve(),
      }),
      destroy,
    }
    transport.loadingTask = task
    return task
  })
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
  expect(render).toHaveBeenCalledOnce()
  expect(readText).toHaveBeenCalledTimes(2)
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
  expect(decode).toHaveBeenCalledExactlyOnceWith(image.file)
  expect(recognize).toHaveBeenCalledOnce()
  expect(options.onItemWaitingAssets).toHaveBeenCalledWith('next', false)
  expect(options.registry.activeCount()).toBe(1)
  expect(terminate).toHaveBeenCalledOnce()
  options.registry.revokeAll()
})

it('keeps a small scanned PDF within the planned preview size near capacity', async () => {
  const options = batch()
  const file = new File([new Uint8Array([1])], 'label.pdf')
  const available = 700_000
  const square = { width: 700, height: 700 }
  const blob = new Blob([new Uint8Array(PREVIEW_SHARE - 4 * 700 * 700)])
  for (let index = 0; index < 33; index++) {
    options.registry.register(index < 20 ? 'first' : 'second', blob, square)
  }
  const extra = options.registry.remainingBytes() - available - 4 * 500 * 700
  options.registry.register('second', new Blob([new Uint8Array(extra)]), {
    width: 500,
    height: 700,
  })
  const previous = options.registry.urlsFor('second')
  expect(options.registry.remainingBytes()).toBe(available)
  pageSize
    .mockReturnValueOnce({ width: 200, height: 300 })
    .mockReturnValueOnce({ width: 200, height: 300 })
  try {
    await runScanBatch([{ ...scan, file }], options)
    expect(render).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ viewport: { width: 400, height: 600 } }),
    )
    expect(options.onItemDone).toHaveBeenCalledExactlyOnceWith(
      'scan',
      expect.objectContaining({
        previewPages: [expect.objectContaining({ width: 300, height: 450 })],
      }),
    )
    expect(options.onItemError).not.toHaveBeenCalled()
    expect(options.registry.urlsFor('second')).toEqual(previous)
    expect(options.registry.remainingBytes()).toBe(
      available - 4 * 300 * 450 - new Blob(['sample']).size,
    )
  } finally {
    options.registry.revokeAll()
  }
})

it('distinguishes an inaccessible PDF after header admission and continues to the next file', async () => {
  const options = batch()
  const file = new File(['%PDF-1.4'], 'unavailable.pdf')
  vi.spyOn(file, 'arrayBuffer').mockRejectedValueOnce(new Error('Unavailable'))
  await runScanBatch([{ ...scan, file }, text], options)
  expect(options.onItemError).toHaveBeenCalledExactlyOnceWith('scan', 'fileAccess', undefined)
  expect(ports).toHaveLength(1)
  expect(options.onItemDone).toHaveBeenCalledExactlyOnceWith(
    'text',
    expect.objectContaining({ sourceKind: 'pdf-text' }),
  )
  expect(options.ensureOcrReady).not.toHaveBeenCalled()
  options.registry.revokeAll()
})

it('pins the verified PDF.js version and refuses foreign cleanup handles', async () => {
  const actual = await vi.importActual<{ default: { version: string } }>('pdfjs-dist/package.json')
  expect(actual.default.version).toBe(PDF_VERSION)
  const task = { _transport: { loadingTask: {}, fontLoader: { clear: release } } }
  expect(() => capturePdfCleanup(task, { _transport: task._transport })).toThrow('pdfSupport')
  expect(release).not.toHaveBeenCalled()
})

it.each(['error', 'messageerror', 'silent'])(
  'bounds %s worker startup, then reads the next document',
  async (mode) => {
    vi.useFakeTimers()
    const options = batch()
    mocks.getDocument.mockImplementationOnce(() => {
      if (mode !== 'silent') queueMicrotask(() => ports[0]?.dispatchEvent(new Event(mode)))
      return { promise: new Promise<never>(() => {}), destroy: () => new Promise<never>(() => {}) }
    })
    const job = runScanBatch([scan, text], options)
    await vi.advanceTimersByTimeAsync(62_000)
    await job
    expect(options.onItemError).toHaveBeenCalledWith(
      'scan',
      mode === 'silent' ? 'timeout' : 'pdfLoad',
      undefined,
    )
    expect(options.onItemDone).toHaveBeenCalledWith(
      'text',
      expect.objectContaining({ sourceKind: 'pdf-text' }),
    )
    expect(ports).toHaveLength(2)
    for (const port of ports) expect(port.terminate).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    options.registry.revokeAll()
  },
)

it('cancels a stuck text stream after page one and restarts with no leaked previews', async () => {
  const options = batch()
  const abort = new AbortController()
  readText.mockResolvedValueOnce(undefined).mockImplementationOnce(() => {
    queueMicrotask(() => {
      abort.abort()
    })
    return new Promise<never>(() => {})
  })
  destroy.mockRejectedValueOnce(new Error('closed'))
  await runScanBatch([scan], { ...options, signal: abort.signal })
  expect(release).toHaveBeenCalledTimes(4)
  expect(destroy).toHaveBeenCalledOnce()
  expect(ports[0]?.terminate).toHaveBeenCalledOnce()
  expect(options.registry.remainingBytes()).toBe(MAX_PREVIEW_BYTES)
  expect(options.onItemError).not.toHaveBeenCalled()
  expect(options.onItemDone).not.toHaveBeenCalled()
  await runScanBatch([text], options)
  expect(options.onItemDone).toHaveBeenCalledOnce()
  expect(mocks.getDocument).toHaveBeenCalledWith(
    expect.objectContaining({ maxImageSize: 36_000_000, canvasMaxAreaInBytes: 32 * 1024 * 1024 }),
  )
  options.registry.revokeAll()
})

it('keeps successful results after a slow drain when document cleanup succeeds', async () => {
  vi.useFakeTimers()
  const options = batch()
  destroy.mockImplementationOnce(() => new Promise((resolve) => setTimeout(resolve, 2000)))
  const job = runScanBatch([text], options)
  await vi.advanceTimersByTimeAsync(1100)
  await job
  expect(ports[0]?.terminate).toHaveBeenCalledOnce()
  expect(release).toHaveBeenCalledTimes(4)
  expect(options.onItemDone).toHaveBeenCalledOnce()
  expect(options.onItemError).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1000)
  expect(options.registry.activeCount()).toBe(1)
  options.registry.revokeAll()
})

it('runs all remaining cleanups after a disposer throws, discarding only this result', async () => {
  const options = batch()
  destroy.mockRejectedValueOnce(new Error('failed'))
  release.mockImplementationOnce(() => {
    throw new Error('failed')
  })
  await runScanBatch([text, { ...text, id: 'next' }], options)
  expect(release).toHaveBeenCalledTimes(4)
  expect(options.onItemError).toHaveBeenCalledWith('text', 'pdfSupport', undefined)
  expect(options.registry.urlsFor('text')).toEqual([])
  expect(options.registry.urlsFor('next')).toHaveLength(1)
  options.registry.revokeAll()
})

async function cancelPhotoDuringDecode(options: ReturnType<typeof batch>) {
  const abort = new AbortController()
  const pending = deferred<Awaited<ReturnType<typeof decode>>>()
  decode.mockImplementationOnce(() => {
    queueMicrotask(() => {
      abort.abort()
    })
    return pending.promise
  })
  await runScanBatch([image], { ...options, signal: abort.signal })
  expect(decode).toHaveBeenCalledOnce()
  expect(options.onItemDone).not.toHaveBeenCalled()
  expect(options.onItemError).not.toHaveBeenCalled()
  expect(options.registry.activeCount()).toBe(0)
  return pending
}

it('closes a late bitmap before another source decode and never publishes cancelled work', async () => {
  vi.useFakeTimers()
  const options = batch()
  const pending = await cancelPhotoDuringDecode(options)
  const restarted = runScanBatch([image], options)
  await vi.advanceTimersByTimeAsync(1000)
  expect(decode).toHaveBeenCalledOnce()
  const close = vi.fn()
  pending.resolve({ width: 2, height: 2, close })
  await restarted
  expect(close).toHaveBeenCalledOnce()
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(decode.mock.invocationCallOrder[1] ?? 0)
  expect(options.onItemDone).toHaveBeenCalledOnce()
  options.registry.revokeAll()
})

it.each([text, scan])('closes the cancelled bitmap before opening a $id PDF', async (pdf) => {
  vi.useFakeTimers()
  const options = batch()
  const pending = await cancelPhotoDuringDecode(options)
  options.ensureOcrReady.mockClear().mockResolvedValue(pdf === scan)
  const onItemStart = vi.fn()
  const restarted = runScanBatch([pdf], { ...options, onItemStart })
  const close = vi.fn()
  try {
    await vi.advanceTimersByTimeAsync(4999)
    expect(onItemStart).toHaveBeenCalledWith(pdf.id)
    expect(ports).toHaveLength(0)
    expect(mocks.getDocument).not.toHaveBeenCalled()
    expect(render).not.toHaveBeenCalled()
    expect(options.onItemError).not.toHaveBeenCalled()
    expect(options.onItemDone).not.toHaveBeenCalled()
  } finally {
    pending.resolve({ width: 2, height: 2, close })
    await restarted
    options.registry.revokeAll()
  }
  expect(close).toHaveBeenCalledOnce()
  expect(close.mock.invocationCallOrder[0]).toBeLessThan(render.mock.invocationCallOrder[0] ?? 0)
  expect(options.onItemDone).toHaveBeenCalledExactlyOnceWith(
    pdf.id,
    expect.objectContaining({ sourceKind: pdf === text ? 'pdf-text' : 'ocr' }),
  )
  expect(options.ensureOcrReady).toHaveBeenCalledTimes(pdf === text ? 0 : 1)
  expect(recognize).toHaveBeenCalledTimes(pdf === text ? 0 : 2)
  expect(vi.getTimerCount()).toBe(0)
})

it('cancels and times out PDF restarts without bypassing a held bitmap, then retries', async () => {
  vi.useFakeTimers()
  const options = batch()
  const pending = await cancelPhotoDuringDecode(options)
  options.ensureOcrReady.mockClear().mockResolvedValue(false)
  const abort = new AbortController()
  const cancelled = runScanBatch([text], { ...options, signal: abort.signal })
  await vi.advanceTimersByTimeAsync(100)
  abort.abort()
  await cancelled
  expect(vi.getTimerCount()).toBe(0)
  const timedOut = runScanBatch([text], options)
  await vi.advanceTimersByTimeAsync(5000)
  await timedOut
  const close = vi.fn()
  pending.resolve({ width: 2, height: 2, close })
  await vi.advanceTimersByTimeAsync(0)
  expect(close).toHaveBeenCalledOnce()
  expect(options.onItemError).toHaveBeenCalledExactlyOnceWith('text', 'previousImage', undefined)
  expect(options.onItemDone).not.toHaveBeenCalled()
  expect(ports).toHaveLength(0)
  expect(render).not.toHaveBeenCalled()
  expect(options.registry.remainingBytes()).toBe(MAX_PREVIEW_BYTES)
  await runScanBatch([text], options)
  expect(render).toHaveBeenCalledOnce()
  expect(options.onItemDone).toHaveBeenCalledExactlyOnceWith(
    'text',
    expect.objectContaining({ sourceKind: 'pdf-text' }),
  )
  expect(options.ensureOcrReady).not.toHaveBeenCalled()
  expect(options.onItemWaitingAssets).not.toHaveBeenCalled()
  expect(options.registry.revokeAll()).toBe(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('waits for a timed-out photo in the same batch and resumes after a late rejection', async () => {
  vi.useFakeTimers()
  const pending = deferred<Awaited<ReturnType<typeof decode>>>()
  decode.mockReturnValueOnce(pending.promise)
  const options = batch()
  const job = runScanBatch([image, text], options)
  await vi.advanceTimersByTimeAsync(61_000)
  expect(options.onItemError).toHaveBeenCalledExactlyOnceWith('image', 'timeout', undefined)
  expect(ports).toHaveLength(0)
  pending.reject(new Error('Late decoder failure'))
  await job
  expect(options.onItemDone).toHaveBeenCalledExactlyOnceWith(
    'text',
    expect.objectContaining({ sourceKind: 'pdf-text' }),
  )
  expect(render).toHaveBeenCalledOnce()
  expect(recognize).not.toHaveBeenCalled()
  expect(options.registry.revokeAll()).toBe(1)
  expect(vi.getTimerCount()).toBe(0)
})

it('rejects mismatched decoded dimensions before OCR and closes the bitmap', async () => {
  const options = batch()
  const close = vi.fn()
  decode.mockResolvedValueOnce({ width: 10, height: 2, close })
  await runScanBatch([image], options)
  expect(close).toHaveBeenCalledOnce()
  expect(recognize).not.toHaveBeenCalled()
  expect(options.onItemError).toHaveBeenCalledWith('image', 'header', undefined)
})

it('blocks oversized sources at the decode edge even if classification was bypassed', async () => {
  const options = batch()
  const file = new File(
    [new Uint8Array([255, 216, 255, 192, 0, 11, 8, 32, 1, 0, 2, 1, 1, 17, 0])],
    'large.jpg',
  )
  await runScanBatch([{ ...image, file }], options)
  expect(decode).not.toHaveBeenCalled()
  expect(options.onItemError).toHaveBeenCalledWith('image', 'dimensions', undefined)
  expect(options.registry.activeCount()).toBe(0)
})

it('accepts a rotated source without retaining or decoding the original twice', async () => {
  const options = batch()
  const close = vi.fn()
  const file = new File(
    [new Uint8Array([255, 216, 255, 192, 0, 11, 8, 0, 3, 0, 2, 1, 1, 17, 0])],
    'portrait.jpg',
  )
  decode.mockResolvedValueOnce({ width: 3, height: 2, close })
  await runScanBatch([{ ...image, file }], options)
  expect(decode).toHaveBeenCalledExactlyOnceWith(file)
  expect(close).toHaveBeenCalledOnce()
  expect(options.onItemDone).toHaveBeenCalledWith(
    'image',
    expect.objectContaining({ previewPages: [expect.objectContaining({ width: 3, height: 2 })] }),
  )
  options.registry.revokeAll()
})

it.each(['success', 'error', 'abort'])(
  'releases the fallback image and source URL on %s',
  async (mode) => {
    const options = batch()
    const abort = new AbortController()
    const removed = vi.fn()
    const revoke = vi.spyOn(URL, 'revokeObjectURL')
    const create = vi.spyOn(URL, 'createObjectURL')
    vi.stubGlobal('createImageBitmap', undefined)
    vi.stubGlobal(
      'Image',
      class {
        naturalWidth = 2
        naturalHeight = 2
        onload: (() => void) | null = null
        onerror: (() => void) | null = null
        removeAttribute = removed
        set src(_url: string) {
          if (mode === 'abort') abort.abort()
          else if (mode === 'error') this.onerror?.()
          else this.onload?.()
        }
      },
    )
    try {
      await runScanBatch([image], { ...options, signal: abort.signal })
      expect(decode).not.toHaveBeenCalled()
      expect(removed).toHaveBeenCalledExactlyOnceWith('src')
      expect(revoke).toHaveBeenCalledExactlyOnceWith(create.mock.results[0]?.value)
      expect(options.onItemDone).toHaveBeenCalledTimes(mode === 'success' ? 1 : 0)
      expect(options.onItemError).toHaveBeenCalledTimes(mode === 'error' ? 1 : 0)
    } finally {
      options.registry.revokeAll()
      revoke.mockRestore()
      create.mockRestore()
    }
  },
)

it.each(['startup', 'recognition'])(
  'reclaims the native worker on %s failure without a library reply',
  async (stage) => {
    const options = batch()
    const port = new Port()
    mocks.createWorker.mockImplementationOnce(
      (_lang: string, _mode: number, config: { onSpawn: (port: Port) => void }) => {
        config.onSpawn(port)
        if (stage === 'startup') {
          queueMicrotask(() => port.dispatchEvent(new Event('error')))
          return new Promise<never>(() => {})
        }
        return Promise.resolve({
          ...reader,
          recognize: () => {
            queueMicrotask(() => port.dispatchEvent(new Event('messageerror')))
            return new Promise<never>(() => {})
          },
        })
      },
    )
    await runScanBatch([image, text], options)
    expect(stage === 'startup' ? port.terminate : terminate).toHaveBeenCalledOnce()
    expect(options.registry.urlsFor('image')).toEqual([])
    expect(options.onItemDone).toHaveBeenCalledExactlyOnceWith(
      'text',
      expect.objectContaining({ sourceKind: 'pdf-text' }),
    )
    options.registry.revokeAll()
  },
)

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
