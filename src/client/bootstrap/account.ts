import type { MeResponse } from '../../shared/api/me'
import type { Profile } from '@/db/profiles'

/**
 * Who this device's songbook belongs to (A3 PLAN.md §4.3, §15 C8). Pure: the signed-in identity
 * and the stored profiles in, one decision out. The empty-library check comes first, so a profile
 * is never written without a library.
 */
export type AccountDecision =
  | { readonly kind: 'no-library' }
  /** Nothing is active: use (or create) the signed-in account's profile, without a prompt. */
  | { readonly kind: 'activate'; readonly profile: Profile; readonly created: boolean }
  | { readonly kind: 'continue'; readonly profile: Profile }
  /** Someone else is signed in: change nothing until the person confirms a switch. */
  | { readonly kind: 'mismatch'; readonly active: Profile }

export interface DecisionInput {
  readonly me: MeResponse
  readonly active: Profile | null
  /** The signed-in account's stored profile, when this device has one. */
  readonly known: Profile | null
  readonly now: number
  readonly newDeviceId: () => string
}

export function profileFor(
  me: MeResponse,
  known: Profile | null,
  now: number,
  newDeviceId: () => string,
): { readonly profile: Profile; readonly created: boolean } | null {
  if (known !== null) {
    if (
      known.userId !== me.user.id ||
      !me.libraries.some((library) => library.id === known.libraryId)
    )
      return null
    return { profile: { ...known, lastActiveAt: now }, created: false }
  }
  const library = me.libraries[0]
  if (library === undefined) return null
  return {
    created: true,
    profile: {
      userId: me.user.id,
      libraryId: library.id,
      email: me.user.email,
      libraryName: library.name,
      deviceId: newDeviceId(),
      enrolledAt: now,
      deviceRegisteredAt: null,
      lastActiveAt: now,
    },
  }
}

export function decideAccount(input: DecisionInput): AccountDecision {
  const { me, active } = input
  if (me.libraries.length === 0) return { kind: 'no-library' }
  if (active === null) {
    const chosen = profileFor(me, input.known, input.now, input.newDeviceId)
    if (chosen === null) return { kind: 'no-library' }
    return { kind: 'activate', ...chosen }
  }
  if (active.userId !== me.user.id) return { kind: 'mismatch', active }
  if (!me.libraries.some((library) => library.id === active.libraryId)) {
    return { kind: 'no-library' }
  }
  return { kind: 'continue', profile: active }
}
