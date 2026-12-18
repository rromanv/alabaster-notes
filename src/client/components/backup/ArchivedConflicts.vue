<script setup lang="ts">
import { computed, ref } from 'vue'

import { recoveredTitle, type ArchivedOutcome } from '@/backup/archived-conflicts'
import type { BackupRestorePreview } from '@/backup/plan'
import type { BackupManifest, BackupOpenConflict } from '@/backup/schema'
import LiveRegion from '@/components/LiveRegion.vue'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { format, formatCalendarDate, formatDateTime, formatPlural, t, type CopyKey } from '@/copy'
import { languageName } from '@/library/messages'
import { entityLabelKey } from '@/sync/conflict-display'

const props = defineProps<{
  manifest: BackupManifest
  preview: BackupRestorePreview
  disabled: boolean
}>()
const emit = defineEmits<{ include: [value: boolean] }>()
const sides = ['local', 'remote'] as const
const outcomeKeys = {
  included: 'backup.archived.included',
  ordinaryCopy: 'backup.archived.ordinaryCopy',
  keptExisting: 'backup.archived.keptExisting',
  skippedDeleted: 'backup.archived.skippedDeleted',
  deleted: 'backup.archived.deleted',
  relationship: 'backup.archived.relationship',
  reserved: 'backup.archived.reserved',
  protected: 'backup.archived.protected',
  unavailable: 'backup.archived.unavailable',
  spelling: 'backup.archived.spelling',
  skipped: 'backup.archived.skipped',
  duplicate: 'backup.archived.duplicate',
  copy: 'backup.archived.copy',
  draft: 'backup.archived.draft',
} as const satisfies Record<ArchivedOutcome, CopyKey>
const index = ref(0)
const active = computed(() => props.preview.archived[index.value])
const count = computed(() => props.preview.archived.length)
const step = computed(() =>
  format('sync.conflict.stepCount', { current: index.value + 1, total: count.value }),
)

function move(delta: number): void {
  const next = index.value + delta
  if (!props.disabled && next >= 0 && next < count.value) index.value = next
}

const labels = {
  title: 'sync.field.title',
  alternateTitle: 'sync.field.alternateTitle',
  language: 'sync.field.language',
  notes: 'sync.field.notes',
  sourceReference: 'sync.field.sourceReference',
  isFavorite: 'sync.field.isFavorite',
  isDraft: 'sync.field.isDraft',
  isArchived: 'sync.field.isArchived',
  songId: 'sync.field.song',
  name: 'sync.field.name',
  source: 'sync.field.chart',
  createdAt: 'backup.archived.createdAt',
  date: 'sync.field.date',
  setlistId: 'sync.entity.setlist',
  position: 'sync.field.order',
  arrangementId: 'sync.field.arrangement',
  keyOverride: 'sync.field.keyOverride',
  capoOverride: 'sync.field.capoOverride',
  arrangementName: 'backup.archived.savedArrangementName',
  songTitle: 'backup.archived.savedSongTitle',
  label: 'sync.field.tag',
  tagId: 'sync.field.tag',
} as const satisfies Record<string, CopyKey>

type Field = keyof typeof labels
const fields: Record<BackupOpenConflict['entityType'], Field[]> = {
  song: [
    'title',
    'alternateTitle',
    'language',
    'notes',
    'sourceReference',
    'isFavorite',
    'isDraft',
    'isArchived',
  ],
  arrangement: ['songId', 'name', 'createdAt', 'source'],
  setlist: ['name', 'date', 'notes', 'isArchived'],
  setlistEntry: [
    'setlistId',
    'position',
    'arrangementId',
    'arrangementName',
    'songTitle',
    'keyOverride',
    'capoOverride',
    'notes',
  ],
  tag: ['label'],
  songTag: ['songId', 'tagId'],
}
const references = computed(() => ({
  songId: new Map(props.manifest.songs.map((row) => [row.id, row.title])),
  setlistId: new Map(props.manifest.setlists.map((row) => [row.id, row.name])),
  tagId: new Map(props.manifest.tags.map((row) => [row.id, row.label])),
  arrangementId: new Map(props.manifest.arrangements.map((row) => [row.id, row.name])),
}))

function sourceId(id: string) {
  return props.preview.sourceIds?.[id] ?? id
}

function display(field: Field, value: unknown): string {
  if (typeof value === 'boolean') return t(value ? 'sync.value.yes' : 'sync.value.no')
  if (typeof value === 'number') {
    if (field === 'createdAt' && Number.isFinite(new Date(value).getTime()))
      return formatDateTime(value)
    return String(field === 'position' ? value + 1 : value)
  }
  if (typeof value !== 'string' || !value) return '—'
  if (field === 'language') return languageName(value)
  if (
    field === 'songId' ||
    field === 'setlistId' ||
    field === 'arrangementId' ||
    field === 'tagId'
  ) {
    return references.value[field].get(sourceId(value)) ?? t('backup.archived.missing')
  }
  return field === 'date' ? formatCalendarDate(value) : value
}

const rows = computed(() => {
  const pair = active.value?.conflict
  if (!pair) return []
  return fields[pair.entityType].map((key) => {
    const fallback = key === 'isArchived' ? false : null
    const local = pair.local ? ((pair.local as Record<string, unknown>)[key] ?? fallback) : null
    const remote = pair.remote ? ((pair.remote as Record<string, unknown>)[key] ?? fallback) : null
    return {
      key,
      differs: local !== remote,
      local: display(key, local),
      remote: display(key, remote),
    }
  })
})

function draftTitle(side: 'local' | 'remote'): string {
  const pair = active.value?.conflict
  if (pair?.entityType !== 'arrangement') return ''
  const body = pair[side]
  if (!body) return ''
  return recoveredTitle(
    references.value.songId.get(sourceId(body.songId)) ?? body.name,
    t('backup.archived.recoveredSuffix'),
  )
}
</script>

<template>
  <section
    v-if="active"
    class="flex min-w-0 flex-col gap-2 rounded-lg border p-3 text-sm"
    aria-labelledby="archived-heading"
    data-testid="archived-conflicts"
  >
    <h3 id="archived-heading" class="font-semibold">{{ t('backup.archived.heading') }}</h3>
    <p class="text-muted-foreground">{{ t('backup.archived.guidance') }}</p>
    <label
      v-if="preview.recoverableArchivedCount"
      class="flex min-h-11 cursor-pointer items-center gap-3"
    >
      <Checkbox
        :model-value="preview.includeArchivedConflicts"
        :disabled="disabled"
        data-testid="include-archived"
        @update:model-value="emit('include', $event === true)"
      />
      {{
        formatPlural(preview.recoverableArchivedCount, {
          one: 'backup.archived.include.one',
          other: 'backup.archived.include.other',
        })
      }}
    </label>
    <p v-else>{{ t('backup.archived.none') }}</p>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <LiveRegion
        class="font-medium"
        :text="`${step} · ${t(entityLabelKey(active.conflict.entityType))}`"
      />
      <div v-if="count > 1" class="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          :aria-disabled="disabled || index === 0"
          data-testid="archived-prev"
          @click="move(-1)"
        >
          {{ t('backup.archived.previous') }}
        </Button>
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          :aria-disabled="disabled || index === count - 1"
          data-testid="archived-next"
          @click="move(1)"
        >
          {{ t('backup.archived.next') }}
        </Button>
      </div>
    </div>
    <p v-if="active.known">
      {{ t(active.known === 'open' ? 'backup.archived.open' : 'backup.archived.resolved') }}
    </p>
    <div :key="active.conflict.id" class="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
      <div
        v-for="side in sides"
        :key="side"
        class="min-w-0 rounded-md bg-muted/40 p-3 wrap-anywhere"
        :data-testid="`archived-${side}`"
      >
        <h4 :id="`archived-${side}`" class="font-semibold">
          {{
            side === 'remote'
              ? t(active.conflict.origin ? 'backup.archived.alternative' : 'backup.archived.remote')
              : active.conflict.origin === 'prior'
                ? t('backup.archived.prior')
                : t(
                    active.conflict.origin === 'desired'
                      ? 'backup.archived.desired'
                      : 'backup.archived.local',
                  )
          }}
        </h4>
        <p class="my-1">{{ t(outcomeKeys[active[side]]) }}</p>
        <p v-if="active[side] === 'draft'" class="font-medium">{{ draftTitle(side) }}</p>
        <div
          v-if="active.conflict[side]"
          role="region"
          :aria-labelledby="`archived-${side}`"
          tabindex="0"
          class="max-h-48 overflow-y-auto rounded-sm p-1 focus-visible:ring-2 focus-visible:ring-ring"
        >
          <dl class="space-y-2">
            <div v-for="row in rows" :key="row.key">
              <dt class="text-xs font-medium text-muted-foreground">
                {{ t(labels[row.key])
                }}<span v-if="row.differs"> · {{ t('backup.archived.different') }}</span>
              </dt>
              <dd class="whitespace-pre-wrap" dir="auto">{{ row[side] }}</dd>
            </div>
          </dl>
        </div>
      </div>
    </div>
  </section>
</template>
