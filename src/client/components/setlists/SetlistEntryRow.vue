<script setup lang="ts">
import { ArrowDown, ArrowUp, ChevronDown, Play, Trash2 } from '@lucide/vue'
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'
import { RouterLink } from 'vue-router'

import LiveRegion from '@/components/LiveRegion.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { format, t } from '@/copy'
import type { ResolvedSetlistEntry } from '@/db/library/live'
import { registerDirtyForm } from '@/editor/unsaved'
import { KEYS } from '@/library/key-options'
import { cn } from '@/lib/utils'
import { formatDuration, parseDurationSeconds, readHeader } from '@/music/light'
import type { EntryNotes } from '@/setlists/entry-notes'
import { missingArrangementName } from '@/setlists/use-setlists'

import { LIMITS } from '../../../shared/limits'

const props = defineProps<{
  item: ResolvedSetlistEntry
  index: number
  total: number
  setlistId: string
  showCapo: boolean
  cue: EntryNotes
  held?: boolean
  offline?: boolean
  resetSelects?: number
  busy?: boolean
}>()

const emit = defineEmits<{
  move: [direction: 'up' | 'down']
  remove: []
  pickAnother: []
  restoreSong: [songId: string]
  updateEntry: [
    patch: {
      readonly arrangementId?: string
      readonly keyOverride?: string | null
      readonly capoOverride?: number | null
    },
  ]
  dragStart: [entryId: string]
  dragEnd: []
  dropOn: [entryId: string]
}>()

const expanded = ref(false)
const notes = computed(() => props.cue.state)
const removeDisabled = computed(() => props.busy || notes.value.dirty)
const status = computed(() => {
  const state = notes.value
  if (state.saving) return t('save.saving')
  if (state.conflict) return t('setlist.notes.conflict')
  if (state.failure === 'storage-full') return t('setlist.notes.full')
  if (state.failure)
    return t(props.cue.retryable() ? 'setlist.notes.failed' : 'setlist.notes.unavailable')
  if (state.dirty) return t('save.unsavedShort')
  if (state.saved) return t(props.offline ? 'save.savedOnDevice' : 'save.saved')
  return null
})

watch(
  () => notes.value.focusRequest,
  async () => {
    expanded.value = true
    await nextTick()
    document.getElementById(`entry-notes-${props.item.entry.id}`)?.focus()
  },
)

const displayTitle = computed(
  () =>
    props.item.song?.title ??
    props.item.entry.songTitle ??
    missingArrangementName(props.item, t('setlist.unnamedArrangement')),
)

const missingName = computed(() =>
  missingArrangementName(props.item, t('setlist.unnamedArrangement')),
)

const entryHeader = computed(() =>
  props.item.arrangement === null || props.item.status === 'missing'
    ? null
    : readHeader(props.item.arrangement.source),
)

const originalKey = computed(() => entryHeader.value?.key ?? null)

const formattedDuration = computed(() => {
  const seconds = parseDurationSeconds(entryHeader.value?.duration)
  return seconds === null ? null : formatDuration(seconds)
})

const hasOverrides = computed(
  () =>
    props.item.entry.keyOverride !== null ||
    (props.showCapo && props.item.entry.capoOverride !== null && props.item.entry.capoOverride > 0),
)

const unregisterDirtyNotes = registerDirtyForm(() => notes.value.dirty)
onScopeDispose(unregisterDirtyNotes)
onScopeDispose(() => {
  props.cue.endComposition()
})

function finishComposition(event: Event): void {
  if (event.target instanceof HTMLTextAreaElement) props.cue.endComposition(event.target.value)
}

function onNotesInput(event: Event): void {
  if (event.target instanceof HTMLTextAreaElement) props.cue.edit(event.target.value)
}

function toggleExpanded(): void {
  props.cue.endComposition()
  expanded.value = !expanded.value
}

const capoOptions = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const

function onArrangementChange(value: unknown): void {
  if (typeof value === 'string' && value !== '' && value !== props.item.entry.arrangementId) {
    emit('updateEntry', { arrangementId: value })
  }
}

function onKeyChange(value: unknown): void {
  if (typeof value !== 'string') return
  const next = value === '' ? null : value
  if (next !== props.item.entry.keyOverride) emit('updateEntry', { keyOverride: next })
}

function onCapoChange(value: unknown): void {
  if (typeof value !== 'string') return
  const parsed = value === '' ? null : Number(value)
  const next = parsed === null || parsed === 0 ? null : parsed
  if (next !== props.item.entry.capoOverride) emit('updateEntry', { capoOverride: next })
}
</script>

<template>
  <li
    class="flex flex-col gap-3 rounded-lg border bg-card p-3 sm:p-4"
    :draggable="!expanded && !props.busy"
    data-testid="setlist-entry-row"
    :data-entry-id="props.item.entry.id"
    :data-entry-status="props.item.status"
    @dragstart="emit('dragStart', props.item.entry.id)"
    @dragend="emit('dragEnd')"
    @dragover.prevent
    @drop.prevent="emit('dropOn', props.item.entry.id)"
  >
    <div class="flex flex-wrap items-start justify-between gap-2">
      <div class="flex min-w-0 flex-1 items-start gap-3">
        <span
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary text-sm font-medium tabular-nums text-secondary-foreground"
          :aria-label="format('setlist.entry.songNumber', { n: props.index + 1 })"
        >
          {{ props.index + 1 }}
        </span>

        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="font-medium wrap-anywhere" data-testid="entry-title">
              {{ displayTitle }}
            </span>
            <Badge
              v-if="props.item.arrangement && props.item.status !== 'missing'"
              variant="outline"
            >
              {{ props.item.arrangement.name }}
            </Badge>
            <Badge
              v-if="props.item.entry.keyOverride"
              variant="secondary"
              data-testid="entry-key-badge"
            >
              {{ props.item.entry.keyOverride }}
            </Badge>
            <Badge v-else-if="originalKey" variant="outline">
              {{ originalKey }}
            </Badge>
            <Badge
              v-if="props.showCapo && props.item.entry.capoOverride"
              variant="secondary"
              data-testid="entry-capo-badge"
            >
              {{ format('setlist.entry.capoFret', { fret: props.item.entry.capoOverride }) }}
            </Badge>
            <Badge
              v-if="formattedDuration !== null"
              variant="outline"
              class="tabular-nums"
              data-testid="entry-duration-badge"
            >
              {{ formattedDuration }}
            </Badge>
            <Badge v-if="props.item.status === 'archived'" variant="outline">
              {{ t('setlist.archivedBadge') }}
            </Badge>
          </div>
          <p
            v-if="notes.stored.notes"
            class="text-sm text-muted-foreground whitespace-pre-wrap wrap-anywhere"
            data-testid="entry-notes-preview"
          >
            {{ notes.stored.notes }}
          </p>
          <LiveRegion
            :text="status"
            class="text-sm wrap-anywhere"
            data-testid="entry-notes-status"
          />
          <p v-if="notes.conflict || notes.failure" class="text-sm text-muted-foreground">
            {{ t('setlist.notes.removeHold') }}
          </p>
        </div>
      </div>

      <div class="flex shrink-0 items-center gap-1">
        <RouterLink
          v-if="props.item.status !== 'missing'"
          :to="{
            name: 'perform-setlist',
            params: { setlistId: props.setlistId },
            query: { entry: props.item.entry.id },
          }"
          :class="cn(buttonVariants({ variant: 'ghost', size: 'icon' }), 'size-11')"
          :aria-label="format('setlist.entry.performFromHere', { title: displayTitle })"
          data-testid="entry-perform"
        >
          <Play aria-hidden="true" />
        </RouterLink>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11"
          :disabled="props.busy || props.index === 0"
          :aria-label="format('action.moveUp', { name: displayTitle })"
          data-testid="entry-move-up"
          @click="emit('move', 'up')"
        >
          <ArrowUp aria-hidden="true" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11"
          :disabled="props.busy || props.index === props.total - 1"
          :aria-label="format('action.moveDown', { name: displayTitle })"
          data-testid="entry-move-down"
          @click="emit('move', 'down')"
        >
          <ArrowDown aria-hidden="true" />
        </Button>
        <Button
          v-if="props.item.status !== 'missing' || notes.dirty"
          type="button"
          variant="ghost"
          size="icon"
          class="size-11"
          :aria-expanded="expanded ? 'true' : 'false'"
          :aria-label="
            t(
              props.item.status === 'missing'
                ? 'setlist.entry.notes'
                : 'setlist.entry.editOverrides',
            )
          "
          data-testid="entry-expand"
          @click="toggleExpanded"
        >
          <ChevronDown
            :class="cn('transition-transform', expanded && 'rotate-180')"
            aria-hidden="true"
          />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          class="size-11 text-destructive hover:text-destructive"
          :disabled="removeDisabled"
          :aria-label="t('setlist.entry.remove')"
          data-testid="entry-remove"
          @click="emit('remove')"
        >
          <Trash2 aria-hidden="true" />
        </Button>
      </div>
    </div>

    <!-- SET-04: Explicit missing arrangement resolution -->
    <Alert
      v-if="props.item.status === 'missing'"
      role="status"
      class="flex flex-col gap-3"
      data-testid="entry-missing-notice"
    >
      <p>{{ format('setlist.missingArrangement', { name: missingName }) }}</p>
      <div class="flex flex-wrap gap-2">
        <Button
          type="button"
          :disabled="props.busy"
          data-testid="entry-pick-another"
          @click="emit('pickAnother')"
        >
          {{ t('setlist.entry.pickAnother') }}
        </Button>
        <Button type="button" variant="outline" :disabled="removeDisabled" @click="emit('remove')">
          {{ t('setlist.entry.remove') }}
        </Button>
      </div>
    </Alert>

    <!-- SET-04: Explicit archived song resolution -->
    <Alert
      v-else-if="props.item.status === 'archived'"
      role="status"
      class="flex flex-col gap-3"
      data-testid="entry-archived-notice"
    >
      <p>{{ t('setlist.entry.archivedNotice') }}</p>
      <div class="flex flex-wrap gap-2">
        <Button
          v-if="props.item.song"
          type="button"
          :disabled="props.busy"
          data-testid="entry-restore-song"
          @click="emit('restoreSong', props.item.song.id)"
        >
          {{ t('setlist.entry.restoreSong') }}
        </Button>
        <Button type="button" variant="outline" :disabled="props.busy" @click="emit('pickAnother')">
          {{ t('setlist.entry.pickAnother') }}
        </Button>
        <Button type="button" variant="ghost" :disabled="removeDisabled" @click="emit('remove')">
          {{ t('setlist.entry.remove') }}
        </Button>
      </div>
    </Alert>

    <!-- SET-03: Independent per-entry arrangement, key, capo, and performance notes -->
    <div
      v-if="expanded && (props.item.status !== 'missing' || notes.dirty)"
      class="flex flex-col gap-3 border-t pt-3"
      data-testid="entry-controls"
    >
      <FieldGroup
        v-if="props.item.status !== 'missing'"
        :key="props.resetSelects"
        class="grid grid-cols-1 gap-3 sm:grid-cols-3"
      >
        <Field v-if="props.item.siblings.length > 1">
          <FieldLabel :for="`entry-arr-${props.item.entry.id}`">
            {{ t('setlist.entry.arrangement') }}
          </FieldLabel>
          <NativeSelect
            :id="`entry-arr-${props.item.entry.id}`"
            :model-value="props.item.entry.arrangementId"
            :disabled="props.busy"
            data-testid="entry-arrangement-select"
            @update:model-value="onArrangementChange"
          >
            <option v-for="arr in props.item.siblings" :key="arr.id" :value="arr.id">
              {{ arr.name }}
            </option>
          </NativeSelect>
        </Field>

        <Field>
          <FieldLabel :for="`entry-key-${props.item.entry.id}`">
            {{ t('setlist.entry.key') }}
          </FieldLabel>
          <NativeSelect
            :id="`entry-key-${props.item.entry.id}`"
            :model-value="props.item.entry.keyOverride ?? ''"
            :disabled="props.busy"
            data-testid="entry-key-select"
            @update:model-value="onKeyChange"
          >
            <option value="">
              {{
                originalKey
                  ? format('setlist.entry.keyOriginal', { key: originalKey })
                  : t('setlist.entry.keyOriginalUnset')
              }}
            </option>
            <option v-for="k in KEYS" :key="k" :value="k">{{ k }}</option>
          </NativeSelect>
        </Field>

        <Field v-if="props.showCapo">
          <FieldLabel :for="`entry-capo-${props.item.entry.id}`">
            {{ t('setlist.entry.capo') }}
          </FieldLabel>
          <NativeSelect
            :id="`entry-capo-${props.item.entry.id}`"
            :model-value="String(props.item.entry.capoOverride ?? 0)"
            :disabled="props.busy"
            data-testid="entry-capo-select"
            @update:model-value="onCapoChange"
          >
            <option v-for="fret in capoOptions" :key="fret" :value="String(fret)">
              {{
                fret === 0
                  ? t('setlist.entry.capoNone')
                  : format('setlist.entry.capoFret', { fret })
              }}
            </option>
          </NativeSelect>
        </Field>
      </FieldGroup>

      <p
        v-if="hasOverrides"
        class="text-sm text-muted-foreground"
        data-testid="entry-override-note"
      >
        {{ t('setlist.overrideNote') }}
      </p>

      <Field>
        <FieldLabel :for="`entry-notes-${props.item.entry.id}`">
          {{ notes.conflict ? t('setlist.notes.draft') : t('setlist.entry.notes') }}
        </FieldLabel>
        <Textarea
          :id="`entry-notes-${props.item.entry.id}`"
          :model-value="notes.text"
          :readonly="props.held"
          rows="2"
          :maxlength="LIMITS.entryNotes"
          :placeholder="t('setlist.entry.notesPlaceholder')"
          data-testid="entry-notes-input"
          @input="onNotesInput"
          @compositionstart="props.cue.beginComposition()"
          @compositionend="finishComposition"
          @change="finishComposition"
          @blur="finishComposition"
        />
      </Field>
      <div
        v-if="notes.conflict"
        :key="notes.stored.rev"
        class="flex flex-col gap-2"
        data-testid="entry-notes-conflict"
      >
        <p class="text-sm font-medium">{{ t('setlist.notes.stored') }}</p>
        <p class="whitespace-pre-wrap wrap-anywhere">
          {{ notes.stored.notes || t('setlist.notes.empty') }}
        </p>
        <div class="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            :disabled="props.held"
            @click="props.cue.discard()"
          >
            {{ t('setlist.notes.keepStored') }}
          </Button>
          <Button type="button" :disabled="props.held" @click="props.cue.replace(notes.stored)">
            {{ t('setlist.notes.replace') }}
          </Button>
        </div>
      </div>
      <div v-else class="flex flex-wrap justify-end gap-2">
        <Button
          v-if="notes.failure"
          type="button"
          variant="outline"
          :disabled="props.held"
          @click="props.cue.discard()"
        >
          {{ t('action.discard') }}
        </Button>
        <Button
          v-if="(notes.dirty || notes.saved) && (!notes.failure || props.cue.retryable())"
          type="button"
          :disabled="props.held || notes.saving"
          data-testid="entry-save-notes"
          @click="props.cue.retry()"
        >
          {{ notes.failure ? t('action.tryAgain') : t('setlist.entry.saveNotes') }}
        </Button>
      </div>
    </div>
  </li>
</template>
