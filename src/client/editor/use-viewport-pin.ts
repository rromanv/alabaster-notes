import { onBeforeUnmount, onMounted, shallowRef, watch, type Ref, type ShallowRef } from 'vue'

export interface ViewportSnapshot {
  readonly offsetTop: number
  readonly pageTop: number
  readonly height: number
  readonly innerHeight: number
  readonly scale: number
  readonly scrollY: number
  readonly headerBottom: number
  readonly headerLeft: number
  readonly headerWidth: number
  readonly toolbarHeight: number
}

export interface ViewportPinState {
  readonly pinned: boolean
  readonly top: number
  readonly left: number
  readonly width: number
  readonly slotMinHeight: number
  readonly visualHeight: number
}

const UNPINNED: ViewportPinState = {
  pinned: false,
  top: 0,
  left: 0,
  width: 0,
  slotMinHeight: 0,
  visualHeight: 0,
}

const KEYBOARD_HEIGHT_THRESHOLD = 120

export function computeViewportPin(snapshot: ViewportSnapshot): ViewportPinState {
  const visualHeight = Math.max(0, Math.round(snapshot.height))
  if (snapshot.scale > 1.05) {
    return { ...UNPINNED, visualHeight }
  }
  const rawOffset = Math.max(snapshot.offsetTop, snapshot.pageTop - snapshot.scrollY)
  const vvTop = rawOffset > 1 ? Math.floor(rawOffset) : 0
  const keyboardOpen = snapshot.innerHeight - snapshot.height > KEYBOARD_HEIGHT_THRESHOLD
  if (
    (!keyboardOpen && vvTop === 0) ||
    snapshot.headerBottom >= vvTop ||
    snapshot.headerWidth <= 0
  ) {
    return { ...UNPINNED, visualHeight }
  }
  return {
    pinned: true,
    top: vvTop,
    left: Math.round(snapshot.headerLeft),
    width: Math.round(snapshot.headerWidth),
    slotMinHeight: Math.max(0, Math.ceil(snapshot.toolbarHeight)),
    visualHeight,
  }
}

export function computeCheatSheetMaxHeight(
  visualHeight: number,
  toolbarHeight: number,
): number | null {
  if (visualHeight <= 0 || visualHeight >= 640) return null
  const available = visualHeight - Math.max(0, toolbarHeight)
  return Math.max(140, Math.min(260, Math.round(available * 0.6)))
}

function samePinState(a: ViewportPinState, b: ViewportPinState): boolean {
  return (
    a.pinned === b.pinned &&
    a.top === b.top &&
    a.left === b.left &&
    a.width === b.width &&
    a.slotMinHeight === b.slotMinHeight &&
    a.visualHeight === b.visualHeight
  )
}

/** Pins the sticky editor toolbar to the visual viewport while an iOS software keyboard is open. */
export function useViewportPin(
  headerRef: Readonly<Ref<HTMLElement | null>>,
  toolbarRef: Readonly<Ref<HTMLElement | null>>,
): { readonly state: ShallowRef<ViewportPinState>; readonly sync: () => void } {
  const state = shallowRef<ViewportPinState>(UNPINNED)
  let rafId: number | null = null
  const timers: ReturnType<typeof setTimeout>[] = []
  let resizeObserver: ResizeObserver | null = null

  function measure(): void {
    rafId = null
    if (typeof window === 'undefined') return
    const vv = (window.visualViewport as VisualViewport | null | undefined) ?? null
    const header = headerRef.value
    const toolbar = toolbarRef.value
    if (vv === null || header === null || toolbar === null) {
      if (!samePinState(state.value, UNPINNED)) state.value = UNPINNED
      return
    }
    const headerRect = header.getBoundingClientRect()
    const next = computeViewportPin({
      offsetTop: vv.offsetTop,
      pageTop: vv.pageTop,
      height: vv.height,
      innerHeight: window.innerHeight,
      scale: vv.scale,
      scrollY: window.scrollY,
      headerBottom: headerRect.bottom,
      headerLeft: headerRect.left,
      headerWidth: headerRect.width,
      toolbarHeight: toolbar.offsetHeight,
    })
    if (!samePinState(state.value, next)) {
      state.value = next
    }
  }

  function schedule(): void {
    if (typeof window === 'undefined' || rafId !== null) return
    rafId = window.requestAnimationFrame(measure)
  }

  function clearTimers(): void {
    while (timers.length > 0) {
      const id = timers.pop()
      if (id !== undefined) clearTimeout(id)
    }
  }

  function scheduleFocusFollowUps(): void {
    schedule()
    clearTimers()
    timers.push(setTimeout(schedule, 120))
    timers.push(setTimeout(schedule, 350))
  }

  watch(toolbarRef, (el, prev) => {
    if (prev !== null) resizeObserver?.unobserve(prev)
    if (el !== null) {
      resizeObserver?.observe(el)
      schedule()
    }
  })

  watch(headerRef, (el) => {
    if (el !== null) schedule()
  })

  onMounted(() => {
    const vv = window.visualViewport
    vv?.addEventListener('resize', schedule)
    vv?.addEventListener('scroll', schedule)
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule, { passive: true })
    document.addEventListener('focusin', scheduleFocusFollowUps, true)
    document.addEventListener('focusout', scheduleFocusFollowUps, true)
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(schedule)
      if (toolbarRef.value !== null) resizeObserver.observe(toolbarRef.value)
    }
    schedule()
  })

  onBeforeUnmount(() => {
    const vv = window.visualViewport
    vv?.removeEventListener('resize', schedule)
    vv?.removeEventListener('scroll', schedule)
    window.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', schedule)
    document.removeEventListener('focusin', scheduleFocusFollowUps, true)
    document.removeEventListener('focusout', scheduleFocusFollowUps, true)
    resizeObserver?.disconnect()
    resizeObserver = null
    clearTimers()
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
  })

  return { state, sync: schedule }
}
