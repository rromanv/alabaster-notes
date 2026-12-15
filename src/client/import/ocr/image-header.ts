import { bounded, checkAbort } from './guard'
import {
  MAX_SCAN_FILE_BYTES,
  MAX_SOURCE_DIM,
  MAX_SOURCE_PIXELS,
  ScanExtractionError,
} from './types'

export interface Size {
  readonly width: number
  readonly height: number
}

function requireHeader(valid: boolean): asserts valid {
  if (!valid) throw new ScanExtractionError('header')
}

export function checkDimensions(width: number, height: number): Size {
  requireHeader(Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0)
  if (Math.max(width, height) > MAX_SOURCE_DIM || width * height > MAX_SOURCE_PIXELS) {
    throw new ScanExtractionError('dimensions')
  }
  return { width, height }
}

function ascii(view: DataView, offset: number, length: number): string {
  return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, length))
}

// A cloud-backed file can stall on any slice. Share one deadline across the entire
// file and race the individual reads so a late result cannot resume the parser.
export async function readHeaderSlice(
  file: Blob,
  offset: number,
  length: number,
  started: number,
  signal?: AbortSignal,
): Promise<ArrayBuffer> {
  checkAbort(signal)
  const remaining = 60_000 - (performance.now() - started)
  if (remaining <= 0) throw new ScanExtractionError('timeout')
  try {
    const slice = file.slice(offset, offset + length)
    const bytes = await bounded(slice.arrayBuffer(), remaining, signal)
    checkAbort(signal)
    if (!bytes.byteLength || bytes.byteLength !== slice.size)
      throw new ScanExtractionError('unreadable')
    return bytes
  } catch (error) {
    if (error instanceof ScanExtractionError) throw error
    throw new ScanExtractionError('unreadable')
  }
}

// Metadata can be larger than the prefix. Skip it by length, not by scanning for a
// signature (an EXIF thumbnail, for example, has its own unrelated dimensions).
async function inspect(file: Blob, started: number, signal?: AbortSignal): Promise<Size> {
  requireHeader(file.size > 0 && file.size <= MAX_SCAN_FILE_BYTES)
  let start = 0
  let buffer = await readHeaderSlice(file, 0, 4096, started, signal)
  let reads = 0
  async function at(offset: number, length: number): Promise<DataView> {
    requireHeader(offset >= 0 && offset + length <= file.size && ++reads <= 512)
    if (offset < start || offset + length > start + buffer.byteLength) {
      start = offset
      buffer = await readHeaderSlice(file, offset, Math.max(length, 64), started, signal)
    }
    return new DataView(buffer, offset - start, length)
  }
  const head = new DataView(buffer)
  if (head.getUint16(0) === 0xffd8) {
    let offset = 2
    for (;;) {
      const marker = await at(offset, 4)
      requireHeader(marker.getUint8(0) === 0xff)
      const code = marker.getUint8(1)
      if (code === 0xff) {
        offset++
        continue
      }
      requireHeader(code >= 0xc0 && (code < 0xd0 || code > 0xda))
      const length = marker.getUint16(2)
      requireHeader(length >= 2 && offset + 2 + length <= file.size)
      if (code >= 0xc0 && code <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(code)) {
        const frame = await at(offset + 4, 6)
        const channels = frame.getUint8(5)
        requireHeader(channels > 0 && length === 8 + 3 * channels)
        return checkDimensions(frame.getUint16(3), frame.getUint16(1))
      }
      offset += 2 + length
    }
  }
  if (head.getUint32(0) === 0x89504e47) {
    requireHeader(
      head.getUint32(4) === 0x0d0a1a0a && head.getUint32(8) === 13 && ascii(head, 12, 4) === 'IHDR',
    )
    const size = checkDimensions(head.getUint32(16), head.getUint32(20))
    let offset = 33
    for (;;) {
      const chunk = await at(offset, 8)
      const type = ascii(chunk, 4, 4)
      offset += 12 + chunk.getUint32(0)
      requireHeader(offset <= file.size && !['acTL', 'fcTL', 'IHDR', 'IEND'].includes(type))
      if (type === 'IDAT') return size
    }
  }
  if (ascii(head, 0, 2) === 'BM') {
    const dib = head.getUint32(14, true)
    const pixels = head.getUint32(10, true)
    requireHeader(pixels >= 14 + dib && pixels < file.size)
    if (dib === 12) return checkDimensions(head.getUint16(18, true), head.getUint16(20, true))
    requireHeader(
      [40, 52, 56, 108, 124].includes(dib) && [0, 1, 2, 3, 6].includes(head.getUint32(30, true)),
    )
    return checkDimensions(head.getInt32(18, true), Math.abs(head.getInt32(22, true)))
  }
  if (ascii(head, 0, 4) === 'RIFF') {
    requireHeader(ascii(head, 8, 4) === 'WEBP' && head.getUint32(4, true) + 8 === file.size)
    let canvas: Size | undefined
    let offset = 12
    for (;;) {
      const chunk = await at(offset, 8)
      const type = ascii(chunk, 0, 4)
      const length = chunk.getUint32(4, true)
      const end = offset + 8 + length + (length % 2)
      requireHeader(end <= file.size && type !== 'ANIM' && type !== 'ANMF')
      if (type === 'VP8X') {
        const data = await at(offset + 8, 10)
        requireHeader(offset === 12 && length === 10 && !(data.getUint8(0) & 2))
        canvas = checkDimensions(
          (data.getUint32(4, true) & 0xffffff) + 1,
          (data.getUint32(6, true) >>> 8) + 1,
        )
      } else if (type === 'VP8 ' || type === 'VP8L') {
        const data = await at(offset + 8, Math.min(10, length))
        let size: Size
        if (type === 'VP8 ') {
          requireHeader((data.getUint32(2) & 0xffffff) === 0x9d012a && !(data.getUint8(0) & 1))
          size = checkDimensions(data.getUint16(6, true) & 0x3fff, data.getUint16(8, true) & 0x3fff)
        } else {
          requireHeader(data.getUint8(0) === 0x2f)
          const bits = data.getUint32(1, true)
          size = checkDimensions((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1)
        }
        requireHeader(!canvas || (canvas.width === size.width && canvas.height === size.height))
        return size
      }
      offset = end
    }
  }
  requireHeader(['GIF87a', 'GIF89a'].includes(ascii(head, 0, 6)))
  const size = checkDimensions(head.getUint16(6, true), head.getUint16(8, true))
  const palette = (packed: number) => (packed & 128 ? 6 << (packed & 7) : 0)
  let offset = 13 + palette(head.getUint8(10))
  let found = false
  // Walk GIF sub-block lengths in bounded windows so neither decoder ever sees a second frame.
  let blocks = 0
  let window = head
  while (offset < file.size) {
    const tag = (await at(offset, 1)).getUint8(0)
    if (tag === 0x3b && found) return size
    if (tag === 0x2c && !found) {
      const frame = await at(offset, 10)
      const rect = checkDimensions(frame.getUint16(5, true), frame.getUint16(7, true))
      requireHeader(
        frame.getUint16(1, true) + rect.width <= size.width &&
          frame.getUint16(3, true) + rect.height <= size.height,
      )
      offset += 11 + palette(frame.getUint8(9))
      found = true
    } else {
      requireHeader(tag === 0x21)
      offset += 2
    }
    for (;;) {
      requireHeader(++blocks <= 100_000 && offset < file.size)
      if (offset >= start + buffer.byteLength) {
        start = offset
        buffer = await readHeaderSlice(file, start, 256 * 1024, started, signal)
      }
      if (window.buffer !== buffer) window = new DataView(buffer)
      const length = window.getUint8(offset - start)
      offset += 1 + length
      if (!length) break
    }
  }
  throw new ScanExtractionError('header')
}

const checked = new WeakMap<Blob, Size>()
export async function imageSize(
  file: Blob,
  signal?: AbortSignal,
  started = performance.now(),
): Promise<Size> {
  checkAbort(signal)
  const cached = checked.get(file)
  if (cached) return cached
  try {
    const size = await inspect(file, started, signal)
    checkAbort(signal)
    checked.set(file, size)
    return size
  } catch (error) {
    if (error instanceof ScanExtractionError) throw error
    throw new ScanExtractionError('header')
  }
}
