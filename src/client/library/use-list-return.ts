import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'

import { captureListRow, takeListReturn } from '@/router'
import { useLibraryStore } from '@/stores/library'

import type { ListSong } from './filters'
import { searchReset } from './private-search'

const PAGE = 100
const HIGHLIGHT_MS = 1400

// Fixed and sticky bars can cover a row even when it intersects the viewport. Measure
// their actual edges: the controls can wrap and the tab bar is hidden on wider screens.
export function visibleBottom(rect: DOMRect): number {
  let bottom = window.innerHeight
  for (const bar of document.querySelectorAll(
    '[data-testid="bulk-action-bar"], [data-testid="tab-bar"]',
  )) {
    const bounds = bar.getBoundingClientRect()
    if (bounds.bottom > 0 && bounds.left < rect.right && bounds.right > rect.left) {
      bottom = Math.min(bottom, bounds.top)
    }
  }
  return bottom
}

function align(link: HTMLElement, top: number): void {
  const rect = link.getBoundingClientRect()
  if (!rect.height) return
  const row = link.closest('[data-song]')?.getBoundingClientRect() ?? rect
  const ring = 4
  const desired = top + rect.top - row.top
  const target = Math.max(ring, Math.min(desired, visibleBottom(rect) - rect.height - ring))
  const delta = Math.round(rect.top - target)
  if (delta) window.scrollBy({ top: delta, behavior: 'instant' })
}

export function useListReturn(options: {
  results: Readonly<Ref<readonly ListSong[]>>
  query: Readonly<Ref<object>>
  searching: Readonly<Ref<boolean>>
  fallbackFocusTarget: () => HTMLElement | null
  rowLinkTarget: (id: string) => HTMLElement | null
  clearTyping: () => void
  clearReturnedSearch: () => void
}) {
  const library = useLibraryStore()
  const router = useRouter()
  const entry = router.currentRoute.value
  const anchor = takeListReturn(library.session)
  const limit = ref(anchor?.limit ?? PAGE)
  const highlight = ref<string | null>(null)
  const restoring = ref(anchor !== null)
  let scrolledDuringRefresh: HTMLElement | null = null
  let clearingMissing = false
  const showMore = () => {
    limit.value += PAGE
  }

  onBeforeRouteLeave((to) => {
    options.clearTyping()
    const id = to.params.songId
    if (to.name !== 'song' || typeof id !== 'string' || !library.session) return
    const row = options.rowLinkTarget(id)?.closest('[data-song]')
    if (row)
      captureListRow(to, {
        owner: library.session,
        limit: limit.value,
        top: row.getBoundingClientRect().top,
      })
  })
  watch(
    options.query,
    () => {
      if (!clearingMissing) limit.value = PAGE
    },
    { flush: 'sync' },
  )

  if (anchor) {
    let top = anchor.top
    let pendingSnapshot = false
    let finishingRefresh = false
    let frame: number | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    let focused: HTMLElement | null = null
    const events = new AbortController()
    function cancel(): void {
      restoring.value = false
      finishingRefresh = false
      highlight.value = null
      events.abort()
      if (frame !== undefined) cancelAnimationFrame(frame)
      clearTimeout(timer)
    }

    function waitingForIndex(): boolean {
      return options.searching.value && !library.indexReady && library.indexState !== 'degraded'
    }

    function expire(): void {
      highlight.value = null
      const pending = library.listReadPending || (library.listsCurrent && waitingForIndex())
      if (!pending || !focused || document.activeElement !== focused) {
        cancel()
        return
      }
      // A list can arrive before its new search membership. Finish only this refresh,
      // without another layout frame or a new highlight.
      finishingRefresh = true
      if (frame !== undefined) cancelAnimationFrame(frame)
    }

    function focusSummary(): void {
      highlight.value = null
      focused = options.fallbackFocusTarget()
      if (!focused) return
      focused.focus({ preventScroll: true })
      const rect = focused.getBoundingClientRect()
      if (rect.height && (rect.top < 0 || rect.bottom > visibleBottom(rect))) {
        window.scrollBy({ top: rect.top - 16, behavior: 'instant' })
      }
    }

    function expandTo(index: number): boolean {
      if (index < limit.value) return false
      limit.value = (Math.floor(index / PAGE) + 1) * PAGE
      return true
    }

    const restore = () => {
      if (
        !restoring.value ||
        finishingRefresh ||
        library.session !== anchor.owner ||
        router.currentRoute.value !== entry
      )
        return
      const active = document.activeElement
      if (
        focused ? active !== focused : active !== document.body && active?.id !== 'library-heading'
      ) {
        cancel()
        return
      }
      // A committed write can leave the pre-edit list visible until the next live read.
      if (!library.lists || !library.listsCurrent || waitingForIndex()) return

      const index =
        top === null ? -1 : options.results.value.findIndex((row) => row.id === anchor.songId)
      if (expandTo(index)) {
        schedule()
        return
      }
      const link = index < 0 ? null : options.rowLinkTarget(anchor.songId)
      if (link && top !== null) {
        focused = link
        align(link, top)
        link.focus({ preventScroll: true })
        highlight.value = anchor.songId
      } else {
        focusSummary()
      }
      // A short correction window covers native history scrolling, live writes and rotation.
      if (timer === undefined) {
        timer = setTimeout(expire, HIGHLIGHT_MS)
        schedule()
      }
    }
    function schedule(): void {
      if (!restoring.value || finishingRefresh) return
      if (frame !== undefined) cancelAnimationFrame(frame)
      frame = requestAnimationFrame(restore)
    }
    onMounted(() => {
      const listen = { capture: true, signal: events.signal }
      window.addEventListener(
        'wheel',
        () => {
          if (
            focused &&
            document.activeElement === focused &&
            (library.listReadPending || waitingForIndex())
          )
            scrolledDuringRefresh = focused
          cancel()
        },
        listen,
      )
      for (const type of ['pointerdown', 'keydown', 'touchstart', 'input']) {
        window.addEventListener(type, cancel, listen)
      }
      window.addEventListener(
        'focusin',
        (event) => {
          if (
            event.target !== focused &&
            (focused !== null || event.target !== document.getElementById('library-heading'))
          )
            cancel()
        },
        listen,
      )
      window.addEventListener('resize', schedule, listen)
      schedule()
    })
    watch(
      [searchReset, options.query, () => library.session, router.currentRoute],
      () => {
        scrolledDuringRefresh = null
        if (clearingMissing) return
        pendingSnapshot = false
        cancel()
      },
      { flush: 'sync' },
    )
    // Check focus before the DOM patch can blur the old row. A superseding read
    // must not inherit the expired return's focus ownership either.
    watch(
      () => library.listReadPending,
      (pending) => {
        if (pending) scrolledDuringRefresh = null
        if (finishingRefresh && (pending || document.activeElement !== focused)) cancel()
      },
      { flush: 'sync' },
    )
    // A gesture cancels positioning, not a pending deletion check.
    watch(
      () => library.listsCurrent,
      (current) => {
        if (!restoring.value && !pendingSnapshot) return
        pendingSnapshot = !current
        if (!current || !library.lists || top === null || library.songsById.has(anchor.songId))
          return
        if (library.session !== anchor.owner || router.currentRoute.value !== entry) return
        top = null
        clearingMissing = true
        try {
          options.clearReturnedSearch()
        } finally {
          clearingMissing = false
        }
      },
      { immediate: true, flush: 'sync' },
    )
    const refresh = [
      options.results,
      () => library.listsCurrent,
      () => library.indexState,
      () => library.listReadPending,
    ] as const
    watch(refresh, ([rows]) => {
      if (!restoring.value) return
      // A deliberate blur before the patch is not focus loss caused by Vue.
      if (focused && document.activeElement !== focused) {
        cancel()
        return
      }
      if (
        !library.listsCurrent ||
        top === null ||
        !focused ||
        rows.length <= limit.value ||
        focused !== options.rowLinkTarget(anchor.songId)
      )
        return
      // Expand before a peer edit can push the focused row out of the rendered page.
      expandTo(rows.findIndex((row) => row.id === anchor.songId))
    })
    watch(
      refresh,
      () => {
        // The list's pre-render guard still repairs focus after a keyed move. Let it
        // observe the wheel cancellation until this read and its index update settle.
        if (!library.listReadPending && !waitingForIndex()) scrolledDuringRefresh = null
        if (!restoring.value) return
        if (finishingRefresh) {
          if (library.listReadPending) return
          if (!library.listsCurrent) {
            cancel()
            return
          }
        }
        // A keyed move can blur a connected link or leave it focused offscreen.
        // Repair only an already restored target, even during a slow index update.
        const active = document.activeElement
        if (focused && (active === document.body || active === focused)) {
          if (
            library.listsCurrent &&
            top !== null &&
            focused === options.rowLinkTarget(anchor.songId)
          ) {
            align(focused, top)
            if (active === document.body) focused.focus({ preventScroll: true })
          } else if (active === document.body) {
            focusSummary()
          }
        }
        if (!finishingRefresh) schedule()
        else if (top === null || !waitingForIndex()) cancel()
      },
      { flush: 'post' },
    )
    onBeforeUnmount(cancel)
  }
  return {
    limit,
    showMore,
    highlight,
    restoring,
    skipScroll: (control: HTMLElement) => control === scrolledDuringRefresh,
  }
}
