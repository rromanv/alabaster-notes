import type { PerfFontSize, PerfLineSpacing } from '@/db/library/preferences'
import {
  buildSongMap,
  expandDisplaySections,
  sectionHeading,
  sectionTone,
  type DisplaySection,
  type SectionTone,
} from '@/library/section-map'
import type { LayoutBlock, LayoutLine } from '@/music'

/**
 * Pure, DOM-free multi-column sheet pagination engine for Performance Mode.
 * Packs expanded chart sections top-to-bottom across columns (2 columns on wide viewports,
 * 1 column on narrow phones) and sheets without vertical scrolling, splitting tall sections
 * across column or sheet boundaries with explicit continuation flags for open borders.
 */

export interface SheetRenderBlock {
  readonly blockIndex: number
  readonly block: DisplaySection<LayoutLine>
  readonly label: string | null
  readonly shortCode: string | null
  readonly tone: SectionTone | null
}

export interface MeasuredSheetBlock {
  readonly totalHeight: number
  readonly headerHeight: number
  readonly topPad: number
  readonly bottomPad: number
  readonly contTopPad: number
  readonly contBottomPad: number
  readonly lineGap: number
  readonly lineHeights: readonly number[]
}

export interface SheetSectionFragment {
  readonly blockIndex: number
  readonly fragmentIndex: number
  readonly block: DisplaySection<LayoutLine>
  readonly label: string | null
  readonly shortCode: string | null
  readonly tone: SectionTone | null
  readonly lines: readonly LayoutLine[]
  readonly continuesFromPrev: boolean
  readonly continuesToNext: boolean
}

export interface SheetPage {
  readonly index: number
  readonly columns: readonly (readonly SheetSectionFragment[])[]
}

export interface SheetPaginationInput {
  readonly blocks: readonly SheetRenderBlock[]
  readonly measurements: readonly MeasuredSheetBlock[]
  readonly columnCount: 1 | 2
  readonly firstSheetHeight: number
  readonly subsequentSheetHeight: number
  readonly sectionGap: number
}

export interface SheetPaginationResult {
  readonly sheets: readonly SheetPage[]
  /** Maps named section `blockIndex` to the first sheet index where that section starts. */
  readonly sectionToSheet: ReadonlyMap<number, number>
  /** Ordered unique named section `blockIndex`es visible on each sheet. */
  readonly sheetSections: readonly (readonly number[])[]
}

/** Expands chart blocks identically to `ChartView` and attaches Song Map short codes. */
export function buildSheetRenderBlocks(blocks: readonly LayoutBlock[]): SheetRenderBlock[] {
  const expanded = expandDisplaySections(blocks)
  const mapEntries = buildSongMap(expanded)
  const shortCodes = new Map<number, string>()
  for (const entry of mapEntries) {
    shortCodes.set(entry.blockIndex, entry.shortCode)
  }

  return expanded.map((block, blockIndex) => {
    const label = sectionHeading(block)
    return {
      blockIndex,
      block,
      label,
      shortCode: shortCodes.get(blockIndex) ?? null,
      tone: label === null ? null : sectionTone(block),
    }
  })
}

function lineHeightSum(
  lineHeights: readonly number[],
  start: number,
  end: number,
  lineGap: number,
): number {
  if (end <= start) return 0
  let sum = 0
  for (let i = start; i < end; i += 1) {
    sum += Math.max(0, lineHeights[i] ?? 0)
  }
  return sum + Math.max(0, end - start - 1) * Math.max(0, lineGap)
}

function hasNonSpacer(lines: readonly LayoutLine[], start: number): boolean {
  for (let i = start; i < lines.length; i += 1) {
    if (lines[i]?.kind !== 'spacer') return true
  }
  return false
}

function lastNonSpacerEnd(lines: readonly LayoutLine[], start: number, end: number): number {
  let trimmed = end
  while (trimmed > start && lines[trimmed - 1]?.kind === 'spacer') {
    trimmed -= 1
  }
  return trimmed
}

function firstNonSpacerIndex(lines: readonly LayoutLine[], start: number): number {
  let idx = start
  while (idx < lines.length && lines[idx]?.kind === 'spacer') {
    idx += 1
  }
  return idx
}

/**
 * Deterministic greedy column & sheet packer.
 * - Never orphans a section header at the bottom of a column without at least one content line.
 * - Trims leading/trailing spacers across split boundaries so continuation cards stay tight.
 * - Always terminates even when a single line exceeds column height.
 */
export function paginateChartSheets(input: SheetPaginationInput): SheetPaginationResult {
  const colCount = input.columnCount === 2 ? 2 : 1
  const firstBudget = Math.max(120, Math.floor(input.firstSheetHeight))
  const nextBudget = Math.max(120, Math.floor(input.subsequentSheetHeight))
  const sectionGap = Math.max(0, input.sectionGap)

  const createColumns = (): SheetSectionFragment[][] => Array.from({ length: colCount }, () => [])

  const mutableSheets: SheetSectionFragment[][][] = [createColumns()]
  let sheetIdx = 0
  let colIdx = 0
  let usedHeight = 0

  const currentCol = (): SheetSectionFragment[] => {
    const sheet = mutableSheets[sheetIdx]
    const col = sheet?.[colIdx]
    if (col === undefined) throw new Error('Invalid sheet column cursor')
    return col
  }

  const budgetForSheet = (idx: number): number => (idx === 0 ? firstBudget : nextBudget)

  const remaining = (): number => {
    const col = currentCol()
    const gap = col.length > 0 ? sectionGap : 0
    return budgetForSheet(sheetIdx) - usedHeight - gap
  }

  const advanceColumn = (): void => {
    colIdx += 1
    if (colIdx >= colCount) {
      mutableSheets.push(createColumns())
      sheetIdx += 1
      colIdx = 0
    }
    usedHeight = 0
  }

  const placeFragment = (fragment: SheetSectionFragment, height: number): void => {
    const col = currentCol()
    if (col.length > 0) usedHeight += sectionGap
    col.push(fragment)
    usedHeight += Math.max(0, height)
  }

  for (let b = 0; b < input.blocks.length; b += 1) {
    const rb = input.blocks[b]
    const measure = input.measurements[b]
    if (rb === undefined || measure === undefined) continue

    const lines = rb.block.lines
    const isCard = rb.label !== null && rb.tone !== null && rb.block.setup !== true

    // Setup banners and empty-body blocks stay intact as single unsplit items.
    if (rb.block.setup === true || lines.length === 0) {
      const h = Math.max(0, measure.totalHeight)
      if (currentCol().length > 0 && h > remaining()) {
        advanceColumn()
      }
      placeFragment(
        {
          blockIndex: rb.blockIndex,
          fragmentIndex: 0,
          block: rb.block,
          label: rb.label,
          shortCode: rb.shortCode,
          tone: rb.tone,
          lines,
          continuesFromPrev: false,
          continuesToNext: false,
        },
        h,
      )
      continue
    }

    // Fast path: entire block fits in the current column without splitting.
    if (measure.totalHeight <= remaining()) {
      placeFragment(
        {
          blockIndex: rb.blockIndex,
          fragmentIndex: 0,
          block: rb.block,
          label: rb.label,
          shortCode: rb.shortCode,
          tone: rb.tone,
          lines,
          continuesFromPrev: false,
          continuesToNext: false,
        },
        measure.totalHeight,
      )
      continue
    }

    // Split or defer block across columns / sheets.
    let cursor = 0
    let fragmentIndex = 0

    while (cursor < lines.length) {
      if (fragmentIndex > 0) {
        cursor = firstNonSpacerIndex(lines, cursor)
        if (cursor >= lines.length) break
      }

      const topInset =
        fragmentIndex === 0
          ? measure.topPad + (isCard ? measure.headerHeight : 0)
          : measure.contTopPad
      const fullRemainingEnd = lastNonSpacerEnd(lines, cursor, lines.length)
      if (fullRemainingEnd <= cursor) break

      // Check if everything remaining fits cleanly as the final (or whole) fragment.
      const restClosedHeight =
        topInset +
        lineHeightSum(measure.lineHeights, cursor, fullRemainingEnd, measure.lineGap) +
        measure.bottomPad

      if (restClosedHeight <= remaining()) {
        placeFragment(
          {
            blockIndex: rb.blockIndex,
            fragmentIndex,
            block: rb.block,
            label: rb.label,
            shortCode: rb.shortCode,
            tone: rb.tone,
            lines: lines.slice(cursor, fullRemainingEnd),
            continuesFromPrev: fragmentIndex > 0,
            continuesToNext: false,
          },
          restClosedHeight,
        )
        break
      }

      // Compute maximum end index that fits with open-bottom continuation padding.
      const avail = remaining()
      const splitOverhead = topInset + measure.contBottomPad
      const firstContent = firstNonSpacerIndex(lines, cursor)

      let fitEnd = cursor
      let runningLinesHeight = 0
      for (let i = cursor; i < fullRemainingEnd; i += 1) {
        const lh = Math.max(0, measure.lineHeights[i] ?? 0)
        const nextLinesHeight = runningLinesHeight + (i > cursor ? measure.lineGap : 0) + lh
        if (splitOverhead + nextLinesHeight <= avail) {
          runningLinesHeight = nextLinesHeight
          fitEnd = i + 1
        } else {
          break
        }
      }

      const trimmedFitEnd = lastNonSpacerEnd(lines, cursor, fitEnd)
      const hasAtLeastOneContentLine = trimmedFitEnd > firstContent

      if (!hasAtLeastOneContentLine) {
        if (currentCol().length > 0) {
          // Do not orphan a header or fail to fit even one content line in a partially used column.
          advanceColumn()
          continue
        }
        // Empty column progress guard: force at least one content line so pagination always terminates.
        const forcedEnd = Math.min(fullRemainingEnd, firstContent + 1)
        const nextCursor = firstNonSpacerIndex(lines, forcedEnd)
        const continues = nextCursor < fullRemainingEnd && hasNonSpacer(lines, nextCursor)
        const forcedHeight =
          topInset +
          lineHeightSum(measure.lineHeights, cursor, forcedEnd, measure.lineGap) +
          (continues ? measure.contBottomPad : measure.bottomPad)
        placeFragment(
          {
            blockIndex: rb.blockIndex,
            fragmentIndex,
            block: rb.block,
            label: rb.label,
            shortCode: rb.shortCode,
            tone: rb.tone,
            lines: lines.slice(cursor, forcedEnd),
            continuesFromPrev: fragmentIndex > 0,
            continuesToNext: continues,
          },
          forcedHeight,
        )
        cursor = nextCursor
        if (continues) {
          fragmentIndex += 1
          advanceColumn()
        } else {
          break
        }
        continue
      }

      const nextCursor = firstNonSpacerIndex(lines, trimmedFitEnd)
      const continues = nextCursor < fullRemainingEnd && hasNonSpacer(lines, nextCursor)

      // Edge case: if all remaining content lines fit with splitOverhead, double-check whether the
      // closed bottomPad actually overflows; if it does, leave the last content line for the next col.
      if (!continues) {
        const closedH =
          topInset +
          lineHeightSum(measure.lineHeights, cursor, trimmedFitEnd, measure.lineGap) +
          measure.bottomPad
        if (closedH <= avail) {
          placeFragment(
            {
              blockIndex: rb.blockIndex,
              fragmentIndex,
              block: rb.block,
              label: rb.label,
              shortCode: rb.shortCode,
              tone: rb.tone,
              lines: lines.slice(cursor, trimmedFitEnd),
              continuesFromPrev: fragmentIndex > 0,
              continuesToNext: false,
            },
            closedH,
          )
          break
        }
        // Back off by 1 line if possible so the closing fragment gets a real line.
        const reducedEnd = lastNonSpacerEnd(lines, cursor, trimmedFitEnd - 1)
        if (reducedEnd > firstContent) {
          const splitH =
            topInset +
            lineHeightSum(measure.lineHeights, cursor, reducedEnd, measure.lineGap) +
            measure.contBottomPad
          placeFragment(
            {
              blockIndex: rb.blockIndex,
              fragmentIndex,
              block: rb.block,
              label: rb.label,
              shortCode: rb.shortCode,
              tone: rb.tone,
              lines: lines.slice(cursor, reducedEnd),
              continuesFromPrev: fragmentIndex > 0,
              continuesToNext: true,
            },
            splitH,
          )
          cursor = firstNonSpacerIndex(lines, reducedEnd)
          fragmentIndex += 1
          advanceColumn()
          continue
        }
        // Only 1 line left and closed bottomPad slightly exceeded avail: move to next col if non-empty.
        if (currentCol().length > 0) {
          advanceColumn()
          continue
        }
        placeFragment(
          {
            blockIndex: rb.blockIndex,
            fragmentIndex,
            block: rb.block,
            label: rb.label,
            shortCode: rb.shortCode,
            tone: rb.tone,
            lines: lines.slice(cursor, trimmedFitEnd),
            continuesFromPrev: fragmentIndex > 0,
            continuesToNext: false,
          },
          closedH,
        )
        break
      }

      const fragHeight =
        topInset +
        lineHeightSum(measure.lineHeights, cursor, trimmedFitEnd, measure.lineGap) +
        measure.contBottomPad
      placeFragment(
        {
          blockIndex: rb.blockIndex,
          fragmentIndex,
          block: rb.block,
          label: rb.label,
          shortCode: rb.shortCode,
          tone: rb.tone,
          lines: lines.slice(cursor, trimmedFitEnd),
          continuesFromPrev: fragmentIndex > 0,
          continuesToNext: true,
        },
        fragHeight,
      )
      cursor = nextCursor
      fragmentIndex += 1
      advanceColumn()
    }
  }

  const sectionToSheet = new Map<number, number>()
  const sheetSections: number[][] = []
  const sheets: SheetPage[] = mutableSheets.map((columns, index) => {
    const visible = new Set<number>()
    for (const column of columns) {
      for (const frag of column) {
        if (frag.label !== null) {
          visible.add(frag.blockIndex)
          if (frag.fragmentIndex === 0 && !sectionToSheet.has(frag.blockIndex)) {
            sectionToSheet.set(frag.blockIndex, index)
          }
        }
      }
    }
    sheetSections.push([...visible])
    return { index, columns }
  })

  return { sheets, sectionToSheet, sheetSections }
}

const SPACING_MULTIPLIER: Readonly<Record<PerfLineSpacing, number>> = {
  compact: 1.35,
  normal: 1.65,
  relaxed: 1.95,
}

function lineHasMarks(line: LayoutLine): boolean {
  if (line.kind !== 'lyrics') return false
  return line.items.some(
    (item) => item.kind === 'unit' && item.segments.some((seg) => seg.mark !== null),
  )
}

/**
 * Deterministic fallback height estimator used when DOM layout measurements are unavailable
 * (e.g., jsdom component tests or initial render before layout settles).
 */
export function estimateMeasuredBlocks(
  blocks: readonly SheetRenderBlock[],
  options: { readonly fontSize: PerfFontSize; readonly lineSpacing: PerfLineSpacing },
): MeasuredSheetBlock[] {
  const lh = Math.round(options.fontSize * SPACING_MULTIPLIER[options.lineSpacing])
  const lineGap = 4

  return blocks.map((rb) => {
    const isCard = rb.label !== null && rb.tone !== null && rb.block.setup !== true
    const topPad = isCard || rb.block.setup === true ? 13 : 0
    const bottomPad = isCard || rb.block.setup === true ? 13 : 0
    const contTopPad = isCard ? 8 : 0
    const contBottomPad = isCard ? 8 : 0
    const headerHeight = isCard ? 30 : rb.block.setup === true ? 22 : 0

    const lineHeights = rb.block.lines.map((line) => {
      switch (line.kind) {
        case 'lyrics':
          return lineHasMarks(line) ? lh * 2 : lh
        case 'spacer':
          return 16
        case 'comment':
        case 'chorusRecall':
          return lh
        case 'literal':
        case 'unreadable': {
          const rows = Math.max(1, line.text.split('\n').length)
          return rows * Math.round(lh * 0.85)
        }
        case 'vocalCue':
          return 36 + line.lines.length * lh
      }
    })

    const bodyHeight = lineHeightSum(lineHeights, 0, lineHeights.length, lineGap)
    const totalHeight = topPad + headerHeight + bodyHeight + bottomPad
    return {
      totalHeight,
      headerHeight,
      topPad,
      bottomPad,
      contTopPad,
      contBottomPad,
      lineGap,
      lineHeights,
    }
  })
}

/**
 * Keeps the musician on the sheet containing their anchored section after a resize, orientation
 * change, or font-size adjustment; otherwise clamps the current sheet index safely in bounds.
 */
export function resolveSheetForSectionAnchor(
  anchorBlockIndex: number | null,
  currentSheetIndex: number,
  result: SheetPaginationResult,
): number {
  if (anchorBlockIndex !== null) {
    const mapped = result.sectionToSheet.get(anchorBlockIndex)
    if (mapped !== undefined) return mapped
  }
  const maxIndex = Math.max(0, result.sheets.length - 1)
  return Math.max(0, Math.min(maxIndex, currentSheetIndex))
}
