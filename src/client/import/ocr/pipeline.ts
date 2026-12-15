import type { ScanLanguageChoice } from '@/pwa/ocr-assets'

import { alignPagesToChordPro } from './align'
import { checkAbort } from './guard'
import { imageSize, readHeaderSlice } from './image-header'
import { createLocalOcrSession, type LocalOcrSession, type OcrProgressEvent } from './ocr-worker'
import { extractPdfFile } from './pdf-extract'
import { prepareImage } from './raster'
import type { TempAssetRegistry } from './temp-registry'
import {
  MAX_SCAN_FILE_BYTES,
  ScanExtractionError,
  type ScanErrorReason,
  type ScanInputKind,
  type ScanPreviewPage,
  type ScanSourceKind,
  type UncertainToken,
} from './types'

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif'])

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot).toLowerCase()
}

function hasPdfMagic(head: Uint8Array): boolean {
  return (
    head.length >= 5 &&
    head[0] === 0x25 && // %
    head[1] === 0x50 && // P
    head[2] === 0x44 && // D
    head[3] === 0x46 && // F
    head[4] === 0x2d // -
  )
}

function hasImageMagic(head: Uint8Array): boolean {
  if (head.length < 4) return false
  // PNG: 89 50 4E 47
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return true
  // JPEG: FF D8 FF
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return true
  // GIF: 47 49 46 38
  if (head[0] === 0x47 && head[1] === 0x49 && head[2] === 0x46 && head[3] === 0x38) return true
  // BMP: 42 4D
  if (head[0] === 0x42 && head[1] === 0x4d) return true
  // WEBP: RIFF....WEBP
  if (
    head.length >= 12 &&
    head[0] === 0x52 &&
    head[1] === 0x49 &&
    head[2] === 0x46 &&
    head[3] === 0x46 &&
    head[8] === 0x57 &&
    head[9] === 0x45 &&
    head[10] === 0x42 &&
    head[11] === 0x50
  ) {
    return true
  }
  return false
}

export type ClassifiedScanFile =
  | { readonly ok: true; readonly kind: ScanInputKind }
  | {
      readonly ok: false
      readonly reason:
        'type' | 'tooLarge' | 'dimensions' | 'header' | 'unreadable' | 'timeout' | 'cancelled'
    }

/** Validates file size, extension, and header magic bytes before admitting into the scan queue. */
export async function classifyScanFile(
  file: File,
  signal?: AbortSignal,
): Promise<ClassifiedScanFile> {
  if (file.size <= 0) return { ok: false, reason: 'type' }
  if (file.size > MAX_SCAN_FILE_BYTES) return { ok: false, reason: 'tooLarge' }
  const ext = extensionOf(file.name)
  const started = performance.now()
  try {
    const head = new Uint8Array(await readHeaderSlice(file, 0, 16, started, signal))
    if (ext === '.pdf' || file.type === 'application/pdf') {
      return hasPdfMagic(head) ? { ok: true, kind: 'pdf' } : { ok: false, reason: 'type' }
    }
    if ((IMAGE_EXTENSIONS.has(ext) || file.type.startsWith('image/')) && hasImageMagic(head)) {
      await imageSize(file, signal, started)
      return { ok: true, kind: 'image' }
    }
    return { ok: false, reason: 'type' }
  } catch (error) {
    const reason = error instanceof ScanExtractionError ? error.reason : 'unreadable'
    if (
      reason === 'dimensions' ||
      reason === 'header' ||
      reason === 'timeout' ||
      reason === 'cancelled'
    )
      return { ok: false, reason }
    return { ok: false, reason: 'unreadable' }
  }
}

export interface ProcessScanInput {
  readonly id: string
  readonly kind: ScanInputKind
  readonly file: File | null
}

export interface ProcessScanOutcome {
  readonly source: string
  readonly uncertainTokens: readonly UncertainToken[]
  readonly previewPages: readonly ScanPreviewPage[]
  readonly sourceKind: ScanSourceKind
  readonly pageCount: number
}

export interface BatchPipelineOptions {
  readonly lang: ScanLanguageChoice
  readonly registry: TempAssetRegistry
  readonly signal?: AbortSignal
  /** One lazy inventory per batch; the lightweight performance guard runs at each stage. */
  readonly ensureOcrReady: () => Promise<boolean>
  readonly canScan: () => Promise<boolean>
  readonly onItemStart?: (id: string) => void
  readonly onItemPage?: (id: string, current: number, total: number) => void
  readonly onOcrProgress?: (id: string, event: OcrProgressEvent) => void
  readonly onItemDone?: (id: string, outcome: ProcessScanOutcome) => void
  readonly onItemWaitingAssets?: (id: string, startupFailed: boolean) => void
  readonly onItemError?: (id: string, reason: ScanErrorReason, pages?: number) => void
}

/**
 * Processes a batch of temporary photos/images/PDFs sequentially (one page/file at a time for iOS
 * Safari memory safety), reusing at most one Tesseract worker per batch and destroying it in `finally`.
 */
let draining = Promise.resolve()
export function runScanBatch(
  items: readonly ProcessScanInput[],
  options: BatchPipelineOptions,
): Promise<void> {
  const job = draining.then(() => processBatch(items, options))
  draining = job.catch(() => undefined)
  return job
}

async function processBatch(
  items: readonly ProcessScanInput[],
  options: BatchPipelineOptions,
): Promise<void> {
  let admitted: boolean | undefined
  let activeItemId = ''
  const sessionHolder: { current: LocalOcrSession | null } = { current: null }
  const beforeScan = async (): Promise<void> => {
    if (options.signal?.aborted) throw new ScanExtractionError('cancelled')
    admitted ??= await options.ensureOcrReady()
    const allowed = admitted && (await options.canScan())
    checkAbort(options.signal)
    if (!allowed) throw new ScanExtractionError('waiting-assets')
  }

  const recognize = async (blob: Blob, page: number, width: number, height: number) => {
    await beforeScan()
    if (sessionHolder.current === null) {
      sessionHolder.current = await createLocalOcrSession(options.lang, {
        signal: options.signal,
        beforeScan,
        onProgress: (event) => options.onOcrProgress?.(activeItemId, event),
      })
      await beforeScan()
    }
    try {
      return await sessionHolder.current.recognize(blob, page, width, height, options.signal)
    } catch (error) {
      await sessionHolder.current.dispose()
      sessionHolder.current = null
      throw error
    }
  }

  try {
    for (const item of items) {
      if (options.signal?.aborted) break
      if (!item.file) continue
      activeItemId = item.id
      options.onItemStart?.(item.id)
      try {
        if (item.kind === 'pdf') {
          const extracted = await extractPdfFile(item.file, {
            itemId: item.id,
            registry: options.registry,
            signal: options.signal,
            beforeScan,
            onPageProgress: (current, total) => options.onItemPage?.(item.id, current, total),
            recognizeScannedPage: recognize,
          })
          checkAbort(options.signal)
          const aligned = alignPagesToChordPro(extracted.pages)
          if (aligned.source === '') {
            options.registry.revokeItem(item.id)
            options.onItemError?.(item.id, 'pdfEmpty')
            continue
          }
          options.onItemDone?.(item.id, {
            source: aligned.source,
            uncertainTokens: aligned.uncertainTokens,
            previewPages: extracted.previewPages,
            sourceKind: extracted.sourceKind,
            pageCount: extracted.pageCount,
          })
        } else {
          // Image / camera capture: confirm opt-in OCR assets before decoding/running Tesseract.
          await beforeScan()
          options.onItemPage?.(item.id, 1, 1)
          const { preview, blob, width, height } = await prepareImage(item.file, {
            itemId: item.id,
            registry: options.registry,
            signal: options.signal,
            beforeScan,
          })
          const page = await recognize(blob, 1, width, height)
          checkAbort(options.signal)
          const aligned = alignPagesToChordPro([page])
          if (aligned.source === '') {
            options.registry.revokeItem(item.id)
            options.onItemError?.(item.id, 'empty')
            continue
          }
          options.onItemDone?.(item.id, {
            source: aligned.source,
            uncertainTokens: aligned.uncertainTokens,
            previewPages: [preview],
            sourceKind: 'ocr',
            pageCount: 1,
          })
        }
      } catch (error: unknown) {
        if (error instanceof ScanExtractionError) {
          if (error.reason === 'cancelled' || options.signal?.aborted) {
            options.registry.revokeItem(item.id)
            break
          }
          if (error.reason === 'waiting-assets' || error.reason === 'startup') {
            // Stop all further scan work, but keep extracting independent text PDFs.
            admitted = false
            await sessionHolder.current?.dispose()
            sessionHolder.current = null
            options.registry.revokeItem(item.id)
            options.onItemWaitingAssets?.(item.id, error.reason === 'startup')
            continue
          }
          options.registry.revokeItem(item.id)
          options.onItemError?.(item.id, error.reason, error.pages)
        } else {
          options.registry.revokeItem(item.id)
          options.onItemError?.(item.id, 'unreadable')
        }
      }
    }
  } finally {
    if (sessionHolder.current !== null) {
      await sessionHolder.current.dispose()
    }
  }
}
