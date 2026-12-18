import { fileURLToPath } from 'node:url'

/**
 * The production builds the E2E suite runs against; they differ only in BUILD_ID.
 * C shares B's second but sorts lower, so BUILD_ID order disagrees with deployment
 * order (PR Council Round 1: activation must never use BUILD_ID order).
 */
export interface E2eBuild {
  readonly name: 'a' | 'b' | 'c' | 'fresh'
  readonly id: string
  readonly dir: string
}

const root = new URL('../../../.e2e/', import.meta.url)

export const BUILD_A: E2eBuild = {
  name: 'a',
  id: '20260101000000-aaaaaaaa',
  dir: fileURLToPath(new URL('dist-a', root)),
}

export const BUILD_B: E2eBuild = {
  name: 'b',
  id: '20260101000001-bbbbbbbb',
  dir: fileURLToPath(new URL('dist-b', root)),
}

export const BUILD_C: E2eBuild = {
  name: 'c',
  id: '20260101000001-00000001',
  dir: fileURLToPath(new URL('dist-c', root)),
}

export const E2E_BUILDS: readonly E2eBuild[] = [BUILD_A, BUILD_B, BUILD_C]

export const BUILD_FRESH: E2eBuild = {
  name: 'fresh',
  id: '20260101000002-ffffffff',
  dir: fileURLToPath(new URL('dist-fresh', root)),
}
