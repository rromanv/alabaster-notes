import { hasSelectablePdfText, pdfItemsToPositionedPage, type PdfTextItemLike } from './align'
import { flatFieldNormalizeCanvas } from './ocr-worker'
import type { TempAssetRegistry } from './temp-registry'
import {
  MAX_OCR_IMAGE_DIM,
  MAX_PDF_PAGES,
  MAX_PREVIEW_IMAGE_DIM,
  ScanExtractionError,
  type PositionedPage,
  type ScanPreviewPage,
  type ScanSourceKind,
} from './types'

export interface PdfExtractionResult {
  readonly pages: readonly PositionedPage[]
  readonly previewPages: readonly ScanPreviewPage[]
  readonly sourceKind: ScanSourceKind
  readonly pageCount: number
}

export interface PdfExtractOptions {
  readonly itemId: string
  readonly registry: TempAssetRegistry
  readonly signal?: AbortSignal
  readonly onPageProgress?: (current: number, total: number) => void
  readonly beforeScan: () => Promise<void>
  /** Invoked lazily only for pages lacking selectable text so selectable PDFs never load OCR. */
  readonly recognizeScannedPage: (
    bytes: Uint8Array,
    pageNumber: number,
    width: number,
    height: number,
    signal?: AbortSignal,
  ) => Promise<PositionedPage>
}

interface TextContentItemRaw {
  readonly str?: unknown
  readonly transform?: unknown
  readonly width?: unknown
  readonly height?: unknown
}

function isTextItem(value: unknown): value is PdfTextItemLike {
  if (typeof value !== 'object' || value === null) return false
  const item = value as TextContentItemRaw
  return (
    typeof item.str === 'string' &&
    Array.isArray(item.transform) &&
    typeof item.width === 'number' &&
    typeof item.height === 'number'
  )
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new ScanExtractionError('cancelled')
}

async function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob === null) reject(new ScanExtractionError('unreadable'))
      else resolve(blob)
    }, 'image/png')
  })
}

/**
 * Lazy-loads `pdfjs-dist` with same-origin worker & decoder WASMs (`/ocr/pdf-<h>/`), extracts
 * selectable text per page first, falls back to local OCR only on scanned pages, renders temporary
 * side-by-side preview blobs into `TempAssetRegistry`, and tears down every canvas & PDF handle.
 */
export async function extractPdfFile(
  file: Blob,
  options: PdfExtractOptions,
): Promise<PdfExtractionResult> {
  throwIfAborted(options.signal)
  const pdfjs = await import('pdfjs-dist')
  throwIfAborted(options.signal)

  const pdfDir = __OCR_ASSET_MANIFEST__.pdfDir
  pdfjs.GlobalWorkerOptions.workerSrc = `${pdfDir}/pdf.worker.min.mjs`

  const rawBytes = new Uint8Array(await file.arrayBuffer())
  throwIfAborted(options.signal)

  const loadingTask = pdfjs.getDocument({
    data: rawBytes,
    wasmUrl: `${pdfDir}/`,
    useSystemFonts: true,
  })

  const onAbort = (): void => {
    void loadingTask.destroy()
  }
  options.signal?.addEventListener('abort', onAbort, { once: true })

  let pdf: Awaited<typeof loadingTask.promise> | null = null
  try {
    pdf = await loadingTask.promise
    throwIfAborted(options.signal)
    if (pdf.numPages <= 0) throw new ScanExtractionError('empty')
    if (pdf.numPages > MAX_PDF_PAGES) {
      throw new ScanExtractionError('tooManyPages', pdf.numPages)
    }

    const pages: PositionedPage[] = []
    const previewPages: ScanPreviewPage[] = []
    let selectableCount = 0
    let scannedCount = 0

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      throwIfAborted(options.signal)
      options.onPageProgress?.(pageNumber, pdf.numPages)
      const page = await pdf.getPage(pageNumber)
      try {
        const baseViewport = page.getViewport({ scale: 1 })
        const content = await page.getTextContent()
        const rawItems: PdfTextItemLike[] = []
        for (const item of content.items) {
          if (isTextItem(item)) rawItems.push(item)
        }
        const textPage = pdfItemsToPositionedPage(
          pageNumber,
          baseViewport.width,
          baseViewport.height,
          rawItems,
        )

        const selectable = hasSelectablePdfText(textPage.tokens)
        if (!selectable) await options.beforeScan()
        // Render temporary preview for side-by-side review (revoked on accept/cancel/unmount).
        const previewScale = Math.min(
          1.5,
          MAX_PREVIEW_IMAGE_DIM / Math.max(1, baseViewport.width, baseViewport.height),
        )
        const previewViewport = page.getViewport({ scale: previewScale })
        const previewCanvas = document.createElement('canvas')
        previewCanvas.width = Math.max(1, Math.round(previewViewport.width))
        previewCanvas.height = Math.max(1, Math.round(previewViewport.height))
        try {
          const ctx = previewCanvas.getContext('2d')
          if (ctx !== null) {
            await page.render({
              canvas: previewCanvas,
              canvasContext: ctx,
              viewport: previewViewport,
            }).promise
            const previewBlob = await canvasToBlob(previewCanvas)
            throwIfAborted(options.signal)
            const previewUrl = options.registry.register(options.itemId, previewBlob)
            previewPages.push({
              pageNumber,
              url: previewUrl,
              width: previewCanvas.width,
              height: previewCanvas.height,
            })
          }
        } finally {
          previewCanvas.width = 0
          previewCanvas.height = 0
        }

        if (selectable) {
          selectableCount += 1
          pages.push(textPage)
          continue
        }

        // Scanned PDF page: rasterize at bounded OCR resolution and hand Uint8Array to local OCR.
        await options.beforeScan()
        scannedCount += 1
        const ocrScale = Math.min(
          2.0,
          MAX_OCR_IMAGE_DIM / Math.max(1, baseViewport.width, baseViewport.height),
        )
        const ocrViewport = page.getViewport({ scale: ocrScale })
        const ocrCanvas = document.createElement('canvas')
        ocrCanvas.width = Math.max(1, Math.round(ocrViewport.width))
        ocrCanvas.height = Math.max(1, Math.round(ocrViewport.height))
        let ocrBytes: Uint8Array
        const ocrWidth = ocrCanvas.width
        const ocrHeight = ocrCanvas.height
        try {
          const ctx = ocrCanvas.getContext('2d')
          if (ctx === null) throw new ScanExtractionError('unreadable')
          await page.render({ canvas: ocrCanvas, canvasContext: ctx, viewport: ocrViewport })
            .promise
          await options.beforeScan()
          flatFieldNormalizeCanvas(ctx, ocrWidth, ocrHeight)
          const ocrBlob = await canvasToBlob(ocrCanvas)
          ocrBytes = new Uint8Array(await ocrBlob.arrayBuffer())
        } finally {
          ocrCanvas.width = 0
          ocrCanvas.height = 0
        }

        throwIfAborted(options.signal)
        const ocrPage = await options.recognizeScannedPage(
          ocrBytes,
          pageNumber,
          ocrWidth,
          ocrHeight,
          options.signal,
        )
        pages.push(ocrPage)
      } finally {
        page.cleanup()
      }
    }

    const sourceKind: ScanSourceKind =
      scannedCount === 0 ? 'pdf-text' : selectableCount === 0 ? 'ocr' : 'mixed'

    return { pages, previewPages, sourceKind, pageCount: pdf.numPages }
  } catch (error: unknown) {
    options.registry.revokeItem(options.itemId)
    if (error instanceof ScanExtractionError) throw error
    if (options.signal?.aborted) throw new ScanExtractionError('cancelled')
    throw new ScanExtractionError('unreadable')
  } finally {
    options.signal?.removeEventListener('abort', onAbort)
    if (pdf !== null) await pdf.cleanup().catch(() => undefined)
    await loadingTask.destroy().catch(() => undefined)
  }
}
