import { Hono } from 'hono'

import type { LibraryResponse } from '../../shared/api/library'
import type { ApiEnv } from '../auth/middleware'
import { requireOwnedLibrary } from '../authz/library'

export const libraryRoutes = new Hono<ApiEnv>().get('/:libraryId', async (c) => {
  const library = await requireOwnedLibrary(c.var.db, c.var.user.id, c.req.param('libraryId'))
  const body: LibraryResponse = { library }
  return c.json(body)
})
