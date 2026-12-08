/**
 * Horizontal touch-swipe navigation for Performance Mode (C1 PLAN.md §4, PERF-04).
 * Ignores multi-touch, interactive controls, and gestures starting inside horizontally scrollable
 * elements (such as `<pre>` tab blocks), and requires horizontal dominance so vertical scrolling
 * is never hijacked.
 */
export interface SwipeHandlers {
  readonly onTouchStart: (event: TouchEvent) => void
  readonly onTouchMove: (event: TouchEvent) => void
  readonly onTouchEnd: (event: TouchEvent) => void
  readonly onTouchCancel: () => void
}

export interface SwipeOptions {
  readonly enabled: () => boolean
  readonly onPrevious: () => void
  readonly onNext: () => void
  readonly thresholdPx?: number
  readonly dominanceRatio?: number
}

const INTERACTIVE_SELECTOR = 'button, a, input, select, textarea, [role="dialog"], [role="slider"]'

function resolveElement(node: EventTarget | null): Element | null {
  if (typeof Element !== 'undefined' && node instanceof Element) return node
  if (typeof Node !== 'undefined' && node instanceof Node) return node.parentElement
  return null
}

function hasTextSelection(): boolean {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false
  const selection = window.getSelection()
  return selection !== null && !selection.isCollapsed
}

function insideInteractiveOrScrollable(
  target: EventTarget | null,
  boundary: EventTarget | null,
): boolean {
  const el = resolveElement(target)
  if (el === null) return false
  if (el.closest(INTERACTIVE_SELECTOR) !== null) return true
  let node: Element | null = el
  while (node !== null && node !== boundary) {
    if (node.tagName === 'PRE' && node.scrollWidth > node.clientWidth + 1) return true
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflowX =
        typeof getComputedStyle === 'function' ? getComputedStyle(node).overflowX : ''
      if (overflowX === 'auto' || overflowX === 'scroll') return true
    }
    node = node.parentElement
  }
  return false
}

export function createSwipeHandler(options: SwipeOptions): SwipeHandlers {
  const threshold = options.thresholdPx ?? 72
  const dominance = options.dominanceRatio ?? 1.7

  let tracking = false
  let startX = 0
  let startY = 0
  let lastX = 0
  let lastY = 0

  const reset = (): void => {
    tracking = false
  }

  return {
    onTouchStart(event: TouchEvent): void {
      if (!options.enabled() || event.touches.length !== 1 || hasTextSelection()) {
        reset()
        return
      }
      if (insideInteractiveOrScrollable(event.target, event.currentTarget)) {
        reset()
        return
      }
      const touch = event.touches[0]
      if (touch === undefined) return
      tracking = true
      startX = touch.clientX
      startY = touch.clientY
      lastX = startX
      lastY = startY
    },
    onTouchMove(event: TouchEvent): void {
      if (!tracking) return
      if (event.touches.length !== 1) {
        reset()
        return
      }
      const touch = event.touches[0]
      if (touch === undefined) return
      lastX = touch.clientX
      lastY = touch.clientY
    },
    onTouchEnd(event: TouchEvent): void {
      if (!tracking) return
      tracking = false
      if (!options.enabled() || hasTextSelection()) return
      const changed = event.changedTouches[0]
      const endX = changed?.clientX ?? lastX
      const endY = changed?.clientY ?? lastY
      const dx = endX - startX
      const dy = endY - startY
      if (Math.abs(dx) < threshold) return
      if (Math.abs(dx) <= Math.abs(dy) * dominance) return
      if (dx < 0) options.onNext()
      else options.onPrevious()
    },
    onTouchCancel: reset,
  }
}
