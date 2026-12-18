import { describe, expect, it } from 'vitest'

import type { MeResponse } from '../../../src/shared/api/me'
import { decideAccount } from '@/bootstrap/account'
import { deviceLabel } from '@/bootstrap/device-label'
import { foldKey, projectItems } from '@/bootstrap/project'
import type { Profile } from '@/db/profiles'

import { ALICE, BOB } from '../../support/fake-api'

/** The account decision table (A3 PLAN.md §4.3, §15 C8). */
const me = (account: typeof ALICE, libraries = true): MeResponse => ({
  user: { id: account.id, email: account.email },
  libraries: libraries ? [{ id: account.library, name: 'Songbook' }] : [],
})

const profile = (account: typeof ALICE): Profile => ({
  userId: account.id,
  libraryId: account.library,
  email: account.email,
  libraryName: 'Songbook',
  deviceId: 'dddddddd-0000-4000-8000-000000000001',
  enrolledAt: 1,
  deviceRegisteredAt: 2,
  lastActiveAt: 1,
})

const decide = (input: Partial<Parameters<typeof decideAccount>[0]>) =>
  decideAccount({
    me: me(ALICE),
    active: null,
    known: null,
    now: 9,
    newDeviceId: () => 'dddddddd-0000-4000-8000-0000000000aa',
    ...input,
  })

describe('decideAccount', () => {
  it('a fresh device creates the signed-in profile without a prompt', () => {
    expect(decide({})).toEqual({
      kind: 'activate',
      created: true,
      profile: {
        userId: ALICE.id,
        libraryId: ALICE.library,
        email: ALICE.email,
        libraryName: 'Songbook',
        deviceId: 'dddddddd-0000-4000-8000-0000000000aa',
        enrolledAt: 9,
        deviceRegisteredAt: null,
        lastActiveAt: 9,
      },
    })
  })

  it('no active profile but a known one: reactivates it, keeping its device ID', () => {
    const decision = decide({ known: profile(ALICE) })
    expect(decision).toMatchObject({ kind: 'activate', created: false })
    if (decision.kind === 'activate')
      expect(decision.profile.deviceId).toBe(profile(ALICE).deviceId)
  })

  it('the same account continues', () => {
    expect(decide({ active: profile(ALICE) })).toEqual({
      kind: 'continue',
      profile: profile(ALICE),
    })
  })

  it('another account is a mismatch and changes nothing', () => {
    expect(decide({ me: me(BOB), active: profile(ALICE) })).toEqual({
      kind: 'mismatch',
      active: profile(ALICE),
    })
  })

  it('no libraries is checked first: never a profile without a library', () => {
    expect(decide({ me: me(ALICE, false) })).toEqual({ kind: 'no-library' })
    expect(decide({ me: me(ALICE, false), active: profile(ALICE) })).toEqual({ kind: 'no-library' })
  })

  it('an active library that is no longer listed is no-library', () => {
    const moved = { ...me(ALICE), libraries: [{ id: BOB.library, name: 'Other' }] }
    expect(decide({ me: moved, active: profile(ALICE) })).toEqual({ kind: 'no-library' })
    expect(decide({ me: moved, known: profile(ALICE) })).toEqual({ kind: 'no-library' })
    expect(decide({ known: profile(BOB) })).toEqual({ kind: 'no-library' })
  })
})

describe('projection and labels', () => {
  it('folds case and accents for sort keys only', () => {
    expect(foldKey('Canción de Ñandú')).toBe('cancion de nandu')
  })

  it('keeps bodies whole and adds envelope and index fields', () => {
    const records = projectItems(
      [
        {
          type: 'song',
          id: '50000000-0000-4000-8000-000000000001',
          revision: 3,
          updatedAt: 4,
          body: {
            title: 'Ánimo',
            language: 'es',
            isFavorite: true,
            isDraft: false,
            isArchived: false,
            extra: 'kept',
          },
        },
      ],
      ALICE.library,
    )
    expect(records.songs).toEqual([
      {
        title: 'Ánimo',
        language: 'es',
        isFavorite: 1,
        isDraft: 0,
        isArchived: 0,
        extra: 'kept',
        titleSort: 'animo',
        id: '50000000-0000-4000-8000-000000000001',
        libraryId: ALICE.library,
        revision: 3,
        updatedAt: 4,
        deletedAt: null,
      },
    ])
  })

  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 27_0 like Mac OS X)', 0, 'iPhone'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)', 5, 'iPad'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 15_0)', 0, 'Mac'],
    ['Mozilla/5.0 (Windows NT 10.0)', 0, 'Windows'],
    ['curious', 0, 'This device'],
  ])('labels %s (%d touch points) as %s', (ua, touch, label) => {
    expect(deviceLabel(ua, touch)).toBe(label)
  })
})
