import { describe, expect, it } from 'vitest'

import type { BootstrapState, Session } from '@/bootstrap/runner'
import { catalog, format, placeholders, type CopyKey } from '@/copy/en'
import { accountNotice, songbookEntry, type AccountSignals } from '@/readiness/copy-map'
import { deriveReadiness } from '@/readiness/derive'

/** The songbook line and the account notice (A3 PLAN.md §4.6, §15 C6). */
const SESSIONS: Session[] = [
  'unknown',
  'checking',
  'signed-in',
  'signed-out',
  'blocked',
  'denied',
  'unreachable',
  'offline',
]
const BOOTSTRAPS: BootstrapState[] = [
  'idle',
  'downloading',
  'retry-wait',
  'unreachable',
  'failed',
  'storage-full',
  'no-library',
  'server-error',
]

const signals = (overrides: Partial<AccountSignals> = {}): AccountSignals => ({
  session: 'signed-in',
  bootstrap: 'idle',
  mismatch: null,
  ownerEmail: 'alice@example.test',
  ...overrides,
})

describe('songbookEntry', () => {
  it.each([true, false])(
    'warns against erasing an occupied unverifiable library (online=%s)',
    (online) => {
      const entry = songbookEntry(
        'incomplete',
        signals({ bootstrap: 'occupied-unverified', mismatch: { email: 'other@example.test' } }),
        online,
      )
      expect(entry.body).toBe('enroll.occupiedUnverified')
      expect(entry.params).toBeUndefined()
      expect(entry.action).toBe(online ? 'try-again' : undefined)
    },
  )
  it.each<[Partial<AccountSignals>, CopyKey, string | undefined]>([
    [{ session: 'denied' }, 'access.denied', 'try-again'],
    [{ session: 'blocked' }, 'access.denied', 'sign-in'],
    [{ mismatch: { email: 'bob@example.test' } }, 'account.mismatchIncomplete', 'switch'],
    [{ session: 'signed-out' }, 'enroll.signInToFinish', 'sign-in'],
    [{ bootstrap: 'no-library' }, 'enroll.noLibrary', undefined],
    [{ bootstrap: 'downloading' }, 'readiness.downloading', undefined],
    [{ bootstrap: 'retry-wait' }, 'readiness.downloading', undefined],
    [{ bootstrap: 'unreachable' }, 'enroll.unreachable', 'try-again'],
    [{ bootstrap: 'server-error' }, 'enroll.serverError', 'try-again'],
    [{ bootstrap: 'storage-full' }, 'enroll.storageFull', 'try-again'],
    [{ bootstrap: 'failed' }, 'enroll.failed', 'try-again'],
    [{ session: 'unreachable' }, 'enroll.unreachable', 'try-again'],
    [{}, 'readiness.notOnDevice', undefined],
  ])('online, incomplete, %j → %s', (overrides, body, action) => {
    const entry = songbookEntry('incomplete', signals(overrides), true)
    expect(entry.body).toBe(body)
    expect(entry.action).toBe(action)
  })

  it('a retry wait keeps the progress line and offers no Try Again', () => {
    const entry = songbookEntry('incomplete', signals({ bootstrap: 'retry-wait' }), true)
    expect(entry).toMatchObject({ progress: true })
    expect(entry.action).toBeUndefined()
  })

  it('offline, A1’s lines stand: nothing asks to sign in or switch', () => {
    for (const session of SESSIONS) {
      for (const bootstrap of BOOTSTRAPS) {
        const s = signals({ session, bootstrap, mismatch: { email: 'b@example.test' } })
        expect(songbookEntry('incomplete', s, false).body).toBe('readiness.incompleteSetup')
        expect(songbookEntry('absent', s, false).body).toBe('readiness.notOnDevice')
        expect(songbookEntry('complete', s, false).body).toBe('readiness.songbookSaved')
      }
    }
  })

  it('a complete songbook always reads as saved; its account state is elsewhere', () => {
    for (const session of SESSIONS) {
      const entry = songbookEntry('complete', signals({ session }), true)
      expect(entry.body).toBe('readiness.songbookSaved')
      expect(entry.action).toBeUndefined()
    }
  })

  it('every combination renders a real string with all its placeholders filled', () => {
    for (const library of ['absent', 'incomplete', 'complete'] as const) {
      for (const online of [true, false]) {
        for (const session of SESSIONS) {
          for (const bootstrap of BOOTSTRAPS) {
            for (const mismatch of [null, { email: 'b@example.test' }]) {
              const entry = songbookEntry(
                library,
                signals({ session, bootstrap, mismatch }),
                online,
              )
              expect(() => format(entry.body, entry.params)).not.toThrow()
            }
          }
        }
      }
    }
  })
})

describe('accountNotice (complete songbooks)', () => {
  it.each<[Partial<AccountSignals>, CopyKey | null, string | undefined]>([
    [{ mismatch: { email: 'bob@example.test' } }, 'account.mismatch', 'switch'],
    [{ session: 'signed-out' }, 'account.signedOut', 'sign-in'],
    [{ session: 'denied' }, 'access.denied', 'try-again'],
    [{ session: 'blocked' }, 'access.denied', 'sign-in'],
    [{ session: 'signed-in' }, null, undefined],
    [{ session: 'unreachable' }, null, undefined],
    [{ session: 'offline' }, null, undefined],
  ])('%j → %s', (overrides, body, action) => {
    const notice = accountNotice(signals(overrides), true)
    expect(notice?.body ?? null).toBe(body)
    expect(notice?.action).toBe(action)
  })

  it('signed-out, denied and blocked lead with what is safe', () => {
    for (const session of ['signed-out', 'denied', 'blocked'] as const) {
      expect(accountNotice(signals({ session }), true)?.title).toBe('account.safe')
    }
  })

  it('a switch to an account without a songbook says so, and offers no second Switch', () => {
    const s = signals({ mismatch: { email: 'b@example.test' }, bootstrap: 'no-library' })
    expect(accountNotice(s, true)).toEqual({ title: 'account.safe', body: 'enroll.noLibrary' })
    expect(songbookEntry('incomplete', s, true)).toEqual({ body: 'enroll.noLibrary' })
  })

  it('never offers Sign In, Switch or Try Again offline', () => {
    for (const overrides of [
      { session: 'signed-out' as const },
      { session: 'blocked' as const },
      { session: 'denied' as const },
      { mismatch: { email: 'b@example.test' } },
    ]) {
      expect(accountNotice(signals(overrides), false)?.action).toBeUndefined()
    }
  })
})

describe('format', () => {
  it('fills placeholders', () => {
    expect(format('account.owner', { email: 'ana@example.test' })).toBe(
      'This device’s songbook: ana@example.test',
    )
  })

  it('throws on a missing or extra parameter', () => {
    expect(() => format('account.owner')).toThrow()
    expect(() => format('account.owner', { email: 'x', extra: 'y' })).toThrow()
    expect(() => format('nav.library', { stray: 1 })).toThrow()
  })

  it('every catalog key with placeholders uses only simple names', () => {
    for (const key of Object.keys(catalog) as CopyKey[]) {
      for (const name of placeholders(key)) expect(name).toMatch(/^[a-zA-Z]+$/)
    }
  })
})

describe('Ready offline', () => {
  it('is a storage error when the library storage fails, with everything else ready', () => {
    expect(
      deriveReadiness({
        shell: 'verified',
        database: 'open',
        library: 'complete',
        libraryStorage: 'unavailable',
      }),
    ).toEqual({ state: 'storage-error', reason: 'unavailable' })
  })
})
