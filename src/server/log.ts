/** One JSON line per handled error (PLAN.md §9). No tokens, claims, emails, IDs, headers or bodies. */
export interface LogEvent {
  readonly code: string
  readonly status: number
  readonly method: string
  /** The matched route pattern, or `unmatched`; never the raw URL. */
  readonly route: string
}

export function logEvent(event: LogEvent): void {
  const line = JSON.stringify({
    code: event.code,
    status: event.status,
    method: event.method,
    route: event.route,
  })
  // Server faults go to the error stream, so Workers Logs can filter them (MR F35).
  if (event.status >= 500) console.error(line)
  else console.log(line)
}
