/**
 * Bounded retries (A3 PLAN.md §4.1, C3 AM14; AGENTS.md "HTTP Error Envelope"): at most three
 * attempts per run, full jitter over an exponential cap, or the server's Retry-After. A Retry-After
 * longer than a minute ends the run and persists `nextRetryAt`; once that cooldown elapses, the
 * next trigger (online, visible, Sync Now, or Try Again) resumes.
 */
export const MAX_ATTEMPTS = 3
const BASE_MS = 1_000
const CAP_MS = 30_000
const LONGEST_WAIT_MS = 60_000

/** The wait before attempt `attempt + 1`, or null to stop retrying in this run. */
export function retryDelay(
  attempt: number,
  retryAfterMs: number | null,
  random: () => number,
): number | null {
  if (attempt + 1 >= MAX_ATTEMPTS) return null
  if (retryAfterMs !== null) return retryAfterMs > LONGEST_WAIT_MS ? null : retryAfterMs
  return Math.floor(random() * Math.min(CAP_MS, BASE_MS * 2 ** attempt))
}
