import { supportsWasmSimd, type ScanLanguageChoice } from '@/pwa/ocr-assets'

import {
  MAX_OCR_IMAGE_DIM,
  MAX_PREVIEW_IMAGE_DIM,
  ScanExtractionError,
  type PositionedPage,
  type PositionedToken,
} from './types'

export interface OcrProgressEvent {
  readonly status: string
  readonly progress: number
}

interface TesseractWordLike {
  readonly text?: string
  readonly confidence?: number
  readonly bbox?: {
    readonly x0?: number
    readonly y0?: number
    readonly x1?: number
    readonly y1?: number
  }
}

interface TesseractBlockLike {
  readonly paragraphs?: readonly {
    readonly lines?: readonly {
      readonly words?: readonly TesseractWordLike[]
    }[]
  }[]
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ScanExtractionError('cancelled')
}

async function canvasToBlob(canvas: HTMLCanvasElement, mime = 'image/png'): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new ScanExtractionError('unreadable'))
      else resolve(blob)
    }, mime)
  })
}

async function decodeImageSizeAndBitmap(file: Blob): Promise<{
  readonly width: number
  readonly height: number
  readonly draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void
  readonly close: () => void
}> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    return {
      width: bitmap.width,
      height: bitmap.height,
      draw: (ctx, w, h) => {
        ctx.drawImage(bitmap, 0, 0, w, h)
      },
      close: () => {
        bitmap.close()
      },
    }
  }
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image()
      element.onload = () => {
        resolve(element)
      }
      element.onerror = () => {
        reject(new ScanExtractionError('unreadable'))
      }
      element.src = url
    })
    return {
      width: img.naturalWidth,
      height: img.naturalHeight,
      draw: (ctx, w, h) => {
        ctx.drawImage(img, 0, 0, w, h)
      },
      close: () => {
        img.src = ''
      },
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

/**
 * Flat-field illumination normalization for phone photos and scanned PDFs: removes uneven paper
 * shadows via an O(N) summed-area table and stretches ink/paper contrast into clean grayscale for
 * Tesseract LSTM (preserving ink on dim captures and paper photographed on dark music stands).
 */
export function flatFieldNormalizePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const n = width * height
  if (n <= 0 || data.length < n * 4) return

  const gray = new Uint8Array(n)
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    gray[i] = Math.round(
      0.299 * (data[p] ?? 0) + 0.587 * (data[p + 1] ?? 0) + 0.114 * (data[p + 2] ?? 0),
    )
  }

  const radius = Math.max(24, Math.min(96, Math.round(Math.min(width, height) / 12)))
  const stride = width + 1
  const satLen = (width + 1) * (height + 1)
  const sat = n * 255 <= 0xffff_ffff ? new Uint32Array(satLen) : new Float64Array(satLen)

  for (let y = 0; y < height; y += 1) {
    let rowSum = 0
    const rowOff = (y + 1) * stride
    const prevOff = y * stride
    const gOff = y * width
    for (let x = 0; x < width; x += 1) {
      rowSum += gray[gOff + x] ?? 0
      sat[rowOff + x + 1] = (sat[prevOff + x + 1] ?? 0) + rowSum
    }
  }

  for (let y = 0; y < height; y += 1) {
    const y0 = Math.max(0, y - radius)
    const y1 = Math.min(height, y + radius + 1)
    const r0 = y0 * stride
    const r1 = y1 * stride
    const gOff = y * width
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.max(0, x - radius)
      const x1 = Math.min(width, x + radius + 1)
      const area = (x1 - x0) * (y1 - y0)
      const boxSum =
        (sat[r1 + x1] ?? 0) - (sat[r0 + x1] ?? 0) - (sat[r1 + x0] ?? 0) + (sat[r0 + x0] ?? 0)
      const localMean = boxSum / area
      const ratio = (gray[gOff + x] ?? 0) / Math.max(48, localMean)
      let out: number
      if (ratio >= 0.9) out = 255
      else if (ratio <= 0.45) out = 0
      else out = Math.round(((ratio - 0.45) / 0.45) * 255)
      const p = (gOff + x) * 4
      data[p] = out
      data[p + 1] = out
      data[p + 2] = out
      data[p + 3] = 255
    }
  }
}

export function flatFieldNormalizeCanvas(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
): void {
  const imageData = ctx.getImageData(0, 0, width, height)
  flatFieldNormalizePixels(imageData.data, width, height)
  ctx.putImageData(imageData, 0, 0)
}

/**
 * Normalizes photos/images for OCR: bakes EXIF orientation into upright PNG pixels, removes uneven
 * paper shadows via flat-field normalization, and downscales images larger than `maxDim`, freeing
 * the temporary canvas immediately in `finally`.
 */
export async function normalizeImageForOcr(
  file: Blob,
  beforeScan: () => Promise<void>,
  maxDim = MAX_OCR_IMAGE_DIM,
): Promise<{ readonly bytes: Uint8Array; readonly width: number; readonly height: number }> {
  const decoded = await decodeImageSizeAndBitmap(file)
  try {
    await beforeScan()
    const { width, height } = decoded
    if (width <= 0 || height <= 0) throw new ScanExtractionError('unreadable')
    const longest = Math.max(width, height)
    const scale = longest > maxDim ? maxDim / longest : 1
    const targetW = Math.max(1, Math.round(width * scale))
    const targetH = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    try {
      const ctx = canvas.getContext('2d')
      if (ctx === null) throw new ScanExtractionError('unreadable')
      // Composite transparent PNG/WebP/GIF charts onto white paper before flat-field normalization.
      ctx.fillStyle = '#ffffff'
      ctx.fillRect(0, 0, targetW, targetH)
      decoded.draw(ctx, targetW, targetH)
      flatFieldNormalizeCanvas(ctx, targetW, targetH)
      const blob = await canvasToBlob(canvas, 'image/png')
      const bytes = new Uint8Array(await blob.arrayBuffer())
      return { bytes, width: targetW, height: targetH }
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  } finally {
    decoded.close()
  }
}

/** Builds a bounded temporary preview Blob for side-by-side image review. */
export async function buildImagePreviewBlob(
  file: Blob,
  beforeScan: () => Promise<void>,
  maxDim = MAX_PREVIEW_IMAGE_DIM,
): Promise<{ readonly blob: Blob; readonly width: number; readonly height: number }> {
  const decoded = await decodeImageSizeAndBitmap(file)
  try {
    await beforeScan()
    const { width, height } = decoded
    if (width <= 0 || height <= 0) throw new ScanExtractionError('unreadable')
    if (Math.max(width, height) <= maxDim) {
      return { blob: file, width, height }
    }
    const scale = maxDim / Math.max(width, height)
    const targetW = Math.max(1, Math.round(width * scale))
    const targetH = Math.max(1, Math.round(height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = targetW
    canvas.height = targetH
    try {
      const ctx = canvas.getContext('2d')
      if (ctx === null) throw new ScanExtractionError('unreadable')
      decoded.draw(ctx, targetW, targetH)
      const blob = await canvasToBlob(canvas, 'image/png')
      return { blob, width: targetW, height: targetH }
    } finally {
      canvas.width = 0
      canvas.height = 0
    }
  } finally {
    decoded.close()
  }
}

function tokensFromBlocks(
  blocks: readonly TesseractBlockLike[] | null | undefined,
): PositionedToken[] {
  if (!Array.isArray(blocks)) return []
  const tokens: PositionedToken[] = []
  for (const block of blocks) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) {
          const text = (word.text ?? '').trim()
          if (text === '') continue
          const x0: number = typeof word.bbox?.x0 === 'number' ? word.bbox.x0 : 0
          const y0: number = typeof word.bbox?.y0 === 'number' ? word.bbox.y0 : 0
          const x1: number = typeof word.bbox?.x1 === 'number' ? word.bbox.x1 : x0 + 1
          const y1: number = typeof word.bbox?.y1 === 'number' ? word.bbox.y1 : y0 + 1
          tokens.push({
            text,
            bbox: { x0, y0, x1: Math.max(x0 + 1, x1), y1: Math.max(y0 + 1, y1) },
            confidence: typeof word.confidence === 'number' ? word.confidence : 0,
            source: 'ocr',
          })
        }
      }
    }
  }
  return tokens
}

export interface LocalOcrSession {
  recognize(
    bytes: Uint8Array,
    pageNumber: number,
    width: number,
    height: number,
    signal?: AbortSignal,
  ): Promise<PositionedPage>
  dispose(): Promise<void>
}

interface SessionOptions {
  readonly signal?: AbortSignal
  readonly beforeScan: () => Promise<void>
  readonly onProgress?: (event: OcrProgressEvent) => void
}

// Tesseract 7 can report a lost language through errorHandler without ever
// settling createWorker. Detach batch callbacks even if no handle comes back.
async function startWorker(lang: ScanLanguageChoice, options: SessionOptions) {
  const { signal } = options
  throwIfAborted(signal)
  let progress = options.onProgress
  let stopped = false
  let handle: import('tesseract.js').Worker | undefined
  let rejectStartup!: (error: ScanExtractionError) => void
  const failure = new Promise<never>((_, reject) => {
    rejectStartup = reject
  })
  const fail = (): void => {
    rejectStartup(new ScanExtractionError('startup'))
  }
  const abort = (): void => {
    rejectStartup(new ScanExtractionError('cancelled'))
  }
  const timer = setTimeout(fail, 60_000)
  signal?.addEventListener('abort', abort, { once: true })
  const terminate = async (): Promise<void> => {
    stopped = true
    progress = undefined
    const worker = handle
    handle = undefined
    await worker?.terminate().catch(() => undefined)
  }
  try {
    const { createWorker, OEM, PSM } = await Promise.race([import('tesseract.js'), failure])
    await Promise.race([options.beforeScan(), failure])
    throwIfAborted(signal)
    const coreFile = supportsWasmSimd() ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'
    const starting = createWorker(lang, OEM.LSTM_ONLY, {
      workerPath: `${__OCR_ASSET_MANIFEST__.coreDir}/worker.min.js`,
      workerBlobURL: false,
      corePath: `${__OCR_ASSET_MANIFEST__.coreDir}/${coreFile}`,
      langPath: __OCR_ASSET_MANIFEST__.langDir,
      gzip: true,
      cacheMethod: 'none',
      errorHandler: fail,
      logger: (message) => progress?.({ status: message.status, progress: message.progress }),
    }).then((worker) => {
      handle = worker
      if (stopped) void terminate()
      return worker
    })
    const worker = await Promise.race([starting, failure])
    throwIfAborted(signal)
    await Promise.race([
      worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
      }),
      failure,
    ])
    throwIfAborted(signal)
    return { worker, terminate }
  } catch (error) {
    await terminate()
    if (error instanceof ScanExtractionError) throw error
    throw new ScanExtractionError('startup')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', abort)
  }
}

export async function createLocalOcrSession(
  lang: ScanLanguageChoice,
  options: SessionOptions,
): Promise<LocalOcrSession> {
  const { worker, terminate } = await startWorker(lang, options)

  return {
    async recognize(bytes, pageNumber, width, height, signal): Promise<PositionedPage> {
      throwIfAborted(signal)
      const abortCleanup: { fn: (() => void) | null } = { fn: null }
      // tesseract.js `terminate()` does not reject in-flight `recognize()` promises; race against abort.
      const abortPromise =
        signal === undefined
          ? null
          : new Promise<never>((_resolve, reject) => {
              abortCleanup.fn = (): void => {
                void terminate()
                reject(new ScanExtractionError('cancelled'))
              }
              signal.addEventListener('abort', abortCleanup.fn, { once: true })
            })
      try {
        // Pass a Blob (never a blob: URL string) so loadImage uses FileReader without fetch().
        const inputBlob = new Blob([new Uint8Array(bytes)], { type: 'image/png' })
        const recognition = worker.recognize(inputBlob, {}, { text: true, blocks: true })
        const result =
          abortPromise === null
            ? await recognition
            : await Promise.race([recognition, abortPromise])
        throwIfAborted(signal)
        const tokens = tokensFromBlocks(result.data.blocks)
        return { pageNumber, width, height, tokens }
      } catch (error: unknown) {
        if (signal?.aborted || error instanceof ScanExtractionError) {
          throw error instanceof ScanExtractionError ? error : new ScanExtractionError('cancelled')
        }
        throw new ScanExtractionError('unreadable')
      } finally {
        if (abortCleanup.fn !== null) signal?.removeEventListener('abort', abortCleanup.fn)
      }
    },
    dispose: terminate,
  }
}
