import { Hono, type Context } from 'hono'
import { routePath } from 'hono/route'

import { requireUser, type ApiEnv, type AuthDeps } from './auth/middleware'
import { sharedKeySource } from './auth/jwks'
import { createDb } from './db/client'
import { parseServerConfig, type Env } from './env'
import { ApiError, errorResponse } from './http/errors'
import { applyApiHeaders } from './http/headers'
import { errorReturnsToApp, returnsToApp, returnToApp } from './http/return-to-app'
import { isCrossSiteBlocked } from './http/same-origin'
import { logEvent } from './log'
import { deviceRoutes } from './routes/devices'
import { libraryRoutes } from './routes/libraries'
import { meRoutes } from './routes/me'
import { scanRoutes, type AiRunner } from './routes/scan'
import { freshSyncRoutes, syncRoutes } from './routes/sync'

export interface AppDeps extends AuthDeps {
  readonly ai?: AiRunner
}

/** The last matched route pattern (for example `/api/libraries/:libraryId`), never the raw URL. */
function routeOf(c: Context): string {
  const route = routePath(c, -1)
  return route === '' || route.endsWith('*') ? 'unmatched' : route
}

function api(deps: AppDeps, fresh: boolean): Hono<ApiEnv> {
  const app = new Hono<ApiEnv>()

  app.use('*', async (c, next) => {
    const parsed = parseServerConfig(c.env)
    if (!parsed.ok) throw new ApiError('SERVER_MISCONFIGURED')
    c.set('config', parsed.config)
    await next()
  })

  app.use('*', async (c, next) => {
    if (isCrossSiteBlocked(c.req.method, new URL(c.req.url), c.req.raw.headers)) {
      throw new ApiError('CROSS_SITE_REQUEST')
    }
    await next()
  })

  app.use('*', async (c, next) => {
    c.set('db', createDb(c.env.DB))
    await next()
  })

  app.use('*', requireUser(deps))

  app.route('/me', meRoutes)
  app.route('/libraries', libraryRoutes)
  app.route('/devices', deviceRoutes(deps.now))
  app.route('/scan', scanRoutes(deps.ai))
  app.route('/sync', fresh ? freshSyncRoutes(deps.now) : syncRoutes(deps.now))
  return app
}

/**
 * The Worker (PLAN.md §6). Every response carries the API headers; any path that reaches the
 * Worker outside the API (for example `/cdn-cgi/*` locally) is a JSON 404, never `index.html`.
 */
export function createApp(
  overrides: Partial<AppDeps> = {},
  fresh = false,
): Hono<{ Bindings: Env }> {
  const deps: AppDeps = {
    keySourceFor: overrides.keySourceFor ?? sharedKeySource,
    now: overrides.now ?? (() => Date.now()),
    ...(overrides.ai !== undefined ? { ai: overrides.ai } : {}),
  }
  const app = new Hono<{ Bindings: Env }>()

  app.use('*', async (c, next) => {
    await next()
    applyApiHeaders(c.res.headers)
  })

  app.route('/api', api(deps, fresh))

  app.notFound(() => errorResponse('NOT_FOUND'))

  app.onError((error, c) => {
    const code = error instanceof ApiError ? error.code : 'INTERNAL_ERROR'
    // A failed sign-in return still lands in the app, which shows the calm line (A3 §15 C2).
    const response =
      returnsToApp(c.req.raw) && errorReturnsToApp(code) ? returnToApp() : errorResponse(code)
    logEvent({
      code: error instanceof ApiError ? (error.logCode ?? code) : code,
      status: response.status,
      method: c.req.method,
      route: routeOf(c),
    })
    return response
  })

  return app
}
