import { hasSelectablePdfText, pdfItemsToPositionedPage, type PdfTextItemLike } from './align'
import { withPdf } from './pdf-lifetime'
import {
  encodeSmartScanJpeg,
  normalizeCanvas,
  previewSize,
  registerPreview,
  scaled,
  waitForBitmapCleanup,
  withCanvas,
  type RasterOptions,
} from './raster'
import {
  canFallbackToLocalOcr,
  scanErrorForSmartOutcome,
  type SmartScanOutcome,
} from './smart-scan'
import {
  MAX_OCR_IMAGE_DIM,
  MAX_PDF_PAGES,
  MAX_PREVIEW_IMAGE_DIM,
  MAX_SMART_SCAN_IMAGE_DIM,
  PREVIEW_SHARE,
  ScanExtractionError,
  type PositionedPage,
  type ScanPreviewPage,
  type ScanSourceKind,
} from './types'

export type PdfPageSegment =
  | { readonly kind: 'positioned'; readonly page: PositionedPage }
  | { readonly kind: 'ai'; readonly source: string; readonly pageNumber: number }

export interface PdfExtractionResult {
  readonly pages: readonly PositionedPage[]
  readonly segments?: readonly PdfPageSegment[]
  readonly previewPages: readonly ScanPreviewPage[]
  readonly sourceKind: ScanSourceKind
  readonly pageCount: number
  readonly usedFallback?: boolean
}

export interface PdfSmartScanCallbacks {
  /** Guard before rendering a non-selectable page for Smart Scan (checks abort / Performance Mode). */
  readonly beforeSmartPage: () => Promise<void>
  readonly recognize: (blob: Blob, pageNumber: number) => Promise<SmartScanOutcome>
  /** True only when on-device OCR packs are already available for automatic fallback. */
  readonly canFallbackLocal: () => Promise<boolean>
}

export interface PdfExtractOptions extends RasterOptions {
  readonly onPageProgress?: (current: number, total: number) => void
  readonly smartScan?: PdfSmartScanCallbacks
  readonly recognizeScannedPage: (
    blob: Blob,
    pageNumber: number,
    width: number,
    height: number,
  ) => Promise<PositionedPage>
}

function isTextItem(value: unknown): value is PdfTextItemLike {
  if (typeof value !== 'object' || value === null) return false
  const item = value as Partial<PdfTextItemLike>
  return (
    typeof item.str === 'string' &&
    Array.isArray(item.transform) &&
    typeof item.width === 'number' &&
    typeof item.height === 'number'
  )
}

export async function extractPdfFile(
  file: Blob,
  options: PdfExtractOptions,
): Promise<PdfExtractionResult> {
  try {
    await waitForBitmapCleanup(options.signal)
    return await withPdf(file, options.signal, async ({ doc, run, check }) => {
      const total = doc.numPages
      if (total <= 0) throw new ScanExtractionError('pdfEmpty')
      if (total > MAX_PDF_PAGES) throw new ScanExtractionError('tooManyPages', total)
      const pages: PositionedPage[] = []
      const previewPages: ScanPreviewPage[] = []
      const plans = []
      let reserved = 0
      // Reserve a readable minimum for later pages before spending on the first.
      for (let number = 1; number <= total; number++) {
        check()
        const page = await run(doc.getPage(number))
        const base = page.getViewport({ scale: 1 })
        const max = scaled(base, MAX_PREVIEW_IMAGE_DIM, 1.5)
        const floor = scaled(max, 700)
        const minimum = Math.min(PREVIEW_SHARE, 5 * floor.width * floor.height + 1024)
        reserved += minimum
        plans.push({ page, number, base, max, minimum })
      }
      if (reserved > options.registry.remainingBytes()) throw new ScanExtractionError('previewFull')
      let selectable = 0
      let aiCount = 0
      const fallback = { used: false }
      const segments: PdfPageSegment[] = []
      for (const { page, number, base, max, minimum } of plans) {
        check()
        options.onPageProgress?.(number, total)
        reserved -= minimum
        const budget = Math.min(PREVIEW_SHARE, options.registry.remainingBytes() - reserved)
        try {
          const content = await run(page.getTextContent())
          const items: PdfTextItemLike[] = []
          for (const item of content.items) if (isTextItem(item)) items.push(item)
          const textPage = pdfItemsToPositionedPage(number, base.width, base.height, items)
          const hasText = hasSelectablePdfText(textPage.tokens)
          const preview = previewSize(max, budget)
          const useSmart = !hasText && options.smartScan !== undefined
          if (!hasText) {
            if (options.smartScan !== undefined) await options.smartScan.beforeSmartPage()
            else await options.beforeScan()
          }
          check()
          const raster = hasText
            ? preview
            : scaled(base, useSmart ? MAX_SMART_SCAN_IMAGE_DIM : MAX_OCR_IMAGE_DIM, 2)
          const scale = Math.min(raster.width / base.width, raster.height / base.height)
          const viewport = page.getViewport({ scale })
          if (
            !Number.isFinite(scale) ||
            scale <= 0 ||
            !Number.isFinite(viewport.width) ||
            !Number.isFinite(viewport.height) ||
            Math.min(viewport.width, viewport.height) <= 0 ||
            viewport.width > raster.width + 1 ||
            viewport.height > raster.height + 1
          )
            throw new ScanExtractionError('unreadable')

          type RenderedPage =
            | { readonly kind: 'text' }
            | { readonly kind: 'ocr'; readonly blob: Blob }
            | { readonly kind: 'ai'; readonly source: string }

          const rendered: RenderedPage = await withCanvas(raster, async (ctx, canvas) => {
            const render = page.render({ canvas, canvasContext: ctx, viewport })
            try {
              await run(render.promise)
            } catch (error) {
              render.cancel()
              throw error
            }
            check()
            previewPages.push(await registerPreview(canvas, number, options, budget, preview))
            check()
            if (hasText) return { kind: 'text' }
            if (options.smartScan !== undefined) {
              const jpeg = await encodeSmartScanJpeg(canvas, options.signal)
              check()
              const smart = await options.smartScan.recognize(jpeg, number)
              check()
              if (smart.ok) return { kind: 'ai', source: smart.source }
              if (smart.kind === 'aborted') throw new ScanExtractionError('cancelled')
              if (
                canFallbackToLocalOcr(smart.kind) &&
                (await options.smartScan.canFallbackLocal())
              ) {
                fallback.used = true
                return { kind: 'ocr', blob: await normalizeCanvas(ctx, canvas, options) }
              }
              throw new ScanExtractionError(scanErrorForSmartOutcome(smart.kind))
            }
            return { kind: 'ocr', blob: await normalizeCanvas(ctx, canvas, options) }
          })
          check()
          if (rendered.kind === 'text') {
            selectable++
            pages.push(textPage)
            segments.push({ kind: 'positioned', page: textPage })
          } else if (rendered.kind === 'ai') {
            aiCount++
            segments.push({ kind: 'ai', source: rendered.source, pageNumber: number })
          } else {
            const ocrPage = await options.recognizeScannedPage(
              rendered.blob,
              number,
              raster.width,
              raster.height,
            )
            pages.push(ocrPage)
            segments.push({ kind: 'positioned', page: ocrPage })
          }
        } finally {
          page.cleanup()
        }
      }
      const sourceKind: ScanSourceKind =
        selectable === total
          ? 'pdf-text'
          : aiCount === total
            ? 'ai'
            : selectable === 0 && aiCount === 0
              ? 'ocr'
              : 'mixed'
      return {
        pages,
        ...(aiCount > 0 ? { segments } : {}),
        previewPages,
        pageCount: total,
        sourceKind,
        ...(fallback.used ? { usedFallback: true } : {}),
      }
    })
  } catch (error) {
    options.registry.revokeItem(options.itemId)
    throw error
  }
}
