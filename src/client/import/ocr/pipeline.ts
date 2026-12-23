import type { HttpDeps } from '@/api/http'
import { scanHint } from '@/import/file-types'
import type { ScanLanguageChoice } from '@/pwa/ocr-assets'

import { alignPagesToChordPro } from './align'
import { checkAbort } from './guard'
import { imageSize, readHeaderSlice } from './image-header'
import { createLocalOcrSession, type LocalOcrSession, type OcrProgressEvent } from './ocr-worker'
import { extractPdfFile, type PdfPageSegment } from './pdf-extract'
import { prepareImage, prepareImageForSmartScan } from './raster'
import {
  canFallbackToLocalOcr,
  extractSmartScanPage,
  scanErrorForSmartOutcome,
  stitchSmartScanPages,
  type SmartScanOutcome,
} from './smart-scan'
import type { TempAssetRegistry } from './temp-registry'
import {
  MAX_SCAN_FILE_BYTES,
  ScanExtractionError,
  type PositionedPage,
  type ScanErrorReason,
  type ScanInputKind,
  type ScanMode,
  type ScanPreviewPage,
  type ScanSourceKind,
  type UncertainToken,
} from './types'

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
  const hint = scanHint(file)
  const started = performance.now()
  try {
    const head = new Uint8Array(await readHeaderSlice(file, 0, 16, started, signal))
    if (hint === 'pdf') {
      return hasPdfMagic(head) ? { ok: true, kind: 'pdf' } : { ok: false, reason: 'type' }
    }
    if (hint === 'image' && hasImageMagic(head)) {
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
  /** Optional ordered image pages when multiple images are combined into one song. */
  readonly files?: readonly File[]
}

export interface ProcessScanOutcome {
  readonly source: string
  readonly uncertainTokens: readonly UncertainToken[]
  readonly previewPages: readonly ScanPreviewPage[]
  readonly sourceKind: ScanSourceKind
  readonly pageCount: number
  readonly usedFallback?: boolean
}

export interface BatchPipelineOptions {
  readonly lang: ScanLanguageChoice
  readonly registry: TempAssetRegistry
  readonly mode?: ScanMode
  readonly http?: HttpDeps
  readonly smartScanExtractor?: (
    blob: Blob,
    pageNumber: number,
    lang: ScanLanguageChoice,
    signal?: AbortSignal,
  ) => Promise<SmartScanOutcome>
  readonly signal?: AbortSignal
  /** One lazy inventory per batch; the lightweight performance guard runs at each stage. */
  readonly ensureOcrReady: () => Promise<boolean>
  readonly canScan: () => Promise<boolean>
  /** Optional Performance Mode guard for Smart Scan when local OCR packs are not downloaded. */
  readonly canSmartScan?: () => Promise<boolean>
  /** Optional non-mutating check for whether local OCR packs are already available for fallback. */
  readonly isLocalFallbackReady?: () => Promise<boolean>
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

function alignMixedSegments(segments: readonly PdfPageSegment[]): string {
  const parts: string[] = []
  let positionedRun: PositionedPage[] = []
  const flushPositioned = (): void => {
    if (positionedRun.length === 0) return
    const aligned = alignPagesToChordPro(positionedRun)
    if (aligned.source !== '') parts.push(aligned.source)
    positionedRun = []
  }
  for (const seg of segments) {
    if (seg.kind === 'positioned') {
      positionedRun.push(seg.page)
    } else {
      flushPositioned()
      if (seg.source.trim() !== '') parts.push(seg.source)
    }
  }
  flushPositioned()
  return stitchSmartScanPages(parts)
}

async function processBatch(
  items: readonly ProcessScanInput[],
  options: BatchPipelineOptions,
): Promise<void> {
  const mode: ScanMode = options.mode ?? 'local'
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

  const beforeSmartPage = async (): Promise<void> => {
    if (options.signal?.aborted) throw new ScanExtractionError('cancelled')
    if (options.canSmartScan !== undefined) {
      const allowed = await options.canSmartScan()
      checkAbort(options.signal)
      if (!allowed) throw new ScanExtractionError('performing')
    }
  }

  const canFallbackLocal = async (): Promise<boolean> => {
    if (options.isLocalFallbackReady !== undefined) {
      const ready = await options.isLocalFallbackReady()
      checkAbort(options.signal)
      return ready
    }
    return false
  }

  const recognizeSmart = async (blob: Blob, pageNumber: number): Promise<SmartScanOutcome> => {
    if (options.smartScanExtractor !== undefined) {
      return options.smartScanExtractor(blob, pageNumber, options.lang, options.signal)
    }
    if (options.http === undefined) {
      return { ok: false, kind: 'offline' }
    }
    return extractSmartScanPage(options.http, blob, {
      pageNumber,
      lang: options.lang,
      signal: options.signal,
    })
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
            ...(mode === 'smart'
              ? {
                  smartScan: {
                    beforeSmartPage,
                    recognize: recognizeSmart,
                    canFallbackLocal,
                  },
                }
              : {}),
          })
          checkAbort(options.signal)
          if (extracted.segments !== undefined) {
            const source = alignMixedSegments(extracted.segments)
            if (source === '') {
              options.registry.revokeItem(item.id)
              options.onItemError?.(item.id, 'pdfEmpty')
              continue
            }
            options.onItemDone?.(item.id, {
              source,
              uncertainTokens: [],
              previewPages: extracted.previewPages,
              sourceKind: extracted.sourceKind,
              pageCount: extracted.pageCount,
              ...(extracted.usedFallback ? { usedFallback: true } : {}),
            })
            continue
          }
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
            ...(extracted.usedFallback ? { usedFallback: true } : {}),
          })
        } else if (mode === 'smart') {
          const imageFiles =
            item.files !== undefined && item.files.length > 0 ? item.files : [item.file]
          const totalPages = imageFiles.length
          const previewPages: ScanPreviewPage[] = []
          const segments: PdfPageSegment[] = []
          const ocrPages: PositionedPage[] = []
          let aiCount = 0
          let usedFallback = false

          for (let pageIdx = 0; pageIdx < totalPages; pageIdx += 1) {
            const file = imageFiles[pageIdx]
            if (file === undefined) continue
            const pageNumber = pageIdx + 1
            await beforeSmartPage()
            options.onItemPage?.(item.id, pageNumber, totalPages)
            const { preview, blob } = await prepareImageForSmartScan(file, {
              itemId: item.id,
              registry: options.registry,
              signal: options.signal,
              beforeScan: beforeSmartPage,
              pageNumber,
            })
            if (preview !== null) previewPages.push(preview)
            const smart = await recognizeSmart(blob, pageNumber)
            checkAbort(options.signal)
            if (smart.ok) {
              aiCount += 1
              segments.push({ kind: 'ai', source: smart.source, pageNumber })
              continue
            }
            if (smart.kind === 'aborted') throw new ScanExtractionError('cancelled')
            if (canFallbackToLocalOcr(smart.kind) && (await canFallbackLocal())) {
              // Keep existing page previews (including this page's RGB preview) intact on fallback.
              const local = await prepareImage(file, {
                itemId: item.id,
                registry: options.registry,
                signal: options.signal,
                beforeScan,
                pageNumber,
                skipPreview: true,
              })
              const page = await recognize(local.blob, pageNumber, local.width, local.height)
              checkAbort(options.signal)
              ocrPages.push(page)
              segments.push({ kind: 'positioned', page })
              usedFallback = true
              continue
            }
            throw new ScanExtractionError(scanErrorForSmartOutcome(smart.kind))
          }

          if (aiCount === 0) {
            const aligned = alignPagesToChordPro(ocrPages)
            if (aligned.source === '') {
              options.registry.revokeItem(item.id)
              options.onItemError?.(item.id, 'empty')
              continue
            }
            options.onItemDone?.(item.id, {
              source: aligned.source,
              uncertainTokens: aligned.uncertainTokens,
              previewPages,
              sourceKind: 'ocr',
              pageCount: totalPages,
              usedFallback: true,
            })
            continue
          }

          const source = alignMixedSegments(segments)
          if (source === '') {
            options.registry.revokeItem(item.id)
            options.onItemError?.(item.id, 'empty')
            continue
          }
          const sourceKind: ScanSourceKind = aiCount === totalPages ? 'ai' : 'mixed'
          options.onItemDone?.(item.id, {
            source,
            uncertainTokens: [],
            previewPages,
            sourceKind,
            pageCount: totalPages,
            ...(usedFallback ? { usedFallback: true } : {}),
          })
        } else {
          // Image / camera capture: confirm opt-in OCR assets before decoding/running Tesseract.
          await beforeScan()
          const imageFiles =
            item.files !== undefined && item.files.length > 0 ? item.files : [item.file]
          const totalPages = imageFiles.length
          const previewPages: ScanPreviewPage[] = []
          const pages: PositionedPage[] = []

          for (let pageIdx = 0; pageIdx < totalPages; pageIdx += 1) {
            const file = imageFiles[pageIdx]
            if (file === undefined) continue
            const pageNumber = pageIdx + 1
            options.onItemPage?.(item.id, pageNumber, totalPages)
            const { preview, blob, width, height } = await prepareImage(file, {
              itemId: item.id,
              registry: options.registry,
              signal: options.signal,
              beforeScan,
              pageNumber,
            })
            const page = await recognize(blob, pageNumber, width, height)
            checkAbort(options.signal)
            if (preview !== null) previewPages.push(preview)
            pages.push(page)
          }

          const aligned = alignPagesToChordPro(pages)
          if (aligned.source === '') {
            options.registry.revokeItem(item.id)
            options.onItemError?.(item.id, 'empty')
            continue
          }
          options.onItemDone?.(item.id, {
            source: aligned.source,
            uncertainTokens: aligned.uncertainTokens,
            previewPages,
            sourceKind: 'ocr',
            pageCount: totalPages,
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
