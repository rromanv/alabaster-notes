import type { Dexie } from 'dexie'

import type { ManagedDatabase } from '../open'

/**
 * How library code reaches storage (B2 PLAN.md §4.1). The readiness runtime provides it; nothing
 * here opens a database. A session names one user's library; it ends only when the user or
 * library changes (§17 AM8). A reconnect keeps the session and swaps the Dexie instance.
 */
export interface LibrarySession {
  readonly userId: string
  readonly libraryId: string
}

/** Web Locks, as far as B2 uses them. Missing in some older browsers. */
export interface LockRequester {
  request<T>(
    name: string,
    options: { mode: 'shared' | 'exclusive' },
    work: () => Promise<T>,
  ): Promise<T>
}

export interface LibraryAccess {
  /** The active library's handle (A3 `AccountRuntime.library`), or null. */
  library(): ManagedDatabase | null
  /** The open device registry, or null. */
  registry(): Dexie | null
  /** The device registry handle, when available, so writers can observe reconnects too. */
  registryHandle?(): ManagedDatabase | null
  readonly locks?: LockRequester
}

/**
 * The account lock (B2 PLAN.md §4.1, §17 AM5). Every library write holds it shared; an account
 * switch holds it exclusive while it re-counts pending edits and moves the active pointer, so a
 * write either finishes first or sees the switch.
 */
export const ACCOUNT_LOCK = 'alabaster-account'
