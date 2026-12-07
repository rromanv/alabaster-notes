import type { Router } from 'vue-router'

import { isChunkLoadError } from '@/lib/chunk-error'

/**
 * Routes the app's global load failures to the Reload notice (PLAN.md §8). Vite fires
 * `vite:preloadError` for any rejected dynamic import, including a module that loaded and threw,
 * with the original error as `payload`; only a real chunk-load failure counts (MR A2).
 */
export function bindChunkRecovery(win: Window, router: Router, report: () => void): () => void {
  const onPreloadError = (event: Event): void => {
    if (isChunkLoadError((event as Event & { readonly payload?: unknown }).payload)) report()
  }
  const removeRouterHandler = router.onError((error: unknown) => {
    if (isChunkLoadError(error)) report()
  })
  win.addEventListener('vite:preloadError', onPreloadError)
  return () => {
    removeRouterHandler()
    win.removeEventListener('vite:preloadError', onPreloadError)
  }
}
