import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  shallowRef,
  watch,
  type ComputedRef,
  type Ref,
  type ShallowRef,
} from 'vue'

import type { PerfFontSize, PerfLineSpacing } from '@/db/library/preferences'

import {
  estimateMeasuredBlocks,
  paginateChartSheets,
  type MeasuredSheetBlock,
  type SheetPaginationResult,
  type SheetRenderBlock,
} from './sheet-paginate'

export const TWO_COLUMN_MIN_WIDTH = 640
export const SHEET_COLUMN_GAP = 16

const FALLBACK_VIEWPORT_WIDTH = 960
const FALLBACK_SHEET_HEIGHT = 560

const SECTION_GAP_PX: Readonly<Record<PerfLineSpacing, number>> = {
  compact: 12,
  normal: 16,
  relaxed: 20,
}

export interface UseSheetPaginationOptions {
  readonly viewportEl: Readonly<Ref<HTMLElement | null>>
  readonly probeEl: Readonly<Ref<HTMLElement | null>>
  readonly leadInEl: Readonly<Ref<HTMLElement | null>>
  readonly hasLeadIn: ComputedRef<boolean>
  readonly blocks: ComputedRef<readonly SheetRenderBlock[]>
  readonly fontSize: ComputedRef<PerfFontSize>
  readonly lineSpacing: ComputedRef<PerfLineSpacing>
  /** Reactive key capturing any display change that alters line wrapping (notation, chords-only, etc.). */
  readonly displayKey: ComputedRef<string>
}

export interface UseSheetPaginationReturn {
  readonly columnCount: ComputedRef<1 | 2>
  readonly columnWidthPx: ComputedRef<number>
  readonly result: ShallowRef<SheetPaginationResult>
  readonly measured: Readonly<Ref<boolean>>
  readonly remeasure: () => void
}

function readMeasuredBlocks(
  probeRoot: HTMLElement | null,
  blocks: readonly SheetRenderBlock[],
  fontSize: PerfFontSize,
  lineSpacing: PerfLineSpacing,
): MeasuredSheetBlock[] | null {
  if (probeRoot === null) return null
  const blockEls = probeRoot.querySelectorAll<HTMLElement>(':scope > [data-probe-block]')
  if (blockEls.length !== blocks.length) return null

  let anyNonZero = false
  const measured: MeasuredSheetBlock[] = []

  for (let i = 0; i < blocks.length; i += 1) {
    const rb = blocks[i]
    const el = blockEls[i]
    if (rb === undefined || el === undefined) return null

    const totalHeight = Math.ceil(el.getBoundingClientRect().height)
    if (totalHeight > 0) anyNonZero = true

    const isCard = rb.label !== null && rb.tone !== null && rb.block.setup !== true
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(el) : null
    const padTop = style ? parseFloat(style.paddingTop) || 0 : 12
    const padBottom = style ? parseFloat(style.paddingBottom) || 0 : 12
    const borderTop = style ? parseFloat(style.borderTopWidth) || 0 : isCard ? 1 : 0
    const borderBottom = style ? parseFloat(style.borderBottomWidth) || 0 : isCard ? 1 : 0

    const headerEl = el.querySelector<HTMLElement>(':scope > [data-probe-header]')
    let headerHeight = 0
    if (headerEl !== null) {
      const hStyle = typeof getComputedStyle === 'function' ? getComputedStyle(headerEl) : null
      const mb = hStyle ? parseFloat(hStyle.marginBottom) || 0 : 0
      headerHeight = Math.ceil(headerEl.getBoundingClientRect().height + mb)
    }

    const lineEls = el.querySelectorAll<HTMLElement>(':scope > [data-probe-line]')
    const lineHeights: number[] = []
    for (let l = 0; l < rb.block.lines.length; l += 1) {
      const lineEl = lineEls[l]
      const h = lineEl ? Math.ceil(lineEl.getBoundingClientRect().height) : 0
      if (h > 0) anyNonZero = true
      lineHeights.push(h)
    }

    measured.push({
      totalHeight,
      headerHeight,
      topPad: Math.ceil(padTop + borderTop),
      bottomPad: Math.ceil(padBottom + borderBottom),
      contTopPad: isCard ? Math.ceil(Math.min(padTop, 8)) : 0,
      contBottomPad: isCard ? Math.ceil(Math.min(padBottom, 8)) : 0,
      lineGap: 4,
      lineHeights,
    })
  }

  if (!anyNonZero && blocks.length > 0) {
    return estimateMeasuredBlocks(blocks, { fontSize, lineSpacing })
  }
  return measured
}

/**
 * Observes the reading surface dimensions and measures block/line heights at the exact rendered
 * column width so `paginateChartSheets` produces zero-overflow sheets across every viewport and zoom.
 */
export function useSheetPagination(options: UseSheetPaginationOptions): UseSheetPaginationReturn {
  const viewportWidth = ref(FALLBACK_VIEWPORT_WIDTH)
  const viewportHeight = ref(FALLBACK_SHEET_HEIGHT)
  const leadInHeight = ref(0)
  const measured = ref(false)

  // Use 2 columns only when wide enough AND each column fits comfortable chord+lyric measure (~18em).
  const columnCount = computed<1 | 2>(() => {
    if (viewportWidth.value < TWO_COLUMN_MIN_WIDTH) return 1
    const halfWidth = Math.floor((viewportWidth.value - SHEET_COLUMN_GAP) / 2)
    const minColForFont = Math.max(300, Math.round(options.fontSize.value * 18))
    return halfWidth >= minColForFont ? 2 : 1
  })

  const columnWidthPx = computed(() => {
    const w = Math.max(240, viewportWidth.value)
    return columnCount.value === 2
      ? Math.max(200, Math.floor((w - SHEET_COLUMN_GAP) / 2))
      : Math.floor(w)
  })

  const buildFallbackResult = (): SheetPaginationResult => {
    const blocks = options.blocks.value
    const estimated = estimateMeasuredBlocks(blocks, {
      fontSize: options.fontSize.value,
      lineSpacing: options.lineSpacing.value,
    })
    const baseHeight = Math.max(220, viewportHeight.value)
    const firstHeight = Math.max(160, baseHeight - leadInHeight.value)
    return paginateChartSheets({
      blocks,
      measurements: estimated,
      columnCount: columnCount.value,
      firstSheetHeight: firstHeight,
      subsequentSheetHeight: baseHeight,
      sectionGap: SECTION_GAP_PX[options.lineSpacing.value],
    })
  }

  const result = shallowRef<SheetPaginationResult>(buildFallbackResult())

  let rafId: number | null = null
  let unmounted = false

  function measureNow(): void {
    if (unmounted) return
    const vp = options.viewportEl.value
    if (vp !== null) {
      const rect = vp.getBoundingClientRect()
      if (rect.width > 0) viewportWidth.value = Math.floor(rect.width)
      if (rect.height > 0) viewportHeight.value = Math.floor(rect.height)
    }

    const leadEl = options.leadInEl.value
    if (!options.hasLeadIn.value) {
      leadInHeight.value = 0
    } else if (leadEl !== null) {
      leadInHeight.value = Math.ceil(leadEl.getBoundingClientRect().height)
    }

    const blocks = options.blocks.value
    const measuredBlocks =
      readMeasuredBlocks(
        options.probeEl.value,
        blocks,
        options.fontSize.value,
        options.lineSpacing.value,
      ) ??
      estimateMeasuredBlocks(blocks, {
        fontSize: options.fontSize.value,
        lineSpacing: options.lineSpacing.value,
      })

    const baseHeight = Math.max(48, viewportHeight.value - 8)
    const firstHeight = Math.max(
      48,
      baseHeight - (leadInHeight.value > 0 ? leadInHeight.value + 12 : 0),
    )

    result.value = paginateChartSheets({
      blocks,
      measurements: measuredBlocks,
      columnCount: columnCount.value,
      firstSheetHeight: firstHeight,
      subsequentSheetHeight: baseHeight,
      sectionGap: SECTION_GAP_PX[options.lineSpacing.value],
    })
    measured.value = true
  }

  function scheduleMeasure(): void {
    if (unmounted) return
    if (typeof requestAnimationFrame !== 'function') {
      void nextTick(measureNow)
      return
    }
    if (rafId !== null) cancelAnimationFrame(rafId)
    rafId = requestAnimationFrame(() => {
      rafId = null
      measureNow()
    })
  }

  // Re-measure whenever content, typography, or column width changes.
  watch(
    [options.blocks, options.fontSize, options.lineSpacing, options.displayKey, columnWidthPx],
    () => {
      void nextTick(scheduleMeasure)
    },
    { immediate: true },
  )

  let resizeObserver: ResizeObserver | null = null

  function bindObservers(): void {
    resizeObserver?.disconnect()
    resizeObserver = null
    if (typeof ResizeObserver === 'undefined') return
    resizeObserver = new ResizeObserver(() => {
      scheduleMeasure()
    })
    if (options.viewportEl.value !== null) resizeObserver.observe(options.viewportEl.value)
    if (options.leadInEl.value !== null) resizeObserver.observe(options.leadInEl.value)
  }

  watch([options.viewportEl, options.leadInEl], () => {
    bindObservers()
    void nextTick(scheduleMeasure)
  })

  onMounted(() => {
    bindObservers()
    void nextTick(measureNow)
    if (typeof document !== 'undefined' && 'fonts' in document) {
      void document.fonts.ready.then(() => {
        if (!unmounted) scheduleMeasure()
      })
    }
  })

  onBeforeUnmount(() => {
    unmounted = true
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId)
    }
    resizeObserver?.disconnect()
    resizeObserver = null
  })

  return {
    columnCount,
    columnWidthPx,
    result,
    measured,
    remeasure: scheduleMeasure,
  }
}
