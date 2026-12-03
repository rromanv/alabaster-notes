/**
 * Paths the worker never answers: they always go to the network (PLAN.md §7.3).
 * Matched on the pathname only, so `/api?x=1` is reserved and `/apix` is not.
 */
export const RESERVED = /^\/(?:api|cdn-cgi)(?:\/|$)/

export function isReservedPath(pathname: string): boolean {
  return RESERVED.test(pathname)
}
