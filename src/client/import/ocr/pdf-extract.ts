import { hasSelectablePdfText, pdfItemsToPositionedPage, type PdfTextItemLike } from './align'
import { withPdf } from './pdf-lifetime'
import {
  normalizeCanvas,
  previewSize,
  registerPreview,
  scaled,
  waitForBitmapCleanup,
  withCanvas,
  type RasterOptions,
} from './raster'
import {
  MAX_OCR_IMAGE_DIM,
  MAX_PDF_PAGES,
  MAX_PREVIEW_IMAGE_DIM,
  PREVIEW_SHARE,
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

export interface PdfExtractOptions extends RasterOptions {
  readonly onPageProgress?: (current: number, total: number) => void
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
          if (!hasText) await options.beforeScan()
          check()
          const raster = hasText ? preview : scaled(base, MAX_OCR_IMAGE_DIM, 2)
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
          const blob = await withCanvas(raster, async (ctx, canvas) => {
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
            if (hasText) return null
            return normalizeCanvas(ctx, canvas, options)
          })
          check()
          if (blob === null) {
            selectable++
            pages.push(textPage)
          } else {
            pages.push(
              await options.recognizeScannedPage(blob, number, raster.width, raster.height),
            )
          }
        } finally {
          page.cleanup()
        }
      }
      return {
        pages,
        previewPages,
        pageCount: total,
        sourceKind: selectable === total ? 'pdf-text' : selectable === 0 ? 'ocr' : 'mixed',
      }
    })
  } catch (error) {
    options.registry.revokeItem(options.itemId)
    throw error
  }
}
