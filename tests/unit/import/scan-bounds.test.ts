import { expect, it, vi } from 'vitest'

import { checkDimensions, imageSize } from '@/import/ocr/image-header'
import { classifyScanFile } from '@/import/ocr/pipeline'
import { previewSize, scaled } from '@/import/ocr/raster'
import { TempAssetRegistry } from '@/import/ocr/temp-registry'
import { MAX_PREVIEW_BYTES, PREVIEW_SHARE } from '@/import/ocr/types'

import { deferred } from '../../support/idb'

function jpeg(width: number, height: number, metadata: BlobPart[] = []) {
  return new File(
    [
      new Uint8Array([255, 216]),
      ...metadata,
      new Uint8Array([255, 192, 0, 11, 8, height >> 8, height, width >> 8, width, 1, 1, 17, 0]),
    ],
    'label.jpg',
  )
}

function png(metadata: BlobPart[] = []) {
  const head = new Uint8Array(33)
  head.set([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 3, 0, 0, 0, 2])
  return new File([head, ...metadata, new Uint8Array(4), 'IDAT', new Uint8Array(4)], 'box.png')
}

function webp(parts: BlobPart[]) {
  const body = new Blob(['WEBP', ...parts])
  const length = new DataView(new ArrayBuffer(4))
  length.setUint32(0, body.size, true)
  return new File(['RIFF', length, body], 'office.webp')
}
const extended = ['VP8X', new Uint8Array([10, 0, 0, 0, 32, 0, 0, 0, 2, 0, 0, 1, 0, 0])]
const lossy = ['VP8 ', new Uint8Array([10, 0, 0, 0, 0, 0, 0, 157, 1, 42, 3, 0, 2, 0])]
const lossless = ['VP8L', new Uint8Array([5, 0, 0, 0, 47, 2, 64, 0, 0, 0])]
const gifHead = ['GIF89a', new Uint8Array([3, 0, 2, 0, 0, 0, 0])]
const frame = new Uint8Array([44, 0, 0, 0, 0, 3, 0, 2, 0, 0, 2, 1, 0, 0])

function bmp(core: boolean, compression = 0) {
  const data = new DataView(new ArrayBuffer(55))
  data.setUint16(0, 0x424d)
  data.setUint32(10, 54, true)
  data.setUint32(14, core ? 12 : 40, true)
  data.setUint16(18, 3, true)
  if (core) data.setUint16(20, 2, true)
  else data.setInt32(22, -2, true)
  data.setUint32(30, compression, true)
  return new File([data], 'box.bmp')
}

it.each([
  [8192, 1],
  [6000, 6000],
  [5712, 4284],
  [5100, 6600],
  [4961, 7016],
])('admits %ix%i without a decoder', async (width, height) => {
  expect(await classifyScanFile(jpeg(width, height))).toEqual({ ok: true, kind: 'image' })
})

it.each([
  [8193, 1],
  [1, 8193],
  [6000, 6001],
  [8064, 6048],
])('rejects unsafe %ix%i during admission', async (width, height) => {
  expect(await classifyScanFile(jpeg(width, height))).toEqual({ ok: false, reason: 'dimensions' })
})

it('reports inaccessible PDF bytes separately from a malformed image header', async () => {
  const file = new File(['%PDF-'], 'orders.pdf')
  const head = file.slice()
  vi.spyOn(head, 'arrayBuffer').mockRejectedValue(
    new DOMException('Not readable', 'NotReadableError'),
  )
  vi.spyOn(file, 'slice').mockReturnValueOnce(head)
  expect(await classifyScanFile(file)).toEqual({ ok: false, reason: 'unreadable' })
  expect(await classifyScanFile(file)).toEqual({ ok: true, kind: 'pdf' })
})

it.each([
  [1, 'cancelled'],
  [1, 'timeout'],
  [2, 'cancelled'],
  [2, 'timeout'],
] as const)(
  'stops stalled header read %i (%s), allows restart and ignores late metadata',
  async (read, reason) => {
    vi.useFakeTimers()
    const metadata = new Uint8Array(65537)
    metadata.set([255, 225, 255, 255])
    const file = jpeg(10, 20, [metadata])
    const first = file.slice(0, 16)
    const second = file.slice(0, 4096)
    const stalled = read === 1 ? first : second
    const bytes = await stalled.arrayBuffer()
    const delayed = deferred<ArrayBuffer>()
    vi.spyOn(stalled, 'arrayBuffer').mockReturnValueOnce(delayed.promise)
    const slices = vi.spyOn(file, 'slice').mockReturnValueOnce(first)
    if (read === 2) slices.mockReturnValueOnce(second)
    const controller = new AbortController()
    try {
      const finished = vi.fn()
      const result = classifyScanFile(file, controller.signal).then(finished)
      await vi.advanceTimersByTimeAsync(0)
      expect(slices).toHaveBeenCalledTimes(read)
      if (reason === 'cancelled') controller.abort()
      await vi.advanceTimersByTimeAsync(reason === 'timeout' ? 60_000 : 0)
      expect(finished).toHaveBeenCalledExactlyOnceWith({ ok: false, reason })
      await result
      expect(vi.getTimerCount()).toBe(0)
      expect(await classifyScanFile(jpeg(3, 4))).toEqual({ ok: true, kind: 'image' })
      delayed.resolve(bytes)
      await vi.advanceTimersByTimeAsync(0)
      expect(slices).toHaveBeenCalledTimes(read)
      expect(await classifyScanFile(file)).toEqual({ ok: true, kind: 'image' })
      expect(slices.mock.calls.length).toBeGreaterThan(read + 2)
    } finally {
      delayed.resolve(bytes)
      vi.useRealTimers()
    }
  },
)

it('rejects zero, non-integer, unknown and inconsistent header sizes', async () => {
  for (const bad of [0, -1, 0.5, Infinity, NaN])
    expect(() => checkDimensions(bad, 2)).toThrow('header')
  for (const input of [
    jpeg(0, 3),
    new Blob([new Uint8Array([255, 216, 255, 225, 255, 255])]),
    png([new Uint8Array(4), 'acTL', new Uint8Array(4)]),
    webp([
      ...extended.slice(0, 1),
      new Uint8Array([10, 0, 0, 0, 2, 0, 0, 0, 2, 0, 0, 1, 0, 0]),
      ...lossy,
    ]),
    webp([...extended, 'VP8L', new Uint8Array([5, 0, 0, 0, 47, 4, 64, 0, 0, 0])]),
    bmp(false, 5),
    new Blob([...gifHead, frame, frame, ';']),
    new Blob([...gifHead, new Uint8Array([44, 1, 0, 0, 0, 3, 0, 2, 0, 0, 2, 1, 0, 0, 59])]),
    new Blob(['unknown']),
  ]) {
    await expect(imageSize(input)).rejects.toMatchObject({ reason: 'header' })
  }
})

it('reads structural fields, skips large metadata and rejects truncated dimension records', async () => {
  const metadata = new Uint8Array(0x50000)
  const app = new Uint8Array(65537)
  app.set([
    255, 225, 255, 255, 69, 120, 105, 102, 0, 0, 73, 73, 42, 0, 8, 0, 0, 0, 1, 0, 2, 160, 4, 0, 1,
    0, 0, 0, 255, 255, 0, 0,
  ])
  const files = [
    jpeg(3, 2, [app, app, app, app, app]),
    png([new Uint8Array([0, 5, 0, 0]), 'iTXt', metadata, new Uint8Array(4)]),
    webp([...extended, 'ICCP', new Uint8Array([0, 0, 5, 0]), metadata, ...lossless]),
    webp(lossy),
    webp(lossless),
    bmp(true),
    bmp(false),
    new File([...gifHead, frame, ';'], 'label.gif'),
  ]
  for (const file of files) {
    expect(await imageSize(file)).toEqual({ width: 3, height: 2 })
    await expect(imageSize(file.slice(0, 12))).rejects.toMatchObject({ reason: 'header' })
  }
})

it('admits mixed batches in either order and refunds exact encoded plus raster charges', () => {
  const image = scaled({ width: 7200, height: 5000 }, 2200)
  const letter = scaled({ width: 612, height: 792 }, 1200, 1.5)
  const images = Array.from({ length: 14 }, () => [image])
  const document = Array.from({ length: 20 }, () => letter)
  const blob = new Blob([new Uint8Array(345_000)])
  for (const files of [
    [...images, [image]],
    [document],
    Array.from({ length: 15 }, () => [letter, letter]),
    [document, ...images],
    [...images, document],
  ]) {
    const registry = new TempAssetRegistry()
    let charged = 0
    for (const [index, pages] of files.entries()) {
      for (const page of pages) {
        const size = previewSize(page, registry.remainingBytes())
        expect(Math.max(size.height, size.width)).toBeGreaterThanOrEqual(700)
        registry.register(String(index), blob, size)
        charged += size.width * size.height * 4 + blob.size
      }
    }
    expect(registry.remainingBytes()).toBe(MAX_PREVIEW_BYTES - charged)
    expect(registry.revokeAll()).toBe(files.flat().length)
    expect(registry.remainingBytes()).toBe(MAX_PREVIEW_BYTES)
  }
})

it('rejects a one-byte overflow before URL creation and rolls back only that file', () => {
  const create = vi.fn(() => `blob:${++serial}`)
  let serial = 0
  const registry = new TempAssetRegistry({ createObjectURL: create, revokeObjectURL: vi.fn() })
  const size = { width: 700, height: 700 }
  const blob = new Blob([new Uint8Array(PREVIEW_SHARE - 4 * 700 * 700)])
  create.mockImplementationOnce(() => {
    throw new Error('failed')
  })
  expect(() => registry.register('bad', blob, size)).toThrow('failed')
  expect(registry.remainingBytes()).toBe(MAX_PREVIEW_BYTES)
  for (let index = 0; index < 34; index++)
    registry.register(index < 33 ? 'ready' : 'partial', blob, size)
  const remaining = registry.remainingBytes()
  const small = { width: 1, height: 1 }
  expect(() =>
    registry.register('partial', new Blob([new Uint8Array(remaining - 3)]), small),
  ).toThrow('previewFull')
  expect(create).toHaveBeenCalledTimes(35)
  registry.register('partial', new Blob([new Uint8Array(remaining - 4)]), small)
  expect(registry.remainingBytes()).toBe(0)
  expect(() => previewSize(size, 0)).toThrow('previewFull')
  expect(registry.revokeItem('partial')).toBe(2)
  expect(registry.revokeItem('partial')).toBe(0)
  expect(registry.urlsFor('ready')).toHaveLength(33)
  expect(registry.remainingBytes()).toBe(remaining + PREVIEW_SHARE)
  registry.register('retry', blob, size)
  registry.revokeAll()
  expect(registry.remainingBytes()).toBe(MAX_PREVIEW_BYTES)
})
