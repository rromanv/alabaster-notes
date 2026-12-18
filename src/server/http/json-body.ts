import type { z } from 'zod'

import { parsePortableJson } from '../../shared/lossless-json'
import { ApiError } from './errors'

function invalid(): ApiError {
  return new ApiError('VALIDATION_FAILED')
}

/** True when the media type (ignoring parameters such as `charset`) is `application/json`. */
function isJsonContentType(value: string | null): boolean {
  const mediaType = value?.split(';')[0]?.trim().toLowerCase()
  return mediaType === 'application/json'
}

/**
 * Reads a small JSON request body (A3 PLAN.md §3.2). A `Content-Length` above the cap is refused
 * before reading, and the stream is cancelled as soon as it passes the cap, so a large or lying
 * request never fills memory. Any failure is `400 VALIDATION_FAILED`.
 */
export async function readJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes: number,
  strict = false,
): Promise<T> {
  if (!isJsonContentType(request.headers.get('Content-Type'))) throw invalid()
  const declared = request.headers.get('Content-Length')
  if (declared !== null && !(/^\d+$/.test(declared) && Number(declared) <= maxBytes)) {
    throw invalid()
  }
  if (request.body === null) throw invalid()

  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const read: ReadableStreamReadResult<Uint8Array> = await reader.read()
    if (read.done) break
    const value = read.value
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel()
      throw invalid()
    }
    chunks.push(value)
  }

  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }

  let parsed: unknown
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: strict }).decode(bytes)
    parsed = strict ? parsePortableJson(text, maxBytes) : JSON.parse(text)
  } catch {
    throw invalid()
  }
  const result = schema.safeParse(parsed)
  if (!result.success) throw invalid()
  return result.data
}
