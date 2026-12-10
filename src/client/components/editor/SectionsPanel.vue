<script setup lang="ts">
import { ArrowDown, ArrowUp, GripVertical } from '@lucide/vue'
import { computed, ref } from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import RenameDialog from '@/components/library/RenameDialog.vue'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { NativeSelect } from '@/components/ui/native-select'
import { format, t, type CopyKey } from '@/copy/en'
import {
  addSection,
  deleteSection,
  duplicateSection,
  moveSection,
  readSections,
  renameSection,
  SECTION_KINDS,
  validName,
  type SectionKind,
  type SectionResult,
  type SectionRow,
} from '@/editor/sections'
import { sectionName } from '@/editor/visual/views'
import { parseCommentSectionHeading } from '@/library/section-map'
import { parseChart, type ParsedChart } from '@/music'

import { LIMITS } from '../../../shared/limits'

/**
 * Sections (B3 PLAN.md §7, EDT-06): every section in the chart with Rename, Duplicate, Move Up,
 * Move Down and Delete, plus Add Section. Rows can also be dragged with a pointer; the buttons are
 * the touch and keyboard way. Each change is one undo step, made on the chart's text.
 */
const props = defineProps<{
  text: string
  parsed: ParsedChart
  cursorLine: number | null
  disabled?: boolean
}>()
const emit = defineEmits<{ change: [source: string, cursorLine: number] }>()

/**
 * The rows as last read, from the editor's debounced parse: nothing is parsed per keystroke
 * (Opus, Neon R10). Each panel belongs to one session (keyed in the view, Sol R10), and every
 * action first checks that the text it changes still reads as these rows (Sol R9).
 */
const list = computed(() => readSections(props.parsed.source, props.parsed))

const signature = (rows: readonly SectionRow[]): string =>
  JSON.stringify(rows.map((row) => [row.origin, row.kind, row.label, row.whole, row.renamable]))
/** Whether the text acted on still has the sections shown; otherwise says so, and changes nothing. */
function settled(): boolean {
  if (props.parsed.source === props.text) return true
  const now = readSections(props.text, parseChart(props.text))
  const same =
    now.malformed === list.value.malformed && signature(now.rows) === signature(list.value.rows)
  if (!same) notice.value = t('sections.changedMeanwhile')
  return same
}
/** A row's change, made on the text as it is now, once it still has that section. */
function act(change: () => SectionResult): void {
  if (settled()) apply(change())
}

const KIND_COPY: Readonly<Record<SectionKind, CopyKey>> = {
  intro: 'section.intro',
  verse: 'section.verse',
  chorus: 'section.chorus',
  bridge: 'section.bridge',
  instrumental: 'section.instrumental',
  outro: 'section.outro',
  custom: 'section.custom',
}

const nameOf = (row: SectionRow): string => sectionName(row.label, row.kind)

function apply(result: SectionResult): void {
  if (result.ok) {
    // A refusal said earlier no longer holds once a change goes in (Neon R4).
    notice.value = null
    emit('change', result.source, result.cursorLine)
  } else refused(result)
}
/** A change that would join two line breaks into one is refused out loud (Sol R3). */
function refused(result: SectionResult): void {
  if (result.ok) return
  if (result.reason === 'lineEnding') notice.value = t('sections.lineEnding')
  else if (result.reason === 'boundary') notice.value = t('sections.boundary')
  else if (result.reason === 'looseLines') notice.value = t('sections.looseLines')
  else if (result.reason === 'malformed') notice.value = t('sections.malformed')
}

// Add ------------------------------------------------------------------------------------------

const kind = ref<SectionKind>('verse')
const customName = ref('')
const customTouched = ref(false)
const customError = computed(
  () => kind.value === 'custom' && customTouched.value && !validName(customName.value),
)

function defaultLabel(chosen: SectionKind): string {
  if (chosen === 'verse') {
    const verses = list.value.rows.filter((row) => row.kind === 'verse').length
    return format('sections.verseN', { n: verses + 1 })
  }
  return t(KIND_COPY[chosen])
}

function add(): void {
  if (kind.value === 'custom') {
    customTouched.value = true
    if (!validName(customName.value)) return
  }
  const label = kind.value === 'custom' ? customName.value.trim() : defaultLabel(kind.value)
  if (!settled()) return
  const result = addSection(props.text, kind.value, label, props.cursorLine)
  apply(result)
  if (result.ok) {
    customName.value = ''
    customTouched.value = false
  }
}

// Rename and delete --------------------------------------------------------------------------

/** A dialog acts only on the chart it was opened for (Sol R1): another window may change it. */
const openedOn = ref<string | null>(null)
const notice = ref<string | null>(null)
function sameChart(): boolean {
  const same = openedOn.value === props.text
  openedOn.value = null
  if (!same) notice.value = t('sections.changedMeanwhile')
  return same
}

const renaming = ref<SectionRow | null>(null)
const renameOpen = ref(false)
/**
 * A two-step change starts only on rows that are the text's own (Sol, Neon, Opus R11): the row it
 * remembers then stays right for as long as the text it was opened on is the text.
 */
function begin(): boolean {
  if (!settled()) return false
  openedOn.value = props.text
  notice.value = null
  return true
}
function startRename(row: SectionRow): void {
  if (!begin()) return
  renaming.value = row
  renameOpen.value = true
}
function rename(name: string): void {
  const row = renaming.value
  if (row !== null && sameChart() && settled()) apply(renameSection(props.text, row.index, name))
}
const renameCheck = (name: string): CopyKey | null => {
  if (!validName(name)) return 'sections.nameError'
  if (
    renaming.value?.origin === 'comment' &&
    parseCommentSectionHeading({ kind: 'comment', style: 'plain', text: name.trim() }) === null
  ) {
    return 'sections.commentNameError'
  }
  return null
}
/** The rename dialog's words for a section; names keep to the arrangement-name limit. */
const RENAME = {
  title: 'sections.renameTitle',
  label: 'sections.customName',
  description: 'sections.renameDescription',
  empty: 'sections.emptyName',
  max: LIMITS.arrangementName,
} as const satisfies Record<string, CopyKey | number>

const deleting = ref<SectionRow | null>(null)
const deleteOpen = ref(false)
function askDelete(row: SectionRow): void {
  if (!begin()) return
  deleting.value = row
  deleteOpen.value = true
}
function confirmDelete(): void {
  const row = deleting.value
  deleteOpen.value = false
  deleting.value = null
  if (row !== null && sameChart() && settled()) apply(deleteSection(props.text, row.index))
}

// Drag and drop (pointer only; the buttons are the alternative) ---------------------------------

const dragging = ref<number | null>(null)
/**
 * The text and rows a drag started on: it moves rows only if both are still what's shown, so a
 * text that changed and changed back mid-drag can't move a different row (Opus R12).
 */
let draggedOn: { text: string; rows: string } | null = null
function startDrag(event: DragEvent, index: number): void {
  if (!settled()) {
    event.preventDefault()
    return
  }
  dragging.value = index
  draggedOn = { text: props.text, rows: signature(list.value.rows) }
}
function drop(to: number): void {
  const from = dragging.value
  const startedOn = draggedOn
  dragging.value = null
  draggedOn = null
  if (from === null || from === to) return
  if (startedOn?.text !== props.text || startedOn.rows !== signature(list.value.rows)) {
    notice.value = t('sections.changedMeanwhile')
    return
  }
  let source = props.text
  let at = from
  let cursorLine = 0
  while (at !== to) {
    const direction = to > at ? 1 : -1
    const result = moveSection(source, at, direction)
    if (!result.ok) {
      refused(result)
      return
    }
    source = result.source
    cursorLine = result.cursorLine
    at += direction
  }
  notice.value = null
  emit('change', source, cursorLine)
}
</script>

<template>
  <section
    aria-labelledby="sections-heading"
    class="flex flex-col gap-4"
    data-testid="sections-panel"
  >
    <h2 id="sections-heading" class="text-lg font-semibold">{{ t('sections.heading') }}</h2>
    <LiveRegion :text="notice" class="text-sm text-muted-foreground" />
    <p v-if="list.malformed" class="text-sm text-muted-foreground" data-testid="sections-malformed">
      {{ t('sections.malformed') }}
    </p>
    <p v-else-if="list.rows.length === 0" class="text-sm text-muted-foreground">
      {{ t('sections.empty') }}
    </p>
    <ol v-if="list.rows.length > 0" class="flex flex-col gap-2">
      <li
        v-for="(row, position) in list.rows"
        :key="`${row.startLine}-${row.kind}-${row.label ?? ''}`"
        class="flex flex-col gap-2 rounded-md border p-2"
        :draggable="!list.malformed && row.whole && !disabled"
        data-testid="section-row"
        @dragstart="startDrag($event, row.index)"
        @dragend="dragging = null"
        @dragover.prevent
        @drop.prevent="drop(row.index)"
      >
        <div class="flex items-center gap-2">
          <GripVertical
            v-if="!list.malformed && row.whole"
            class="size-4 shrink-0 text-muted-foreground"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1 font-medium break-words">{{ nameOf(row) }}</span>
        </div>
        <div v-if="!list.malformed" class="flex flex-wrap gap-2">
          <Button
            variant="outline"
            class="min-h-11"
            :disabled="disabled || !row.renamable"
            :aria-label="format('action.renameSection', { name: nameOf(row) })"
            @click="startRename(row)"
          >
            {{ t('action.rename') }}
          </Button>
          <Button
            variant="outline"
            class="min-h-11"
            :disabled="disabled || !row.whole"
            :aria-label="format('action.duplicateSection', { name: nameOf(row) })"
            @click="act(() => duplicateSection(text, row.index))"
          >
            {{ t('action.duplicate') }}
          </Button>
          <Button
            variant="outline"
            size="icon"
            :disabled="
              disabled || !row.whole || position === 0 || list.rows[position - 1]?.whole !== true
            "
            :aria-label="format('action.moveUp', { name: nameOf(row) })"
            @click="act(() => moveSection(text, row.index, -1))"
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            size="icon"
            :disabled="
              disabled ||
              !row.whole ||
              position === list.rows.length - 1 ||
              list.rows[position + 1]?.whole !== true
            "
            :aria-label="format('action.moveDown', { name: nameOf(row) })"
            @click="act(() => moveSection(text, row.index, 1))"
          >
            <ArrowDown aria-hidden="true" />
          </Button>
          <Button
            variant="outline"
            class="min-h-11 text-destructive hover:text-destructive"
            :disabled="disabled || !row.whole"
            :aria-label="format('action.deleteSection', { name: nameOf(row) })"
            @click="askDelete(row)"
          >
            {{ t('action.delete') }}
          </Button>
        </div>
        <p v-if="!list.malformed && !row.whole" class="text-sm text-muted-foreground">
          {{ t('sections.boundary') }}
        </p>
        <p v-else-if="!list.malformed && !row.renamable" class="text-sm text-muted-foreground">
          {{ t('sections.attribute') }}
        </p>
      </li>
    </ol>

    <form v-if="!list.malformed" class="flex flex-col gap-2" @submit.prevent="add">
      <label class="flex flex-col gap-1">
        <span class="text-sm font-medium">{{ t('sections.kindLabel') }}</span>
        <NativeSelect v-model="kind" :disabled="disabled" data-testid="section-kind">
          <option v-for="option in SECTION_KINDS" :key="option" :value="option">
            {{ t(KIND_COPY[option]) }}
          </option>
        </NativeSelect>
      </label>
      <label v-if="kind === 'custom'" class="flex flex-col gap-1">
        <span class="text-sm font-medium">{{ t('sections.customName') }}</span>
        <Input
          v-model="customName"
          :disabled="disabled"
          :aria-invalid="customError ? 'true' : undefined"
          @blur="customTouched = true"
        />
        <span v-if="customError" class="text-sm text-destructive">{{
          customName.trim() === '' ? t('sections.emptyName') : t('sections.nameError')
        }}</span>
      </label>
      <Button
        type="submit"
        class="min-h-11 self-start"
        :disabled="disabled"
        data-testid="section-add"
      >
        {{ t('action.addSection') }}
      </Button>
    </form>

    <RenameDialog
      v-model:open="renameOpen"
      :name="renaming?.label ?? ''"
      v-bind="RENAME"
      :check="renameCheck"
      @rename="rename"
    />
    <ConfirmDialog
      v-model:open="deleteOpen"
      :title="format('confirm.deleteSection.title', { name: deleting ? nameOf(deleting) : '' })"
      :body="t('confirm.deleteSection.body')"
      :confirm="t('action.delete')"
      destructive
      @confirm="confirmDelete"
    />
  </section>
</template>
