/**
 * Route focus (PLAN.md §10, MR F9). After an in-app navigation, focus moves to the new screen's
 * heading. Some headings render only once their song is read, so the request waits for them, but
 * not for long and never against the musician: it ends on the next navigation, on any focus
 * change in the page, or after two seconds.
 */
const WAIT_MS = 2000

let pending: { readonly path: string; readonly until: number } | null = null
let clearOnFocus: (() => void) | null = null

function clear(): void {
  pending = null
  clearOnFocus?.()
  clearOnFocus = null
}

export function requestHeadingFocus(path: string, doc: Document = document): void {
  clear()
  pending = { path, until: performance.now() + WAIT_MS }
  const onFocusIn = (): void => {
    clear()
  }
  doc.addEventListener('focusin', onFocusIn, { once: true })
  clearOnFocus = () => {
    doc.removeEventListener('focusin', onFocusIn)
  }
}

/** Focuses `heading` if a request for `path` is still waiting; true when it did. */
export function focusHeading(heading: HTMLElement | null, path: string): boolean {
  if (heading === null || pending === null || pending.path !== path) return false
  const expired = performance.now() > pending.until
  clear()
  if (expired) return false
  heading.focus({ preventScroll: true })
  return true
}
