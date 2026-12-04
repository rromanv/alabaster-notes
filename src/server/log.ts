/** One JSON line per handled error (PLAN.md §9). No tokens, claims, emails, IDs, headers or bodies. */
export interface LogEvent {
  readonly code: string
  readonly status: number
  readonly method: string
  /** The matched route pattern, or `unmatched`; never the raw URL. */
  readonly route: string
}

export function logEvent(event: LogEvent): void {
  console.log(
    JSON.stringify({
      code: event.code,
      status: event.status,
      method: event.method,
      route: event.route,
    }),
  )
}
