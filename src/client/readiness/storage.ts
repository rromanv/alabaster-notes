/**
 * Storage persistence (PLAN.md §6.1). Requested once per launch until granted.
 * The result is informational only; it never gates readiness.
 */
export interface PersistenceResult {
  /** `null` when the browser offers no answer. */
  readonly persisted: boolean | null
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
