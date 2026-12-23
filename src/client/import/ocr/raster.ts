import { bounded, checkAbort } from './guard'
import { checkDimensions, imageSize, type Size } from './image-header'
import { normalizeBands } from './pixels'
import type { TempAssetRegistry } from './temp-registry'
import {
  MAX_OCR_IMAGE_DIM,
  MAX_PREVIEW_IMAGE_DIM,
  MAX_SMART_SCAN_IMAGE_DIM,
  PREVIEW_SHARE,
  ScanExtractionError,
  SMART_SCAN_JPEG_QUALITY,
  type ScanPreviewPage,
} from './types'

export interface RasterOptions {
  readonly itemId: string
  readonly registry: TempAssetRegistry
  readonly signal?: AbortSignal
  readonly beforeScan: () => Promise<void>
}

export interface PrepareImageOptions extends RasterOptions {
  /** 1-based page number recorded on the temporary preview (defaults to 1). */
  readonly pageNumber?: number
  /** Skip registering a preview when reusing one already registered for this page (e.g. fallback). */
  readonly skipPreview?: boolean
}

export function scaled(size: Size, longest: number, maxScale = 1): Size {
  const { width, height } = size
  if (!Number.isFinite(width) || !Number.isFinite(height) || Math.min(width, height) <= 0)
    throw new ScanExtractionError('unreadable')
  const ratio = Math.min(maxScale, longest / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  }
}

export function previewSize(size: Size, budget: number): Size {
  const limit = Math.min(PREVIEW_SHARE, budget)
  const side = Math.max(size.width, size.height)
  const floor = scaled(size, 700)
  if (4 * floor.width * floor.height >= limit) throw new ScanExtractionError('previewFull')
  const candidate = Math.floor(side * Math.sqrt(limit / (5 * size.width * size.height)))
  return scaled(size, Math.min(MAX_PREVIEW_IMAGE_DIM, Math.max(700, candidate)))
}

export async function withCanvas<T>(
  size: Size,
  work: (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => Promise<T>,
): Promise<T> {
  checkDimensions(size.width, size.height)
  if (Math.max(size.width, size.height) > MAX_OCR_IMAGE_DIM)
    throw new ScanExtractionError('dimensions')
  const canvas = document.createElement('canvas')
  try {
    canvas.width = size.width
    canvas.height = size.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new ScanExtractionError('unreadable')
    return await work(ctx, canvas)
  } finally {
    canvas.width = canvas.height = 0
  }
}

function encode(canvas: HTMLCanvasElement, signal?: AbortSignal, quality?: number): Promise<Blob> {
  checkAbort(signal)
  return bounded(
    new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob?.size) resolve(blob)
          else reject(new ScanExtractionError('unreadable'))
        },
        quality === undefined ? 'image/png' : 'image/jpeg',
        quality,
      )
    }),
    60_000,
    signal,
  )
}

export async function registerPreview(
  source: HTMLCanvasElement,
  pageNumber: number,
  options: RasterOptions,
  budget: number,
  planned?: Size,
): Promise<ScanPreviewPage> {
  const { registry, signal, itemId } = options
  const limit = Math.min(budget, registry.remainingBytes(), PREVIEW_SHARE)
  // Scanned PDF pages can be rendered at a higher scale than their preview reservation.
  const target = planned ?? previewSize(source, limit)
  for (const [size, quality] of [
    [target, 0.82],
    [scaled(target, 700), 0.6],
  ] as const) {
    checkAbort(signal)
    const blob =
      source.width === size.width && source.height === size.height
        ? await encode(source, signal, quality)
        : await withCanvas(size, (ctx, canvas) => {
            ctx.drawImage(source, 0, 0, size.width, size.height)
            return encode(canvas, signal, quality)
          })
    checkAbort(signal)
    if (blob.size + size.width * size.height * 4 <= limit) {
      return { pageNumber, ...size, url: registry.register(itemId, blob, size) }
    }
  }
  throw new ScanExtractionError('previewFull')
}

async function inWorker(image: ImageData, signal?: AbortSignal): Promise<ImageData> {
  const worker = new Worker(new URL('./pixel-worker.ts', import.meta.url), { type: 'module' })
  try {
    return await bounded(
      new Promise<ImageData>((resolve, reject) => {
        const failed = () => {
          reject(new ScanExtractionError('unreadable'))
        }
        worker.onerror = worker.onmessageerror = failed
        const { width, height } = image
        worker.onmessage = ({ data }: MessageEvent<unknown>) => {
          if (data instanceof ImageData && data.width === width && data.height === height)
            resolve(data)
          else failed()
        }
        worker.postMessage(image, [image.data.buffer])
      }),
      30_000,
      signal,
    )
  } finally {
    worker.terminate()
  }
}

export async function normalizeCanvas(
  ctx: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  options: RasterOptions,
): Promise<Blob> {
  await options.beforeScan()
  const { signal } = options
  const { width, height } = canvas
  checkAbort(signal)
  let image = ctx.getImageData(0, 0, width, height)
  let finished = false
  if (width * height >= 256 * 1024 && typeof Worker === 'function') {
    try {
      image = await inWorker(image, signal)
      finished = true
    } catch {
      checkAbort(signal)
      await options.beforeScan()
      // The original buffer may be detached. The canvas is unchanged until putImageData.
      if (!image.data.byteLength) image = ctx.getImageData(0, 0, width, height)
    }
  }
  if (!finished) {
    let start = performance.now()
    const bands = normalizeBands(image.data, width, height)
    while (!bands.next().done) {
      if (performance.now() - start < 8) continue
      await new Promise<void>((resolve) => setTimeout(resolve, 0))
      checkAbort(signal)
      start = performance.now()
    }
  }
  checkAbort(signal)
  ctx.putImageData(image, 0, 0)
  return encode(canvas, signal)
}

// The batch can finish before an uncancellable createImageBitmap. PDFs can
// decode embedded images too, so both input paths wait for the late close.
let lateBitmapCleanup: Promise<void> | undefined

export async function waitForBitmapCleanup(signal?: AbortSignal): Promise<void> {
  if (!lateBitmapCleanup) return
  try {
    await bounded(lateBitmapCleanup, 5000, signal)
  } catch (error) {
    if (error instanceof ScanExtractionError && error.reason === 'timeout')
      throw new ScanExtractionError('previousImage')
    throw error
  }
  lateBitmapCleanup = undefined
}

async function drawPhoto(
  file: Blob,
  expected: Size,
  ctx: CanvasRenderingContext2D,
  target: Size,
  options: RasterOptions,
): Promise<void> {
  const { signal } = options
  async function draw(source: CanvasImageSource, width: number, height: number) {
    checkAbort(signal)
    checkDimensions(width, height)
    if (
      !(expected.width === width && expected.height === height) &&
      !(expected.width === height && expected.height === width)
    )
      throw new ScanExtractionError('header')
    await options.beforeScan()
    checkAbort(signal)
    if (width !== expected.width) {
      ctx.canvas.width = target.height
      ctx.canvas.height = target.width
    }
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    ctx.drawImage(source, 0, 0, ctx.canvas.width, ctx.canvas.height)
  }
  if (typeof createImageBitmap === 'function') {
    checkAbort(signal)
    const pending = createImageBitmap(file)
    let bitmap: ImageBitmap | undefined
    try {
      bitmap = await bounded(pending, 60_000, signal)
      await draw(bitmap, bitmap.width, bitmap.height)
    } finally {
      if (bitmap) bitmap.close()
      else
        lateBitmapCleanup = pending.then(
          (late) => {
            late.close()
          },
          () => undefined,
        )
    }
  } else {
    const element = new Image()
    const url = URL.createObjectURL(file)
    try {
      await bounded(
        new Promise<void>((resolve, reject) => {
          element.onload = () => {
            resolve()
          }
          element.onerror = () => {
            reject(new ScanExtractionError('unreadable'))
          }
          element.src = url
        }),
        60_000,
        signal,
      )
      await draw(element, element.naturalWidth, element.naturalHeight)
    } finally {
      element.onload = element.onerror = null
      element.removeAttribute('src')
      URL.revokeObjectURL(url)
    }
  }
}

export function encodeSmartScanJpeg(
  canvas: HTMLCanvasElement,
  signal?: AbortSignal,
): Promise<Blob> {
  return encode(canvas, signal, SMART_SCAN_JPEG_QUALITY)
}

export async function prepareImage(
  file: Blob,
  options: PrepareImageOptions,
): Promise<{ preview: ScanPreviewPage | null; blob: Blob; width: number; height: number }> {
  const pageNumber = options.pageNumber ?? 1
  const expected = await imageSize(file, options.signal)
  const size = scaled(expected, MAX_OCR_IMAGE_DIM)
  const budget = options.registry.remainingBytes()
  if (!options.skipPreview) previewSize(size, budget)
  await waitForBitmapCleanup(options.signal)
  await options.beforeScan()
  return withCanvas(size, async (ctx, canvas) => {
    await drawPhoto(file, expected, ctx, size, options)
    await options.beforeScan()
    const preview = options.skipPreview
      ? null
      : await registerPreview(canvas, pageNumber, options, budget)
    const blob = await normalizeCanvas(ctx, canvas, options)
    return { preview, blob, width: canvas.width, height: canvas.height }
  })
}

/**
 * Prepares a clean resized RGB JPEG (no B&W flat-field thresholding) for opt-in Smart Scan,
 * preserving dark-mode screenshots and color cues while registering the temporary preview.
 */
export async function prepareImageForSmartScan(
  file: Blob,
  options: PrepareImageOptions,
): Promise<{ preview: ScanPreviewPage | null; blob: Blob; width: number; height: number }> {
  const pageNumber = options.pageNumber ?? 1
  const expected = await imageSize(file, options.signal)
  const size = scaled(expected, MAX_SMART_SCAN_IMAGE_DIM)
  const budget = options.registry.remainingBytes()
  if (!options.skipPreview) previewSize(size, budget)
  await waitForBitmapCleanup(options.signal)
  await options.beforeScan()
  return withCanvas(size, async (ctx, canvas) => {
    await drawPhoto(file, expected, ctx, size, options)
    await options.beforeScan()
    const preview = options.skipPreview
      ? null
      : await registerPreview(canvas, pageNumber, options, budget)
    const blob = await encodeSmartScanJpeg(canvas, options.signal)
    return { preview, blob, width: canvas.width, height: canvas.height }
  })
}
