<script setup lang="ts">
import { Minus, Plus, RotateCcw } from '@lucide/vue'
import { computed } from 'vue'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Field, FieldLabel } from '@/components/ui/field'
import { NativeSelect } from '@/components/ui/native-select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy/en'
import { INSTRUMENT_OPTIONS } from '@/library/instrument-options'
import { isInstrumentId, type InstrumentId } from '@/music/light'
import { useReadinessStore } from '@/stores/readiness'

const readiness = useReadinessStore()

const props = defineProps<{
  open: boolean
  instrument: InstrumentId
  capoApplicable: boolean
  openingKeyLabel: string | null
  soundingKeyLabel: string | null
  shapeKeyLabel: string | null
  availableKeys: readonly string[]
  selectedKey: string | null
  soundingSemitones: number
  effectiveCapo: number
  inSetlist: boolean
  hasSessionChanges: boolean
  applying?: boolean
  applyMessage: string | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:instrument': [value: InstrumentId]
  selectKey: [value: string | null]
  stepSemitone: [delta: -1 | 1]
  selectCapo: [fret: number]
  reset: []
  applyToSetlist: []
  openSaveAsNew: []
}>()

const capoOptions = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11] as const

const canSaveTransposed = computed(() => props.soundingSemitones !== 0)
const canApplyToSetlist = computed(() => props.inSetlist && props.openingKeyLabel !== null)
const selectableKeys = computed(() =>
  props.availableKeys.filter((k) => k !== props.openingKeyLabel),
)

const shiftLabel = computed(() => {
  if (props.soundingSemitones === 0) return null
  const signed =
    props.soundingSemitones > 6 ? props.soundingSemitones - 12 : props.soundingSemitones
  const text = signed > 0 ? `+${signed}` : String(signed)
  return Math.abs(signed) === 1
    ? format('perform.halfStepShift.one', { delta: text })
    : format('perform.halfStepShift.other', { delta: text })
})

function onInstrumentChange(val: unknown): void {
  if (readiness.resuming) return
  if (isInstrumentId(val)) emit('update:instrument', val)
}

function onKeySelect(val: unknown): void {
  if (readiness.resuming) return
  if (typeof val !== 'string') return
  emit('selectKey', val === '' ? null : val)
}

function onCapoSelect(val: unknown): void {
  if (readiness.resuming) return
  if (typeof val !== 'string') return
  const parsed = Number(val)
  if (Number.isInteger(parsed) && parsed >= 0 && parsed <= 11) emit('selectCapo', parsed)
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="max-h-[85dvh] overflow-y-auto" data-testid="perf-key-dialog">
      <DialogHeader>
        <DialogTitle>{{ t('perform.keyAndCapo') }}</DialogTitle>
        <DialogDescription>{{ t('perform.keyAndCapoDescription') }}</DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-5" :inert="readiness.resuming">
        <div class="flex flex-col gap-2">
          <span id="perf-instrument-label" class="text-sm font-medium">
            {{ t('palette.instrument') }}
          </span>
          <ToggleGroup
            type="single"
            variant="filter"
            :spacing="1"
            :disabled="readiness.resuming"
            :model-value="props.instrument"
            aria-labelledby="perf-instrument-label"
            class="grid w-full grid-cols-2 sm:grid-cols-4"
            data-testid="perf-instrument"
            @update:model-value="onInstrumentChange"
          >
            <ToggleGroupItem
              v-for="option in INSTRUMENT_OPTIONS"
              :key="option.value"
              :value="option.value"
              class="min-h-11 px-2"
              :data-testid="`perf-instrument-${option.value}`"
            >
              {{ t(option.labelKey) }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-between gap-3">
            <span class="text-sm font-medium">{{ t('perform.soundingKey') }}</span>
            <div class="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="size-11"
                :disabled="props.applying || readiness.resuming"
                :aria-label="t('perform.transposeDown')"
                data-testid="perf-transpose-down"
                @click="emit('stepSemitone', -1)"
              >
                <Minus aria-hidden="true" />
              </Button>
              <span
                class="min-w-16 text-center text-base font-semibold tabular-nums"
                data-testid="perf-sounding-key"
              >
                {{ props.soundingKeyLabel ?? shiftLabel ?? t('setlist.entry.keyOriginalUnset') }}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                class="size-11"
                :disabled="props.applying || readiness.resuming"
                :aria-label="t('perform.transposeUp')"
                data-testid="perf-transpose-up"
                @click="emit('stepSemitone', 1)"
              >
                <Plus aria-hidden="true" />
              </Button>
            </div>
          </div>

          <Field v-if="props.openingKeyLabel !== null">
            <FieldLabel for="perf-key-select" class="sr-only">
              {{ t('perform.soundingKey') }}
            </FieldLabel>
            <NativeSelect
              id="perf-key-select"
              :model-value="props.selectedKey ?? ''"
              :disabled="props.applying || readiness.resuming"
              data-testid="perf-key-select"
              @update:model-value="onKeySelect"
            >
              <option value="">
                {{ format('setlist.entry.keyOriginal', { key: props.openingKeyLabel }) }}
              </option>
              <option v-for="k in selectableKeys" :key="k" :value="k">{{ k }}</option>
            </NativeSelect>
          </Field>
          <p v-else class="text-sm text-muted-foreground">
            {{ t('perform.keylessNotice') }}
          </p>
        </div>

        <Field v-if="props.capoApplicable" data-testid="perf-capo-field">
          <FieldLabel for="perf-capo-select">{{ t('setlist.entry.capo') }}</FieldLabel>
          <NativeSelect
            id="perf-capo-select"
            :model-value="String(props.effectiveCapo)"
            :disabled="props.applying || readiness.resuming"
            data-testid="perf-capo-select"
            @update:model-value="onCapoSelect"
          >
            <option v-for="fret in capoOptions" :key="fret" :value="String(fret)">
              {{
                fret === 0
                  ? t('setlist.entry.capoNone')
                  : format('setlist.entry.capoFret', { fret })
              }}
            </option>
          </NativeSelect>
          <p
            v-if="props.shapeKeyLabel && props.effectiveCapo > 0"
            class="text-sm text-muted-foreground"
            data-testid="perf-shape-key"
          >
            {{ format('perform.shapeKey', { key: props.shapeKeyLabel }) }}
          </p>
        </Field>

        <div class="flex flex-col gap-2 border-t pt-4">
          <Button
            v-if="props.hasSessionChanges"
            type="button"
            variant="outline"
            class="min-h-11"
            :disabled="props.applying || readiness.resuming"
            data-testid="perf-reset-key"
            @click="emit('reset')"
          >
            <RotateCcw aria-hidden="true" />
            {{ t('perform.resetKeyCapo') }}
          </Button>

          <Button
            v-if="canApplyToSetlist"
            type="button"
            variant="outline"
            class="min-h-11"
            :disabled="props.applying || readiness.resuming"
            data-testid="perf-apply-setlist"
            @click="emit('applyToSetlist')"
          >
            {{ t('perform.applyToSetlist') }}
          </Button>
          <p v-if="props.applyMessage" class="text-sm text-muted-foreground" role="status">
            {{ props.applyMessage }}
          </p>

          <Button
            type="button"
            class="min-h-11"
            :disabled="!canSaveTransposed || readiness.resuming"
            data-testid="perf-save-as-new"
            @click="emit('openSaveAsNew')"
          >
            {{ t('perform.saveAsArrangement') }}
          </Button>
          <p v-if="!canSaveTransposed" class="text-xs text-muted-foreground">
            {{ t('perform.saveAsArrangementNoTranspose') }}
          </p>
        </div>
      </div>

      <DialogFooter>
        <Button type="button" variant="outline" @click="emit('update:open', false)">
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
