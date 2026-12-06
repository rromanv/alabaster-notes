import type { MiddlewareHandler } from 'hono'

import type { Env, ServerConfig } from '../env'
import type { Db } from '../db/client'
import { ApiError } from '../http/errors'
import { mayLink } from '../http/same-origin'
import { ACCESS_JWT_HEADER, verifyAccessJwt } from './access-jwt'
import type { KeySource } from './jwks'
import { MOCK_ISSUER, mockSubject } from './mock'
import { resolveUser, type AuthUser } from './resolve-user'

export interface ApiVariables {
  config: ServerConfig
  db: Db
  user: AuthUser
}

export type ApiEnv = { Bindings: Env; Variables: ApiVariables }

export interface AuthDeps {
  readonly keySourceFor: (teamDomain: string) => KeySource
  readonly now: () => number
}

/** The only route that may write the identity link (PLAN.md §5.4 step 3, §17 B11). */
const LINK_PATH = '/api/me'

/**
 * Exactly one identity source per request (PLAN.md §5.2): the mock header, only when mock auth
 * is on and the request is to a loopback host; otherwise the verified Access JWT. No other
 * identity-looking header is ever read.
 */
export function requireUser(deps: AuthDeps): MiddlewareHandler<ApiEnv> {
  return async (c, next) => {
    const { config, db } = c.var
    const url = new URL(c.req.url)

    const subject = mockSubject(config.mockAuth, url, c.req.raw.headers)
    if (subject !== null) {
      c.set(
        'user',
        await resolveUser(
          db,
          { kind: 'mock', issuer: MOCK_ISSUER, subject },
          {
            allowLink: false,
            now: deps.now(),
          },
        ),
      )
      await next()
      return
    }

    const verified = await verifyAccessJwt(
      c.req.header(ACCESS_JWT_HEADER),
      deps.keySourceFor(config.access.teamDomain),
      config.access,
      deps.now,
    )
    if (!verified.ok) throw new ApiError(verified.code)

    const allowLink = url.pathname === LINK_PATH && mayLink(c.req.method, url, c.req.raw.headers)
    c.set(
      'user',
      await resolveUser(
        db,
        { kind: 'jwt', ...verified.identity },
        {
          allowLink,
          now: deps.now(),
        },
      ),
    )
    await next()
  }
}
