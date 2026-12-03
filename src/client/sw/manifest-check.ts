/**
 * Manifest self-check (PLAN.md §7.3). Runs when the worker script is evaluated; a
 * throw fails installation, so the previous worker and its cache stay in place.
 */
export interface ManifestEntry {
  readonly url: string
  readonly revision: string | null
  readonly integrity: string
}

export class ManifestError extends Error {
  override readonly name = 'ManifestError'
}

/** sha384 is 48 bytes, which is exactly 64 base64 characters with no padding. */
const SHA384_INTEGRITY = /^sha384-[A-Za-z0-9+/]{64}$/

function normalize(url: string): string {
  const parsed = new URL(url, 'https://manifest.invalid/')
  return `${parsed.pathname}${parsed.search}`
}

export function checkManifest(raw: unknown): ManifestEntry[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new ManifestError('The precache manifest is empty or malformed.')
  }
  const revisions = new Map<string, string | null>()
  return raw.map((value: unknown): ManifestEntry => {
    if (typeof value !== 'object' || value === null) {
      throw new ManifestError('A precache entry is not an object.')
    }
    const { url, revision, integrity } = value as Record<string, unknown>
    if (typeof url !== 'string' || url.length === 0) {
      throw new ManifestError('A precache entry has no URL.')
    }
    if (revision !== null && typeof revision !== 'string') {
      throw new ManifestError(`${url} has an invalid revision.`)
    }
    if (typeof integrity !== 'string' || !SHA384_INTEGRITY.test(integrity)) {
      throw new ManifestError(`${url} has no sha384 integrity.`)
    }
    const key = normalize(url)
    if (revisions.has(key)) {
      throw new ManifestError(
        revisions.get(key) === revision
          ? `${url} appears twice.`
          : `${url} has conflicting revisions.`,
      )
    }
    revisions.set(key, revision)
    return { url, revision, integrity }
  })
}
