<script setup lang="ts">
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  GripVertical,
  Pencil,
  Play,
  RotateCcw,
  Trash2,
} from '@lucide/vue'
import { computed, nextTick, onScopeDispose, ref, watch } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import CapoPicker from '@/components/music/CapoPicker.vue'
import KeyPicker from '@/components/music/KeyPicker.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { format, t, type CopyKey } from '@/copy'
import { entryTitle, type ResolvedSetlistEntry } from '@/db/library/live'
import { registerDirtyForm } from '@/editor/unsaved'
import {
  formatDuration,
  formatKeyLabelInNotation,
  formatShapeKeyForCapo,
  parseDurationSeconds,
  parseLightKey,
  readHeader,
  type InstrumentId,
  type NotationSystem,
} from '@/music/light'
import { resolveNextUpKey } from '@/performance/next-up'
import { canRemoveEntry, type EntryNotes } from '@/setlists/entry-notes'
import { missingArrangementName } from '@/setlists/use-setlists'

import { LIMITS } from '../../../shared/limits'

const props = defineProps<{
  item: ResolvedSetlistEntry
  index: number
  total: number
  setlistId: string
  showCapo: boolean
  instrument?: InstrumentId
  notation?: NotationSystem
  cue: EntryNotes
  managedNotes?: boolean
  actionError?: string | null
  held?: boolean
  offline?: boolean
  resetSelects?: number
  busy?: boolean
}>()

const emit = defineEmits<{
  perform: [event: MouseEvent]
  move: [direction: 'up' | 'down']
  remove: [event: MouseEvent]
  pickAnother: []
  restoreSong: [songId: string]
  updateEntry: [
    patch: {
      readonly arrangementId?: string
      readonly keyOverride?: string | null
      readonly capoOverride?: number | null
    },
  ]
  dragStart: [entryId: string, event: DragEvent]
  dragEnd: []
  dropOn: [entryId: string, event: DragEvent]
}>()

const expanded = ref(false)
const actionsOpen = ref(false)
const notes = computed(() => props.cue.state)
const removeDisabled = computed(
  () => props.busy || props.held || !canRemoveEntry(props.item.entry, props.cue),
)
const canEdit = computed(() => props.item.status !== 'missing' || notes.value.dirty)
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

const displayTitle = computed(() => entryTitle(props.item) ?? t('setlist.unnamedArrangement'))
const rowId = computed(() => `setlist-${props.setlistId}-${props.item.entry.id}`)
const errorId = computed(() => (props.actionError ? `${rowId.value}-error` : undefined))

function label(key: CopyKey): string {
  return format('setlist.entry.control', {
    action: t(key),
    title: displayTitle.value,
    n: props.index + 1,
  })
}

function closeActions(): void {
  actionsOpen.value = false
  document.getElementById(`${rowId.value}-grip`)?.focus()
}

function closeEditor(event: KeyboardEvent): void {
  if (event.isComposing || notes.value.composing) return
  expanded.value = false
  document.getElementById(`${rowId.value}-edit`)?.focus()
}

const missingName = computed(() =>
  missingArrangementName(props.item, t('setlist.unnamedArrangement')),
)

const entryHeader = computed(() =>
  props.item.arrangement === null || props.item.status === 'missing'
    ? null
    : readHeader(props.item.arrangement.source),
)

const activeNotation = computed<NotationSystem>(() => props.notation ?? 'english')
const activeInstrument = computed<InstrumentId>(() => props.instrument ?? 'guitar')
const originalKey = computed(() => entryHeader.value?.key ?? null)
const originalKeyDisplay = computed(() =>
  originalKey.value === null
    ? null
    : formatKeyLabelInNotation(originalKey.value, activeNotation.value),
)
const effectiveSoundingKeyRaw = computed(() =>
  resolveNextUpKey(originalKey.value, props.item.entry.keyOverride),
)
const effectiveKey = computed(() => {
  const key = effectiveSoundingKeyRaw.value
  return key === null ? null : formatKeyLabelInNotation(key, activeNotation.value)
})
const pickerKeyValue = computed(() => props.item.entry.keyOverride ?? originalKey.value)
const effectiveCapo = computed(() => props.item.entry.capoOverride ?? 0)
const capoShapeDisplay = computed(() =>
  effectiveCapo.value > 0
    ? formatShapeKeyForCapo(
        effectiveSoundingKeyRaw.value,
        effectiveCapo.value,
        activeNotation.value,
      )
    : null,
)
const capoBadgeText = computed(() => {
  if (effectiveCapo.value <= 0) return null
  return capoShapeDisplay.value !== null
    ? format('setlist.entry.capoFretWithShape', {
        fret: effectiveCapo.value,
        shape: capoShapeDisplay.value,
      })
    : format('setlist.entry.capoFret', { fret: effectiveCapo.value })
})

const formattedDuration = computed(() => {
  const seconds = parseDurationSeconds(entryHeader.value?.duration)
  return seconds === null ? null : formatDuration(seconds)
})

const hasOverrides = computed(
  () =>
    props.item.entry.keyOverride !== null ||
    (props.showCapo && props.item.entry.capoOverride !== null && props.item.entry.capoOverride > 0),
)

const unregisterDirtyNotes = registerDirtyForm(
  () => !props.managedNotes && notes.value.dirty,
  () => [props.item.entry.id, notes.value.text, notes.value.composing],
)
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

function onArrangementChange(value: unknown): void {
  if (typeof value === 'string' && value !== '' && value !== props.item.entry.arrangementId) {
    emit('updateEntry', { arrangementId: value })
  }
}

function onKeyPicked(next: string): void {
  const origCanonical = parseLightKey(originalKey.value)?.canonical ?? null
  const override = origCanonical !== null && next === origCanonical ? null : next
  if (override !== props.item.entry.keyOverride) {
    emit('updateEntry', { keyOverride: override })
  }
}

function onClearKeyOverride(): void {
  if (props.item.entry.keyOverride !== null) {
    emit('updateEntry', { keyOverride: null })
  }
}

function onCapoPicked(fret: number): void {
  const next = fret === 0 ? null : fret
  if (next !== props.item.entry.capoOverride) emit('updateEntry', { capoOverride: next })
}
</script>

<template>
  <li
    :id="rowId"
    :aria-describedby="errorId"
    tabindex="-1"
    class="flex min-w-0 scroll-mb-20 flex-col gap-2 rounded-lg border bg-card p-3 focus:outline-2 focus:outline-offset-2 focus:outline-ring sm:p-4"
    data-testid="setlist-entry-row"
    :data-entry-id="props.item.entry.id"
    :data-entry-status="props.item.status"
    @dragover.prevent
    @drop.prevent="emit('dropOn', props.item.entry.id, $event)"
  >
    <div class="flex flex-col gap-2 sm:flex-row sm:items-start">
      <div class="flex min-w-0 flex-1 items-start gap-3">
        <span
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-md bg-secondary text-sm font-medium tabular-nums text-secondary-foreground"
          :aria-label="format('setlist.entry.songNumber', { n: props.index + 1 })"
        >
          {{ props.index + 1 }}
        </span>

        <div class="flex min-w-0 flex-1 flex-col gap-1">
          <div class="flex flex-wrap items-center gap-2">
            <span class="min-w-0 font-semibold wrap-anywhere" data-testid="entry-title">
              {{ displayTitle }}
            </span>
            <Badge
              v-if="effectiveKey"
              variant="secondary"
              class="text-sm"
              data-testid="entry-key-badge"
            >
              {{ effectiveKey }}
            </Badge>
          </div>
          <p
            v-if="notes.stored.notes"
            class="text-sm whitespace-pre-wrap wrap-anywhere"
            data-testid="entry-notes-preview"
          >
            {{ notes.stored.notes }}
          </p>
          <div class="flex flex-wrap items-center gap-1.5 text-muted-foreground empty:hidden">
            <Badge
              v-if="props.item.arrangement && props.item.status !== 'missing'"
              variant="outline"
              class="max-w-full whitespace-normal wrap-anywhere"
            >
              {{ props.item.arrangement.name }}
            </Badge>
            <Badge
              v-if="props.showCapo && capoBadgeText"
              variant="secondary"
              data-testid="entry-capo-badge"
            >
              {{ capoBadgeText }}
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

      <div class="flex flex-wrap items-center gap-1 sm:max-w-[50%] sm:justify-end">
        <Button
          v-if="props.item.status !== 'missing'"
          type="button"
          variant="secondary"
          class="max-w-full gap-1 whitespace-normal has-[>svg]:px-2"
          :aria-label="label('setlist.entry.performFromHere')"
          data-testid="entry-perform"
          @click="emit('perform', $event)"
        >
          <Play aria-hidden="true" />
          {{ t('setlist.entry.performFromHere') }}
        </Button>
        <Button
          v-if="canEdit"
          :id="`${rowId}-edit`"
          type="button"
          variant="ghost"
          class="gap-1 has-[>svg]:px-2"
          :aria-expanded="expanded"
          :aria-controls="expanded ? `${rowId}-editor` : undefined"
          :aria-label="label('setlist.entry.editOverrides')"
          data-testid="entry-expand"
          @click="toggleExpanded"
          @keydown.esc="closeEditor"
        >
          <Pencil aria-hidden="true" />
          {{ t('setlist.entry.editOverrides') }}
        </Button>
        <Button
          :id="`${rowId}-grip`"
          type="button"
          variant="ghost"
          class="gap-0 has-[>svg]:px-1.5"
          :class="{ 'cursor-grab active:cursor-grabbing': props.total > 1 }"
          :draggable="!props.busy && props.total > 1"
          :title="t(props.total > 1 ? 'setlist.entry.drag' : 'setlist.entry.actions')"
          :aria-label="label('setlist.entry.actions')"
          :aria-expanded="actionsOpen"
          :aria-controls="actionsOpen ? `${rowId}-actions` : undefined"
          data-testid="entry-actions"
          @click="actionsOpen = !actionsOpen"
          @keydown.esc="closeActions"
          @dragstart="emit('dragStart', props.item.entry.id, $event)"
          @dragend="emit('dragEnd')"
        >
          <GripVertical class="size-5" aria-hidden="true" />
          <ChevronDown :class="{ 'rotate-180': actionsOpen }" aria-hidden="true" />
        </Button>
      </div>
    </div>

    <div
      v-if="actionsOpen"
      :id="`${rowId}-actions`"
      class="flex flex-wrap items-center gap-2 border-t pt-2"
      @keydown.esc="closeActions"
    >
      <Button
        type="button"
        variant="outline"
        :disabled="props.busy || props.index === 0"
        :aria-label="label('setlist.entry.up')"
        data-testid="entry-move-up"
        @click="emit('move', 'up')"
      >
        <ArrowUp aria-hidden="true" /> {{ t('setlist.entry.up') }}
      </Button>
      <Button
        type="button"
        variant="outline"
        :disabled="props.busy || props.index === props.total - 1"
        :aria-label="label('setlist.entry.down')"
        data-testid="entry-move-down"
        @click="emit('move', 'down')"
      >
        <ArrowDown aria-hidden="true" /> {{ t('setlist.entry.down') }}
      </Button>
      <Button
        type="button"
        variant="ghost"
        class="ms-auto max-w-full whitespace-normal text-destructive hover:text-destructive"
        :class="{ 'scroll-mb-20': props.actionError }"
        :disabled="removeDisabled"
        :aria-label="label('setlist.entry.remove')"
        :aria-describedby="errorId"
        data-testid="entry-remove"
        @click="emit('remove', $event)"
      >
        <Trash2 aria-hidden="true" /> {{ t('setlist.entry.remove') }}
      </Button>
    </div>

    <!-- The persistent alert in the detail view announces this even if the row disappears. -->
    <p v-if="props.actionError" :id="errorId" class="scroll-mb-20 text-sm text-destructive">
      {{ props.actionError }}
    </p>

    <!-- SET-04: Explicit missing arrangement resolution -->
    <Alert
      v-if="props.item.status === 'missing'"
      role="status"
      class="flex flex-col gap-3"
      data-testid="entry-missing-notice"
    >
      <p class="wrap-anywhere">{{ format('setlist.missingArrangement', { name: missingName }) }}</p>
      <div class="flex flex-wrap gap-2">
        <Button
          type="button"
          :disabled="props.busy"
          class="max-w-full whitespace-normal"
          :aria-label="label('setlist.entry.pickAnother')"
          data-testid="entry-pick-another"
          @click="emit('pickAnother')"
        >
          {{ t('setlist.entry.pickAnother') }}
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
          :aria-label="label('setlist.entry.restoreSong')"
          data-testid="entry-restore-song"
          @click="emit('restoreSong', props.item.song.id)"
        >
          {{ t('setlist.entry.restoreSong') }}
        </Button>
        <Button
          type="button"
          variant="outline"
          class="max-w-full whitespace-normal"
          :aria-label="label('setlist.entry.pickAnother')"
          :disabled="props.busy"
          @click="emit('pickAnother')"
        >
          {{ t('setlist.entry.pickAnother') }}
        </Button>
      </div>
    </Alert>

    <!-- SET-03: Independent per-entry arrangement, key, capo, and performance notes -->
    <div
      v-if="expanded && canEdit"
      :id="`${rowId}-editor`"
      class="flex flex-col gap-3 border-t pt-3"
      data-testid="entry-controls"
      @keydown.esc="closeEditor"
    >
      <div
        v-if="props.item.status !== 'missing'"
        :key="props.resetSelects"
        class="flex flex-col gap-4"
      >
        <Field v-if="props.item.siblings.length > 1">
          <FieldLabel :for="`entry-arr-${props.item.entry.id}`">
            {{ t('setlist.entry.arrangement') }}
          </FieldLabel>
          <NativeSelect
            :id="`entry-arr-${props.item.entry.id}`"
            :aria-label="label('setlist.entry.arrangement')"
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

        <div class="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <div class="flex flex-col gap-2" data-testid="entry-key-field">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex items-baseline gap-2">
                <span class="text-sm font-medium">{{ t('setlist.entry.key') }}</span>
                <span v-if="originalKeyDisplay" class="text-xs text-muted-foreground">
                  {{ format('keyPicker.resetOriginal', { key: originalKeyDisplay }) }}
                </span>
              </div>
              <Button
                v-if="props.item.entry.keyOverride !== null"
                type="button"
                variant="ghost"
                class="min-h-11 gap-1 px-2 text-xs text-muted-foreground"
                :disabled="props.busy"
                data-testid="entry-key-reset"
                @click="onClearKeyOverride"
              >
                <RotateCcw class="size-3.5" aria-hidden="true" />
                <span>
                  {{
                    originalKeyDisplay
                      ? format('keyPicker.resetOriginal', { key: originalKeyDisplay })
                      : t('keyPicker.clear')
                  }}
                </span>
              </Button>
            </div>
            <KeyPicker
              :model-value="pickerKeyValue"
              :original-key="originalKey"
              :allow-mode-switch="originalKey === null"
              :notation="activeNotation"
              :disabled="props.busy"
              :aria-label="label('setlist.entry.key')"
              test-id-prefix="entry-key"
              @update:model-value="onKeyPicked"
            />
          </div>

          <div v-if="props.showCapo" class="flex flex-col gap-2" data-testid="entry-capo-field">
            <div class="flex flex-wrap items-baseline justify-between gap-2">
              <span class="text-sm font-medium">{{ t('setlist.entry.capo') }}</span>
              <span
                v-if="capoShapeDisplay"
                class="text-xs font-medium text-muted-foreground"
                data-testid="entry-shape-key"
              >
                {{ format('perform.shapeKey', { key: capoShapeDisplay }) }}
              </span>
            </div>
            <CapoPicker
              :model-value="effectiveCapo"
              :sounding-key="effectiveSoundingKeyRaw"
              :instrument="activeInstrument"
              :notation="activeNotation"
              :disabled="props.busy"
              :aria-label="label('setlist.entry.capo')"
              test-id-prefix="entry-capo"
              @update:model-value="onCapoPicked"
            />
          </div>
        </div>
      </div>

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
          :aria-label="label(notes.conflict ? 'setlist.notes.draft' : 'setlist.entry.notes')"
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
            :aria-label="label('setlist.notes.keepStored')"
            class="max-w-full whitespace-normal"
            @click="props.cue.discard()"
          >
            {{ t('setlist.notes.keepStored') }}
          </Button>
          <Button
            type="button"
            :disabled="props.held"
            class="max-w-full whitespace-normal"
            :aria-label="label('setlist.notes.replace')"
            @click="props.cue.replace(notes.stored)"
          >
            {{ t('setlist.notes.replace') }}
          </Button>
        </div>
      </div>
      <div v-else class="flex flex-wrap justify-end gap-2">
        <Button
          v-if="notes.failure"
          type="button"
          variant="outline"
          :aria-label="label('action.discard')"
          :disabled="props.held"
          @click="props.cue.discard()"
        >
          {{ t('action.discard') }}
        </Button>
        <Button
          v-if="(notes.dirty || notes.saved) && (!notes.failure || props.cue.retryable())"
          type="button"
          :disabled="props.held || notes.saving"
          :aria-label="label(notes.failure ? 'action.tryAgain' : 'setlist.entry.saveNotes')"
          data-testid="entry-save-notes"
          @click="props.cue.retry()"
        >
          {{ notes.failure ? t('action.tryAgain') : t('setlist.entry.saveNotes') }}
        </Button>
      </div>
    </div>
  </li>
</template>
