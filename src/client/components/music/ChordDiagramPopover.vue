<script setup lang="ts">
import { X } from '@lucide/vue'
import { computed, ref, useId, useTemplateRef, watch } from 'vue'

import BassChordDiagram from '@/components/music/BassChordDiagram.vue'
import GuitarChordDiagram from '@/components/music/GuitarChordDiagram.vue'
import PianoChordView from '@/components/music/PianoChordView.vue'
import UkuleleChordDiagram from '@/components/music/UkuleleChordDiagram.vue'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy/en'
import { INSTRUMENT_OPTIONS } from '@/library/instrument-options'
import { instrumentSupportsCapo, isInstrumentId, type InstrumentId } from '@/music/light'
import type { ChordDiagramSelection } from '@/performance/chord-selection'

const props = defineProps<{
  selection: ChordDiagramSelection | null
  defaultInstrument: InstrumentId
}>()

const emit = defineEmits<{
  close: []
}>()

const headingId = useId()
const headingEl = useTemplateRef<HTMLElement>('headingEl')
const previewInstrument = ref<InstrumentId>(props.defaultInstrument)
let restoreFocusOnClose = false
let lastAnchor: HTMLElement | null = null

watch(
  () => props.selection,
  (next, prev) => {
    if (next !== null) {
      lastAnchor = next.anchor
      if (prev === null) {
        previewInstrument.value = props.defaultInstrument
      }
      restoreFocusOnClose = false
    }
  },
)

watch(
  () => props.defaultInstrument,
  (next) => {
    if (props.selection === null) {
      previewInstrument.value = next
    }
  },
)

const isOpen = computed(() => props.selection !== null)

// Reka PopoverContent overwrites aria-labelledby with triggerId ("") when no PopoverTrigger exists.
watch(
  [isOpen, headingEl],
  ([open, el]) => {
    if (!open || el === null) return
    const dialogEl = el.closest('[data-chord-popover]')
    if (dialogEl instanceof HTMLElement) {
      dialogEl.setAttribute('aria-labelledby', headingId)
    }
  },
  { flush: 'post' },
)

const previewSupportsCapo = computed(() => instrumentSupportsCapo(previewInstrument.value))

const headerTitle = computed(() => {
  const sel = props.selection
  if (sel === null) return ''
  if (!previewSupportsCapo.value) {
    return sel.soundingDisplayText ?? sel.soundingText ?? sel.displayText
  }
  return sel.displayText
})

const soundingSubtitle = computed(() => {
  const sel = props.selection
  if (sel === null || sel.soundingText === null) return null
  if (previewSupportsCapo.value) {
    if (sel.capo > 0) {
      return format('diagram.popover.soundingWithCapo', {
        chord: sel.soundingText,
        fret: sel.capo,
      })
    }
    if (sel.soundingText !== sel.displayText) {
      return format('diagram.popover.soundingOnly', { chord: sel.soundingText })
    }
    return null
  }
  if (sel.soundingText !== headerTitle.value) {
    return format('diagram.popover.soundingOnly', { chord: sel.soundingText })
  }
  return null
})

function onInstrumentChange(value: unknown): void {
  if (isInstrumentId(value)) {
    previewInstrument.value = value
  }
}

function onOpenUpdate(open: boolean): void {
  if (!open) emit('close')
}

function onCloseClick(): void {
  restoreFocusOnClose = true
  emit('close')
}

function onEscapeKeyDown(): void {
  restoreFocusOnClose = true
}

function onInteractOutside(event: {
  readonly target: EventTarget | null
  readonly detail?: { readonly originalEvent?: Event }
  preventDefault(): void
}): void {
  const target = event.detail?.originalEvent?.target ?? event.target
  if (target instanceof Element && target.closest('[data-chord-button]') !== null) {
    // Let the chord button's own click handler toggle or reposition without flash-reopen.
    event.preventDefault()
    return
  }
  restoreFocusOnClose = false
}

function onCloseAutoFocus(event: Event): void {
  event.preventDefault()
  if (restoreFocusOnClose && lastAnchor !== null && lastAnchor.isConnected) {
    lastAnchor.focus({ preventScroll: true })
  }
  restoreFocusOnClose = false
}
</script>

<template>
  <Popover :open="isOpen" :modal="false" @update:open="onOpenUpdate">
    <PopoverAnchor v-if="props.selection !== null" :reference="props.selection.anchor" />
    <PopoverContent
      v-if="props.selection !== null"
      align="center"
      :side-offset="8"
      :aria-label="headerTitle"
      data-chord-popover=""
      data-testid="chord-diagram-popover"
      class="flex w-80 flex-col gap-3 p-3.5"
      @escape-key-down="onEscapeKeyDown"
      @interact-outside="onInteractOutside"
      @close-auto-focus="onCloseAutoFocus"
    >
      <div class="flex min-h-11 items-start justify-between gap-2">
        <div class="flex min-w-0 flex-col">
          <h2
            :id="headingId"
            ref="headingEl"
            class="truncate text-lg font-semibold tracking-tight text-chord"
            data-testid="chord-popover-title"
          >
            {{ headerTitle }}
          </h2>
          <p
            v-if="soundingSubtitle !== null"
            class="text-xs text-muted-foreground"
            data-testid="chord-popover-subtitle"
          >
            {{ soundingSubtitle }}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11 shrink-0"
          :aria-label="t('diagram.popover.close')"
          data-testid="chord-popover-close"
          @click="onCloseClick"
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <div class="flex h-44 items-center justify-center">
        <GuitarChordDiagram
          v-if="previewInstrument === 'guitar'"
          :diagram="props.selection.guitarDiagram"
          :chord="headerTitle"
          :hide-capo-caption="soundingSubtitle !== null"
        />
        <UkuleleChordDiagram
          v-else-if="previewInstrument === 'ukulele'"
          :diagram="props.selection.ukuleleDiagram"
          :chord="headerTitle"
          :hide-capo-caption="soundingSubtitle !== null"
        />
        <BassChordDiagram
          v-else-if="previewInstrument === 'bass'"
          :diagram="props.selection.bassDiagram"
          :chord="headerTitle"
          :notation="props.selection.notation"
        />
        <PianoChordView v-else :diagram="props.selection.pianoDiagram" :chord="headerTitle" />
      </div>

      <ToggleGroup
        type="single"
        variant="filter"
        :spacing="1"
        :roving-focus="false"
        :model-value="previewInstrument"
        :aria-label="t('diagram.popover.instrumentSwitch')"
        class="grid w-full grid-cols-4"
        @update:model-value="onInstrumentChange"
      >
        <ToggleGroupItem
          v-for="option in INSTRUMENT_OPTIONS"
          :key="option.value"
          :value="option.value"
          class="min-h-11 px-1.5 text-xs"
          :data-testid="`chord-popover-${option.value}`"
        >
          {{ t(option.labelKey) }}
        </ToggleGroupItem>
      </ToggleGroup>
    </PopoverContent>
  </Popover>
</template>
