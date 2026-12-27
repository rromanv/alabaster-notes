import { describe, expect, it } from 'vitest'

import {
  BACKUP_PREFERENCE_KEYS,
  PREFERENCE_DEFAULTS,
  PREFERENCE_SCHEMAS,
} from '@/db/library/preferences'
import { layoutChart, parseChart } from '@/music'
import {
  buildSheetRenderBlocks,
  estimateMeasuredBlocks,
  paginateChartSheets,
  resolveSheetForSectionAnchor,
  type MeasuredSheetBlock,
} from '@/performance/sheet-paginate'

function makeMeasured(
  blocks: ReturnType<typeof buildSheetRenderBlocks>,
  lineHeight = 40,
  headerHeight = 30,
): MeasuredSheetBlock[] {
  return blocks.map((rb) => {
    const isCard = rb.label !== null && rb.tone !== null && rb.block.setup !== true
    const topPad = isCard ? 12 : 0
    const bottomPad = isCard ? 12 : 0
    const contTopPad = isCard ? 8 : 0
    const contBottomPad = isCard ? 8 : 0
    const hHeader = isCard ? headerHeight : 0
    const lineGap = 4
    const lineHeights = rb.block.lines.map((line) => (line.kind === 'spacer' ? 16 : lineHeight))
    const body =
      lineHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, lineHeights.length - 1) * lineGap
    return {
      totalHeight: topPad + hHeader + body + bottomPad,
      headerHeight: hHeader,
      topPad,
      bottomPad,
      contTopPad,
      contBottomPad,
      lineGap,
      lineHeights,
    }
  })
}

describe('perf.layout preference', () => {
  it('defaults to sheets, validates sheets|scroll, and is included in portable backups', () => {
    expect(PREFERENCE_DEFAULTS['perf.layout']).toBe('sheets')
    expect(PREFERENCE_SCHEMAS['perf.layout'].safeParse('sheets').success).toBe(true)
    expect(PREFERENCE_SCHEMAS['perf.layout'].safeParse('scroll').success).toBe(true)
    expect(PREFERENCE_SCHEMAS['perf.layout'].safeParse('grid').success).toBe(false)
    expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('perf.layout')).toBe(true)
  })
})

describe('paginateChartSheets', () => {
  it('keeps a short song on a single 2-column sheet without splitting sections', () => {
    const chart = layoutChart(
      parseChart(
        [
          '{sov: Verse 1}',
          '[C]Wandering into the night',
          '[F]Wanting a place to hide',
          '{eov}',
          '{soc: Chorus}',
          '[C]You picked me up',
          '[F]Placed my feet on solid ground',
          '{eoc}',
        ].join('\n'),
      ),
    )
    const blocks = buildSheetRenderBlocks(chart.blocks)
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 36),
      columnCount: 2,
      firstSheetHeight: 500,
      subsequentSheetHeight: 500,
      sectionGap: 16,
    })

    expect(result.sheets).toHaveLength(1)
    expect(result.sheets[0]?.columns).toHaveLength(2)
    expect(result.sheets[0]?.columns[0]).toHaveLength(2)
    expect(result.sheets[0]?.columns[0]?.[0]?.continuesFromPrev).toBe(false)
    expect(result.sheets[0]?.columns[0]?.[0]?.continuesToNext).toBe(false)
    expect(result.sheets[0]?.columns[0]?.[0]?.shortCode).toBe('V1')
    expect(result.sheets[0]?.columns[0]?.[1]?.shortCode).toBe('C')
    expect(result.sectionToSheet.get(0)).toBe(0)
    expect(result.sectionToSheet.get(1)).toBe(0)
    expect(result.sheetSections[0]).toEqual([0, 1])
  })

  it('splits a section across column 1 into column 2 with open bottom and open top borders', () => {
    const chart = layoutChart(
      parseChart(
        [
          '{sov: Verse 1}',
          '[C]Line 1',
          '[G]Line 2',
          '{eov}',
          '{soc: Chorus}',
          '[C]Chorus 1',
          '[G]Chorus 2',
          '[Am]Chorus 3',
          '[F]Chorus 4',
          '[C]Chorus 5',
          '{eoc}',
        ].join('\n'),
      ),
    )
    const blocks = buildSheetRenderBlocks(chart.blocks)
    // Verse 1 height = 12 + 30 + (40+4+40) + 12 = 138
    // Budget 290 leaves 290 - 138 - 16 = 136 for Chorus in col 0:
    // Header + topPad + contBottomPad = 12 + 30 + 8 = 50; 2 lines = 84 -> 134 <= 136!
    // Remaining 3 chorus lines go to col 1 on the SAME sheet.
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 40),
      columnCount: 2,
      firstSheetHeight: 290,
      subsequentSheetHeight: 290,
      sectionGap: 16,
    })

    expect(result.sheets).toHaveLength(1)
    const col0 = result.sheets[0]?.columns[0] ?? []
    const col1 = result.sheets[0]?.columns[1] ?? []
    expect(col0).toHaveLength(2)
    expect(col1).toHaveLength(1)

    const chorusStart = col0[1]
    const chorusEnd = col1[0]
    expect(chorusStart?.label).toBe('Chorus')
    expect(chorusStart?.continuesFromPrev).toBe(false)
    expect(chorusStart?.continuesToNext).toBe(true)
    expect(chorusStart?.lines).toHaveLength(2)

    expect(chorusEnd?.label).toBe('Chorus')
    expect(chorusEnd?.blockIndex).toBe(chorusStart?.blockIndex)
    expect(chorusEnd?.continuesFromPrev).toBe(true)
    expect(chorusEnd?.continuesToNext).toBe(false)
    expect(chorusEnd?.lines).toHaveLength(3)
    expect(result.sectionToSheet.get(1)).toBe(0)
  })

  it('splits a section across sheet 1 column 2 into sheet 2 column 1 and tracks sectionToSheet', () => {
    const chart = layoutChart(
      parseChart(
        [
          '{sov: Verse 1}',
          '[C]V1 line 1',
          '[G]V1 line 2',
          '[Am]V1 line 3',
          '[F]V1 line 4',
          '{eov}',
          '{sov: Verse 2}',
          '[C]V2 line 1',
          '[G]V2 line 2',
          '{eov}',
          '{sob: Bridge 1}',
          '[F]B1 line 1',
          '[G]B1 line 2',
          '[Am]B1 line 3',
          '[C]B1 line 4',
          '{eob}',
        ].join('\n'),
      ),
    )
    const blocks = buildSheetRenderBlocks(chart.blocks)
    // Budget 260:
    // V1 = 12 + 30 + (4*40 + 3*4) + 12 = 226 -> fills Sheet 0 Col 0 (remaining 18 -> moves V2 to Col 1).
    // V2 = 12 + 30 + 84 + 12 = 138 -> Sheet 0 Col 1 (remaining 260 - 138 - 16 = 106).
    // B1 in Col 1: overhead 50 + 1 line (40) = 90 <= 106 -> 1 line on Sheet 0 Col 1, 3 lines on Sheet 1 Col 0!
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 40),
      columnCount: 2,
      firstSheetHeight: 260,
      subsequentSheetHeight: 260,
      sectionGap: 16,
    })

    expect(result.sheets).toHaveLength(2)
    const sheet0Col1 = result.sheets[0]?.columns[1] ?? []
    const sheet1Col0 = result.sheets[1]?.columns[0] ?? []

    expect(sheet0Col1[1]?.label).toBe('Bridge 1')
    expect(sheet0Col1[1]?.continuesFromPrev).toBe(false)
    expect(sheet0Col1[1]?.continuesToNext).toBe(true)
    expect(sheet0Col1[1]?.lines).toHaveLength(1)

    expect(sheet1Col0[0]?.label).toBe('Bridge 1')
    expect(sheet1Col0[0]?.continuesFromPrev).toBe(true)
    expect(sheet1Col0[0]?.continuesToNext).toBe(false)
    expect(sheet1Col0[0]?.lines).toHaveLength(3)

    expect(result.sectionToSheet.get(2)).toBe(0)
    expect(result.sheetSections[0]).toEqual([0, 1, 2])
    expect(result.sheetSections[1]).toEqual([2])
  })

  it('produces open-top and open-bottom middle fragments when a long section spans 3 columns', () => {
    const lines = Array.from({ length: 10 }, (_, i) => `[C]Bridge line ${i + 1}`)
    const chart = layoutChart(parseChart(['{sob: Bridge}', ...lines, '{eob}'].join('\n')))
    const blocks = buildSheetRenderBlocks(chart.blocks)
    // Budget 220 -> col 0 fits 3 lines (50 + 128 = 178), col 1 fits 4 lines (16 + 172 = 188),
    // sheet 1 col 0 fits remaining 3 lines (8 + 128 + 12 = 148).
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 40),
      columnCount: 2,
      firstSheetHeight: 220,
      subsequentSheetHeight: 220,
      sectionGap: 16,
    })

    expect(result.sheets).toHaveLength(2)
    const start = result.sheets[0]?.columns[0]?.[0]
    const middle = result.sheets[0]?.columns[1]?.[0]
    const end = result.sheets[1]?.columns[0]?.[0]

    expect(start?.continuesFromPrev).toBe(false)
    expect(start?.continuesToNext).toBe(true)
    expect(middle?.continuesFromPrev).toBe(true)
    expect(middle?.continuesToNext).toBe(true)
    expect(end?.continuesFromPrev).toBe(true)
    expect(end?.continuesToNext).toBe(false)

    const totalLines =
      (start?.lines.length ?? 0) + (middle?.lines.length ?? 0) + (end?.lines.length ?? 0)
    expect(totalLines).toBe(10)
  })

  it('never orphans a section header at the bottom of a column when header + 1 line will not fit', () => {
    const chart = layoutChart(
      parseChart(
        [
          '{sov: Verse 1}',
          '[C]Line 1',
          '[G]Line 2',
          '[Am]Line 3',
          '{eov}',
          '{soc: Chorus}',
          '[F]Chorus 1',
          '[G]Chorus 2',
          '{eoc}',
        ].join('\n'),
      ),
    )
    const blocks = buildSheetRenderBlocks(chart.blocks)
    // V1 = 12 + 30 + (3*40 + 2*4) + 12 = 182.
    // Budget 260 leaves 260 - 182 - 16 = 62 -> enough for header (42) alone, NOT header + 1 line (90).
    // Chorus must move intact to Column 1!
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 40),
      columnCount: 2,
      firstSheetHeight: 260,
      subsequentSheetHeight: 260,
      sectionGap: 16,
    })

    expect(result.sheets).toHaveLength(1)
    expect(result.sheets[0]?.columns[0]).toHaveLength(1)
    expect(result.sheets[0]?.columns[1]).toHaveLength(1)
    expect(result.sheets[0]?.columns[1]?.[0]?.label).toBe('Chorus')
    expect(result.sheets[0]?.columns[1]?.[0]?.continuesFromPrev).toBe(false)
    expect(result.sheets[0]?.columns[1]?.[0]?.continuesToNext).toBe(false)
  })

  it('trims leading and trailing spacers across split boundaries', () => {
    const chart = layoutChart(
      parseChart(
        ['{sov: Verse 1}', '[C]Line 1', '[G]Line 2', '', '[Am]Line 3', '[F]Line 4', '{eov}'].join(
          '\n',
        ),
      ),
    )
    const blocks = buildSheetRenderBlocks(chart.blocks)
    // Budget 160 -> header(30)+top(12)+contBot(8)=50; 2 lines (84) -> 134 <= 160; spacer(16)+line3(40) overflows.
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 40),
      columnCount: 2,
      firstSheetHeight: 160,
      subsequentSheetHeight: 160,
      sectionGap: 16,
    })

    const firstFrag = result.sheets[0]?.columns[0]?.[0]
    const secondFrag = result.sheets[0]?.columns[1]?.[0]
    expect(firstFrag?.lines[firstFrag.lines.length - 1]?.kind).not.toBe('spacer')
    expect(secondFrag?.lines[0]?.kind).not.toBe('spacer')
  })

  it('terminates safely when a single line exceeds column height', () => {
    const chart = layoutChart(parseChart('{sov: Huge}\n[C]Very tall line\n[G]Next line\n{eov}'))
    const blocks = buildSheetRenderBlocks(chart.blocks)
    const result = paginateChartSheets({
      blocks,
      measurements: makeMeasured(blocks, 500),
      columnCount: 1,
      firstSheetHeight: 140,
      subsequentSheetHeight: 140,
      sectionGap: 12,
    })

    expect(result.sheets).toHaveLength(2)
    expect(result.sheets[0]?.columns[0]?.[0]?.lines).toHaveLength(1)
    expect(result.sheets[1]?.columns[0]?.[0]?.lines).toHaveLength(1)
  })

  it('preserves active section anchor across re-pagination and clamps cleanly otherwise', () => {
    const chart = layoutChart(
      parseChart(
        [
          '{sov: Verse 1}',
          '[C]A',
          '[G]B',
          '[Am]C',
          '[F]D',
          '{eov}',
          '{soc: Chorus}',
          '[C]E',
          '[G]F',
          '[Am]G',
          '[F]H',
          '{eoc}',
          '{sob: Bridge}',
          '[Dm]I',
          '[G]J',
          '[C]K',
          '[F]L',
          '{eob}',
        ].join('\n'),
      ),
    )
    const blocks = buildSheetRenderBlocks(chart.blocks)
    const singleCol = paginateChartSheets({
      blocks,
      measurements: estimateMeasuredBlocks(blocks, { fontSize: 22, lineSpacing: 'normal' }),
      columnCount: 1,
      firstSheetHeight: 360,
      subsequentSheetHeight: 360,
      sectionGap: 16,
    })
    const bridgeSheet = singleCol.sectionToSheet.get(2)
    expect(bridgeSheet).toBeDefined()
    expect(resolveSheetForSectionAnchor(2, 0, singleCol)).toBe(bridgeSheet)
    expect(resolveSheetForSectionAnchor(null, 99, singleCol)).toBe(singleCol.sheets.length - 1)
    expect(resolveSheetForSectionAnchor(null, -3, singleCol)).toBe(0)
  })
})
