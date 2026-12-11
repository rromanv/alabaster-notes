import { describe, expect, it } from 'vitest'

import { computeCheatSheetMaxHeight, computeViewportPin } from '@/editor/use-viewport-pin'

describe('use-viewport-pin (iOS keyboard visualViewport toolbar pinning)', () => {
  const base = {
    offsetTop: 0,
    pageTop: 400,
    height: 844,
    innerHeight: 844,
    scale: 1,
    scrollY: 400,
    headerBottom: -320,
    headerLeft: 16,
    headerWidth: 358,
    toolbarHeight: 104,
  } as const

  it('stays unpinned when keyboard is closed and visual viewport is not panned', () => {
    expect(computeViewportPin(base)).toMatchObject({ pinned: false, top: 0, slotMinHeight: 0 })
  })

  it('pins to floored visualViewport offsetTop when iOS software keyboard pans the viewport', () => {
    const pinned = computeViewportPin({
      ...base,
      offsetTop: 224.7,
      pageTop: 624.7,
      height: 440,
    })
    expect(pinned).toEqual({
      pinned: true,
      top: 224,
      left: 16,
      width: 358,
      slotMinHeight: 104,
      visualHeight: 440,
    })
  })

  it('pins at top 0 when keyboard shrinks visualViewport even if offsetTop stays 0', () => {
    const pinned = computeViewportPin({
      ...base,
      offsetTop: 0,
      pageTop: 400,
      height: 440,
    })
    expect(pinned).toMatchObject({ pinned: true, top: 0, slotMinHeight: 104 })
  })

  it('stays unpinned when the editor header is still below the visual viewport top or user pinch-zoomed', () => {
    expect(
      computeViewportPin({
        ...base,
        offsetTop: 80,
        pageTop: 80,
        scrollY: 0,
        height: 440,
        headerBottom: 96,
      }).pinned,
    ).toBe(false)

    expect(
      computeViewportPin({
        ...base,
        offsetTop: 150,
        pageTop: 550,
        height: 440,
        scale: 1.5,
      }).pinned,
    ).toBe(false)
  })

  it('bounds quick guide height only on compact keyboard viewports', () => {
    expect(computeCheatSheetMaxHeight(844, 104)).toBeNull()
    expect(computeCheatSheetMaxHeight(440, 104)).toBe(202)
    expect(computeCheatSheetMaxHeight(300, 104)).toBe(140)
  })
})
