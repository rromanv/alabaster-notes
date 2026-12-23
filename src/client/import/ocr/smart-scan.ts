import { extractScanPage } from '@/api/endpoints'
import type { HttpDeps } from '@/api/http'
import type { ScanLanguageChoice } from '@/pwa/ocr-assets'

import { MAX_SMART_SCAN_IMAGE_BYTES } from '../../../shared/api/scan'
import { checkAbort } from './guard'
import type { ScanErrorReason } from './types'

export type SmartScanOutcome =
  | { readonly ok: true; readonly source: string }
  | {
      readonly ok: false
      readonly kind:
        | 'auth-required'
        | 'offline'
        | 'retry'
        | 'server-error'
        | 'aborted'
        | 'validation'
        | 'invalid'
        | 'too-large'
    }

const SONG_METADATA_RE = /^\{(title|artist|key|tempo|capo|time)\s*:\s*(.*?)\s*\}$/i
const CHUNK_BYTES = 0x8000

/** Encodes raw bytes to base64 in chunks so large images never overflow argument limits. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += CHUNK_BYTES) {
    const slice = bytes.subarray(i, i + CHUNK_BYTES)
    let part = ''
    for (let j = 0; j < slice.length; j += 1) {
      part += String.fromCharCode(slice[j] ?? 0)
    }
    binary += part
  }
  return btoa(binary)
}

export async function blobToDataUrl(blob: Blob, signal?: AbortSignal): Promise<string> {
  checkAbort(signal)
  const buffer = await blob.arrayBuffer()
  checkAbort(signal)
  const mime =
    blob.type === 'image/png' || blob.type === 'image/webp' || blob.type === 'image/jpeg'
      ? blob.type
      : 'image/jpeg'
  return `data:${mime};base64,${bytesToBase64(new Uint8Array(buffer))}`
}

/** Calls the opt-in `/api/scan/extract` endpoint with a clean resized image blob. */
export async function extractSmartScanPage(
  deps: HttpDeps,
  blob: Blob,
  options: {
    readonly pageNumber?: number
    readonly lang?: ScanLanguageChoice
    readonly signal?: AbortSignal
  } = {},
): Promise<SmartScanOutcome> {
  if (blob.size <= 0) return { ok: false, kind: 'validation' }
  if (blob.size > MAX_SMART_SCAN_IMAGE_BYTES) return { ok: false, kind: 'too-large' }

  let dataUrl: string
  try {
    dataUrl = await blobToDataUrl(blob, options.signal)
  } catch {
    return options.signal?.aborted ? { ok: false, kind: 'aborted' } : { ok: false, kind: 'invalid' }
  }

  const outcome = await extractScanPage(
    deps,
    {
      image: dataUrl,
      ...(options.pageNumber !== undefined ? { pageNumber: options.pageNumber } : {}),
      ...(options.lang !== undefined ? { lang: options.lang } : {}),
    },
    options.signal,
  )

  if (outcome.kind === 'ok') return { ok: true, source: outcome.data.source }
  if (outcome.kind === 'aborted') return { ok: false, kind: 'aborted' }
  if (outcome.kind === 'auth-required') return { ok: false, kind: 'auth-required' }
  if (outcome.kind === 'offline') return { ok: false, kind: 'offline' }
  if (outcome.kind === 'retry') return { ok: false, kind: 'retry' }
  if (outcome.kind === 'server-error') return { ok: false, kind: 'server-error' }
  if (outcome.kind === 'validation') return { ok: false, kind: 'validation' }
  return { ok: false, kind: 'invalid' }
}

/** True when a Smart Scan failure is eligible for automatic fallback to already-downloaded local OCR. */
export function canFallbackToLocalOcr(
  kind: Exclude<SmartScanOutcome, { ok: true }>['kind'],
): boolean {
  return kind === 'offline' || kind === 'retry' || kind === 'server-error'
}

export function scanErrorForSmartOutcome(
  kind: Exclude<SmartScanOutcome, { ok: true }>['kind'],
): ScanErrorReason {
  if (kind === 'aborted') return 'cancelled'
  if (kind === 'auth-required') return 'smart-auth'
  if (kind === 'offline') return 'smart-offline'
  if (kind === 'retry') return 'smart-retry'
  return 'smart-failed'
}

/**
 * Stitches ChordPro outputs from multiple pages while deduplicating repeated song-level
 * metadata directives (`{title:}`, `{artist:}`, `{key:}`, `{tempo:}`, `{capo:}`, `{time:}`)
 * across pages 2+. Genuine key changes (different value) are preserved.
 */
export function stitchSmartScanPages(pageSources: readonly string[]): string {
  const seenValues = new Map<string, string>()
  const stitched: string[] = []

  for (let pageIdx = 0; pageIdx < pageSources.length; pageIdx += 1) {
    const raw = (pageSources[pageIdx] ?? '').trim()
    if (raw === '') continue
    const lines = raw.split(/\r?\n/)
    const kept: string[] = []
    for (const line of lines) {
      const trimmed = line.trim()
      const meta = SONG_METADATA_RE.exec(trimmed)
      if (meta !== null) {
        const key = (meta[1] ?? '').toLowerCase()
        const value = (meta[2] ?? '').trim().toLowerCase()
        if (pageIdx === 0) {
          seenValues.set(key, value)
          kept.push(line)
          continue
        }
        if (seenValues.get(key) === value) {
          continue
        }
        seenValues.set(key, value)
      }
      kept.push(line)
    }
    // Collapse leading/trailing blank lines per page.
    while (kept.length > 0 && kept[0]?.trim() === '') kept.shift()
    while (kept.length > 0 && kept[kept.length - 1]?.trim() === '') kept.pop()
    if (kept.length > 0) stitched.push(kept.join('\n'))
  }

  return stitched.join('\n\n').trim()
}
