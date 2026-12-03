/**
 * Storage persistence and usage (PLAN.md §6.1, OFF-04). Persistence is requested
 * once per launch until granted. Both results are informational only: they never
 * gate readiness, and A1 shows neither (there is no approved copy; C2 adds backup
 * guidance).
 */
export interface PersistenceResult {
  /** `null` when the browser offers no answer. */
  readonly persisted: boolean | null
}

export interface StorageEstimateResult {
  readonly usage: number
  readonly quota: number
}

export async function requestPersistence(
  storage: Partial<Pick<StorageManager, 'persist' | 'persisted'>> | undefined,
): Promise<PersistenceResult> {
  if (storage?.persist === undefined || storage.persisted === undefined) {
    return { persisted: null }
  }
  try {
    if (await storage.persisted()) return { persisted: true }
    return { persisted: await storage.persist() }
  } catch {
    return { persisted: null }
  }
}

/** Usage and quota in bytes, or `null` when the browser offers no usable estimate. */
export async function estimateStorage(
  storage: Partial<Pick<StorageManager, 'estimate'>> | undefined,
): Promise<StorageEstimateResult | null> {
  if (storage?.estimate === undefined) return null
  try {
    const { usage, quota } = await storage.estimate()
    if (typeof usage !== 'number' || typeof quota !== 'number') return null
    return { usage, quota }
  } catch {
    return null
  }
}
