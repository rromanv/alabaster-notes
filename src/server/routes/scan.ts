import { Hono } from 'hono'

import {
  MAX_SMART_SCAN_BODY_BYTES,
  MAX_SMART_SCAN_IMAGE_BYTES,
  SCAN_IMAGE_MIMES,
  ScanExtractRequestSchema,
  type ScanExtractResponse,
  type ScanImageMime,
} from '../../shared/api/scan'
import type { ApiEnv } from '../auth/middleware'
import { ApiError } from '../http/errors'
import { readJsonBody } from '../http/json-body'
import { postprocessSmartScan } from '../scan/postprocess'
import { buildSmartScanUserPrompt, SMART_SCAN_SYSTEM_PROMPT } from '../scan/prompt'

export const SMART_SCAN_MODEL = '@cf/google/gemma-4-26b-a4b-it'

export interface AiRunner {
  run(model: string, input: Record<string, unknown>): Promise<unknown>
}

const DATA_URL_RE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/
const RATE_LIMIT_MESSAGE_RE = /\b429\b|rate.?limit|quota|neuron|too many requests/i

function isScanMime(value: string): value is ScanImageMime {
  return (SCAN_IMAGE_MIMES as readonly string[]).includes(value)
}

function hasExpectedMagicBytes(mime: ScanImageMime, bytes: Uint8Array): boolean {
  if (mime === 'image/jpeg') {
    return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
  }
  if (mime === 'image/png') {
    return (
      bytes.length >= 8 &&
      bytes[0] === 0x89 &&
      bytes[1] === 0x50 &&
      bytes[2] === 0x4e &&
      bytes[3] === 0x47 &&
      bytes[4] === 0x0d &&
      bytes[5] === 0x0a &&
      bytes[6] === 0x1a &&
      bytes[7] === 0x0a
    )
  }
  // image/webp: RIFF....WEBP
  return (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  )
}

function validateImageDataUrl(dataUrl: string): void {
  const match = DATA_URL_RE.exec(dataUrl)
  if (match === null) throw new ApiError('VALIDATION_FAILED')
  const mime = match[1] ?? ''
  const b64 = match[2] ?? ''
  if (!isScanMime(mime) || b64.length === 0 || b64.length % 4 !== 0) {
    throw new ApiError('VALIDATION_FAILED')
  }
  let binary: string
  try {
    binary = atob(b64)
  } catch {
    throw new ApiError('VALIDATION_FAILED')
  }
  if (binary.length === 0 || binary.length > MAX_SMART_SCAN_IMAGE_BYTES) {
    throw new ApiError('VALIDATION_FAILED')
  }
  const head = new Uint8Array(Math.min(16, binary.length))
  for (let i = 0; i < head.length; i += 1) {
    head[i] = binary.charCodeAt(i)
  }
  if (!hasExpectedMagicBytes(mime, head)) {
    throw new ApiError('VALIDATION_FAILED')
  }
}

function extractModelText(output: unknown): string {
  if (typeof output !== 'object' || output === null) return ''
  const record = output as Record<string, unknown>
  const choices = record.choices
  if (Array.isArray(choices) && choices.length > 0) {
    const first = choices[0]
    if (typeof first === 'object' && first !== null) {
      const message = (first as Record<string, unknown>).message
      if (typeof message === 'object' && message !== null) {
        const content = (message as Record<string, unknown>).content
        if (typeof content === 'string') return content
        if (Array.isArray(content)) {
          return content
            .map((part) => {
              if (typeof part === 'string') return part
              if (typeof part === 'object' && part !== null) {
                const text = (part as Record<string, unknown>).text
                return typeof text === 'string' ? text : ''
              }
              return ''
            })
            .join('')
        }
      }
    }
  }
  if (typeof record.response === 'string') return record.response
  return ''
}

function isRateLimitError(error: unknown): boolean {
  if (typeof error === 'object' && error !== null) {
    const status = (error as { status?: unknown }).status
    if (status === 429) return true
  }
  if (error instanceof Error && RATE_LIMIT_MESSAGE_RE.test(error.message)) return true
  return false
}

function resolveAiRunner(binding: unknown, override?: AiRunner): AiRunner | undefined {
  if (override !== undefined) return override
  if (typeof binding === 'object' && binding !== null && 'run' in binding) {
    const candidate = binding as { run?: unknown }
    if (typeof candidate.run === 'function') return binding as AiRunner
  }
  return undefined
}

export function scanRoutes(aiOverride?: AiRunner): Hono<ApiEnv> {
  const routes = new Hono<ApiEnv>()

  routes.post('/extract', async (c) => {
    const request = await readJsonBody(
      c.req.raw,
      ScanExtractRequestSchema,
      MAX_SMART_SCAN_BODY_BYTES,
    )
    validateImageDataUrl(request.image)

    const ai = resolveAiRunner(c.env.AI, aiOverride)
    if (ai === undefined) {
      throw new ApiError('SERVICE_UNAVAILABLE', 'AI_BINDING_MISSING')
    }

    const userPrompt = buildSmartScanUserPrompt(request.pageNumber, request.lang)

    let output: unknown
    try {
      output = await ai.run(SMART_SCAN_MODEL, {
        temperature: 0,
        max_tokens: 2400,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          { role: 'system', content: SMART_SCAN_SYSTEM_PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: userPrompt },
              { type: 'image_url', image_url: { url: request.image } },
            ],
          },
        ],
      })
    } catch (error) {
      // Never log the image, base64, prompt, or upstream payload (AGENTS.md invariant).
      if (isRateLimitError(error)) {
        throw new ApiError('RATE_LIMITED', 'AI_RATE_LIMITED')
      }
      throw new ApiError('SERVICE_UNAVAILABLE', 'AI_UNAVAILABLE')
    }

    const source = postprocessSmartScan(extractModelText(output))
    const body: ScanExtractResponse = { source }
    return c.json(body)
  })

  return routes
}
