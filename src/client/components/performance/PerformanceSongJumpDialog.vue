<script setup lang="ts">
import { computed } from 'vue'

import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { format, t } from '@/copy/en'
import type { ResolvedSetlistEntry } from '@/db/library/live'
import { formatDuration } from '@/music/light'
import { entryDurationSeconds, summarizeSetlistDuration } from '@/setlists/duration'
import { missingArrangementName } from '@/setlists/use-setlists'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
  entries: readonly ResolvedSetlistEntry[]
  currentEntryId: string | null
  showCapo: boolean
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  select: [entryId: string]
}>()

function titleOf(item: ResolvedSetlistEntry): string {
  return (
    item.song?.title ??
    item.entry.songTitle ??
    missingArrangementName(item, t('setlist.unnamedArrangement'))
  )
}

const runtimeLabel = computed(() => {
  const summary = summarizeSetlistDuration(props.entries)
  if (summary.timedCount === 0) return null
  const duration = formatDuration(summary.totalSeconds)
  return summary.timedCount === summary.totalCount
    ? format('setlist.runtime.full', { duration })
    : format('setlist.runtime.partial', {
        duration,
        timed: summary.timedCount,
        total: summary.totalCount,
      })
})

const durationByEntryId = computed(() => {
  const map = new Map<string, string>()
  for (const item of props.entries) {
    const seconds = entryDurationSeconds(item)
    if (seconds !== null) map.set(item.entry.id, formatDuration(seconds))
  }
  return map
})
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="max-h-[85dvh] flex flex-col" data-testid="perf-jump-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('perform.songJump') }}</DialogTitle>
        <DialogDescription>{{ t('perform.songJumpDescription') }}</DialogDescription>
        <p
          v-if="runtimeLabel !== null"
          class="text-xs font-medium text-muted-foreground tabular-nums"
          data-testid="perf-jump-runtime"
        >
          {{ runtimeLabel }}
        </p>
      </DialogHeader>

      <ol
        class="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto pr-1"
        :inert="readiness.resuming"
      >
        <li v-for="(item, index) in props.entries" :key="item.entry.id">
          <button
            type="button"
            :disabled="readiness.resuming"
            class="flex min-h-11 w-full items-center justify-between gap-3 rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent disabled:opacity-50"
            :class="
              item.entry.id === props.currentEntryId
                ? 'border-primary bg-secondary text-foreground'
                : 'border-border bg-card text-card-foreground'
            "
            :aria-current="item.entry.id === props.currentEntryId ? 'true' : undefined"
            data-testid="perf-jump-item"
            @click="
              () => {
                if (readiness.resuming) return
                emit('select', item.entry.id)
                emit('update:open', false)
              }
            "
          >
            <div class="flex min-w-0 items-center gap-3">
              <span class="w-6 shrink-0 text-sm text-muted-foreground tabular-nums">
                {{ index + 1 }}
              </span>
              <span class="truncate font-medium">{{ titleOf(item) }}</span>
            </div>
            <div class="flex shrink-0 items-center gap-1.5">
              <span
                v-if="durationByEntryId.has(item.entry.id)"
                class="text-xs text-muted-foreground tabular-nums"
                data-testid="perf-jump-duration"
              >
                {{ durationByEntryId.get(item.entry.id) }}
              </span>
              <Badge v-if="item.entry.keyOverride" variant="secondary">
                {{ item.entry.keyOverride }}
              </Badge>
              <Badge v-if="props.showCapo && item.entry.capoOverride" variant="outline">
                {{ format('setlist.entry.capoFret', { fret: item.entry.capoOverride }) }}
              </Badge>
              <Badge v-if="item.status === 'archived'" variant="outline">
                {{ t('setlist.archivedBadge') }}
              </Badge>
            </div>
          </button>
        </li>
      </ol>

      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          @click="emit('update:open', false)"
        >
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
