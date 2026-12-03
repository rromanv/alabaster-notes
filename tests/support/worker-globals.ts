/**
 * Workbox modules expect worker globals (`self`, `location`) when imported. Worker
 * tests import this module first, so the real PrecacheController computes cache
 * keys exactly as it does in the worker.
 */
const scope = globalThis as unknown as { self?: unknown; location?: unknown }
scope.self ??= globalThis
scope.location ??= new URL('https://app.test/sw.js')

export {}
