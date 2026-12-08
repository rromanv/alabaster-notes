<script setup lang="ts">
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
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="max-h-[85dvh] flex flex-col" data-testid="perf-jump-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('perform.songJump') }}</DialogTitle>
        <DialogDescription>{{ t('perform.songJumpDescription') }}</DialogDescription>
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
        <Button type="button" variant="outline" @click="emit('update:open', false)">
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
