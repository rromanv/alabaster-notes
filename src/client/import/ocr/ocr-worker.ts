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
 * shadows via an O(N) summed-area table, inverts dark-mode screenshots automatically, and stretches
 * ink/paper contrast into clean grayscale for Tesseract LSTM.
 */
export function flatFieldNormalizePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): void {
  const n = width * height
  if (n <= 0 || data.length < n * 4) return

  const gray = new Uint8Array(n)
  const hist = new Uint32Array(256)
  for (let i = 0, p = 0; i < n; i += 1, p += 4) {
    const g = Math.round(
      0.299 * (data[p] ?? 0) + 0.587 * (data[p + 1] ?? 0) + 0.114 * (data[p + 2] ?? 0),
    )
    gray[i] = g
    hist[g] = (hist[g] ?? 0) + 1
  }

  let acc = 0
  let median = 128
  const half = n / 2
  for (let i = 0; i < 256; i += 1) {
    acc += hist[i] ?? 0
    if (acc >= half) {
      median = i
      break
    }
  }
  if (median < 110) {
    for (let i = 0; i < n; i += 1) {
      gray[i] = 255 - (gray[i] ?? 0)
    }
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
  maxDim = MAX_OCR_IMAGE_DIM,
): Promise<{ readonly bytes: Uint8Array; readonly width: number; readonly height: number }> {
  const decoded = await decodeImageSizeAndBitmap(file)
  try {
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
  maxDim = MAX_PREVIEW_IMAGE_DIM,
): Promise<{ readonly blob: Blob; readonly width: number; readonly height: number }> {
  const decoded = await decodeImageSizeAndBitmap(file)
  try {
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

/**
 * Lazy-loads `tesseract.js` and starts one same-origin Web Worker (`workerBlobURL: false`,
 * `cacheMethod: 'none'`) for a batch. Always call `dispose()` in `finally` to destroy the worker,
 * WASM heap, and Emscripten MEMFS `/input`.
 */
export async function createLocalOcrSession(
  lang: ScanLanguageChoice,
  options?: {
    readonly signal?: AbortSignal
    readonly onProgress?: (event: OcrProgressEvent) => void
  },
): Promise<LocalOcrSession> {
  throwIfAborted(options?.signal)
  const { createWorker, OEM, PSM } = await import('tesseract.js')
  throwIfAborted(options?.signal)

  const simd = supportsWasmSimd()
  const coreFile = simd ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'
  const corePath = `${__OCR_ASSET_MANIFEST__.coreDir}/${coreFile}`
  const workerPath = `${__OCR_ASSET_MANIFEST__.coreDir}/worker.min.js`
  const langPath = __OCR_ASSET_MANIFEST__.langDir

  const worker = await createWorker(lang, OEM.LSTM_ONLY, {
    workerPath,
    workerBlobURL: false,
    corePath,
    langPath,
    gzip: true,
    cacheMethod: 'none',
    logger: (message: { status?: string; progress?: number }) => {
      if (typeof message.status === 'string') {
        options?.onProgress?.({
          status: message.status,
          progress: typeof message.progress === 'number' ? message.progress : 0,
        })
      }
    },
  })

  let terminated = false
  const terminate = async (): Promise<void> => {
    if (terminated) return
    terminated = true
    await worker.terminate().catch(() => undefined)
  }

  if (options?.signal?.aborted) {
    await terminate()
    throw new ScanExtractionError('cancelled')
  }

  try {
    // Treat chord sheets as a single uniform text block so wide chord spacing is never split into bogus columns.
    await worker.setParameters({
      tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
      preserve_interword_spaces: '1',
    })
  } catch {
    await terminate()
    throw new ScanExtractionError('unreadable')
  }

  if (options?.signal?.aborted) {
    await terminate()
    throw new ScanExtractionError('cancelled')
  }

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
