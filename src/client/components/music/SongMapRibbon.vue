<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'

import { t } from '@/copy/en'
import type { SectionTone, SongMapEntry } from '@/library/section-map'
import { cn } from '@/lib/utils'

const props = defineProps<{
  entries: readonly SongMapEntry[]
  sectionIdPrefix: string
}>()

const activeBlockIndex = ref<number>(props.entries[0]?.blockIndex ?? -1)

const TONE_CLASSES: Readonly<Record<SectionTone, string>> = {
  chorus: 'bg-section-chorus-bg text-section-chorus-fg',
  bridge: 'bg-section-bridge-bg text-section-bridge-fg',
  verse: 'bg-section-verse-bg text-section-verse-fg',
  muted: 'bg-raised text-muted-foreground',
}

let observer: IntersectionObserver | null = null
let jumpLockTimer: ReturnType<typeof setTimeout> | null = null
let jumpLocked = false

function clearJumpLock(): void {
  jumpLocked = false
  if (jumpLockTimer !== null) {
    clearTimeout(jumpLockTimer)
    jumpLockTimer = null
  }
}

function stopObserving(): void {
  clearJumpLock()
  if (observer !== null) {
    observer.disconnect()
    observer = null
  }
}

function observeSections(): void {
  stopObserving()
  if (props.entries.length < 2 || typeof IntersectionObserver === 'undefined') return
  const visible = new Set<number>()
  observer = new IntersectionObserver(
    (records) => {
      for (const record of records) {
        const indexAttr = record.target.getAttribute('data-block-index')
        if (indexAttr === null) continue
        const blockIndex = Number(indexAttr)
        if (record.isIntersecting) visible.add(blockIndex)
        else visible.delete(blockIndex)
      }
      if (!jumpLocked && visible.size > 0) {
        const ordered = props.entries.find((entry) => visible.has(entry.blockIndex))
        if (ordered !== undefined) activeBlockIndex.value = ordered.blockIndex
      }
    },
    { rootMargin: '-10% 0px -65% 0px', threshold: 0 },
  )
  for (const entry of props.entries) {
    const el = document.getElementById(`${props.sectionIdPrefix}-${entry.blockIndex}`)
    if (el !== null) observer.observe(el)
  }
}

watch(
  () => [props.entries, props.sectionIdPrefix] as const,
  ([entries]) => {
    activeBlockIndex.value = entries[0]?.blockIndex ?? -1
    observeSections()
  },
  { flush: 'post', immediate: true },
)

onBeforeUnmount(stopObserving)

function onJump(blockIndex: number): void {
  activeBlockIndex.value = blockIndex
  const sectionEl = document.getElementById(`${props.sectionIdPrefix}-${blockIndex}`)
  if (sectionEl === null) return
  const reduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  clearJumpLock()
  jumpLocked = true
  jumpLockTimer = setTimeout(
    () => {
      jumpLocked = false
      jumpLockTimer = null
    },
    reduced ? 50 : 500,
  )
  sectionEl.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'start' })
  const heading = sectionEl.querySelector<HTMLElement>('h3')
  heading?.focus({ preventScroll: true })
}
</script>

<template>
  <nav
    v-if="entries.length >= 2"
    :aria-label="t('song.sectionMap')"
    data-testid="song-map-ribbon"
    class="flex flex-nowrap items-center gap-1 overflow-x-auto py-0.5 whitespace-nowrap"
  >
    <button
      v-for="entry in entries"
      :key="entry.blockIndex"
      type="button"
      class="inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-lg px-0.5"
      :aria-label="entry.ariaLabel"
      :aria-current="activeBlockIndex === entry.blockIndex ? 'location' : undefined"
      :data-section-target="entry.blockIndex"
      data-testid="song-map-chip"
      @click="onJump(entry.blockIndex)"
    >
      <span
        :class="
          cn(
            'inline-flex items-center justify-center rounded-md px-2.5 py-1 text-xs font-semibold transition-colors',
            TONE_CLASSES[entry.tone],
            activeBlockIndex === entry.blockIndex && 'ring-1 ring-current',
          )
        "
      >
        {{ entry.shortCode }}
      </span>
    </button>
  </nav>
</template>
