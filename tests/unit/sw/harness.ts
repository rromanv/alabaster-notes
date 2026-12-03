import '../../support/worker-globals'

import { PrecacheController } from 'workbox-precaching'

import { precacheIndexFrom, type PrecacheIndex, type WorkerContext } from '@/sw/context'
import { createActiveCacheResolver } from '@/sw/install'
import type { ManifestEntry } from '@/sw/manifest-check'

import { FakeCacheStorage } from '../../support/cache-storage'
import { fakeServer, ORIGIN, sri, type FakeServer } from '../../support/responses'

export const BUILD_A = '20260101000000-aaaaaaaa'
export const BUILD_B = '20260101000001-bbbbbbbb'
export const BUILD_C = '20260101000002-cccccccc'

/** The emitted files of a small build: one shell, two hashed assets, a revisioned manifest. */
export function buildFiles(tag: string): Record<string, string> {
  return {
    '/': `<!doctype html><title>${tag}</title>`,
    [`/assets/index-${tag}.js`]: `console.log("${tag}")`,
    [`/assets/index-${tag}.css`]: `body{color:#${tag.length}${tag.length}${tag.length}}`,
    '/manifest.webmanifest': `{"name":"Alabaster Notes","tag":"${tag}"}`,
  }
}

export function manifestFor(files: Record<string, string>): ManifestEntry[] {
  return Object.entries(files).map(([url, body]) => ({
    url,
    revision: url.startsWith('/assets/') ? null : `rev-${String(body.length)}`,
    integrity: sri(body),
  }))
}

export function indexFor(manifest: ManifestEntry[]): PrecacheIndex {
  const controller = new PrecacheController({ cacheName: 'test-bookkeeping' })
  controller.addToCacheList(manifest.map((entry) => ({ ...entry })))
  return precacheIndexFrom(controller)
}

export interface WorkerHarness {
  readonly files: Record<string, string>
  readonly index: PrecacheIndex
  readonly server: FakeServer
  readonly storage: FakeCacheStorage
  readonly ctx: WorkerContext
  readonly buildId: string
}

export function workerHarness(
  buildId: string,
  tag: string,
  storage = new FakeCacheStorage(),
): WorkerHarness {
  const files = buildFiles(tag)
  const index = indexFor(manifestFor(files))
  const server = fakeServer(files)
  const caches = storage.asCacheStorage()
  return {
    files,
    index,
    server,
    storage,
    buildId,
    ctx: {
      origin: ORIGIN,
      buildId,
      index,
      fetch: (request) => server.fetch(request),
      activeCache: createActiveCacheResolver(caches, buildId, ORIGIN),
    },
  }
}

export function installOptions(harness: WorkerHarness, attemptMs = 1_000) {
  let attempt = attemptMs
  return {
    buildId: harness.buildId,
    origin: ORIGIN,
    index: harness.index,
    caches: harness.storage.asCacheStorage(),
    fetch: (request: Request) => harness.server.fetch(request),
    now: () => attempt++,
    randomHex: () => 'abcdef01',
  }
}

export function url(path: string): string {
  return new URL(path, ORIGIN).href
}
