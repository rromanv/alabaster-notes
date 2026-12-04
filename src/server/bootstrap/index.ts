/**
 * Deny-all Worker used only for the first deploy of each Worker name (PLAN.md §4, §12 B).
 * It has no assets and no bindings, so the moment before Access is attached exposes nothing.
 * Only the default export may live here: workerd treats named exports as entrypoints.
 */
import { bootstrapResponse } from './response'

export default {
  /** Every method and path gets the same answer; the request is never read. */
  fetch(): Response {
    return bootstrapResponse()
  },
} satisfies ExportedHandler
