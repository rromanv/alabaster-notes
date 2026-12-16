import type { PDFDocumentProxy } from 'pdfjs-dist'

import { bounded, checkAbort } from './guard'
import { MAX_SOURCE_PIXELS, ScanExtractionError } from './types'

// Re-audit WorkerTransport.destroy and its ownership contract on PDF.js updates.
export const PDF_VERSION = '6.5.438'
type Release = () => void

function requireSupport(valid: boolean): asserts valid {
  if (!valid) throw new ScanExtractionError('pdfSupport')
}

function field(owner: unknown, key: string): unknown {
  requireSupport(typeof owner === 'object' && owner !== null)
  return (owner as Record<string, unknown>)[key]
}

function releaseMethod(owner: unknown, key: string): Release {
  const method = field(owner, key)
  requireSupport(typeof method === 'function')
  return () => {
    Reflect.apply(method, owner, [])
  }
}

// Normal destruction clears these only *after* Terminate is acknowledged. A
// dead worker can't reply. Never sweep document.fonts or the application's DOM.
export function capturePdfCleanup(task: unknown, doc: unknown): Release[] {
  const transport = field(task, '_transport')
  requireSupport(transport === field(doc, '_transport') && field(transport, 'loadingTask') === task)
  const filters = field(transport, 'filterFactory')
  requireSupport(filters === field(doc, 'filterFactory'))
  return [
    releaseMethod(field(transport, 'messageHandler'), 'destroy'),
    releaseMethod(field(transport, 'fontLoader'), 'clear'),
    releaseMethod(filters, 'destroy'),
    releaseMethod(field(transport, 'commonObjs'), 'clear'),
  ]
}

interface PdfContext {
  readonly doc: PDFDocumentProxy
  readonly run: <T>(work: Promise<T>) => Promise<T>
  readonly check: () => void
}

export async function withPdf<T>(
  file: Blob,
  signal: AbortSignal | undefined,
  read: (context: PdfContext) => Promise<T>,
): Promise<T> {
  checkAbort(signal)
  const pdfjs = await bounded(import('pdfjs-dist'), 60_000, signal).catch((error: unknown) => {
    if (error instanceof ScanExtractionError) throw error
    throw new ScanExtractionError('pdfLoad')
  })
  requireSupport(pdfjs.version === PDF_VERSION && typeof Worker === 'function')
  let data: Uint8Array
  try {
    data = new Uint8Array(await bounded(file.arrayBuffer(), 60_000, signal))
  } catch (error) {
    if (error instanceof ScanExtractionError) throw error
    throw new ScanExtractionError('fileAccess')
  }
  checkAbort(signal)
  const dir = __OCR_ASSET_MANIFEST__.pdfDir
  const fault = new AbortController()
  const fail = () => {
    fault.abort()
  }
  const check = () => {
    checkAbort(signal)
    if (fault.signal.aborted) throw new ScanExtractionError('pdfLoad')
  }
  let worker: InstanceType<typeof pdfjs.PDFWorker> | undefined
  let port: Worker | undefined
  let task: ReturnType<typeof pdfjs.getDocument> | undefined
  let emergency: Release[] = []
  try {
    try {
      port = new Worker(`${dir}/pdf.worker.min.mjs`, { type: 'module' })
      port.addEventListener('error', fail)
      port.addEventListener('messageerror', fail)
      worker = pdfjs.PDFWorker.create({ port })
    } catch {
      throw new ScanExtractionError('pdfLoad')
    }
    task = pdfjs.getDocument({
      data,
      worker,
      wasmUrl: `${dir}/`,
      useSystemFonts: true,
      disableWorkerRendering: true,
      maxImageSize: MAX_SOURCE_PIXELS,
      canvasMaxAreaInBytes: 32 * 1024 * 1024,
    })
    const doc = await bounded(task.promise, 60_000, signal, fault.signal)
    check()
    emergency = capturePdfCleanup(task, doc)
    const result = await read({
      doc,
      check,
      run: (work) => bounded(work, 120_000, signal, fault.signal),
    })
    check()
    return result
  } catch (error) {
    check()
    if (error instanceof ScanExtractionError) throw error
    if (error instanceof Error && error.message.includes('Image exceeded maximum allowed size'))
      throw new ScanExtractionError('pdfDimensions')
    throw new ScanExtractionError('unreadable')
  } finally {
    let drained = false
    if (task) {
      try {
        await bounded(task.destroy(), 1000, undefined, fault.signal)
        drained = true
      } catch {
        /* Release document-owned resources synchronously below. */
      }
    }
    port?.removeEventListener('error', fail)
    port?.removeEventListener('messageerror', fail)
    let failed = false
    const releases = [
      () => worker?.destroy(),
      () => port?.terminate(),
      ...(drained ? [] : emergency),
    ]
    for (const release of releases) {
      try {
        release()
      } catch {
        failed = true
      }
    }
    checkAbort(signal)
    if (failed) throw new ScanExtractionError('pdfSupport')
  }
}
