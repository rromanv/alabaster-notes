import type { ManagedDatabase } from './open'

type Suspendable = Pick<ManagedDatabase, 'suspend' | 'resume'>

/**
 * Persisted pagehide/pageshow handling (PLAN.md §17 A4). Dexie's own bfcache
 * handling is disabled in db/factory.ts, so these capture listeners are the only
 * code that closes or reopens around the back/forward cache.
 */
export function bindPageLifecycle(
  target: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
  databases: readonly Suspendable[],
): () => void {
  const onPageHide = (event: Event): void => {
    if (isPersisted(event)) for (const db of databases) db.suspend()
  }
  const onPageShow = (event: Event): void => {
    if (isPersisted(event)) for (const db of databases) db.resume()
  }
  target.addEventListener('pagehide', onPageHide, { capture: true })
  target.addEventListener('pageshow', onPageShow, { capture: true })
  return () => {
    target.removeEventListener('pagehide', onPageHide, { capture: true })
    target.removeEventListener('pageshow', onPageShow, { capture: true })
  }
}

function isPersisted(event: Event): boolean {
  return 'persisted' in event && event.persisted === true
}
