import type { SegmentReview } from '../segments'

export const MAX_SCAN_FILE_BYTES = 20 * 1024 * 1024
export const MAX_SCAN_BATCH_FILES = 15
export const MAX_PDF_PAGES = 20
export const MAX_OCR_IMAGE_DIM = 2_200
export const MAX_SMART_SCAN_IMAGE_DIM = 1_600
export const SMART_SCAN_JPEG_QUALITY = 0.82
export const MAX_PREVIEW_IMAGE_DIM = 1_200
export const MAX_SOURCE_DIM = 8_192
export const MAX_SOURCE_PIXELS = 36_000_000
export const MAX_PREVIEW_BYTES = 80 * 1024 * 1024
// Leave room for one full PDF and every other file, regardless of admission order.
export const PREVIEW_SHARE = Math.floor(
  MAX_PREVIEW_BYTES / (MAX_PDF_PAGES + MAX_SCAN_BATCH_FILES - 1),
)

export interface BoundingBox {
  readonly x0: number
  readonly y0: number
  readonly x1: number
  readonly y1: number
}

export interface PositionedToken {
  readonly text: string
  readonly bbox: BoundingBox
  /** 0–100 (100 for selectable PDF text; Tesseract word confidence for local OCR). */
  readonly confidence: number
  readonly source: 'pdf-text' | 'ocr'
}

export interface PositionedPage {
  readonly pageNumber: number
  readonly width: number
  readonly height: number
  readonly tokens: readonly PositionedToken[]
}

export type UncertaintyReason =
  'lowConfidence' | 'slashChord' | 'accidental' | 'handwrittenMark' | 'ambiguousChord'

export interface UncertainToken {
  /** 1-based line in the generated ChordPro output. */
  readonly line: number
  /** 1-based page number in the temporary scan or PDF. */
  readonly page: number
  readonly token: string
  readonly reason: UncertaintyReason
  readonly confidence: number
  /** Normalized bounding box (0..1 relative to page dimensions) for preview overlay. */
  readonly normalizedBbox: BoundingBox
}

export interface AlignmentResult {
  readonly source: string
  readonly uncertainTokens: readonly UncertainToken[]
  readonly lineCount: number
}

export type ScanInputKind = 'image' | 'pdf'
export type ScanSourceKind = 'pdf-text' | 'ocr' | 'mixed' | 'ai'
export type ScanMode = 'local' | 'smart'

export type ScanErrorReason =
  | 'type'
  | 'tooLarge'
  | 'tooMany'
  | 'tooManyPages'
  | 'dimensions'
  | 'header'
  | 'previewFull'
  | 'pdfLoad'
  | 'pdfSupport'
  | 'pdfDimensions'
  | 'pdfEmpty'
  | 'timeout'
  | 'previousImage'
  | 'fileAccess'
  | 'unreadable'
  | 'empty'
  | 'cancelled'
  | 'offline'
  | 'auth'
  | 'storage-full'
  | 'performing'
  | 'startup'
  | 'waiting-assets'
  | 'smart-offline'
  | 'smart-retry'
  | 'smart-auth'
  | 'smart-failed'

export interface ScanPreviewPage {
  readonly pageNumber: number
  readonly url: string
  readonly width: number
  readonly height: number
}

export type ScanQueueStatus = 'queued' | 'waiting-assets' | 'processing' | 'ready' | 'failed'

export interface ScanQueueItem {
  readonly id: string
  readonly name: string
  readonly kind: ScanInputKind
  /** Temporary File reference; nulled immediately on accept, discard, cancel, or unmount. */
  file: File | null
  /** Optional ordered pages when multiple images are combined into one song. Cleared with `file`. */
  files?: File[]
  status: ScanQueueStatus
  sourceKind: ScanSourceKind | null
  pageCount: number
  currentPage: number
  review: SegmentReview
  editedByUser: boolean
  uncertainTokens: readonly UncertainToken[]
  previewPages: ScanPreviewPage[]
  errorReason: ScanErrorReason | null
  errorPages: number | null
  usedFallback?: boolean
}

export class ScanExtractionError extends Error {
  readonly reason: ScanErrorReason
  readonly pages?: number

  constructor(reason: ScanErrorReason, pages?: number) {
    super(`Scan extraction failed: ${reason}`)
    this.name = 'ScanExtractionError'
    this.reason = reason
    if (pages !== undefined) this.pages = pages
  }
}
