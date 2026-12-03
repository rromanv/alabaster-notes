/**
 * `indexedDB.databases()` is the only probe (PLAN.md §5.3 step 3). It never opens,
 * creates or upgrades anything.
 */
export type ProbeResult =
  | { readonly kind: 'missing' }
  | { readonly kind: 'present'; readonly nativeVersion: number }
  | { readonly kind: 'unavailable' }

export async function probeDatabase(factory: IDBFactory, name: string): Promise<ProbeResult> {
  // Some private-browsing modes expose no IndexedDB at all.
  const databases = (factory as Partial<IDBFactory> | undefined)?.databases
  if (databases === undefined) return { kind: 'unavailable' }
  try {
    const list = await databases.call(factory)
    const entry = list.find((info) => info.name === name)
    if (entry === undefined) return { kind: 'missing' }
    return { kind: 'present', nativeVersion: entry.version ?? 0 }
  } catch {
    return { kind: 'unavailable' }
  }
}
