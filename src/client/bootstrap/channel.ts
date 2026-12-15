/**
 * Cross-tab notices (A3 PLAN.md §4.3, §15 C1) on `BroadcastChannel('alabaster-account')`. Messages
 * carry no personal data. Tabs that miss one catch up on visibility and pageshow.
 */
export type AccountMessage =
  | { readonly type: 'sign-out' }
  | { readonly type: 'active-profile-changed' }
  | { readonly type: 'library-completed'; readonly libraryId: string }
  /** A tab about to switch accounts or remove local data asks running enrollment to stop. */
  | { readonly type: 'abort-requested' }
  /** A tab committed local removal intent and is deleting `libraryId` (C2 AUTH-06). */
  | { readonly type: 'library-removal-started'; readonly libraryId: string }
  /** A tab completed an incremental sync cycle for `libraryId` (C3 SYN-04). */
  | { readonly type: 'sync-completed'; readonly libraryId: string }
  /** A tab settled its shared `PERFORMING_LOCK` release after leaving Performance Mode (C3 AM15a). */
  | { readonly type: 'performance-ended' }

export const ACCOUNT_CHANNEL = 'alabaster-account'

export interface AccountChannel {
  post(message: AccountMessage): void
  close(): void
}

export function parseAccountMessage(data: unknown): AccountMessage | null {
  if (typeof data !== 'object' || data === null) return null
  const { type, libraryId } = data as { type?: unknown; libraryId?: unknown }
  if (
    type === 'sign-out' ||
    type === 'active-profile-changed' ||
    type === 'abort-requested' ||
    type === 'performance-ended'
  ) {
    return { type }
  }
  if (
    (type === 'library-completed' ||
      type === 'library-removal-started' ||
      type === 'sync-completed') &&
    typeof libraryId === 'string'
  ) {
    return { type, libraryId }
  }
  return null
}

/** Opens the channel when the browser has one; otherwise a no-op channel. */
export function openAccountChannel(
  onMessage: (message: AccountMessage) => void,
  create: ((name: string) => BroadcastChannel) | undefined,
): AccountChannel {
  if (create === undefined) return { post: () => undefined, close: () => undefined }
  const channel = create(ACCOUNT_CHANNEL)
  channel.addEventListener('message', (event: MessageEvent<unknown>) => {
    const message = parseAccountMessage(event.data)
    if (message !== null) onMessage(message)
  })
  return {
    post: (message) => {
      channel.postMessage(message)
    },
    close: () => {
      channel.close()
    },
  }
}
