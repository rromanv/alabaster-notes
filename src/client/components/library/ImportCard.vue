<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

import ChartView from '@/components/music/ChartView.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { format, t, type CopyKey } from '@/copy/en'
import type { FlagCode } from '@/import/convert'
import { FORMATS, type ImportFormat } from '@/import/detect'
import type { Candidate, Described, Duplicates } from '@/import/review'
import { layoutChart, parseChart, type ChartLayout } from '@/music'
import { readHeader } from '@/music/light'

/**
 * One chart under review (B2 PLAN.md §7.4, §17 AM1, AM2, AM13). Everything shown is read from the
 * chart that would be saved. The text box marks the chart edited only when the musician types.
 */
const props = defineProps<{
  candidate: Candidate
  described: Described
  duplicates: Duplicates
  titleOf: (songId: string) => string
  /** Every song in the library, for "Add as an arrangement". */
  songs: readonly { id: string; title: string }[]
  /** The chosen song was deleted elsewhere: choose again (§7.4). */
  targetGone: boolean
}>()
/** Changes go up as patches by candidate key; ImportView owns the candidates (MR F29). */
const emit = defineEmits<{ update: [key: string, patch: Partial<Candidate>] }>()

const FORMAT_KEYS: Record<ImportFormat, CopyKey> = {
  chordpro: 'import.format.chordpro',
  onsong: 'import.format.onsong',
  chordsOverLyrics: 'import.format.chordsOverLyrics',
  lyricsOnly: 'import.format.lyricsOnly',
}
const FLAG_KEYS: Record<FlagCode, CopyKey> = {
  checkTitle: 'import.flag.checkTitle',
  tabs: 'import.flag.tabs',
  maybeChords: 'import.flag.maybeChords',
  padded: 'import.flag.padded',
  bracketText: 'import.flag.bracketText',
  braceText: 'import.flag.braceText',
  hashText: 'import.flag.hashText',
  unknownHeader: 'import.flag.unknownHeader',
  headerBraces: 'import.flag.headerBraces',
  headerValue: 'import.flag.headerValue',
  readAsDetails: 'import.flag.readAsDetails',
}

const c = computed(() => props.candidate)
const name = computed(() => c.value.name ?? t('import.pastedName'))
const showChart = ref(false)
const editing = ref(false)
const layout = shallowRef<ChartLayout | null>(null)

const parsed = computed(() => parseChart(props.described.source))
const unreadable = computed(
  () =>
    parsed.value.mode !== 'structured' ||
    parsed.value.issues.some((issue) => issue.code === 'unreadableLine'),
)
watch(
  [showChart, () => props.described.source],
  () => {
    layout.value = showChart.value ? layoutChart(parsed.value, {}) : null
  },
  { immediate: true },
)

function flagText(code: FlagCode, line: number): string {
  return code === 'checkTitle' ? t(FLAG_KEYS[code]) : format(FLAG_KEYS[code], { line })
}

function set<K extends keyof Candidate>(key: K, value: Candidate[K]): void {
  emit('update', c.value.key, { [key]: value })
}

function accept(field: 'title' | 'artist'): void {
  const next = new Set(c.value.accepted)
  next.add(field)
  set('accepted', next)
}

/**
 * A different format is a fresh reading of the file. It's offered only while the text is as read,
 * so an edit is never dropped by changing it; Start Over From the File drops edits on purpose.
 */
function chooseFormat(value: string): void {
  if (c.value.edited !== null) return
  set('format', FORMATS.find((f) => f === value) ?? c.value.detected)
  set('accepted', new Set())
}
function startOver(): void {
  clearTimeout(timer)
  draft.value = null
  set('edited', null)
}

// The text box re-reads the chart when typing pauses, not on every keystroke. There's no commit
// on blur: Import takes pending text itself, and a blur commit would move the page mid-click.
const draft = ref<string | null>(null)
let timer: ReturnType<typeof setTimeout> | undefined
function onText(value: string): void {
  draft.value = value
  clearTimeout(timer)
  timer = setTimeout(commitText, 300)
}
function commitText(): void {
  clearTimeout(timer)
  if (draft.value === null) return
  // The key always lives in the chart, so it reads from the new text again. A title typed for a
  // chart without {title} names the song only, so it stays unless the text now has its own.
  set('chartKey', null)
  if (readHeader(draft.value).title !== null) set('title', null)
  set('edited', draft.value)
  draft.value = null
}
/**
 * Title and Key apply to the chart text as it is now: text still waiting for its pause is taken
 * first, so committing it later can never undo a newer field edit.
 */
function setField(field: 'title' | 'chartKey', value: string): void {
  commitText()
  set(field, value)
}

// Import Charts takes text still waiting for the pause, so nothing typed is left behind.
defineExpose({ flush: commitText })
onBeforeUnmount(() => {
  clearTimeout(timer)
})

// Songs with the same title first, then the rest of the library by title.
const targets = computed(() => {
  const first = new Set(props.duplicates.sameTitle)
  return [
    ...props.songs.filter((song) => first.has(song.id)),
    ...props.songs.filter((song) => !first.has(song.id)),
  ]
})
</script>

<template>
  <article
    class="flex min-w-0 flex-col gap-3 rounded-lg border p-4"
    data-testid="import-card"
    :data-choice="c.choice"
  >
    <h2 class="font-semibold break-words">{{ name }}</h2>

    <div class="flex flex-wrap gap-3">
      <Field class="w-auto">
        <FieldLabel :for="`format-${c.key}`">{{ t('import.format') }}</FieldLabel>
        <NativeSelect
          :id="`format-${c.key}`"
          :model-value="c.format"
          :disabled="c.edited !== null || draft !== null"
          @update:model-value="(value) => value !== undefined && chooseFormat(value)"
        >
          <option v-for="option in FORMATS" :key="option" :value="option">
            {{ t(FORMAT_KEYS[option]) }}
          </option>
        </NativeSelect>
      </Field>
      <Field class="min-w-48 flex-1">
        <FieldLabel :for="`title-${c.key}`">{{ t('form.title') }}</FieldLabel>
        <Input
          :id="`title-${c.key}`"
          data-testid="import-title"
          :model-value="c.title ?? described.title"
          @update:model-value="(value) => setField('title', value)"
        />
      </Field>
      <Field class="w-28">
        <FieldLabel :for="`key-${c.key}`">{{ t('form.key') }}</FieldLabel>
        <Input
          :id="`key-${c.key}`"
          data-testid="import-key"
          :model-value="c.chartKey ?? described.key ?? ''"
          @update:model-value="(value) => setField('chartKey', value)"
        />
      </Field>
    </div>

    <div
      v-if="described.suggestions.some((s) => !c.accepted.has(s.field))"
      class="flex flex-wrap gap-2"
    >
      <template v-for="suggestion in described.suggestions" :key="suggestion.field">
        <Button
          v-if="!c.accepted.has(suggestion.field)"
          variant="outline"
          @click="accept(suggestion.field)"
        >
          {{
            format('action.useSuggestion', {
              value: suggestion.value,
              field: t(suggestion.field === 'title' ? 'import.field.title' : 'import.field.artist'),
            })
          }}
        </Button>
      </template>
    </div>

    <p v-if="unreadable" role="status" class="font-medium">{{ t('import.invalidChart') }}</p>
    <p v-if="targetGone" role="alert" data-testid="target-gone">{{ t('import.targetGone') }}</p>
    <p v-if="described.invalidEdit" role="alert">{{ t('import.flag.invalidEdit') }}</p>
    <div v-if="described.flags.length > 0">
      <h3 class="text-sm font-medium">{{ t('import.problems') }}</h3>
      <ul class="list-disc pl-5 text-sm">
        <li v-for="(flag, index) in described.flags" :key="index">
          {{ flagText(flag.code, flag.line) }}
        </li>
      </ul>
    </div>

    <p v-if="duplicates.sameChart.length > 0" class="flex flex-wrap items-center gap-2 text-sm">
      <Badge variant="secondary">{{ t('import.sameChart') }}</Badge>
    </p>
    <p v-else-if="duplicates.sameTitle.length > 0" class="text-sm">
      {{ format('import.sameTitle', { title: titleOf(duplicates.sameTitle[0] ?? '') }) }}
    </p>
    <p v-if="duplicates.sameTitleInImport.length > 0" class="text-sm">
      {{ t('import.sameTitleInImport') }}
    </p>

    <!-- Native radios: accessible as they are, styled through accent-color (MR F18). -->
    <FieldSet class="gap-1">
      <FieldLegend variant="label" class="mb-1">{{ t('import.choice') }}</FieldLegend>
      <label class="flex min-h-11 items-center gap-2">
        <input
          type="radio"
          :name="`choice-${c.key}`"
          class="size-5"
          :checked="c.choice === 'new'"
          @change="set('choice', 'new')"
        />
        {{ t('import.choice.new') }}
      </label>
      <label v-if="targets.length > 0" class="flex min-h-11 items-center gap-2">
        <input
          type="radio"
          :name="`choice-${c.key}`"
          class="size-5"
          :checked="c.choice === 'arrangement'"
          @change="
            () => {
              if (c.target === null) set('target', targets[0]?.id ?? null)
              set('choice', 'arrangement')
            }
          "
        />
        {{ t('import.choice.arrangement') }}
      </label>
      <Field v-if="c.choice === 'arrangement'" class="pl-7">
        <FieldLabel :for="`target-${c.key}`">{{ t('import.target') }}</FieldLabel>
        <NativeSelect
          :id="`target-${c.key}`"
          :model-value="c.target ?? ''"
          @update:model-value="(value) => value !== undefined && set('target', value)"
        >
          <option v-for="target in targets" :key="target.id" :value="target.id">
            {{ target.title }}
          </option>
        </NativeSelect>
      </Field>
      <label class="flex min-h-11 items-center gap-2">
        <input
          type="radio"
          :name="`choice-${c.key}`"
          class="size-5"
          :checked="c.choice === 'skip'"
          @change="set('choice', 'skip')"
        />
        {{ t('import.choice.skip') }}
      </label>
    </FieldSet>

    <div class="flex flex-wrap gap-2">
      <Button variant="outline" :aria-expanded="showChart" @click="showChart = !showChart">
        {{ showChart ? t('action.hideChart') : t('action.showChart') }}
      </Button>
      <Button variant="outline" :aria-expanded="editing" @click="editing = !editing">
        {{ t('action.editChartText') }}
      </Button>
    </div>
    <!-- Shown from the first keystroke, so nothing appears above Import mid-click. -->
    <div
      v-if="c.edited !== null || draft !== null"
      class="flex flex-wrap items-center gap-2"
      role="status"
    >
      <p class="text-sm">{{ t('import.editedNote') }}</p>
      <Button variant="outline" @click="startOver">{{ t('action.resetChartText') }}</Button>
    </div>
    <Field v-if="editing">
      <FieldLabel :for="`text-${c.key}`">{{ t('import.chartText') }}</FieldLabel>
      <Textarea
        :id="`text-${c.key}`"
        rows="12"
        class="font-mono text-sm"
        :model-value="draft ?? described.source"
        @update:model-value="onText"
      />
    </Field>
    <ChartView v-if="layout" :layout="layout" />
  </article>
</template>
