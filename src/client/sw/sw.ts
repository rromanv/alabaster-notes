import { PrecacheController } from 'workbox-precaching'

import { precacheIndexFrom, type WorkerContext } from './context'
import { activateBuild, createActiveCacheResolver, installBuild } from './install'
import { checkManifest } from './manifest-check'
import { acceptMessage, respond } from './messages'
import { routeFetch } from './routing'

declare const self: ServiceWorkerGlobalScope & { readonly __WB_MANIFEST: unknown }

// Throws on a malformed manifest, which fails installation and keeps the old worker.
const manifest = checkManifest(self.__WB_MANIFEST)

// Bookkeeping only: cache keys and integrity values. Its install/activate never run.
const bookkeeping = new PrecacheController({ cacheName: 'alabaster-precache-bookkeeping' })
bookkeeping.addToCacheList(
  manifest.map(({ url, revision, integrity }) => ({ url, revision, integrity })),
)

const origin = self.location.origin
const buildId = __BUILD_ID__
const index = precacheIndexFrom(bookkeeping)
const fetchFromNetwork = (request: Request): Promise<Response> => self.fetch(request)

const install = (): Promise<string> =>
  installBuild({
    buildId,
    origin,
    index,
    caches: self.caches,
    fetch: fetchFromNetwork,
    now: () => Date.now(),
    randomHex: () => crypto.randomUUID().replaceAll('-', '').slice(0, 8),
  })

const ctx: WorkerContext = {
  origin,
  buildId,
  index,
  fetch: fetchFromNetwork,
  activeCache: createActiveCacheResolver(self.caches, buildId, origin),
  reinstall: async () => {
    await install()
  },
}

self.addEventListener('install', (event) => {
  event.waitUntil(install())
})

// Browser-default activation only: once no window is controlled by the old worker.
// A CacheStorage error during clean-up never stops the claim (the next activation
// cleans up instead).
self.addEventListener('activate', (event) => {
  event.waitUntil(
    activateBuild({ buildId, origin, caches: self.caches })
      .catch(() => null)
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const response = routeFetch(event.request, ctx)
  if (response !== undefined) event.respondWith(response)
})

self.addEventListener('message', (event) => {
  const accepted = acceptMessage(event, origin, (source) => source instanceof WindowClient)
  if (accepted === null) return
  event.waitUntil(
    respond(accepted.request, ctx).then((reply) => {
      accepted.port.postMessage(reply)
    }),
  )
})
