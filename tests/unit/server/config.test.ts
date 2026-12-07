import { describe, expect, it } from 'vitest'

import { mockSubject } from '../../../src/server/auth/mock'
import { parseServerConfig } from '../../../src/server/env'

const VALID = {
  ACCESS_TEAM_DOMAIN: 'https://alabaster-test.cloudflareaccess.com',
  ACCESS_AUD: 'a1'.repeat(32),
}

const ENVIRONMENTS = ['local', 'production', 'preview', 'LOCAL', 'dev', '', undefined] as const
const FLAGS = ['true', 'TRUE', '1', 'false', '', undefined] as const
const ACCESS = {
  valid: VALID,
  empty: { ACCESS_TEAM_DOMAIN: '', ACCESS_AUD: '' },
  malformed: {
    ACCESS_TEAM_DOMAIN: 'http://alabaster-test.cloudflareaccess.com',
    ACCESS_AUD: 'xyz',
  },
  missingAud: { ACCESS_TEAM_DOMAIN: VALID.ACCESS_TEAM_DOMAIN },
} as const

describe('parseServerConfig truth table (PLAN.md §5.1)', () => {
  it('fails closed on bad Access settings and allows mock auth only for local + true', () => {
    for (const environment of ENVIRONMENTS) {
      for (const flag of FLAGS) {
        for (const [accessName, access] of Object.entries(ACCESS)) {
          const cell = `ENVIRONMENT=${String(environment)} ALLOW_MOCK_AUTH=${String(flag)} access=${accessName}`
          const result = parseServerConfig({
            ENVIRONMENT: environment,
            ALLOW_MOCK_AUTH: flag,
            ...access,
          })
          if (accessName !== 'valid') {
            // Only invalid Access settings fail closed; nothing is ever allowed then.
            expect.soft(result.ok, cell).toBe(false)
            continue
          }
          expect.soft(result.ok, cell).toBe(true)
          const mockAuth = result.ok && result.config.mockAuth
          // Mock auth only for exactly local + true; every other cell uses JWT validation.
          expect.soft(mockAuth, cell).toBe(environment === 'local' && flag === 'true')
        }
      }
    }
  })
})

describe('mock gate (PLAN.md §5.2)', () => {
  it.each(['http://localhost:8787/api/me', 'http://127.0.0.1/api/me', 'http://[::1]:9000/api/me'])(
    'allows loopback %s',
    (url) => {
      expect(mockSubject(true, new URL(url), new Headers({ 'X-Test-Identity': 'alice' }))).toBe(
        'alice',
      )
    },
  )

  it.each([
    'https://alabaster-notes.example.workers.dev/api/me',
    'http://localhost.evil.test/api/me',
    'http://127.0.0.1.nip.io/api/me',
    'http://LOCALHOST./api/me',
    'http://0.0.0.0/api/me',
  ])('refuses %s', (url) => {
    expect(mockSubject(true, new URL(url), new Headers({ 'X-Test-Identity': 'alice' }))).toBeNull()
  })

  const header = (value: string) => new Headers({ 'X-Test-Identity': value })
  const local = new URL('http://localhost/api/me')

  it('returns the subject only with mock auth on, a loopback host and the header', () => {
    expect(mockSubject(true, local, header('alice'))).toBe('alice')
    expect(mockSubject(false, local, header('alice'))).toBeNull()
    expect(mockSubject(true, new URL('https://x.workers.dev/api/me'), header('alice'))).toBeNull()
    expect(mockSubject(true, local, new Headers())).toBeNull()
  })

  it('turns a malformed subject into one that can never match', () => {
    expect(mockSubject(true, local, header('Alice; DROP'))).toBe('')
  })
})
