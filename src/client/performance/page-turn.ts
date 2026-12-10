export const DEFAULT_PAGE_OVERLAP = 0.15
export const DEFAULT_PEDAL_DEBOUNCE_MS = 180

export interface LineBound {
  readonly top: number
  readonly bottom: number
}

export interface PageTurnInput {
  readonly scrollTop: number
  readonly scrollHeight: number
  readonly clientHeight: number
  readonly direction: -1 | 1
  readonly lineBounds?: readonly LineBound[]
  readonly overlapRatio?: number
  readonly topPadding?: number
}

export interface PageTurnResult {
  readonly targetTop: number
  readonly moved: boolean
}

/**
 * Computes the next scroll position for a 15%-overlap page turn without splitting chord/lyric
 * lines or skipping content on Page Up.
 */
export function computePageTurnTarget(input: PageTurnInput): PageTurnResult {
  const maxScrollTop = Math.max(0, Math.round(input.scrollHeight - input.clientHeight))
  const current = Math.max(0, Math.min(maxScrollTop, Math.round(input.scrollTop)))
  if (maxScrollTop === 0 || input.clientHeight <= 0) {
    return { targetTop: current, moved: false }
  }

  const overlapRatio = input.overlapRatio ?? DEFAULT_PAGE_OVERLAP
  const topPadding = input.topPadding ?? 8
  const minOverlapPx = Math.min(
    Math.max(0, Math.floor(input.clientHeight) - 1),
    Math.round(input.clientHeight * overlapRatio),
  )
  const step = Math.max(
    1,
    Math.min(
      Math.max(1, Math.floor(input.clientHeight) - minOverlapPx),
      Math.round(input.clientHeight * (1 - overlapRatio)),
    ),
  )

  const rawTarget = Math.max(0, Math.min(maxScrollTop, current + input.direction * step))
  if (rawTarget === current) {
    return { targetTop: current, moved: false }
  }

  let targetTop = rawTarget
  const lines = input.lineBounds
  if (lines !== undefined && lines.length > 0 && rawTarget > 0 && rawTarget < maxScrollTop) {
    const straddling = lines.find((line) => line.top < rawTarget && line.bottom > rawTarget)
    if (straddling !== undefined) {
      if (input.direction === 1) {
        const minProgress = Math.max(1, Math.round(step * 0.5))
        const snapped = Math.max(0, Math.round(straddling.top - topPadding))
        if (snapped >= current + minProgress && snapped < rawTarget) {
          targetTop = snapped
        }
      } else {
        // Snap downward on Page Up so visual overlap only grows and no lines above `current` are skipped.
        const nextLine = lines.find((line) => line.top >= rawTarget)
        if (nextLine !== undefined) {
          const minProgress = Math.max(1, Math.round(step * 0.35))
          const minAllowedTop = Math.max(0, current - input.clientHeight + minOverlapPx)
          const snapped = Math.min(maxScrollTop, Math.round(nextLine.top - topPadding))
          if (snapped >= minAllowedTop && snapped <= current - minProgress && snapped > rawTarget) {
            targetTop = snapped
          }
        }
      }
    }
  }

  targetTop = Math.max(0, Math.min(maxScrollTop, targetTop))
  return { targetTop, moved: targetTop !== current }
}

/**
 * Measures visual line bounds inside a chart scroll container, grouping wrapped lyric units by
 * visual row so multi-line paragraphs snap cleanly to individual lines.
 */
export function measureLineBounds(container: HTMLElement): LineBound[] {
  const containerRect = container.getBoundingClientRect()
  const offset = container.scrollTop - containerRect.top
  const bounds: LineBound[] = []

  const nodes = container.querySelectorAll<HTMLElement>(
    '[data-testid="chart-section-card"] > h3, [data-testid="chart-lyrics"]',
  )

  for (const node of nodes) {
    if (node.getAttribute('data-testid') === 'chart-lyrics') {
      const units = node.querySelectorAll<HTMLElement>('[data-testid="chart-unit"]')
      if (units.length > 0) {
        let rowTop: number | null = null
        let rowBottom = 0
        for (const unit of units) {
          const rect = unit.getBoundingClientRect()
          if (rect.height <= 0) continue
          const top = rect.top + offset
          const bottom = rect.bottom + offset
          if (rowTop === null) {
            rowTop = top
            rowBottom = bottom
          } else if (Math.abs(top - rowTop) <= 8) {
            rowTop = Math.min(rowTop, top)
            rowBottom = Math.max(rowBottom, bottom)
          } else {
            bounds.push({ top: rowTop, bottom: rowBottom })
            rowTop = top
            rowBottom = bottom
          }
        }
        if (rowTop !== null) {
          bounds.push({ top: rowTop, bottom: rowBottom })
        }
        continue
      }
    }

    const rect = node.getBoundingClientRect()
    if (rect.height > 0) {
      bounds.push({ top: rect.top + offset, bottom: rect.bottom + offset })
    }
  }

  bounds.sort((a, b) => a.top - b.top)
  return bounds
}

export type PedalGateDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly reason: 'repeat' | 'debounce' }

export interface PedalGate {
  allow(repeat: boolean): PedalGateDecision
  reset(): void
}

/** Suppresses OS key-repeat (`event.repeat`) and Bluetooth switch bounce within `debounceMs`. */
export function createPedalGate(
  options: { readonly debounceMs?: number; readonly now?: () => number } = {},
): PedalGate {
  const debounceMs = options.debounceMs ?? DEFAULT_PEDAL_DEBOUNCE_MS
  const now = options.now ?? (() => Date.now())
  let lastAcceptedAt: number | null = null

  return {
    allow(repeat: boolean): PedalGateDecision {
      if (repeat) return { allowed: false, reason: 'repeat' }
      const current = now()
      if (lastAcceptedAt !== null && current - lastAcceptedAt < debounceMs) {
        return { allowed: false, reason: 'debounce' }
      }
      lastAcceptedAt = current
      return { allowed: true }
    },
    reset(): void {
      lastAcceptedAt = null
    },
  }
}
