import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { readJsonBody } from '../../../src/server/http/json-body'

/**
 * readJsonBody (A3 PLAN.md §3.2). Requests are hand-built so a lying `Content-Length` and a body
 * streamed in chunks can be tested; undici's Request would recompute or drop them.
 */
const Schema = z.strictObject({ name: z.string() })

function requestOf(
  chunks: readonly (string | Uint8Array)[],
  headers: Record<string, string>,
): Request & { cancelled: () => boolean } {
  let cancelled = false
  let index = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++]
      if (chunk === undefined) controller.close()
      else controller.enqueue(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk)
    },
    cancel() {
      cancelled = true
    },
  })
  return Object.assign({ headers: new Headers(headers), body } as unknown as Request, {
    cancelled: () => cancelled,
  })
}

const json = { 'Content-Type': 'application/json' }

describe('readJsonBody', () => {
  it('refuses duplicate decoded keys, unsafe wire numbers and malformed UTF-8 before v2 admission', async () => {
    for (const body of [
      '{"name":"a","\\u006eame":"b"}',
      '{"count":1e309}',
      Uint8Array.of(34, 255, 34),
    ]) {
      await expect(
        readJsonBody(requestOf([body], json), z.unknown(), 64, true),
      ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
    }
  })

  it('parses a valid body', async () => {
    await expect(readJsonBody(requestOf(['{"name":"Ñ"}'], json), Schema, 64)).resolves.toEqual({
      name: 'Ñ',
    })
  })

  it.each([
    ['application/json; charset=utf-8', true],
    ['APPLICATION/JSON', true],
    ['text/plain', false],
    ['application/jsonx', false],
    [null, false],
  ])('content type %s → accepted: %s', async (value, expected) => {
    const request = requestOf(['{"name":"x"}'], value === null ? {} : { 'Content-Type': value })
    const read = readJsonBody(request, Schema, 64)
    if (expected) await expect(read).resolves.toEqual({ name: 'x' })
    else await expect(read).rejects.toMatchObject({ code: 'VALIDATION_FAILED' })
  })

  it.each<[string, readonly (string | Uint8Array)[], Record<string, string>]>([
    ['the wrong content type', ['{"name":"x"}'], { 'Content-Type': 'text/plain' }],
    ['a declared length over the cap', ['{"name":"x"}'], { ...json, 'Content-Length': '65' }],
    ['a non-numeric length', ['{"name":"x"}'], { ...json, 'Content-Length': '1e1' }],
    ['malformed JSON', ['{"name":'], json],
    ['invalid UTF-8', [Uint8Array.from([0x7b, 0xff, 0x7d])], json],
    ['a schema failure', ['{"name":1}'], json],
  ])('refuses %s', async (_name, chunks, headers) => {
    await expect(readJsonBody(requestOf(chunks, headers), Schema, 64)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
  })

  it('stops reading as soon as a streamed body passes the cap, whatever Content-Length says', async () => {
    const request = requestOf(['{"name":"', 'x'.repeat(40), 'x'.repeat(40), '"}'], {
      ...json,
      'Content-Length': '10',
    })
    await expect(readJsonBody(request, Schema, 64)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    })
    expect(request.cancelled()).toBe(true)
  })
})
