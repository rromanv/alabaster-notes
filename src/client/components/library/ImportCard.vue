<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'

import ChartView from '@/components/music/ChartView.vue'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel, FieldLegend, FieldSet } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { Textarea } from '@/components/ui/textarea'
import { format, t, type CopyKey } from '@/copy'
import type { FlagCode } from '@/import/convert'
import { FORMATS, type ImportFormat } from '@/import/detect'
import {
  parseTarget,
  serializeTarget,
  titleKey,
  type ArrangementTarget,
  type Candidate,
  type Described,
  type Duplicates,
} from '@/import/review'
import { layoutChart, parseChart, type ChartLayout } from '@/music'
import { readHeader } from '@/music/light'

import { LIMITS } from '../../../shared/limits'

export type TargetStatus = 'ok' | 'deleted' | 'batch-gone' | 'none-left'

export interface BatchTargetOption {
  readonly key: string
  readonly title: string
  readonly label: string
}

/**
 * One chart under review (B2 PLAN.md §7.4, §17 AM1, AM2, AM13; v0.5.0 multi-arrangement linking).
 * Everything shown is read from the chart that would be saved. The text box marks the chart edited
 * only when the musician types.
 */
const props = defineProps<{
  candidate: Candidate
  described: Described
  duplicates: Duplicates
  titleOf: (songId: string) => string
  /** Every song in the library, for "Add as an arrangement". */
  songs: readonly { readonly id: string; readonly title: string }[]
  /** Other cards in this import currently set to "Import as a new song". */
  batchSongs: readonly BatchTargetOption[]
  /** Validation status of the current arrangement target. */
  targetStatus: TargetStatus
  /** Default arrangement name shown as placeholder and fallback when blank. */
  defaultArrangementName: string
  /** Whether to show the editable Arrangement name field while set to "Import as a new song". */
  showNewArrangementName: boolean
  /** Count of other cards in this import targeting this card as their parent song. */
  linkedChildrenCount: number
  /** Calm auto-link note when matched from `charts.json` and still valid/unchosen (AM5). */
  autoLinkNote: string | null
  /** Suppress noisy same-title-in-import warning when every matching card is already linked/skipped. */
  suppressSameTitleInImport: boolean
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
  keyNormalized: 'import.flag.keyNormalized',
  entitiesCleaned: 'import.flag.entitiesCleaned',
  ocrUncertain: 'import.flag.ocrUncertain',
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

function patch(update: Partial<Candidate>): void {
  emit('update', c.value.key, update)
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
  patch({
    format: FORMATS.find((f) => f === value) ?? c.value.detected,
    accepted: new Set(),
  })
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
  patch({
    chartKey: null,
    ...(readHeader(draft.value).title !== null ? { title: null } : {}),
    edited: draft.value,
  })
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
defineExpose({ flush: commitText, pendingText: () => draft.value })
onBeforeUnmount(() => {
  clearTimeout(timer)
})

const ownTitleKey = computed(() => titleKey(props.described.title))

// In-batch new songs: same-title cards first, then the rest in card order.
const orderedBatchSongs = computed(() => {
  const key = ownTitleKey.value
  return [
    ...props.batchSongs.filter((entry) => titleKey(entry.title) === key),
    ...props.batchSongs.filter((entry) => titleKey(entry.title) !== key),
  ]
})

// Existing songbook songs: same-title matches first, then the rest by title.
const orderedLibrarySongs = computed(() => {
  const first = new Set(props.duplicates.sameTitle)
  return [
    ...props.songs.filter((song) => first.has(song.id)),
    ...props.songs.filter((song) => !first.has(song.id)),
  ]
})

const totalTargets = computed(
  () => orderedBatchSongs.value.length + orderedLibrarySongs.value.length,
)

function preferredTarget(): ArrangementTarget | null {
  const key = ownTitleKey.value
  const sameBatch = orderedBatchSongs.value.find((entry) => titleKey(entry.title) === key)
  if (sameBatch !== undefined) return { kind: 'candidate', candidateKey: sameBatch.key }
  const firstSameLib = props.duplicates.sameTitle[0]
  if (firstSameLib !== undefined && orderedLibrarySongs.value.some((s) => s.id === firstSameLib)) {
    return { kind: 'song', songId: firstSameLib }
  }
  const firstBatch = orderedBatchSongs.value[0]
  if (firstBatch !== undefined) return { kind: 'candidate', candidateKey: firstBatch.key }
  const firstLib = orderedLibrarySongs.value[0]
  if (firstLib !== undefined) return { kind: 'song', songId: firstLib.id }
  return null
}

function hasLiveTarget(target: ArrangementTarget | null): target is ArrangementTarget {
  if (target === null) return false
  return target.kind === 'candidate'
    ? orderedBatchSongs.value.some((entry) => entry.key === target.candidateKey)
    : orderedLibrarySongs.value.some((song) => song.id === target.songId)
}

function chooseArrangement(): void {
  const target = hasLiveTarget(c.value.target) ? c.value.target : preferredTarget()
  patch({ choice: 'arrangement', target })
}

function onTargetSelect(value: string | undefined): void {
  if (value === undefined) return
  const parsedTarget = parseTarget(value)
  if (parsedTarget !== null) set('target', parsedTarget)
}

const targetInvalid = computed(() => props.targetStatus !== 'ok')
const targetAlertText = computed(() => {
  if (props.targetStatus === 'deleted') return t('import.targetGone')
  if (props.targetStatus === 'batch-gone') return t('import.targetBatchGone')
  if (props.targetStatus === 'none-left') return t('import.targetNoneLeft')
  return null
})
const targetSelectValue = computed(() =>
  targetInvalid.value ? '' : serializeTarget(c.value.target),
)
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
    <p
      v-if="targetAlertText !== null"
      :id="`target-error-${c.key}`"
      role="alert"
      data-testid="target-gone"
    >
      {{ targetAlertText }}
    </p>
    <p v-if="described.invalidEdit" role="alert">{{ t('import.flag.invalidEdit') }}</p>
    <p v-if="described.tooLarge" role="alert" data-testid="import-too-large">
      {{ t('import.flag.tooLarge') }}
    </p>
    <div v-if="described.flags.length > 0">
      <h3 class="text-sm font-medium">{{ t('import.problems') }}</h3>
      <ul class="list-disc pl-5 text-sm">
        <li v-for="(flag, index) in described.flags" :key="index">
          {{ flagText(flag.code, flag.line) }}
        </li>
      </ul>
    </div>

    <p
      v-if="autoLinkNote !== null"
      class="text-sm text-muted-foreground"
      data-testid="import-auto-linked"
    >
      {{ autoLinkNote }}
    </p>
    <template v-else>
      <p v-if="duplicates.sameChart.length > 0" class="flex flex-wrap items-center gap-2 text-sm">
        <Badge variant="secondary">{{ t('import.sameChart') }}</Badge>
      </p>
      <p v-else-if="duplicates.sameTitle.length > 0" class="text-sm">
        {{ format('import.sameTitle', { title: titleOf(duplicates.sameTitle[0] ?? '') }) }}
      </p>
      <p
        v-if="!suppressSameTitleInImport && duplicates.sameTitleInImport.length > 0"
        class="text-sm"
      >
        {{ t('import.sameTitleInImport') }}
      </p>
    </template>
    <p
      v-if="c.choice === 'new' && linkedChildrenCount > 0"
      class="text-sm text-muted-foreground"
      data-testid="import-linked-children"
    >
      {{
        linkedChildrenCount === 1
          ? t('import.linkedChildren.one')
          : format('import.linkedChildren.other', { count: linkedChildrenCount })
      }}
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
      <Field v-if="c.choice === 'new' && showNewArrangementName" class="pl-7">
        <FieldLabel :for="`arrangement-${c.key}`">{{ t('import.arrangementName') }}</FieldLabel>
        <Input
          :id="`arrangement-${c.key}`"
          data-testid="import-arrangement-name"
          :maxlength="LIMITS.arrangementName"
          :placeholder="defaultArrangementName"
          :model-value="c.arrangementName ?? defaultArrangementName"
          @update:model-value="(value) => set('arrangementName', value)"
        />
      </Field>
      <label
        v-if="totalTargets > 0 || c.choice === 'arrangement'"
        class="flex min-h-11 items-center gap-2"
      >
        <input
          type="radio"
          :name="`choice-${c.key}`"
          class="size-5"
          :checked="c.choice === 'arrangement'"
          @change="chooseArrangement"
        />
        {{ t('import.choice.arrangement') }}
      </label>
      <Field v-if="c.choice === 'arrangement' && totalTargets > 0" class="pl-7">
        <FieldLabel :for="`target-${c.key}`">{{ t('import.target') }}</FieldLabel>
        <NativeSelect
          :id="`target-${c.key}`"
          data-testid="import-target"
          :model-value="targetSelectValue"
          :aria-invalid="targetInvalid ? 'true' : undefined"
          :aria-describedby="targetInvalid ? `target-error-${c.key}` : undefined"
          @update:model-value="onTargetSelect"
        >
          <option v-if="targetInvalid || c.target === null" value="" disabled>
            {{ t('import.chooseSong') }}
          </option>
          <optgroup v-if="orderedBatchSongs.length > 0" :label="t('import.targetGroup.thisImport')">
            <option
              v-for="entry in orderedBatchSongs"
              :key="entry.key"
              :value="`candidate:${entry.key}`"
            >
              {{ entry.label }}
            </option>
          </optgroup>
          <optgroup v-if="orderedLibrarySongs.length > 0" :label="t('import.targetGroup.songbook')">
            <option
              v-for="target in orderedLibrarySongs"
              :key="target.id"
              :value="`song:${target.id}`"
            >
              {{ target.title }}
            </option>
          </optgroup>
        </NativeSelect>
      </Field>
      <Field v-if="c.choice === 'arrangement' && totalTargets > 0" class="pl-7">
        <FieldLabel :for="`arrangement-${c.key}`">{{ t('import.arrangementName') }}</FieldLabel>
        <Input
          :id="`arrangement-${c.key}`"
          data-testid="import-arrangement-name"
          :maxlength="LIMITS.arrangementName"
          :placeholder="defaultArrangementName"
          :model-value="c.arrangementName ?? defaultArrangementName"
          @update:model-value="(value) => set('arrangementName', value)"
        />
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
      data-testid="import-edited"
    >
      <p class="text-sm text-muted-foreground">{{ t('import.editedNote') }}</p>
      <Button variant="outline" @click="startOver">{{ t('action.resetChartText') }}</Button>
    </div>

    <Field v-if="editing">
      <FieldLabel :for="`text-${c.key}`">{{ t('import.chartText') }}</FieldLabel>
      <Textarea
        :id="`text-${c.key}`"
        rows="10"
        data-testid="import-card-text"
        class="font-mono text-sm"
        :model-value="draft ?? described.source"
        @update:model-value="onText"
      />
    </Field>

    <div v-if="showChart && layout !== null" class="rounded-md border p-4">
      <ChartView :layout="layout" />
    </div>
  </article>
</template>
