import { z } from 'zod'

export const SCAN_IMAGE_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const
export type ScanImageMime = (typeof SCAN_IMAGE_MIMES)[number]

/** Maximum decoded image payload accepted by `/api/scan/extract` (3 MiB). */
export const MAX_SMART_SCAN_IMAGE_BYTES = 3 * 1024 * 1024

/** Maximum length for a base64 data URL wrapping a 3 MiB image plus MIME prefix. */
export const MAX_SMART_SCAN_DATA_URL_LENGTH = Math.ceil(MAX_SMART_SCAN_IMAGE_BYTES / 3) * 4 + 64

/** Maximum JSON request body size accepted by `/api/scan/extract`. */
export const MAX_SMART_SCAN_BODY_BYTES = MAX_SMART_SCAN_DATA_URL_LENGTH + 1024

export const ScanExtractLangSchema = z.enum(['eng', 'spa', 'eng+spa'])
export type ScanExtractLang = z.infer<typeof ScanExtractLangSchema>

export const ScanExtractRequestSchema = z.strictObject({
  image: z.string().min(32).max(MAX_SMART_SCAN_DATA_URL_LENGTH),
  pageNumber: z.number().int().min(1).max(20).optional(),
  lang: ScanExtractLangSchema.optional(),
})
export type ScanExtractRequest = z.infer<typeof ScanExtractRequestSchema>

export const ScanExtractResponseSchema = z.strictObject({
  source: z.string(),
})
export type ScanExtractResponse = z.infer<typeof ScanExtractResponseSchema>
