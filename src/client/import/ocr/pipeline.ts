import type { ScanLanguageChoice } from '@/pwa/ocr-assets'

import { alignPagesToChordPro } from './align'
import {
  buildImagePreviewBlob,
  createLocalOcrSession,
  normalizeImageForOcr,
  type LocalOcrSession,
  type OcrProgressEvent,
} from './ocr-worker'
import { extractPdfFile } from './pdf-extract'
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
  | { readonly ok: false; readonly reason: 'type' | 'tooLarge' }

/** Validates file size, extension, and header magic bytes before admitting into the scan queue. */
export async function classifyScanFile(file: File): Promise<ClassifiedScanFile> {
  if (file.size <= 0) return { ok: false, reason: 'type' }
  if (file.size > MAX_SCAN_FILE_BYTES) return { ok: false, reason: 'tooLarge' }
  const ext = extensionOf(file.name)
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())

  if (ext === '.pdf' || file.type === 'application/pdf') {
    return hasPdfMagic(head) ? { ok: true, kind: 'pdf' } : { ok: false, reason: 'type' }
  }
  if (IMAGE_EXTENSIONS.has(ext) || file.type.startsWith('image/')) {
    return hasImageMagic(head) ? { ok: true, kind: 'image' } : { ok: false, reason: 'type' }
  }
  return { ok: false, reason: 'type' }
}

export interface ProcessScanInput {
  readonly id: string
  readonly kind: ScanInputKind
  readonly file: File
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
  /**
   * Called lazily right before starting Tesseract OCR (never called for selectable-text PDFs).
   * Return `true` to proceed (after opt-in assets are ready), or `false` to pause as `waiting-assets`.
   */
  readonly ensureOcrReady: () => Promise<boolean>
  readonly onItemStart?: (id: string) => void
  readonly onItemPage?: (id: string, current: number, total: number) => void
  readonly onOcrProgress?: (id: string, event: OcrProgressEvent) => void
  readonly onItemDone?: (id: string, outcome: ProcessScanOutcome) => void
  readonly onItemWaitingAssets?: (id: string) => void
  readonly onItemError?: (id: string, reason: ScanErrorReason, pages?: number) => void
}

/**
 * Processes a batch of temporary photos/images/PDFs sequentially (one page/file at a time for iOS
 * Safari memory safety), reusing at most one Tesseract worker per batch and destroying it in `finally`.
 */
export async function runScanBatch(
  items: readonly ProcessScanInput[],
  options: BatchPipelineOptions,
): Promise<void> {
  const sessionHolder: {
    current: LocalOcrSession | null
    checked: boolean
    allowed: boolean
    activeItemId: string
  } = {
    current: null,
    checked: false,
    allowed: false,
    activeItemId: '',
  }

  const getSession = async (activeId: string): Promise<LocalOcrSession | null> => {
    sessionHolder.activeItemId = activeId
    if (!sessionHolder.checked) {
      sessionHolder.checked = true
      sessionHolder.allowed = await options.ensureOcrReady()
    }
    if (!sessionHolder.allowed) return null
    if (sessionHolder.current === null) {
      sessionHolder.current = await createLocalOcrSession(options.lang, {
        signal: options.signal,
        onProgress: (event) => options.onOcrProgress?.(sessionHolder.activeItemId, event),
      })
    }
    return sessionHolder.current
  }

  try {
    for (const item of items) {
      if (options.signal?.aborted) break
      options.onItemStart?.(item.id)
      try {
        if (item.kind === 'pdf') {
          const extracted = await extractPdfFile(item.file, {
            itemId: item.id,
            registry: options.registry,
            signal: options.signal,
            onPageProgress: (current, total) => options.onItemPage?.(item.id, current, total),
            recognizeScannedPage: async (bytes, pageNumber, width, height, signal) => {
              const session = await getSession(item.id)
              if (session === null) throw new ScanExtractionError('offline')
              return session.recognize(bytes, pageNumber, width, height, signal)
            },
          })
          const aligned = alignPagesToChordPro(extracted.pages)
          if (aligned.source === '') {
            options.registry.revokeItem(item.id)
            options.onItemError?.(item.id, 'empty')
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
          const session = await getSession(item.id)
          if (session === null) {
            options.onItemWaitingAssets?.(item.id)
            continue
          }
          options.onItemPage?.(item.id, 1, 1)
          const preview = await buildImagePreviewBlob(item.file)
          if (options.signal?.aborted) throw new ScanExtractionError('cancelled')
          const previewUrl = options.registry.register(item.id, preview.blob)
          const normalized = await normalizeImageForOcr(item.file)
          if (options.signal?.aborted) throw new ScanExtractionError('cancelled')
          const page = await session.recognize(
            normalized.bytes,
            1,
            normalized.width,
            normalized.height,
            options.signal,
          )
          const aligned = alignPagesToChordPro([page])
          if (aligned.source === '') {
            options.registry.revokeItem(item.id)
            options.onItemError?.(item.id, 'empty')
            continue
          }
          options.onItemDone?.(item.id, {
            source: aligned.source,
            uncertainTokens: aligned.uncertainTokens,
            previewPages: [
              { pageNumber: 1, url: previewUrl, width: preview.width, height: preview.height },
            ],
            sourceKind: 'ocr',
            pageCount: 1,
          })
        }
      } catch (error: unknown) {
        if (error instanceof ScanExtractionError) {
          if (error.reason === 'cancelled') {
            options.registry.revokeItem(item.id)
            break
          }
          // When a scanned PDF needed opt-in assets not yet downloaded, pause as waiting-assets.
          if (error.reason === 'offline' && !sessionHolder.allowed) {
            options.registry.revokeItem(item.id)
            options.onItemWaitingAssets?.(item.id)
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
