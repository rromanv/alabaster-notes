import {
  checkPerformingMessage,
  downloadOcrAssetsMessage,
  ocrAssetsStatusMessage,
  parsePerformingStatus,
  parseOcrAssetsStatusReply,
  parseOcrDownloadMessage,
  removeOcrAssetsMessage,
  OCR_DOWNLOAD_PROGRESS,
  OCR_UNAVAILABLE,
  PERFORMING_LOCK,
  type WorkerRequest,
  type OcrAssetsSnapshot,
  type OcrDownloadErrorReason,
  type OcrPackBytes,
  type OcrPackId,
} from '@/pwa/protocol'

export type ScanLanguageChoice = 'eng' | 'spa' | 'eng+spa'

type ProbeFailure = 'timeout' | 'unavailable' | 'outdated'
export type OcrAssetsState = OcrAssetsSnapshot &
  (
    | { readonly kind: 'confirmed'; readonly worker: ServiceWorker }
    | {
        readonly kind: 'checking' | 'unsupported' | 'detached' | 'development' | ProbeFailure
        readonly worker: null
      }
  )

export interface OcrDownloadProgress {
  readonly completed: number
  readonly total: number
  readonly bytesLoaded: number
  readonly bytesTotal: number
}

export type OcrDownloadResult =
  | { readonly ok: false; readonly status: null; readonly reason: 'cancelled' }
  | {
      readonly ok: boolean
      readonly status: OcrAssetsState
      readonly reason?: OcrDownloadErrorReason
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

export function emptyState(kind: Exclude<OcrAssetsState['kind'], 'confirmed'>): OcrAssetsState {
  return {
    kind,
    worker: null,
    pdf: false,
    core: false,
    eng: false,
    spa: false,
    cachedBytes: 0,
    packBytes: manifestPackBytes(supportsWasmSimd()),
  }
}

export function workerContainer(): ServiceWorkerContainer | undefined {
  try {
    return navigator.serviceWorker
  } catch {
    return undefined
  }
}

async function waitForControl(
  container: ServiceWorkerContainer,
): Promise<'detached' | 'unavailable'> {
  // The registration is diagnostic only. An active worker cannot intercept this
  // page's fetches until it actually controls it.
  let registration: ServiceWorkerRegistration | undefined
  void container
    .getRegistration()
    .then((value) => {
      registration = value
    })
    .catch(() => undefined)
  return new Promise((resolve) => {
    const finish = (): void => {
      clearTimeout(timer)
      container.removeEventListener('controllerchange', finish)
      resolve(registration?.active?.state === 'activated' ? 'detached' : 'unavailable')
    }
    const timer = setTimeout(finish, CONTROLLER_WAIT_MS)
    container.addEventListener('controllerchange', finish)
    if (container.controller) finish()
  })
}

// A closed port stops observation only. An accepted transfer belongs to the service worker.
async function exchange<T>(
  worker: ServiceWorker,
  request: (nonce: string) => WorkerRequest,
  parse: (data: unknown, nonce: string, progress: () => void) => T | null,
  signal?: AbortSignal,
  timeout = STATUS_TIMEOUT_MS,
): Promise<T | ProbeFailure> {
  try {
    const container = workerContainer()
    if (signal?.aborted || container?.controller !== worker) return 'unavailable'
    const nonce = crypto.randomUUID()
    const channel = new MessageChannel()
    return await new Promise<T | ProbeFailure>((resolve) => {
      let timer: ReturnType<typeof setTimeout>
      const done = (result: T | ProbeFailure): void => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', lost)
        container.removeEventListener('controllerchange', lost)
        channel.port1.onmessage = null
        channel.port1.close()
        resolve(result)
      }
      const lost = (): void => {
        done('unavailable')
      }
      const reset = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          done('timeout')
        }, timeout)
      }
      reset()
      signal?.addEventListener('abort', lost, { once: true })
      container.addEventListener('controllerchange', lost)
      channel.port1.onmessage = (event: MessageEvent<unknown>) => {
        if (container.controller !== worker) {
          lost()
          return
        }
        const data = event.data
        if (!data || typeof data !== 'object' || !('nonce' in data) || data.nonce !== nonce) return
        if (!('buildId' in data) || data.buildId !== __BUILD_ID__) {
          done('outdated')
          return
        }
        if ('type' in data && data.type === OCR_UNAVAILABLE) {
          lost()
          return
        }
        const parsed = parse(data, nonce, reset)
        if (parsed !== null) done(parsed)
      }
      try {
        worker.postMessage(request(nonce), [channel.port2])
      } catch {
        lost()
      }
    })
  } catch {
    return 'unavailable'
  }
}

function confirmed(worker: ServiceWorker, snapshot: OcrAssetsSnapshot): OcrAssetsState {
  const expected = manifestPackBytes(supportsWasmSimd())
  for (const pack of ['pdf', 'core', 'eng', 'spa'] as const) {
    if (expected[pack] <= 0 || snapshot.packBytes[pack] !== expected[pack])
      return emptyState('unavailable')
  }
  return { ...snapshot, worker, kind: 'confirmed' }
}

export async function getOcrAssetsStatus(): Promise<OcrAssetsState> {
  if (typeof WebAssembly !== 'object' || typeof Worker !== 'function')
    return emptyState('unsupported')
  const container = workerContainer()
  if (import.meta.env.DEV && import.meta.env.MODE === 'development' && !container?.controller)
    return emptyState('development')
  if (!container || typeof MessageChannel !== 'function') return emptyState('unsupported')
  const reason = container.controller
    ? 'unavailable'
    : await waitForControl(container).catch(() => 'unavailable' as const)
  const worker = container.controller
  if (!worker) return emptyState(reason)
  const reply = await exchange(
    worker,
    (nonce) => ocrAssetsStatusMessage(nonce, supportsWasmSimd()),
    parseOcrAssetsStatusReply,
  )
  return typeof reply === 'string' ? emptyState(reply) : confirmed(worker, reply)
}

export async function checkOcrPermission(
  state: OcrAssetsState,
  signal: AbortSignal,
): Promise<'allowed' | 'performing' | ProbeFailure> {
  if (
    state.kind === 'development' &&
    import.meta.env.DEV &&
    import.meta.env.MODE === 'development'
  ) {
    if (workerContainer()?.controller || !navigator.onLine || signal.aborted) return 'unavailable'
    if (!('locks' in navigator) || typeof navigator.locks.query !== 'function') return 'allowed'
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const locks = await Promise.race([
        navigator.locks.query(),
        new Promise<null>((resolve) => {
          timer = setTimeout(resolve, STATUS_TIMEOUT_MS, null)
        }),
      ])
      if (!locks) return 'timeout'
      const { held = [], pending = [] } = locks
      return [...held, ...pending].some(
        (lock) => lock.name === PERFORMING_LOCK && lock.mode === 'shared',
      )
        ? 'performing'
        : 'allowed'
    } catch {
      return 'unavailable'
    } finally {
      clearTimeout(timer)
    }
  }
  if (state.kind !== 'confirmed') return 'unavailable'
  const reply = await exchange(state.worker, checkPerformingMessage, parsePerformingStatus, signal)
  return typeof reply === 'string' ? reply : reply.performing ? 'performing' : 'allowed'
}

export async function downloadOcrPacks(
  worker: ServiceWorker,
  packs: readonly OcrPackId[],
  signal: AbortSignal,
  onProgress: (progress: OcrDownloadProgress) => void,
): Promise<OcrDownloadResult> {
  const reply = await exchange(
    worker,
    (nonce) => downloadOcrAssetsMessage(nonce, packs, supportsWasmSimd()),
    (data, nonce, reset) => {
      const message = parseOcrDownloadMessage(data, nonce)
      if (message?.type !== OCR_DOWNLOAD_PROGRESS) return message
      reset()
      onProgress(message)
      return null
    },
    signal,
    OCR_DOWNLOAD_TIMEOUT_MS,
  )
  if (signal.aborted) return { ok: false, reason: 'cancelled', status: null }
  if (typeof reply === 'string') return { ok: false, status: emptyState(reply) }
  return { ...reply, status: confirmed(worker, reply.status) }
}

export async function removeOcrPacks(
  worker: ServiceWorker,
  packs: readonly OcrPackId[],
): Promise<OcrAssetsState> {
  const reply = await exchange(
    worker,
    (nonce) => removeOcrAssetsMessage(nonce, packs, supportsWasmSimd()),
    parseOcrAssetsStatusReply,
  )
  return typeof reply === 'string' ? emptyState(reply) : confirmed(worker, reply)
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
  if (status.kind !== 'confirmed' || !status.pdf || !status.core) return false
  if (choice === 'eng') return status.eng
  if (choice === 'spa') return status.spa
  return status.eng && status.spa
}

/** True when language data survived an app upgrade but `pdf` or `core` was pruned and needs refresh. */
export function isLanguageUpdateNeeded(lang: 'eng' | 'spa', status: OcrAssetsState): boolean {
  if (status.kind !== 'confirmed') return false
  const hasLang = lang === 'eng' ? status.eng : status.spa
  return hasLang && (!status.pdf || !status.core)
}
