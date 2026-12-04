import { describe, expect, it } from 'vitest'

import bootstrap from '../../../src/server/bootstrap/index'
import { bootstrapResponse, BOOTSTRAP_BODY } from '../../../src/server/bootstrap/response'
import { buildSql } from '../../../scripts/user-admin'
import { LibraryResponseSchema } from '../../../src/shared/api/library'
import { MeResponseSchema } from '../../../src/shared/api/me'
import { ERROR_CODES, ERRORS, ErrorEnvelopeSchema } from '../../../src/shared/errors'
import { IdSchema } from '../../../src/shared/ids'
import { EXPECTED_STATUS } from '../../worker/support/statuses'

const ID = '10000000-0000-4000-8000-000000000001'

describe('shared schemas', () => {
  it('IdSchema accepts lowercase UUIDs only', () => {
    expect(IdSchema.safeParse(ID).success).toBe(true)
    expect(IdSchema.safeParse('abcdef00-0000-4000-8000-00000000abcd').success).toBe(true)
    expect(IdSchema.safeParse('ABCDEF00-0000-4000-8000-00000000ABCD').success).toBe(false)
    expect(IdSchema.safeParse('not-a-uuid').success).toBe(false)
  })

  it('every error code has the contract status and a message', () => {
    expect([...ERROR_CODES].sort()).toEqual(Object.keys(EXPECTED_STATUS).sort())
    for (const code of ERROR_CODES) {
      expect(ERRORS[code].status, code).toBe(EXPECTED_STATUS[code])
      expect(ERRORS[code].message.length).toBeGreaterThan(0)
    }
  })

  it('ErrorEnvelopeSchema accepts known codes and rejects unknown ones and extra keys', () => {
    expect(
      ErrorEnvelopeSchema.safeParse({ error: { code: 'AUTH_REQUIRED', message: 'x' } }).success,
    ).toBe(true)
    expect(ErrorEnvelopeSchema.safeParse({ error: { code: 'NOPE', message: 'x' } }).success).toBe(
      false,
    )
    expect(
      ErrorEnvelopeSchema.safeParse({ error: { code: 'AUTH_REQUIRED', message: 'x', stack: 'y' } })
        .success,
    ).toBe(false)
  })

  it('MeResponseSchema and LibraryResponseSchema accept good shapes and reject bad ones', () => {
    const me = { user: { id: ID, email: 'a@example.test' }, libraries: [{ id: ID, name: 'Songs' }] }
    expect(MeResponseSchema.safeParse(me).success).toBe(true)
    expect(MeResponseSchema.safeParse({ ...me, user: { ...me.user, email: 'nope' } }).success).toBe(
      false,
    )
    expect(MeResponseSchema.safeParse({ ...me, libraries: [{ id: ID, name: '' }] }).success).toBe(
      false,
    )
    const library = { library: { id: ID, name: 'Songs', createdAt: 1 } }
    expect(LibraryResponseSchema.safeParse(library).success).toBe(true)
    expect(LibraryResponseSchema.safeParse({ library: { id: ID, name: 'Songs' } }).success).toBe(
      false,
    )
  })
})

describe('scripts/user-admin.ts', () => {
  let counter = 0
  const options = (extra: Partial<Parameters<typeof buildSql>[1]> = {}) => ({
    email: 'Owner@Example.com ',
    now: 1_700_000_000_000,
    uuid: () => `00000000-0000-4000-8000-${String(++counter).padStart(12, '0')}`,
    ...extra,
  })

  it('provisions one user and one library with fresh IDs and a lowercase email', () => {
    const sql = buildSql('provision', options({ libraryName: "Rafa's songs" }))
    expect(sql).toContain("'owner@example.com', 'active'")
    expect(sql).toContain("'Rafa''s songs'")
    expect(sql.match(/^INSERT/gm)).toHaveLength(2)
  })

  it('disables, enables and unlinks by email', () => {
    expect(buildSql('disable', options())).toContain("SET status = 'disabled'")
    expect(buildSql('enable', options())).toContain("SET status = 'active'")
    expect(buildSql('unlink', options())).toContain("issuer LIKE 'https://%.cloudflareaccess.com'")
  })

  it.each([
    ['invalid email', { email: 'not-an-email' }],
    ['quote in email', { email: "x'y@example.com" }],
    ['control character', { email: 'a\u0007@example.com' }],
  ])('rejects %s', (_name, extra) => {
    expect(() => buildSql('disable', options(extra))).toThrow()
  })

  it('rejects bad library names and unknown commands', () => {
    expect(() => buildSql('provision', options({ libraryName: '' }))).toThrow()
    expect(() => buildSql('provision', options({ libraryName: 'x'.repeat(121) }))).toThrow()
    expect(() => buildSql('provision', options({ libraryName: 'a\nb' }))).toThrow()
    expect(() => buildSql('drop', options())).toThrow(/Unknown command/)
  })
})

describe('bootstrap Worker response (PLAN.md §4)', () => {
  it('is a 403 no-store plain-text refusal', async () => {
    const response = bootstrap.fetch()
    expect(response.status).toBe(403)
    expect(response.headers.get('Cache-Control')).toBe('no-store')
    expect(await response.text()).toBe(BOOTSTRAP_BODY)
    expect(bootstrapResponse().status).toBe(403)
  })
})
