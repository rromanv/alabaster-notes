<script setup lang="ts">
import { computed, nextTick, ref, useTemplateRef, watch } from 'vue'

import BassChordDiagram from '@/components/music/BassChordDiagram.vue'
import GuitarChordDiagram from '@/components/music/GuitarChordDiagram.vue'
import PianoChordView from '@/components/music/PianoChordView.vue'
import UkuleleChordDiagram from '@/components/music/UkuleleChordDiagram.vue'
import { Button } from '@/components/ui/button'
import { Field, FieldDescription, FieldError, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t, type CopyKey } from '@/copy/en'
import { chordsInSong, keyAt, paletteLists, readChordEntry } from '@/editor/chords'
import { INSTRUMENT_OPTIONS } from '@/library/instrument-options'
import { KEYS } from '@/library/key-options'
import {
  analyzeChordForCustom,
  bass,
  extractChordDefinitions,
  guitar,
  isInstrumentId,
  parseKey,
  piano,
  ukulele,
  type BassDiagram,
  type GuitarDiagram,
  type InstrumentId,
  type MusicKey,
  type ParsedChart,
  type PianoDiagram,
  type UkuleleDiagram,
  type Unavailable,
} from '@/music'

/**
 * The chord palette (B3 PLAN.md §6): suggestions from the key at the cursor (or one chosen for this
 * session only), the chart's own chords and a typed chord, each shown with its diagram. Nothing
 * changes until Insert, Replace or Remove is pressed (EDT-09, MUS-04); the instrument is a device
 * preference and never touches the chart (MUS-07).
 */
export type PaletteTarget =
  | { readonly kind: 'insert'; readonly line: number }
  | { readonly kind: 'chord'; readonly inner: string; readonly line: number }
  | { readonly kind: 'blocked'; readonly line: number | null }

const props = defineProps<{
  parsed: ParsedChart | null
  target: PaletteTarget
  instrument: InstrumentId
  /** Optional session-level key override (preserved when the mobile panel closes, Astra R13). */
  chosenKey?: string
  disabled?: boolean
  /** Why there is no place to add a chord (the cursor, or Preview having none). */
  blockedNote?: CopyKey
}>()
const emit = defineEmits<{
  insert: [inner: string]
  replace: [inner: string]
  remove: []
  instrument: [value: InstrumentId]
  'update:chosenKey': [value: string]
  /** Escape in the chord field: back to the editor. */
  done: []
}>()

const localKey = ref('')
const chosenKey = computed({
  get: () => props.chosenKey ?? localKey.value,
  set: (value: string) => {
    localKey.value = value
    emit('update:chosenKey', value)
  },
})
const candidate = ref<string | null>(null)
const typed = ref('')
const typedTouched = ref(false)
const entry = useTemplateRef<{ $el: HTMLInputElement }>('entry')

const key = computed<MusicKey | null>(() => {
  if (chosenKey.value !== '') return parseKey(chosenKey.value)?.key ?? null
  return props.parsed === null ? null : keyAt(props.parsed, props.target.line)
})
const lists = computed(() => paletteLists(key.value))
const songChords = computed(() => (props.parsed === null ? [] : chordsInSong(props.parsed)))
const groups = computed(() =>
  [
    {
      id: 'triads',
      heading: t('palette.triads'),
      names: lists.value.triads.map((entry) => entry.symbol),
    },
    {
      id: 'sevenths',
      heading: t('palette.sevenths'),
      names: lists.value.sevenths.map((entry) => entry.symbol),
    },
    { id: 'song', heading: t('palette.inSong'), names: songChords.value },
  ].filter((group) => group.names.length > 0),
)
const typedEntry = computed(() => readChordEntry(typed.value))
const typedError = computed(
  () => typedTouched.value && typed.value.trim() !== '' && !typedEntry.value.ok,
)
const current = computed(() => (props.target.kind === 'chord' ? props.target.inner.trim() : null))

watch(typed, () => {
  if (typedEntry.value.ok) candidate.value = typedEntry.value.inner
})

function choose(name: string): void {
  candidate.value = name
}

type Shown =
  | {
      readonly name: string
      readonly instrument: 'guitar'
      readonly diagram: GuitarDiagram | Unavailable
    }
  | {
      readonly name: string
      readonly instrument: 'ukulele'
      readonly diagram: UkuleleDiagram | Unavailable
    }
  | {
      readonly name: string
      readonly instrument: 'bass'
      readonly diagram: BassDiagram | Unavailable
    }
  | {
      readonly name: string
      readonly instrument: 'piano'
      readonly diagram: PianoDiagram | Unavailable
    }

const customChords = computed(() =>
  props.parsed === null ? [] : extractChordDefinitions(props.parsed).definitions,
)

function diagramOf(name: string | null): Shown | null {
  if (name === null || name.startsWith('*')) return null
  const analysis = analyzeChordForCustom(name, customChords.value)
  const unavailable: Unavailable = { status: 'unavailable', reason: 'notAChord' }
  const context = { capo: 0, regionKey: key.value, customChords: customChords.value }
  switch (props.instrument) {
    case 'guitar':
      return {
        name,
        instrument: 'guitar',
        diagram: analysis.kind === 'chord' ? guitar.diagram(analysis, context) : unavailable,
      }
    case 'ukulele':
      return {
        name,
        instrument: 'ukulele',
        diagram: analysis.kind === 'chord' ? ukulele.diagram(analysis, context) : unavailable,
      }
    case 'bass':
      return {
        name,
        instrument: 'bass',
        diagram: analysis.kind === 'chord' ? bass.diagram(analysis, context) : unavailable,
      }
    case 'piano':
      return {
        name,
        instrument: 'piano',
        diagram: analysis.kind === 'chord' ? piano.diagram(analysis, context) : unavailable,
      }
  }
}

function onInstrumentChange(value: unknown): void {
  if (isInstrumentId(value)) emit('instrument', value)
}

const candidateDiagram = computed(() => diagramOf(candidate.value))
const currentDiagram = computed(() => (candidate.value === null ? null : diagramOf(current.value)))

function insert(): void {
  if (candidate.value !== null) emit('insert', candidate.value)
}
function replace(): void {
  if (candidate.value !== null) emit('replace', candidate.value)
}

/** `[` was typed in Visual: the chord field takes focus (§6.2). */
async function focusEntry(): Promise<void> {
  await nextTick()
  entry.value?.$el.focus()
}

function onEntryKey(event: KeyboardEvent): void {
  if (props.disabled) return
  if (event.key === 'Escape') {
    event.preventDefault()
    emit('done')
  } else if (event.key === 'Enter') {
    event.preventDefault()
    typedTouched.value = true
    if (!typedEntry.value.ok) return
    if (props.target.kind === 'insert') insert()
    else if (props.target.kind === 'chord') replace()
  }
}

defineExpose({ focusEntry })
</script>

<template>
  <section
    aria-labelledby="palette-heading"
    class="flex flex-col gap-4"
    data-testid="chord-palette"
  >
    <h2 id="palette-heading" class="text-lg font-semibold">{{ t('palette.heading') }}</h2>

    <label class="flex flex-col gap-1">
      <span class="text-sm font-medium">{{ t('palette.keyLabel') }}</span>
      <NativeSelect v-model="chosenKey" data-testid="palette-key">
        <option value="">{{ t('palette.keyChart') }}</option>
        <option v-for="option in KEYS" :key="option" :value="option">{{ option }}</option>
      </NativeSelect>
    </label>

    <div class="flex flex-col gap-1 text-sm">
      <template v-if="lists.keyName !== null">
        <p data-testid="palette-based-on">
          {{ format('palette.basedOnKey', { key: lists.keyName }) }}
        </p>
        <p class="text-muted-foreground">
          {{ format('palette.scale', { key: lists.keyName, notes: lists.scale.join(' ') }) }}
        </p>
      </template>
      <p v-else data-testid="palette-no-key">{{ t('palette.noKey') }}</p>
    </div>

    <div v-for="group in groups" :key="group.id" class="flex flex-col gap-2">
      <h3 :id="`palette-${group.id}`" class="text-sm font-medium">{{ group.heading }}</h3>
      <div role="group" :aria-labelledby="`palette-${group.id}`" class="flex flex-wrap gap-2">
        <Button
          v-for="name in group.names"
          :key="`${group.id}-${name}`"
          :variant="candidate === name ? 'default' : 'outline'"
          class="min-h-11 min-w-11"
          :aria-pressed="candidate === name ? 'true' : 'false'"
          data-testid="palette-chord"
          @click="choose(name)"
        >
          {{ name }}
        </Button>
      </div>
    </div>

    <Field :data-invalid="typedError ? 'true' : undefined">
      <FieldLabel for="palette-entry">{{ t('palette.typeLabel') }}</FieldLabel>
      <Input
        id="palette-entry"
        ref="entry"
        v-model="typed"
        autocomplete="off"
        autocapitalize="off"
        spellcheck="false"
        :aria-invalid="typedError ? 'true' : undefined"
        :aria-describedby="typedError ? 'palette-entry-error' : 'palette-entry-hint'"
        @blur="typedTouched = true"
        @keydown="onEntryKey"
      />
      <FieldDescription v-if="!typedError" id="palette-entry-hint">{{
        t('palette.typeHint')
      }}</FieldDescription>
      <FieldError v-else id="palette-entry-error">{{ t('palette.invalid') }}</FieldError>
    </Field>

    <div class="flex flex-col gap-2">
      <span id="palette-instrument" class="text-sm font-medium">{{ t('palette.instrument') }}</span>
      <ToggleGroup
        type="single"
        variant="filter"
        :spacing="1"
        aria-labelledby="palette-instrument"
        class="grid w-full grid-cols-2 sm:grid-cols-4"
        :model-value="instrument"
        @update:model-value="onInstrumentChange"
      >
        <ToggleGroupItem
          v-for="option in INSTRUMENT_OPTIONS"
          :key="option.value"
          :value="option.value"
          class="min-h-11 px-2"
          :data-testid="`palette-instrument-${option.value}`"
        >
          {{ t(option.labelKey) }}
        </ToggleGroupItem>
      </ToggleGroup>
    </div>

    <div
      v-if="candidateDiagram !== null"
      class="flex flex-wrap gap-4"
      data-testid="palette-preview"
    >
      <figure v-if="currentDiagram !== null && current !== candidate" class="flex flex-col gap-1">
        <figcaption class="text-sm font-medium">
          {{ format('palette.current', { chord: currentDiagram.name }) }}
        </figcaption>
        <GuitarChordDiagram
          v-if="currentDiagram.instrument === 'guitar'"
          :diagram="currentDiagram.diagram"
          :chord="currentDiagram.name"
        />
        <UkuleleChordDiagram
          v-else-if="currentDiagram.instrument === 'ukulele'"
          :diagram="currentDiagram.diagram"
          :chord="currentDiagram.name"
        />
        <BassChordDiagram
          v-else-if="currentDiagram.instrument === 'bass'"
          :diagram="currentDiagram.diagram"
          :chord="currentDiagram.name"
        />
        <PianoChordView v-else :diagram="currentDiagram.diagram" :chord="currentDiagram.name" />
      </figure>
      <figure class="flex flex-col gap-1">
        <figcaption class="text-sm font-medium">
          {{ format('palette.candidate', { chord: candidateDiagram.name }) }}
        </figcaption>
        <GuitarChordDiagram
          v-if="candidateDiagram.instrument === 'guitar'"
          :diagram="candidateDiagram.diagram"
          :chord="candidateDiagram.name"
        />
        <UkuleleChordDiagram
          v-else-if="candidateDiagram.instrument === 'ukulele'"
          :diagram="candidateDiagram.diagram"
          :chord="candidateDiagram.name"
        />
        <BassChordDiagram
          v-else-if="candidateDiagram.instrument === 'bass'"
          :diagram="candidateDiagram.diagram"
          :chord="candidateDiagram.name"
        />
        <PianoChordView v-else :diagram="candidateDiagram.diagram" :chord="candidateDiagram.name" />
      </figure>
    </div>

    <p
      v-if="target.kind === 'blocked'"
      class="text-sm text-muted-foreground"
      data-testid="palette-blocked"
    >
      {{ t(blockedNote ?? 'palette.placeCursor') }}
    </p>
    <div class="flex flex-wrap gap-2">
      <Button
        v-if="target.kind === 'insert'"
        class="min-h-11"
        :disabled="disabled || candidate === null"
        data-testid="palette-insert"
        @click="insert"
      >
        {{
          candidate === null
            ? t('action.insertAChord')
            : format('action.insertChord', { chord: candidate })
        }}
      </Button>
      <template v-else-if="target.kind === 'chord' && current !== null">
        <Button
          class="min-h-11"
          :disabled="disabled || candidate === null || candidate === current"
          data-testid="palette-replace"
          @click="replace"
        >
          {{
            candidate === null || candidate === current
              ? format('action.replaceOnly', { chord: current })
              : format('action.replaceChord', { from: current, to: candidate })
          }}
        </Button>
        <Button
          variant="outline"
          class="min-h-11"
          :disabled="disabled"
          data-testid="palette-remove"
          @click="emit('remove')"
        >
          {{ format('action.removeChord', { chord: current }) }}
        </Button>
      </template>
    </div>
  </section>
</template>
