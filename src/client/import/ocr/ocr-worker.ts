import { supportsWasmSimd, type ScanLanguageChoice } from '@/pwa/ocr-assets'

import { bounded, checkAbort } from './guard'
import { ScanExtractionError, type PositionedPage, type PositionedToken } from './types'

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
    blob: Blob,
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

export async function createLocalOcrSession(
  lang: ScanLanguageChoice,
  options: SessionOptions,
): Promise<LocalOcrSession> {
  const { signal } = options
  checkAbort(signal)
  const fault = new AbortController()
  const fail = () => {
    fault.abort()
  }
  let progress = options.onProgress
  let native: Worker | undefined
  let handle: import('tesseract.js').Worker | undefined
  let stopped = false
  async function dispose() {
    if (stopped) return
    stopped = true
    progress = undefined
    signal?.removeEventListener('abort', abort)
    native?.removeEventListener('error', fail)
    native?.removeEventListener('messageerror', fail)
    if (handle) await handle.terminate().catch(() => native?.terminate())
    else native?.terminate()
    native = undefined
    handle = undefined
  }
  function abort() {
    void dispose()
  }
  signal?.addEventListener('abort', abort, { once: true })
  const startup = <T>(work: Promise<T>) => bounded(work, 60_000, signal, fault.signal)
  try {
    const { createWorker, OEM, PSM } = await startup(import('tesseract.js'))
    await startup(options.beforeScan())
    checkAbort(signal)
    const coreFile = supportsWasmSimd() ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'
    const starting = createWorker(lang, OEM.LSTM_ONLY, {
      workerPath: `${__OCR_ASSET_MANIFEST__.coreDir}/worker.min.js`,
      workerBlobURL: false,
      corePath: `${__OCR_ASSET_MANIFEST__.coreDir}/${coreFile}`,
      langPath: __OCR_ASSET_MANIFEST__.langDir,
      gzip: true,
      cacheMethod: 'none',
      // The public handle isn't returned until language initialization finishes.
      onSpawn(worker) {
        native = worker
        worker.addEventListener('error', fail)
        worker.addEventListener('messageerror', fail)
      },
      errorHandler: fail,
      logger: (message) => progress?.({ status: message.status, progress: message.progress }),
    }).then((worker) => {
      if (stopped) void worker.terminate().catch(() => undefined)
      else handle = worker
      return worker
    })
    const worker = await startup(starting)
    checkAbort(signal)
    await startup(
      worker.setParameters({
        tessedit_pageseg_mode: PSM.SINGLE_BLOCK,
        preserve_interword_spaces: '1',
      }),
    )
    checkAbort(signal)
    return {
      async recognize(blob, pageNumber, width, height, cancel = signal) {
        checkAbort(cancel)
        try {
          if (stopped || fault.signal.aborted) throw new ScanExtractionError('unreadable')
          const result = await bounded(
            worker.recognize(blob, {}, { text: true, blocks: true }),
            180_000,
            cancel,
            fault.signal,
          )
          checkAbort(cancel)
          return { pageNumber, width, height, tokens: tokensFromBlocks(result.data.blocks) }
        } catch (error) {
          await dispose()
          checkAbort(cancel)
          throw error instanceof ScanExtractionError ? error : new ScanExtractionError('unreadable')
        }
      },
      dispose,
    }
  } catch (error) {
    await dispose()
    checkAbort(signal)
    if (error instanceof ScanExtractionError && error.reason === 'waiting-assets') throw error
    throw new ScanExtractionError('startup')
  }
}
