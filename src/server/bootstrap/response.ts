/**
 * The bootstrap Worker's only answer (PLAN.md §4, §12 B). Kept out of the entry module because
 * workerd treats every named export of a module Worker as an entrypoint.
 */
export const BOOTSTRAP_BODY = 'Not available.'

export function bootstrapResponse(): Response {
  return new Response(BOOTSTRAP_BODY, {
    status: 403,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
