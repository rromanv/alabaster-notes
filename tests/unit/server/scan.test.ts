import { importJWK } from 'jose'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import { createApp } from '../../../src/server/app'
import type { KeySource } from '../../../src/server/auth/jwks'
import { SMART_SCAN_MODEL, type AiRunner } from '../../../src/server/routes/scan'
import { postprocessSmartScan } from '../../../src/server/scan/postprocess'
import { MAX_SMART_SCAN_IMAGE_BYTES } from '../../../src/shared/api/scan'
import {
  createTestKey,
  signAccessToken,
  TEST_AUD,
  TEST_TEAM_DOMAIN,
  type TestKey,
} from '../../worker/support/tokens'

const APP_ORIGIN = 'https://alabaster-notes.example.workers.dev'

// Valid minimal magic-byte payloads for JPEG, PNG, and WEBP.
const TINY_JPEG_DATA_URL = `data:image/jpeg;base64,${btoa(String.fromCharCode(0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01))}`
const TINY_PNG_DATA_URL = `data:image/png;base64,${btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00))}`
const TINY_WEBP_DATA_URL = `data:image/webp;base64,${btoa('RIFF\x00\x00\x00\x00WEBP')}`

function mockD1WithActiveUser() {
  const row = ['user-1', 'alice@example.test', 'active']
  const statement = {
    bind: () => statement,
    raw: () => Promise.resolve([row]),
    all: () =>
      Promise.resolve({
        results: [{ id: 'user-1', email: 'alice@example.test', status: 'active' }],
      }),
    run: () => Promise.resolve({ success: true }),
    first: () => Promise.resolve({ id: 'user-1', email: 'alice@example.test', status: 'active' }),
  }
  return {
    prepare: () => statement,
    batch: () => Promise.resolve([]),
    exec: () => Promise.resolve({ count: 0, duration: 0 }),
    dump: () => Promise.resolve(new ArrayBuffer(0)),
  } as unknown as D1Database
}

function makeEnv(overrides?: { ai?: AiRunner }) {
  return {
    DB: mockD1WithActiveUser(),
    AI: overrides?.ai as unknown as Ai,
    ENVIRONMENT: 'production',
    ACCESS_TEAM_DOMAIN: TEST_TEAM_DOMAIN,
    ACCESS_AUD: TEST_AUD.production,
  }
}

let key: TestKey
let keys: KeySource

beforeAll(async () => {
  key = await createTestKey('k1')
  const imported = await importJWK(key.publicJwk, 'RS256')
  if (!(imported instanceof CryptoKey)) throw new Error('expected CryptoKey')
  keys = { get: () => Promise.resolve({ status: 'key', key: imported }) }
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function postScan(
  app: ReturnType<typeof createApp>,
  body: unknown,
  options?: { token?: string | null; extraHeaders?: Record<string, string>; envAi?: AiRunner },
) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Origin: APP_ORIGIN,
    ...options?.extraHeaders,
  }
  if (options?.token !== null) {
    headers['Cf-Access-Jwt-Assertion'] =
      options?.token ?? (await signAccessToken(key, { email: 'alice@example.test' }))
  }
  return app.request(
    `${APP_ORIGIN}/api/scan/extract`,
    {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    },
    makeEnv({ ai: options?.envAi }),
  )
}

describe('POST /api/scan/extract (Phase 2 Smart Scan)', () => {
  it('fails closed with 401 when no Cloudflare Access JWT is provided', async () => {
    const run = vi.fn()
    const app = createApp({ keySourceFor: () => keys, ai: { run } })
    const res = await postScan(app, { image: TINY_JPEG_DATA_URL }, { token: null })
    expect(res.status).toBe(401)
    expect(await res.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } })
    expect(run).not.toHaveBeenCalled()
  })

  it('blocks cross-site POST requests with 403', async () => {
    const run = vi.fn()
    const app = createApp({ keySourceFor: () => keys, ai: { run } })
    const res = await postScan(
      app,
      { image: TINY_JPEG_DATA_URL },
      { extraHeaders: { Origin: 'https://evil.example' } },
    )
    expect(res.status).toBe(403)
    expect(await res.json()).toMatchObject({ error: { code: 'CROSS_SITE_REQUEST' } })
    expect(run).not.toHaveBeenCalled()
  })

  it('rejects invalid MIME, mismatched magic bytes, extra keys, and oversized images with 400', async () => {
    const run = vi.fn()
    const app = createApp({ keySourceFor: () => keys, ai: { run } })

    // Unsupported MIME type
    expect((await postScan(app, { image: `data:image/gif;base64,${btoa('GIF89a')}` })).status).toBe(
      400,
    )
    // Declared PNG but JPEG magic bytes
    expect(
      (
        await postScan(app, {
          image: TINY_JPEG_DATA_URL.replace('image/jpeg', 'image/png'),
        })
      ).status,
    ).toBe(400)
    // Unexpected strict key
    expect((await postScan(app, { image: TINY_JPEG_DATA_URL, extra: 'nope' })).status).toBe(400)
    // Out-of-range pageNumber
    expect((await postScan(app, { image: TINY_JPEG_DATA_URL, pageNumber: 21 })).status).toBe(400)
    // Decoded bytes over 3 MiB
    const oversizedBytes = new Uint8Array(MAX_SMART_SCAN_IMAGE_BYTES + 1)
    oversizedBytes[0] = 0xff
    oversizedBytes[1] = 0xd8
    oversizedBytes[2] = 0xff
    const oversizedB64 = Buffer.from(oversizedBytes).toString('base64')
    expect((await postScan(app, { image: `data:image/jpeg;base64,${oversizedB64}` })).status).toBe(
      400,
    )
    expect(run).not.toHaveBeenCalled()
  })

  it('accepts valid JPEG, PNG, and WEBP data URLs and invokes Gemma 4 with expected flags', async () => {
    const run = vi.fn().mockResolvedValue({
      choices: [
        {
          message: {
            content: [
              '```chordpro',
              '{title: Amazing Grace}',
              '{artist: }',
              '{start_of_verse: Bridge 1}',
              '[G]',
              'Amazing grace how   sweet the sound',
              '{end_of_verse}',
              '```',
            ].join('\n'),
          },
        },
      ],
    })
    const app = createApp({ keySourceFor: () => keys, ai: { run } })

    for (const dataUrl of [TINY_JPEG_DATA_URL, TINY_PNG_DATA_URL, TINY_WEBP_DATA_URL]) {
      const res = await postScan(app, { image: dataUrl, pageNumber: 2, lang: 'eng+spa' })
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({
        source: [
          '{title: Amazing Grace}',
          '{start_of_bridge: Bridge 1}',
          '[G]Amazing grace how sweet the sound',
          '{end_of_bridge}',
        ].join('\n'),
      })
    }

    expect(run).toHaveBeenCalledTimes(3)
    const [model, input] = run.mock.calls[0] as [string, Record<string, unknown>]
    expect(model).toBe(SMART_SCAN_MODEL)
    expect(input.temperature).toBe(0)
    expect(input.max_tokens).toBe(2400)
    expect(input.chat_template_kwargs).toEqual({ enable_thinking: false })
  })

  it('returns 503 SERVICE_UNAVAILABLE when the AI binding is unavailable', async () => {
    const app = createApp({ keySourceFor: () => keys })
    const res = await postScan(app, { image: TINY_JPEG_DATA_URL })
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } })
  })

  it('maps 429 / quota errors to RATE_LIMITED and other errors to SERVICE_UNAVAILABLE without logging chart or image content', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined)

    const quotaAi: AiRunner = {
      run: vi.fn().mockRejectedValue(new Error('Daily free neuron quota exceeded (429)')),
    }
    const appQuota = createApp({ keySourceFor: () => keys, ai: quotaAi })
    const res429 = await postScan(appQuota, { image: TINY_JPEG_DATA_URL })
    expect(res429.status).toBe(429)
    expect(res429.headers.get('Retry-After')).toBe('30')
    expect(await res429.json()).toMatchObject({ error: { code: 'RATE_LIMITED' } })

    const outageAi: AiRunner = {
      run: vi.fn().mockRejectedValue(new Error('SECRET_LYRIC_SHOULD_NOT_BE_LOGGED timeout')),
    }
    const appOutage = createApp({ keySourceFor: () => keys, ai: outageAi })
    const res503 = await postScan(appOutage, { image: TINY_JPEG_DATA_URL })
    expect(res503.status).toBe(503)
    expect(await res503.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } })

    const logged = [...logSpy.mock.calls, ...errSpy.mock.calls].flat().join(' ')
    expect(logged).not.toContain(TINY_JPEG_DATA_URL)
    expect(logged).not.toContain('SECRET_LYRIC_SHOULD_NOT_BE_LOGGED')
    expect(logged).not.toContain('data:image/')
  })

  it('returns empty source cleanly when the model returns empty content', async () => {
    const ai: AiRunner = {
      run: vi.fn().mockResolvedValue({ choices: [{ message: { content: '   ' } }] }),
    }
    const app = createApp({ keySourceFor: () => keys, ai })
    const res = await postScan(app, { image: TINY_JPEG_DATA_URL })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ source: '' })
  })
})

describe('postprocessSmartScan deterministic rules', () => {
  it('folds single-chord lines onto lyrics while preserving chord-only lines and non-chord brackets', () => {
    const raw = [
      '{key: G}',
      '{tempo: }',
      '{start_of_verse: Coro}',
      '[G] [C] [D]',
      '[Em]',
      'Grace   abounds   today',
      '[x2]',
      'Sing again',
      '[D]',
      '',
      '{end_of_verse}',
    ].join('\n')

    expect(postprocessSmartScan(raw)).toBe(
      [
        '{key: G}',
        '{start_of_chorus: Coro}',
        '[G] [C] [D]',
        '[Em]Grace abounds today',
        '[x2]',
        'Sing again',
        '[D]',
        '',
        '{end_of_chorus}',
      ].join('\n'),
    )
  })
})
