/**
 * Shell cache naming (PLAN.md §17 A2). Every install attempt stages into its own
 * cache, `alabaster-shell-<BUILD_ID>--<attemptId>`, and writes a completion marker
 * last. Build IDs start with a UTC timestamp, so string order is build order.
 */
export const SHELL_CACHE_PREFIX = 'alabaster-shell-'
export const COMPLETE_MARKER_PATH = '/__alabaster/complete'

const BUILD_ID = /^\d{14}-[0-9a-f]{8}$/
const SHELL_CACHE_NAME = /^alabaster-shell-(\d{14}-[0-9a-f]{8})--(\d{15}-[0-9a-f]{8})$/

export interface ShellCacheName {
  readonly name: string
  readonly buildId: string
  readonly attemptId: string
}

export function isBuildId(value: string): boolean {
  return BUILD_ID.test(value)
}

/** Attempt IDs sort by creation time: a zero-padded epoch-ms prefix plus random hex. */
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
