/** Matches the dynamic-import failures Chromium, WebKit and Gecko report. */
const CHUNK_LOAD_FAILURE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i

/**
 * A missing or unreachable app file, as opposed to a module that loaded and then threw. Only the
 * first means "Reload to try again"; neither is a storage failure (MR PLAN-MIDREVIEW.md W1).
 */
export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_FAILURE.test(error.message)
}
