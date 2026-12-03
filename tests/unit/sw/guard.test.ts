import './harness'

import { describe, expect, it } from 'vitest'

import { checkManifest, ManifestError } from '@/sw/manifest-check'
import { checkPrecacheResponse } from '@/sw/precache-guard'
import { isReservedPath, RESERVED } from '@/sw/reserved'

import { browserResponse, ORIGIN, sri } from '../../support/responses'

describe('manifest self-check', () => {
  const ok = { url: '/', revision: 'r1', integrity: sri('a') }

  it('accepts a well-formed manifest', () => {
    expect(
      checkManifest([ok, { url: '/assets/a.js', revision: null, integrity: sri('b') }]),
    ).toHaveLength(2)
  })

  it.each<[string, unknown]>([
    ['a missing integrity', [{ url: '/', revision: 'r1' }]],
    ['a non-sha384 integrity', [{ url: '/', revision: 'r1', integrity: 'sha256-abc' }]],
    ['a duplicate URL', [ok, { ...ok }]],
    ['conflicting revisions', [ok, { ...ok, revision: 'r2' }]],
    ['an empty manifest', []],
    ['a non-array', { url: '/' }],
  ])('throws on %s', (_label, raw) => {
    expect(() => checkManifest(raw)).toThrow(ManifestError)
  })
})

describe('precache guard', () => {
  const js = `${ORIGIN}/assets/app.js`

  it('accepts a valid same-origin 200 with the right media type', () => {
    expect(
      checkPrecacheResponse(
        js,
        browserResponse(js, 'x', { contentType: 'text/javascript; charset=utf-8' }),
        ORIGIN,
      ),
    ).toEqual({ ok: true })
  })

  it.each<[string, Parameters<typeof browserResponse>[2]]>([
    ['204', { status: 204, contentType: 'text/javascript' }],
    ['206', { status: 206, contentType: 'text/javascript' }],
    ['redirected', { redirected: true, contentType: 'text/javascript' }],
    ['opaque', { type: 'opaque', contentType: 'text/javascript' }],
    [
      'cross-origin final URL',
      { finalUrl: 'https://cdn.example/assets/app.js', contentType: 'text/javascript' },
    ],
    [
      'a final-URL mismatch',
      { finalUrl: `${ORIGIN}/assets/other.js`, contentType: 'text/javascript' },
    ],
    ['a wrong media type', { contentType: 'text/html' }],
    ['a missing media type', {}],
  ])('rejects %s', (_label, shape) => {
    expect(checkPrecacheResponse(js, browserResponse(js, 'x', shape), ORIGIN).ok).toBe(false)
  })

  it.each([
    ['/', 'text/html'],
    ['/index.html', 'text/html'],
    ['/a.js', 'application/javascript'],
    ['/a.css', 'text/css'],
    ['/a.svg', 'image/svg+xml'],
    ['/a.png', 'image/png'],
    ['/favicon.ico', 'image/x-icon'],
    ['/favicon.ico', 'image/vnd.microsoft.icon'],
    ['/manifest.webmanifest', 'application/manifest+json'],
    ['/a.woff2', 'font/woff2'],
  ])('allows %s as %s and rejects it as text/plain', (path, mediaType) => {
    const target = `${ORIGIN}${path}`
    expect(
      checkPrecacheResponse(
        target,
        browserResponse(target, 'x', { contentType: mediaType }),
        ORIGIN,
      ).ok,
    ).toBe(true)
    expect(
      checkPrecacheResponse(
        target,
        browserResponse(target, 'x', { contentType: 'text/plain' }),
        ORIGIN,
      ).ok,
    ).toBe(false)
  })

  it('rejects unknown extensions', () => {
    const target = `${ORIGIN}/robots.txt`
    expect(
      checkPrecacheResponse(
        target,
        browserResponse(target, 'x', { contentType: 'text/plain' }),
        ORIGIN,
      ),
    ).toEqual({ ok: false, reason: 'unknown extension' })
  })

  it('rejects a cross-origin request URL', () => {
    const target = 'https://cdn.example/a.js'
    expect(
      checkPrecacheResponse(
        target,
        browserResponse(target, 'x', { contentType: 'text/javascript' }),
        ORIGIN,
      ).ok,
    ).toBe(false)
  })
})

describe('RESERVED paths', () => {
  it.each(['/api', '/api/', '/api?x=1', '/api/x/y', '/cdn-cgi/access/login?x=1', '/cdn-cgi'])(
    'reserves %s',
    (path) => {
      expect(isReservedPath(new URL(path, ORIGIN).pathname)).toBe(true)
    },
  )

  it.each(['/apix', '/library?x=1', '/settings/api', '/', '/cdn-cgix'])(
    'does not reserve %s',
    (path) => {
      expect(isReservedPath(new URL(path, ORIGIN).pathname)).toBe(false)
    },
  )

  it('tests the pathname only', () => {
    expect(RESERVED.source).toBe('^\\/(?:api|cdn-cgi)(?:\\/|$)')
  })
})
