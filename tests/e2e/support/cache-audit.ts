import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { expect, type Page } from '@playwright/test'

/**
 * "No login or error page is ever cached" (A3 PLAN.md §9.4): every CacheStorage entry is either
 * an attempt's completion marker (A1) or a build file whose stored bytes hash to that file's
 * sha384, from this origin. Nothing from the login origin, nothing under `/api`, no other HTML.
 */
const COMPLETE_MARKER = '/__alabaster/complete'

interface CachedEntry {
  readonly cache: string
  readonly url: string
  readonly responseUrl: string
  readonly status: number
  readonly contentType: string
  readonly sha384: string
}

async function cachedEntries(page: Page): Promise<CachedEntry[]> {
  return page.evaluate(async () => {
    const toBase64 = (buffer: ArrayBuffer) => {
      let binary = ''
      for (const byte of new Uint8Array(buffer)) binary += String.fromCharCode(byte)
      return btoa(binary)
    }
    const entries: CachedEntry[] = []
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const request of await cache.keys()) {
        const response = await cache.match(request)
        if (response === undefined) continue
        const bytes = await response.clone().arrayBuffer()
        entries.push({
          cache: name,
          url: request.url,
          responseUrl: response.url,
          status: response.status,
          contentType: response.headers.get('content-type') ?? '',
          sha384: toBase64(await crypto.subtle.digest('SHA-384', bytes)),
        })
      }
    }
    return entries
  })
}

/** Checks every cached entry against the build directory the origin serves. */
export async function auditCaches(page: Page, origin: string, buildDir: string): Promise<number> {
  const entries = await cachedEntries(page)
  for (const entry of entries) {
    const url = new URL(entry.url)
    expect(entry.cache, entry.url).toMatch(/^alabaster-(?:shell-|ocr-)/)
    expect(url.origin, entry.url).toBe(origin)
    expect(url.pathname.startsWith('/api'), entry.url).toBe(false)
    if (url.pathname === COMPLETE_MARKER) continue
    expect(entry.status, entry.url).toBe(200)
    if (entry.responseUrl !== '') expect(new URL(entry.responseUrl).origin, entry.url).toBe(origin)
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
    if (entry.contentType.startsWith('text/html')) expect(file, entry.url).toBe('index.html')
    const bytes = await readFile(join(buildDir, file))
    expect(entry.sha384, entry.url).toBe(createHash('sha384').update(bytes).digest('base64'))
  }
  return entries.length
}
