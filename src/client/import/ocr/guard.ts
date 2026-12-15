import { ScanExtractionError } from './types'

export function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ScanExtractionError('cancelled')
}

/** A dead native worker may never settle the library's promise, even on terminate(). */
export async function bounded<T>(
  work: Promise<T>,
  milliseconds: number,
  signal?: AbortSignal,
  failure?: AbortSignal,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let rejectWait!: (error: ScanExtractionError) => void
  const interrupted = new Promise<never>((_, reject) => {
    rejectWait = reject
  })
  const interrupt = () => {
    rejectWait(new ScanExtractionError(signal?.aborted ? 'cancelled' : 'unreadable'))
  }
  try {
    signal?.addEventListener('abort', interrupt, { once: true })
    failure?.addEventListener('abort', interrupt, { once: true })
    if (signal?.aborted || failure?.aborted) interrupt()
    timer = setTimeout(() => {
      rejectWait(new ScanExtractionError('timeout'))
    }, milliseconds)
    return await Promise.race([interrupted, work])
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', interrupt)
    failure?.removeEventListener('abort', interrupt)
  }
}
