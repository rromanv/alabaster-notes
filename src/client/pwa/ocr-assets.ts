import {
  downloadOcrAssetsMessage,
  ocrAssetsStatusMessage,
  parseOcrAssetsStatusReply,
  parseOcrDownloadMessage,
  removeOcrAssetsMessage,
  OCR_DOWNLOAD_PROGRESS,
  type OcrAssetsSnapshot,
  type OcrDownloadErrorReason,
  type OcrPackBytes,
  type OcrPackId,
} from '@/pwa/protocol'

export type ScanLanguageChoice = 'eng' | 'spa' | 'eng+spa'

export interface OcrAssetsState extends OcrAssetsSnapshot {
  /** False when no Service Worker controls the page (for example, `vite dev` or unsupported browser). */
  readonly swAvailable: boolean
}

export interface OcrDownloadProgress {
  readonly completed: number
  readonly total: number
  readonly bytesLoaded: number
  readonly bytesTotal: number
}

export interface OcrDownloadResult {
  readonly ok: boolean
  /** Populated from an authoritative SW reply; `null` on client-side abort/timeout/post failure. */
  readonly status: OcrAssetsState | null
  readonly reason?: OcrDownloadErrorReason | 'cancelled' | 'no-sw'
}

const CONTROLLER_WAIT_MS = 1_500
const STATUS_TIMEOUT_MS = 5_000
const OCR_DOWNLOAD_TIMEOUT_MS = 120_000

/**
 * Standard 16-byte WebAssembly v128 SIMD validation probe (G1 PLAN.md §3.4, AM9).
 * Memoized and dependency-free so pack status/downloads know `simd` before loading lazy OCR code.
 */
const WASM_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15,
  253, 98, 11,
])

let cachedSimd: boolean | null = null

export function supportsWasmSimd(): boolean {
  if (cachedSimd !== null) return cachedSimd
  try {
    cachedSimd = typeof WebAssembly === 'object' && WebAssembly.validate(WASM_SIMD_PROBE)
  } catch {
    cachedSimd = false
  }
  return cachedSimd
}

export function manifestPackBytes(
  simd: boolean,
  manifest: OcrAssetManifestGlobal = __OCR_ASSET_MANIFEST__,
): OcrPackBytes {
  let pdf = 0
  let core = 0
  let eng = 0
  let spa = 0
  const wanted = simd ? 'simd' : 'fallback'
  for (const entry of manifest.assets) {
    if (entry.pack === 'pdf') pdf += entry.bytes
    else if (entry.pack === 'core' && (entry.variant === 'common' || entry.variant === wanted)) {
      core += entry.bytes
    } else if (entry.pack === 'eng') eng += entry.bytes
    else if (entry.pack === 'spa') spa += entry.bytes
  }
  return { pdf, core, eng, spa }
}

function emptyState(simd: boolean, swAvailable: boolean): OcrAssetsState {
  return {
    swAvailable,
    pdf: false,
    core: false,
    eng: false,
    spa: false,
    cachedBytes: 0,
    packBytes: manifestPackBytes(simd),
  }
}

/** Resolves the controlling Service Worker, waiting briefly on first load without hanging in dev. */
async function resolveController(): Promise<ServiceWorker | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null
  const container = navigator.serviceWorker
  if (container.controller !== null) return container.controller

  // Avoid hanging when no service worker is registered (such as `vite dev`).
  const registrations = await container.getRegistrations().catch(() => [])
  if (registrations.length === 0) return null

  return new Promise<ServiceWorker | null>((resolve) => {
    const finish = (worker: ServiceWorker | null): void => {
      clearTimeout(timer)
      container.removeEventListener('controllerchange', onChange)
      resolve(worker)
    }
    const onChange = (): void => {
      if (container.controller !== null) finish(container.controller)
    }
    const timer = setTimeout(() => {
      finish(container.controller ?? registrations[0]?.active ?? null)
    }, CONTROLLER_WAIT_MS)
    container.addEventListener('controllerchange', onChange)
    void container.ready
      .then((reg) => {
        const active = container.controller ?? reg.active
        if (active !== null) finish(active)
      })
      .catch(() => {
        finish(null)
      })
  })
}

export async function getOcrAssetsStatus(): Promise<OcrAssetsState> {
  const simd = supportsWasmSimd()
  const worker = await resolveController()
  if (worker === null) return emptyState(simd, false)

  const nonce = crypto.randomUUID()
  const channel = new MessageChannel()
  return new Promise<OcrAssetsState>((resolve) => {
    const done = (state: OcrAssetsState): void => {
      clearTimeout(timer)
      channel.port1.onmessage = null
      channel.port1.close()
      resolve(state)
    }
    const timer = setTimeout(() => {
      done(emptyState(simd, false))
    }, STATUS_TIMEOUT_MS)
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const reply = parseOcrAssetsStatusReply(event.data, nonce)
      if (reply === null) return
      done({
        swAvailable: true,
        pdf: reply.pdf,
        core: reply.core,
        eng: reply.eng,
        spa: reply.spa,
        cachedBytes: reply.cachedBytes,
        packBytes: reply.packBytes,
      })
    }
    try {
      worker.postMessage(ocrAssetsStatusMessage(nonce, simd), [channel.port2])
    } catch {
      done(emptyState(simd, false))
    }
  })
}

export async function downloadOcrPacks(
  packs: readonly OcrPackId[],
  options?: {
    readonly signal?: AbortSignal
    readonly onProgress?: (progress: OcrDownloadProgress) => void
  },
): Promise<OcrDownloadResult> {
  const simd = supportsWasmSimd()
  if (options?.signal?.aborted) {
    return { ok: false, reason: 'cancelled', status: null }
  }
  const worker = await resolveController()
  if (worker === null) {
    return { ok: false, reason: 'no-sw', status: emptyState(simd, false) }
  }

  const nonce = crypto.randomUUID()
  const channel = new MessageChannel()
  return new Promise<OcrDownloadResult>((resolve) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: OcrDownloadResult): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      options?.signal?.removeEventListener('abort', onAbort)
      channel.port1.onmessage = null
      channel.port1.close()
      resolve(result)
    }
    const resetTimer = (): void => {
      if (timer !== undefined) clearTimeout(timer)
      timer = setTimeout(() => {
        finish({ ok: false, reason: 'failed', status: null })
      }, OCR_DOWNLOAD_TIMEOUT_MS)
    }
    const onAbort = (): void => {
      finish({ ok: false, reason: 'cancelled', status: null })
    }
    resetTimer()

    options?.signal?.addEventListener('abort', onAbort, { once: true })
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const parsed = parseOcrDownloadMessage(event.data, nonce)
      if (parsed === null) return
      if (parsed.type === OCR_DOWNLOAD_PROGRESS) {
        resetTimer()
        options?.onProgress?.({
          completed: parsed.completed,
          total: parsed.total,
          bytesLoaded: parsed.bytesLoaded,
          bytesTotal: parsed.bytesTotal,
        })
        return
      }
      const nextStatus: OcrAssetsState = { swAvailable: true, ...parsed.status }
      finish(
        parsed.reason === undefined
          ? { ok: parsed.ok, status: nextStatus }
          : { ok: parsed.ok, status: nextStatus, reason: parsed.reason },
      )
    }
    try {
      worker.postMessage(downloadOcrAssetsMessage(nonce, packs, simd), [channel.port2])
    } catch {
      finish({ ok: false, reason: 'failed', status: null })
    }
  })
}

export async function removeOcrPacks(packs: readonly OcrPackId[]): Promise<OcrAssetsState> {
  const simd = supportsWasmSimd()
  const worker = await resolveController()
  if (worker === null) return emptyState(simd, false)

  const nonce = crypto.randomUUID()
  const channel = new MessageChannel()
  return new Promise<OcrAssetsState>((resolve) => {
    const done = (state: OcrAssetsState): void => {
      clearTimeout(timer)
      channel.port1.onmessage = null
      channel.port1.close()
      resolve(state)
    }
    const timer = setTimeout(() => {
      done(emptyState(simd, false))
    }, STATUS_TIMEOUT_MS)
    channel.port1.onmessage = (event: MessageEvent<unknown>) => {
      const reply = parseOcrAssetsStatusReply(event.data, nonce)
      if (reply === null) return
      done({
        swAvailable: true,
        pdf: reply.pdf,
        core: reply.core,
        eng: reply.eng,
        spa: reply.spa,
        cachedBytes: reply.cachedBytes,
        packBytes: reply.packBytes,
      })
    }
    try {
      worker.postMessage(removeOcrAssetsMessage(nonce, packs, simd), [channel.port2])
    } catch {
      done(emptyState(simd, false))
    }
  })
}

/**
 * Packs required for offline image + PDF conversion in the chosen language (AM1).
 * Always bundles `'pdf'` and `'core'` alongside the selected language(s).
 */
export function packsNeededForLanguage(
  choice: ScanLanguageChoice,
  status: OcrAssetsSnapshot,
): OcrPackId[] {
  const needed: OcrPackId[] = []
  if (!status.pdf) needed.push('pdf')
  if (!status.core) needed.push('core')
  if ((choice === 'eng' || choice === 'eng+spa') && !status.eng) needed.push('eng')
  if ((choice === 'spa' || choice === 'eng+spa') && !status.spa) needed.push('spa')
  return needed
}

/** Dynamic total download bytes for the missing packs needed by a language choice (AM1). */
export function missingBytesForLanguage(
  choice: ScanLanguageChoice,
  status: OcrAssetsSnapshot,
): number {
  let bytes = 0
  for (const pack of packsNeededForLanguage(choice, status)) {
    bytes += status.packBytes[pack]
  }
  return bytes
}

/** Truthful offline readiness for a language pack (AM1: strictly requires `pdf && core && lang`). */
export function isLanguageAvailableOffline(
  choice: ScanLanguageChoice,
  status: OcrAssetsState,
): boolean {
  if (!status.swAvailable || !status.pdf || !status.core) return false
  if (choice === 'eng') return status.eng
  if (choice === 'spa') return status.spa
  return status.eng && status.spa
}

/** True when language data survived an app upgrade but `pdf` or `core` was pruned and needs refresh. */
export function isLanguageUpdateNeeded(lang: 'eng' | 'spa', status: OcrAssetsState): boolean {
  if (!status.swAvailable) return false
  const hasLang = lang === 'eng' ? status.eng : status.spa
  return hasLang && (!status.pdf || !status.core)
}
