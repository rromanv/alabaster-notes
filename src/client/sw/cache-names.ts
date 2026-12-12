/**
 * Shell cache naming (PLAN.md §17 A2). Every install attempt stages into its own
 * cache, `alabaster-shell-<BUILD_ID>--<attemptId>`, and writes a completion marker
 * last. Names never carry order: activation uses CacheStorage creation order
 * (install.ts), never BUILD_ID or the attempt timestamp (PR Council Rounds 1–2).
 */
export const SHELL_CACHE_PREFIX = 'alabaster-shell-'
export const OCR_CACHE_NAME = 'alabaster-ocr-v1'
export const COMPLETE_MARKER_PATH = '/__alabaster/complete'

const SHELL_CACHE_NAME = /^alabaster-shell-(\d{14}-[0-9a-f]{8})--(\d{15}-[0-9a-f]{8})$/

export interface ShellCacheName {
  readonly name: string
  readonly buildId: string
  readonly attemptId: string
}

/** A unique attempt ID: a zero-padded epoch-ms prefix plus random hex. Not an order. */
export function attemptId(nowMs: number, randomHex: string): string {
  return `${String(Math.trunc(nowMs)).padStart(15, '0')}-${randomHex}`
}

export function shellCacheName(buildId: string, attempt: string): string {
  return `${SHELL_CACHE_PREFIX}${buildId}--${attempt}`
}

export function parseShellCacheName(name: string): ShellCacheName | null {
  const match = SHELL_CACHE_NAME.exec(name)
  const buildId = match?.[1]
  const attempt = match?.[2]
  if (buildId === undefined || attempt === undefined) return null
  return { name, buildId, attemptId: attempt }
}
