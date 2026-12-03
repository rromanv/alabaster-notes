/**
 * Registers the worker through the native Service Worker API (PLAN.md §8).
 * `updateViaCache: 'none'` keeps the HTTP cache out of update checks.
 */
export function registerServiceWorker(
  container: ServiceWorkerContainer,
): Promise<ServiceWorkerRegistration> {
  return container.register('/sw.js', { scope: '/', updateViaCache: 'none' })
}
