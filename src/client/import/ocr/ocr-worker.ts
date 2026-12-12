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
 * Normalizes photos/images for OCR: bakes EXIF orientation into upright PNG pixels (since
 * Leptonica's libjpeg ignores EXIF orientation tags) and downscales images larger than `maxDim`,
 * freeing the temporary canvas immediately in `finally`.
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
    if (longest <= maxDim && file.type === 'image/png') {
      const bytes = new Uint8Array(await file.arrayBuffer())
      return { bytes, width, height }
    }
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
  const { createWorker, OEM } = await import('tesseract.js')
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
