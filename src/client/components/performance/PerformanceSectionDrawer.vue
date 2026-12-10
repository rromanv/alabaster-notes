<script setup lang="ts">
import { X } from '@lucide/vue'
import {
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogOverlay,
  DialogPortal,
  DialogRoot,
  DialogTitle,
} from 'reka-ui'
import { watch } from 'vue'

import { Button } from '@/components/ui/button'
import { t } from '@/copy/en'
import type { SectionTone, SongMapEntry } from '@/library/section-map'
import { cn } from '@/lib/utils'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
  entries: readonly SongMapEntry[]
  activeBlockIndex: number
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  select: [blockIndex: number]
}>()

const TONE_CLASSES: Readonly<Record<SectionTone, string>> = {
  chorus: 'bg-section-chorus-bg text-section-chorus-fg',
  bridge: 'bg-section-bridge-bg text-section-bridge-fg',
  verse: 'bg-section-verse-bg text-section-verse-fg',
  muted: 'bg-raised text-muted-foreground',
}

let jumpedThisClose = false

watch(
  () => props.open,
  (open) => {
    if (open) jumpedThisClose = false
  },
)

function onSelectSection(blockIndex: number): void {
  if (readiness.resuming) return
  jumpedThisClose = true
  emit('update:open', false)
  emit('select', blockIndex)
}

function onCloseAutoFocus(event: Event): void {
  if (jumpedThisClose) {
    // Prevent Reka UI from returning focus to the header button and yanking scroll position.
    event.preventDefault()
    jumpedThisClose = false
  }
}
</script>

<template>
  <DialogRoot :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogPortal>
      <DialogOverlay
        class="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/60 motion-reduce:animate-none"
      />
      <DialogContent
        data-testid="perf-section-drawer"
        class="data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right fixed inset-y-0 right-0 z-50 flex w-full max-w-xs flex-col border-l bg-background pt-[calc(1rem+env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-4 text-foreground shadow-xl duration-200 outline-none motion-reduce:animate-none"
        @close-auto-focus="onCloseAutoFocus"
      >
        <div class="flex items-start justify-between gap-2 pb-3">
          <div class="flex min-w-0 flex-col gap-0.5">
            <DialogTitle class="text-base font-semibold tracking-tight">
              {{ t('perform.sections') }}
            </DialogTitle>
            <DialogDescription class="text-sm text-muted-foreground">
              {{ t('perform.sectionsDescription') }}
            </DialogDescription>
          </div>
          <DialogClose as-child>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              class="size-11 shrink-0"
              :aria-label="t('perform.sectionsClose')"
              data-testid="perf-sections-close"
            >
              <X aria-hidden="true" />
            </Button>
          </DialogClose>
        </div>

        <ol
          class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-0.5"
          :inert="readiness.resuming"
        >
          <li v-for="entry in props.entries" :key="entry.blockIndex">
            <button
              type="button"
              :disabled="readiness.resuming"
              :aria-current="entry.blockIndex === props.activeBlockIndex ? 'location' : undefined"
              :data-section-target="entry.blockIndex"
              data-testid="perf-section-item"
              class="flex min-h-11 w-full items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              :class="
                entry.blockIndex === props.activeBlockIndex
                  ? 'border-primary bg-secondary text-foreground'
                  : 'border-border bg-card text-card-foreground'
              "
              @click="onSelectSection(entry.blockIndex)"
            >
              <span
                :class="
                  cn(
                    'inline-flex min-w-9 shrink-0 items-center justify-center rounded-md px-2 py-0.5 text-xs font-semibold',
                    TONE_CLASSES[entry.tone],
                  )
                "
              >
                {{ entry.shortCode }}
              </span>
              <span class="min-w-0 truncate text-sm font-medium">{{ entry.label }}</span>
            </button>
          </li>
        </ol>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
