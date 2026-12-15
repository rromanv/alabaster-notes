import { PrecacheController } from 'workbox-precaching'

import {
  APPLY_UPDATE,
  CHECK_PERFORMING,
  DOWNLOAD_OCR_ASSETS,
  OCR_ASSETS_STATUS,
  OCR_UNAVAILABLE,
  REMOVE_OCR_ASSETS,
  performingStatusMessage,
} from '@/pwa/protocol'

import { precacheIndexFrom, type WorkerContext } from './context'
import {
  activateAndClaim,
  createActiveCacheResolver,
  installBuild,
  type AttemptReason,
} from './install'
import { checkManifest } from './manifest-check'
import {
  acceptMessage,
  anyWindowPerforming,
  handleApplyUpdate,
  respond,
  type UpdateGuardDeps,
} from './messages'
import {
  downloadOcrAssets,
  ocrAssetsStatusReply,
  pruneOcrCache,
  removeOcrAssets,
} from './ocr-cache'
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

const install = (reason: AttemptReason = 'install'): Promise<string> =>
  installBuild({
    reason,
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
    await install('repair')
  },
  caches: self.caches,
  ocrManifest: __OCR_ASSET_MANIFEST__,
}

const workerLocks =
  'locks' in self.navigator && typeof self.navigator.locks.query === 'function'
    ? () => self.navigator.locks.query()
    : null

const updateGuard: UpdateGuardDeps = {
  queryLocks: workerLocks,
  matchWindows: () => self.clients.matchAll({ type: 'window', includeUncontrolled: true }),
  activateWaiting: () => self.skipWaiting(),
}

// Install never calls skipWaiting(); activation is browser-default unless the user clicks Refresh.
self.addEventListener('install', (event) => {
  event.waitUntil(install('install'))
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    activateAndClaim({ buildId, origin, caches: self.caches }, () => self.clients.claim()).then(
      () =>
        // Run URL-based OCR cache pruning after clients.claim() so activation never stalls (AM9).
        pruneOcrCache(self.caches, origin, __OCR_ASSET_MANIFEST__).catch(() => null),
    ),
  )
})

self.addEventListener('fetch', (event) => {
  const response = routeFetch(event.request, ctx)
  if (response !== undefined) event.respondWith(response)
})

self.addEventListener('message', (event) => {
  const accepted = acceptMessage(event, origin, (source) => source instanceof WindowClient)
  if (accepted === null) return
  if (accepted.request.type === APPLY_UPDATE) {
    const req = accepted.request
    event.waitUntil(
      handleApplyUpdate(req, accepted.sourceId, ctx, updateGuard).then(async (verdict) => {
        accepted.port.postMessage(verdict.reply)
        if (verdict.activate) await self.skipWaiting()
      }),
    )
    return
  }
  const req = accepted.request
  if (
    req.type === CHECK_PERFORMING ||
    req.type === OCR_ASSETS_STATUS ||
    req.type === DOWNLOAD_OCR_ASSETS ||
    req.type === REMOVE_OCR_ASSETS
  ) {
    const reply = (message: object): void => {
      accepted.port.postMessage({ ...message, buildId })
    }
    const unavailable = (): void => {
      reply({ type: OCR_UNAVAILABLE, nonce: req.nonce })
    }
    const run = async (): Promise<void> => {
      if ('buildId' in req && req.buildId !== buildId) {
        unavailable()
        return
      }
      if (req.type === CHECK_PERFORMING) {
        // Even the requesting window can enter performance during a continuing transfer.
        reply(
          performingStatusMessage(req.nonce, await anyWindowPerforming(origin, null, updateGuard)),
        )
      } else if (req.type === OCR_ASSETS_STATUS) {
        reply(
          await ocrAssetsStatusReply(
            req.nonce,
            req.simd,
            self.caches,
            origin,
            __OCR_ASSET_MANIFEST__,
          ),
        )
      } else if (req.type === DOWNLOAD_OCR_ASSETS) {
        reply(await downloadOcrAssets(req, ctx, updateGuard, __OCR_ASSET_MANIFEST__, reply))
      } else {
        reply(await removeOcrAssets(req, self.caches, origin, __OCR_ASSET_MANIFEST__))
      }
    }
    event.waitUntil(run().catch(unavailable))
    return
  }
  event.waitUntil(
    respond(req, ctx).then((reply) => {
      accepted.port.postMessage(reply)
    }),
  )
})
