import { drizzle, type DrizzleD1Database } from 'drizzle-orm/d1'

import { ApiError } from '../http/errors'
import * as schema from './schema'

/** The Drizzle database plus its D1 binding (`$client`), for D1-native batches. */
export type Db = DrizzleD1Database<typeof schema> & { readonly $client: D1Database }

export function createDb(d1: D1Database): Db {
  return drizzle(d1, { schema })
}

/**
 * Runs one database call. A thrown D1 error (outage, quota, timeout) becomes a retryable
 * `503 SERVICE_UNAVAILABLE` (PLAN.md §6). Wrap only the database call itself, so a bug in
 * route code still surfaces as `500 INTERNAL_ERROR`.
 */
export async function d1<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call()
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError('SERVICE_UNAVAILABLE', 'D1_ERROR')
  }
}
