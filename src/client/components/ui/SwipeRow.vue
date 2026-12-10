<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch, type CSSProperties } from 'vue'

/**
 * Edge-safe horizontal touch-swipe wrapper rendered inside an `<li>` row.
 * Reveals lazy `min-h-11` action drawers on swipe right (`start-actions`) or swipe left
 * (`end-actions`) while preserving native vertical scroll, iOS viewport edge gestures,
 * desktop mouse selection, and keyboard/non-swipe accessibility parity.
 */
const props = withDefaults(
  defineProps<{
    id: string
    openId: string | null
    disabled?: boolean
    hasStartActions?: boolean
    hasEndActions?: boolean
    fullSwipeStart?: boolean
    fullSwipeEnd?: boolean
    startWidth?: number
    endWidth?: number
  }>(),
  {
    disabled: false,
    hasStartActions: false,
    hasEndActions: false,
    fullSwipeStart: false,
    fullSwipeEnd: false,
    startWidth: 136,
    endWidth: 136,
  },
)

const emit = defineEmits<{
  'update:openId': [id: string | null]
  'full-swipe-start': []
  'full-swipe-end': []
}>()

const EDGE_DEADZONE_PX = 28
const LOCK_THRESHOLD_PX = 12
const LOCK_RATIO = 1.5
const SNAP_THRESHOLD_PX = 48
const FULL_SWIPE_EXTRA_PX = 44
const FULL_SWIPE_RATIO = 0.55

const rootEl = ref<HTMLElement | null>(null)
const foregroundEl = ref<HTMLElement | null>(null)
const startDrawerEl = ref<HTMLElement | null>(null)
const endDrawerEl = ref<HTMLElement | null>(null)

const offset = ref(0)
const dragging = ref(false)
const dragRowWidth = ref(0)

let activePointerId: number | null = null
let startX = 0
let startY = 0
let startOffset = 0
let lock: 'none' | 'horizontal' | 'vertical' = 'none'
let suppressNextClick = false
let suppressTimer: ReturnType<typeof setTimeout> | null = null

const isOpen = computed(() => props.openId === props.id && offset.value !== 0)
const showStart = computed(() => props.hasStartActions && offset.value > 0)
const showEnd = computed(() => props.hasEndActions && offset.value < 0)

function startCommitThreshold(): number {
  return Math.max(
    props.startWidth + FULL_SWIPE_EXTRA_PX,
    Math.round(dragRowWidth.value * FULL_SWIPE_RATIO),
  )
}

function endCommitThreshold(): number {
  return Math.max(
    props.endWidth + FULL_SWIPE_EXTRA_PX,
    Math.round(dragRowWidth.value * FULL_SWIPE_RATIO),
  )
}

const startCommit = computed(
  () => props.fullSwipeStart && dragging.value && offset.value >= startCommitThreshold(),
)
const endCommit = computed(
  () => props.fullSwipeEnd && dragging.value && offset.value <= -endCommitThreshold(),
)
const startProgress = computed(() => {
  if (!props.fullSwipeStart || !dragging.value || offset.value <= props.startWidth) return 0
  const span = Math.max(1, startCommitThreshold() - props.startWidth)
  return Math.min(1, Math.max(0, (offset.value - props.startWidth) / span))
})
const endProgress = computed(() => {
  if (!props.fullSwipeEnd || !dragging.value || offset.value >= -props.endWidth) return 0
  const span = Math.max(1, endCommitThreshold() - props.endWidth)
  return Math.min(1, Math.max(0, (-offset.value - props.endWidth) / span))
})

const foregroundStyle = computed<CSSProperties>(() => ({
  transform: offset.value === 0 ? undefined : `translate3d(${offset.value}px, 0, 0)`,
}))

const startDrawerStyle = computed<CSSProperties>(() => ({
  width: `${Math.max(props.startWidth, Math.round(offset.value))}px`,
}))

const endDrawerStyle = computed<CSSProperties>(() => ({
  width: `${Math.max(props.endWidth, Math.round(-offset.value))}px`,
}))

function clearSuppressTimer(): void {
  if (suppressTimer !== null) {
    clearTimeout(suppressTimer)
    suppressTimer = null
  }
}

function restoreFocusIfInDrawer(): void {
  const active = document.activeElement
  if (!(active instanceof HTMLElement)) return
  const insideDrawer =
    (startDrawerEl.value !== null && startDrawerEl.value.contains(active)) ||
    (endDrawerEl.value !== null && endDrawerEl.value.contains(active))
  if (!insideDrawer) return
  const primary = foregroundEl.value?.querySelector<HTMLElement>('a, button')
  primary?.focus()
}

function close(restoreFocus = false): void {
  if (restoreFocus) restoreFocusIfInDrawer()
  offset.value = 0
  if (props.openId === props.id) emit('update:openId', null)
}

function releaseCapture(pointerId: number): void {
  try {
    foregroundEl.value?.releasePointerCapture(pointerId)
  } catch {
    // Synthetic PointerEvents in tests have no active browser pointer capture.
  }
}

function resetGesture(): void {
  activePointerId = null
  lock = 'none'
  dragging.value = false
  dragRowWidth.value = 0
}

function abortGesture(): void {
  if (activePointerId !== null) {
    releaseCapture(activePointerId)
    resetGesture()
  }
}

function onPointerDown(event: PointerEvent): void {
  if (props.disabled) return
  if (event.pointerType === 'mouse' || !event.isPrimary) return
  if (!props.hasStartActions && !props.hasEndActions) return
  const viewportWidth = typeof window === 'undefined' ? 0 : window.innerWidth
  if (
    event.clientX < EDGE_DEADZONE_PX ||
    (viewportWidth > 0 && event.clientX > viewportWidth - EDGE_DEADZONE_PX)
  ) {
    return
  }
  const target = event.target
  if (
    target instanceof Element &&
    target.closest('input, select, textarea, [role="dialog"], pre') !== null
  ) {
    return
  }
  activePointerId = event.pointerId
  startX = event.clientX
  startY = event.clientY
  startOffset = offset.value
  lock = 'none'
}

function onPointerMove(event: PointerEvent): void {
  if (props.disabled || activePointerId === null || event.pointerId !== activePointerId) return
  const dx = event.clientX - startX
  const dy = event.clientY - startY

  if (lock === 'vertical') return

  if (lock === 'none') {
    if (Math.abs(dy) > LOCK_THRESHOLD_PX && Math.abs(dy) >= Math.abs(dx)) {
      lock = 'vertical'
      return
    }
    if (Math.abs(dx) > LOCK_THRESHOLD_PX && Math.abs(dx) > Math.abs(dy) * LOCK_RATIO) {
      if (
        startOffset === 0 &&
        ((dx > 0 && !props.hasStartActions) || (dx < 0 && !props.hasEndActions))
      ) {
        lock = 'vertical'
        return
      }
      lock = 'horizontal'
      dragRowWidth.value = rootEl.value?.offsetWidth ?? 0
      dragging.value = true
      suppressNextClick = true
      clearSuppressTimer()
      if (props.openId !== null && props.openId !== props.id) {
        emit('update:openId', null)
      }
      try {
        foregroundEl.value?.setPointerCapture(event.pointerId)
      } catch {
        // Synthetic PointerEvents in tests have no active browser pointer capture.
      }
    } else {
      return
    }
  }

  const raw = startOffset + dx
  const width = dragRowWidth.value
  const min = props.hasEndActions
    ? -(props.fullSwipeEnd
        ? Math.max(props.endWidth + 72, Math.round(width * 0.75))
        : props.endWidth)
    : 0
  const max = props.hasStartActions
    ? props.fullSwipeStart
      ? Math.max(props.startWidth + 72, Math.round(width * 0.75))
      : props.startWidth
    : 0
  offset.value = Math.max(min, Math.min(max, raw))
}

function scheduleSuppressReset(): void {
  clearSuppressTimer()
  suppressTimer = setTimeout(() => {
    suppressNextClick = false
    suppressTimer = null
  }, 350)
}

function onPointerUp(event: PointerEvent): void {
  if (activePointerId === null || event.pointerId !== activePointerId) return
  releaseCapture(event.pointerId)

  if (lock === 'horizontal') {
    const startSnap = Math.min(SNAP_THRESHOLD_PX, props.startWidth * 0.4)
    const endSnap = Math.min(SNAP_THRESHOLD_PX, props.endWidth * 0.4)
    if (props.hasStartActions && props.fullSwipeStart && offset.value >= startCommitThreshold()) {
      close(false)
      emit('full-swipe-start')
    } else if (props.hasEndActions && props.fullSwipeEnd && offset.value <= -endCommitThreshold()) {
      close(false)
      emit('full-swipe-end')
    } else if (props.hasStartActions && offset.value >= startSnap) {
      offset.value = props.startWidth
      emit('update:openId', props.id)
    } else if (props.hasEndActions && offset.value <= -endSnap) {
      offset.value = -props.endWidth
      emit('update:openId', props.id)
    } else {
      close(true)
    }
    suppressNextClick = true
    scheduleSuppressReset()
  }

  resetGesture()
}

function onPointerCancel(event: PointerEvent): void {
  if (activePointerId === null || event.pointerId !== activePointerId) return
  releaseCapture(event.pointerId)
  resetGesture()
  if (suppressNextClick) scheduleSuppressReset()
  close(true)
}

function onForegroundClickCapture(event: MouseEvent): void {
  if (suppressNextClick) {
    event.preventDefault()
    event.stopPropagation()
    suppressNextClick = false
    clearSuppressTimer()
    return
  }
  if (isOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }
}

function onWindowScroll(): void {
  close(false)
}

function onWindowBlur(): void {
  if (activePointerId !== null) {
    releaseCapture(activePointerId)
    resetGesture()
  }
  if (suppressNextClick) {
    suppressNextClick = false
    clearSuppressTimer()
  }
  close(false)
}

function onDocumentKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') close(true)
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target
  if (target instanceof Node && rootEl.value?.contains(target)) return
  close(false)
}

let openListenersAttached = false
let blurListenerAttached = false

function detachOpenListeners(): void {
  if (!openListenersAttached || typeof window === 'undefined') return
  window.removeEventListener('scroll', onWindowScroll, true)
  document.removeEventListener('keydown', onDocumentKeydown)
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  openListenersAttached = false
}

function attachOpenListeners(): void {
  if (openListenersAttached || typeof window === 'undefined') return
  window.addEventListener('scroll', onWindowScroll, { capture: true, passive: true })
  document.addEventListener('keydown', onDocumentKeydown)
  document.addEventListener('pointerdown', onDocumentPointerDown)
  openListenersAttached = true
}

function detachBlurListener(): void {
  if (!blurListenerAttached || typeof window === 'undefined') return
  window.removeEventListener('blur', onWindowBlur)
  blurListenerAttached = false
}

function attachBlurListener(): void {
  if (blurListenerAttached || typeof window === 'undefined') return
  window.addEventListener('blur', onWindowBlur)
  blurListenerAttached = true
}

const needsBlurReset = computed(() => dragging.value || isOpen.value)

watch(isOpen, (open) => {
  if (open) attachOpenListeners()
  else detachOpenListeners()
})

watch(needsBlurReset, (active) => {
  if (active) attachBlurListener()
  else detachBlurListener()
})

watch(
  () => props.openId,
  (next) => {
    if (next !== props.id && offset.value !== 0) {
      restoreFocusIfInDrawer()
      offset.value = 0
    }
  },
)

watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) {
      abortGesture()
      close(true)
    }
  },
)

watch(
  () => props.hasStartActions,
  (enabled) => {
    if (!enabled && offset.value > 0) {
      abortGesture()
      close(true)
    }
  },
)

watch(
  () => props.hasEndActions,
  (enabled) => {
    if (!enabled && offset.value < 0) {
      abortGesture()
      close(true)
    }
  },
)

onBeforeUnmount(() => {
  clearSuppressTimer()
  detachOpenListeners()
  detachBlurListener()
})
</script>

<template>
  <div ref="rootEl" class="relative overflow-x-clip" data-testid="swipe-row">
    <div
      v-if="showStart"
      ref="startDrawerEl"
      :style="startDrawerStyle"
      class="absolute inset-y-0 left-0 flex items-stretch overflow-hidden group-first/row:rounded-tl-[11px] group-last/row:rounded-bl-[11px]"
      :class="
        dragging ? '' : 'transition-[width] duration-150 ease-out motion-reduce:transition-none'
      "
      :data-commit="startCommit ? 'true' : undefined"
      data-testid="swipe-start-actions"
    >
      <slot
        name="start-actions"
        :close="() => close(true)"
        :commit="startCommit"
        :progress="startProgress"
        :dragging="dragging"
      />
    </div>

    <div
      v-if="showEnd"
      ref="endDrawerEl"
      :style="endDrawerStyle"
      class="absolute inset-y-0 right-0 flex items-stretch overflow-hidden group-first/row:rounded-tr-[11px] group-last/row:rounded-br-[11px]"
      :class="
        dragging ? '' : 'transition-[width] duration-150 ease-out motion-reduce:transition-none'
      "
      :data-commit="endCommit ? 'true' : undefined"
      data-testid="swipe-end-actions"
    >
      <slot
        name="end-actions"
        :close="() => close(true)"
        :commit="endCommit"
        :progress="endProgress"
        :dragging="dragging"
      />
    </div>

    <div
      ref="foregroundEl"
      class="relative z-[1] touch-pan-y bg-card group-first/row:rounded-t-[11px] group-last/row:rounded-b-[11px]"
      :class="
        dragging ? '' : 'transition-transform duration-150 ease-out motion-reduce:transition-none'
      "
      :style="foregroundStyle"
      data-testid="swipe-foreground"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerCancel"
      @click.capture="onForegroundClickCapture"
    >
      <slot />
    </div>
  </div>
</template>
