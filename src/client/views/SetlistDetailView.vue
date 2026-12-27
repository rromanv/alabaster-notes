<script setup lang="ts">
import { ArrowLeft, Ellipsis, Play, Plus } from '@lucide/vue'
import { useEventListener, useTitle } from '@vueuse/core'
import { computed, nextTick, onScopeDispose, ref, shallowRef, useTemplateRef, watch } from 'vue'
import { RouterLink, useRoute, useRouter } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import ExportPanel from '@/components/library/ExportPanel.vue'
import SetlistEntryRow from '@/components/setlists/SetlistEntryRow.vue'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import SongPickerDialog from '@/components/setlists/SongPickerDialog.vue'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  documentTitle,
  documentTitleFor,
  format,
  formatCalendarDate,
  formatDateTime,
  t,
} from '@/copy'
import { entryTitle, readOutput, type ResolvedSetlistEntry } from '@/db/library/live'
import { setFlag } from '@/db/library/operations'
import { localRevOf } from '@/db/library/records'
import {
  addSetlistEntry,
  deleteSetlist,
  duplicateSetlist,
  removeSetlistEntry,
  reorderSetlistEntries,
  reviewRemoval,
  sameEntryOrder,
  sameRemovalTarget,
  setSetlistArchived,
  updateSetlist,
  updateSetlistEntry,
  type UpdateSetlistEntryInput,
} from '@/db/library/setlist-operations'
import type { WriteFailure, WriteResult } from '@/db/library/writes'
import { checkpoint } from '@/editor/unsaved'
import type { PreparedFile } from '@/export/download'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { usePreference } from '@/library/use-preference'
import { useRouteHeading } from '@/library/use-route-heading'
import { formatDuration, instrumentSupportsCapo } from '@/music/light'
import { exportSetlistBundle, SetlistBundleError } from '@/setlists/bundle'
import { canRemoveEntry } from '@/setlists/entry-notes'
import { sameSelection, summarizeReadiness } from '@/setlists/readiness'
import { prepareStartCheck } from '@/setlists/start-check'
import { useEntryNotes } from '@/setlists/use-entry-notes'
import { useSetlistDetail } from '@/setlists/use-setlists'
import { useAccountStore } from '@/stores/account'
import { useReadinessStore } from '@/stores/readiness'

import { fitUtf16, LIMITS } from '../../shared/limits'

const route = useRoute()
const router = useRouter()
const owner = useOwnerSession()
const readiness = useReadinessStore()
const account = useAccountStore()

const setlistId = computed(() => String(route.params.setlistId ?? ''))
const detail = useSetlistDetail(setlistId)
const setlist = computed(() => detail.value?.setlist ?? null)
const entries = computed(() => detail.value?.entries ?? [])
const {
  rows,
  notes,
  dirty,
  orphans,
  leaving,
  asking,
  staying,
  retrying,
  retryFailed,
  canRetry,
  flush,
  focusUnresolved,
  answer,
  retryLeave,
} = useEntryNotes(setlistId, detail, owner.deps, prepareStart)
const snapshotting = ref(false)
const held = computed(() => leaving.value || snapshotting.value)
const resetSelects = ref(0)
const exportOwner = computed(() => {
  const session = owner.deps()?.session
  return session ? JSON.stringify([session.userId, session.libraryId, setlistId.value]) : null
})
let disposed = false
onScopeDispose(() => {
  disposed = true
})

const headingEl = useTemplateRef<HTMLElement>('headingEl')
const missingHeading = useTemplateRef<HTMLElement>('missingHeading')
const addSong = useTemplateRef<{ $el: HTMLElement }>('addSong')
useRouteHeading(headingEl)
useTitle(
  computed(() =>
    setlist.value === null ? documentTitle('nav.setlists') : documentTitleFor(setlist.value.name),
  ),
)

const instrument = usePreference('instrument')
const notation = usePreference('notation')
// Guitar and ukulele support capo; bass and piano hide capo controls (MUS-07, MUS-11).
const showCapo = computed(() => instrumentSupportsCapo(instrument.value.value))

const busy = ref(false)
const message = ref<string | null>(null)
const snapshotBlocked = ref(false)
const orphanAlert = computed(() => {
  const cue = orphans.value[0]?.[1]
  if (!cue || detail.value?.incomplete) return null
  const number = format('setlist.entry.songNumber', { n: cue.number })
  return `${number}: ${t(cue.state.text.trim() ? 'setlist.notes.removed' : 'setlist.notes.removedEmpty')}`
})
const editOpen = ref(false)
const editError = ref<string | null>(null)
const pickerOpen = ref(false)
const pickerError = ref<string | null>(null)
const pickerStatus = ref<string | null>(null)
const pickerTargetEntry = ref<ResolvedSetlistEntry | null>(null)
const deleteOpen = ref(false)
const exportPanel = useTemplateRef<InstanceType<typeof ExportPanel>>('exportPanel')
const moreTriggerRef = useTemplateRef<{ $el: HTMLElement }>('moreTriggerRef')
const moreTrigger = (): HTMLElement | null => moreTriggerRef.value?.$el ?? null
watch(
  dirty,
  (pending) => {
    if (pending) exportPanel.value?.reset()
    else snapshotBlocked.value = false
  },
  { flush: 'sync' },
)

function onLeaveClose(event: Event): void {
  if (launchError.value && !staying.value && !disposed) {
    event.preventDefault()
    focusCheck(launchNotice.value)
    return
  }
  if (!staying.value || !dirty.value || disposed) return
  event.preventDefault()
  focusUnresolved()
}

function updateOverrides(
  item: ResolvedSetlistEntry,
  patch: UpdateSetlistEntryInput['patch'],
): Promise<WriteResult<void>> {
  const { entry } = item
  const cue = notes.get(entry.id)
  if (!cue) return Promise.resolve({ kind: 'changed' })
  return cue.update(localRevOf(entry), (rev) => {
    const deps = owner.deps()
    if (!deps || entry.setlistId !== setlistId.value) return Promise.resolve({ kind: 'changed' })
    return updateSetlistEntry(deps, { setlistId: entry.setlistId, entryId: entry.id, rev, patch })
  })
}

const summary = computed(() => summarizeReadiness(entries.value))
const missingCount = computed(() => summary.value.missing)
const launchNotice = useTemplateRef<HTMLElement>('launchNotice')
const confirmation = useTemplateRef<HTMLElement>('confirmation')
const launchError = ref<'setlist.check.changed' | 'setlist.check.unavailable' | null>(null)
const pendingStart = shallowRef<{
  target: string | null
  number: number
  trigger: HTMLElement
  reviewed: readonly ResolvedSetlistEntry[]
} | null>(null)

function focusCheck(element: HTMLElement | null): void {
  element?.focus({ preventScroll: true })
  element?.scrollIntoView({ block: 'center', behavior: 'instant' })
}

function reviewEntry(id: string): void {
  pendingStart.value = null
  void nextTick(() => {
    if (!disposed) focusCheck(document.getElementById(`setlist-${setlistId.value}-${id}`))
  })
}

function issueLabel({
  item,
  number,
  untimed,
}: ReturnType<typeof summarizeReadiness>['issues'][number]): string {
  const parts = [format('setlist.entry.songNumber', { n: number })]
  if (item.status === 'missing') parts.push(t('setlist.check.missingRow'))
  if (item.status === 'archived') parts.push(t('setlist.archivedBadge'))
  if (untimed) parts.push(t('setlist.check.untimed'))
  return parts.join(' · ')
}

function cancelStart(): void {
  const trigger = pendingStart.value?.trigger
  pendingStart.value = null
  void nextTick(() => {
    focusCheck(trigger?.isConnected ? trigger : headingEl.value)
  })
}

function perform(target: string | null): void {
  const params = { setlistId: setlistId.value }
  pendingStart.value = null
  if (target === null) void router.replace({ name: 'perform-setlist', params })
  else void router.push({ name: 'perform-setlist', params, query: { entry: target } })
}

function requestStart(event: MouseEvent, target: string | null = null): void {
  if (detail.value?.incomplete) {
    blockStart('setlist.check.unavailable')
    return
  }
  if (!(event.currentTarget instanceof HTMLElement) || !summary.value.usable) return
  launchError.value = null
  if (!summary.value.missing && !summary.value.archived) {
    perform(target)
    return
  }
  const number =
    target === null ? 1 : entries.value.findIndex(({ entry }) => entry.id === target) + 1
  pendingStart.value = { target, number, trigger: event.currentTarget, reviewed: entries.value }
  void nextTick(() => {
    focusCheck(confirmation.value)
  })
}

function blockStart(reason: 'setlist.check.changed' | 'setlist.check.unavailable'): void {
  pendingStart.value = null
  launchError.value = reason
  void nextTick(() => {
    if (!disposed && launchError.value && !asking.value) focusCheck(launchNotice.value)
  })
}

watch(setlistId, () => {
  pendingStart.value = null
  launchError.value = null
})
watch(entries, (next) => {
  const pending = pendingStart.value
  if (pending && !sameSelection(pending.reviewed, next, pending.target)) {
    blockStart('setlist.check.changed')
  }
})

// A sibling selection can be queued behind an in-flight note save. Accept only that exact change.
let selecting: { id: string; arrangementId: string; write: Promise<WriteResult<void>> } | null =
  null

function prepareStart(target: string | null) {
  const selection = selecting
  const reviewed = entries.value.map((item) =>
    selection?.id === item.entry.id
      ? { ...item, entry: { ...item.entry, arrangementId: selection.arrangementId } }
      : item,
  )
  const read = prepareStartCheck(owner.deps, setlistId.value)
  launchError.value = null
  return async (current: () => boolean): Promise<boolean> => {
    const selected = !selection || (await selection.write).kind === 'ok'
    const fresh = await read()
    if (!current()) return false
    if (!fresh || readiness.resuming) blockStart('setlist.check.unavailable')
    else if (!selected || !fresh.setlist || !sameSelection(reviewed, fresh.entries, target))
      blockStart('setlist.check.changed')
    else return true
    return false
  }
}

const runtimeLabel = computed(() => {
  const { timedCount, totalCount, totalSeconds } = summary.value
  if (timedCount === 0) return null
  const duration = formatDuration(totalSeconds)
  return timedCount === totalCount
    ? format('setlist.runtime.full', { duration })
    : format('setlist.runtime.partial', {
        duration,
        timed: timedCount,
        total: totalCount,
      })
})

const exportNote = computed(() => {
  if (missingCount.value === 0) return t('setlist.exportNote')
  return missingCount.value === 1
    ? t('setlist.exportNoteWithMissing.one')
    : format('setlist.exportNoteWithMissing.other', { count: missingCount.value })
})

function openEditDialog(): void {
  editError.value = null
  editOpen.value = true
}

function openAddPicker(): void {
  pickerTargetEntry.value = null
  pickerError.value = null
  pickerStatus.value = null
  pickerOpen.value = true
}

function openReplacePicker(item: ResolvedSetlistEntry): void {
  pickerTargetEntry.value = item
  pickerError.value = null
  pickerStatus.value = null
  pickerOpen.value = true
}

async function onEditSubmit(payload: {
  readonly name: string
  readonly date: string | null
  readonly notes: string | null
  readonly expectedRevision?: number
}): Promise<void> {
  if (setlist.value === null) return
  const deps = owner.deps()
  if (deps === null) {
    editError.value = t(failureKey('stale'))
    return
  }
  busy.value = true
  editError.value = null
  try {
    const result = await updateSetlist(deps, {
      setlistId: setlist.value.id,
      rev: payload.expectedRevision ?? localRevOf(setlist.value),
      patch: {
        name: payload.name,
        date: payload.date,
        notes: payload.notes,
      },
    })
    if (result.kind === 'ok') {
      editOpen.value = false
      return
    }
    editError.value = t(failureKey(result.kind))
  } finally {
    busy.value = false
  }
}

async function onPickerSelect(arrangementId: string): Promise<void> {
  if (setlist.value === null) return
  const deps = owner.deps()
  if (deps === null) {
    pickerError.value = t(failureKey('stale'))
    return
  }
  busy.value = true
  pickerError.value = null
  pickerStatus.value = null
  try {
    const target = pickerTargetEntry.value
    const result =
      target === null
        ? await addSetlistEntry(deps, { setlistId: setlist.value.id, arrangementId })
        : await updateOverrides(target, { arrangementId })
    if (result.kind === 'ok') {
      if (target !== null) pickerOpen.value = false
      else pickerStatus.value = t('save.saved')
      return
    }
    pickerError.value = t(failureKey(result.kind))
  } finally {
    busy.value = false
  }
}

async function onUpdateEntry(
  item: ResolvedSetlistEntry,
  patch: UpdateSetlistEntryInput['patch'],
): Promise<void> {
  if (setlist.value === null) return
  busy.value = true
  message.value = null
  try {
    const write = updateOverrides(item, patch)
    if (patch.arrangementId)
      selecting = { id: item.entry.id, arrangementId: patch.arrangementId, write }
    const result = await write
    if (selecting?.write === write) selecting = null
    if (result.kind !== 'ok') {
      resetSelects.value++
      message.value = t(failureKey(result.kind))
    }
  } finally {
    busy.value = false
  }
}

const rowStatus = ref<string | null>(null)
const rowError = ref<string | null>(null)
const failedEntryId = ref<string | null>(null)
const order = computed(() => entries.value.map(({ entry }) => entry.id))
const removal = shallowRef<{
  reviewed: ReturnType<typeof reviewRemoval>
  trigger: HTMLElement
  number: number
  title: string
} | null>(null)
const removing = ref(false)
const dragState = shallowRef<{ entryId: string; order: readonly string[]; token: string } | null>(
  null,
)
const dragType = 'application/x-alabaster-setlist-entry'
let interaction = 0
let focusGeneration = 0
let pendingMoveFocus: number | null = null

// A deliberate handoff still supersedes a pending move if the new control later blurs.
useEventListener(document, 'focusin', () => {
  focusGeneration++
})

function canRestoreFocus(token: number, generation: number): boolean {
  return !disposed && interaction === token && generation === focusGeneration && !readiness.resuming
}

function rowElement(id: string): HTMLElement | null {
  return document.getElementById(`setlist-${setlistId.value}-${id}`)
}

function focusRow(id?: string): void {
  const row = id && rowElement(id)
  focusCheck(row || missingHeading.value || addSong.value?.$el || headingEl.value)
  if (row && failedEntryId.value === id) {
    // A long cue can make the row taller than the viewport.
    document
      .getElementById(`${row.id}-error`)
      ?.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }
}

function reportRowFailure(id: string, kind: WriteFailure): void {
  failedEntryId.value = order.value.includes(id) ? id : null
  rowError.value = t(kind === 'changed' ? 'setlist.entry.changed' : failureKey(kind))
}

function beginAction(): number {
  // A new row action supersedes the launch request before its live update can take focus.
  pendingStart.value = null
  rowStatus.value = null
  rowError.value = null
  failedEntryId.value = null
  message.value = null
  return ++interaction
}

// Leave recovery owns focus even before the router changes the route.
watch(
  [exportOwner, held, asking],
  () => {
    interaction++
    removal.value = null
    dragState.value = null
    rowError.value = null
    failedEntryId.value = null
    rowStatus.value = null
  },
  { flush: 'sync' },
)

function currentTarget(item: ResolvedSetlistEntry): boolean {
  const cue = notes.get(item.entry.id)
  return (
    !!cue &&
    canRemoveEntry(item.entry, cue) &&
    item.entry.setlistId === setlistId.value &&
    item.entry.libraryId === owner.deps()?.session.libraryId
  )
}

function requestRemoval(item: ResolvedSetlistEntry, event: MouseEvent): void {
  if (
    !(event.currentTarget instanceof HTMLElement) ||
    !setlist.value ||
    busy.value ||
    held.value ||
    asking.value ||
    readiness.resuming ||
    removal.value ||
    !currentTarget(item)
  )
    return
  const number = order.value.indexOf(item.entry.id) + 1
  if (!number) return
  beginAction()
  removal.value = {
    reviewed: reviewRemoval(item, entries.value),
    trigger: event.currentTarget,
    number,
    title: entryTitle(item) ?? t('setlist.unnamedArrangement'),
  }
}

const removalCurrent = computed(() => {
  const pending = removal.value
  if (!pending || !setlist.value) return false
  const item = entries.value[pending.number - 1]
  return (
    !!item &&
    currentTarget(item) &&
    sameRemovalTarget(pending.reviewed, item) &&
    sameEntryOrder(
      entries.value.map(({ entry }) => entry),
      pending.reviewed.expectedOrder,
    )
  )
})

function viewportBottom(): number {
  const bar = document.querySelector('[data-testid="tab-bar"]')?.getBoundingClientRect()
  return bar?.height ? Math.min(window.innerHeight, bar.top) : window.innerHeight
}

// A live update can render after the receipt. Follow the actual focused element,
// not a past move request: even a row at the same final index can be reinserted.
watch(order, (ids, previous) => {
  const focused = document.activeElement
  const failed = failedEntryId.value
  if (failed && !ids.includes(failed)) failedEntryId.value = null
  // The pending move owns its trigger until the receipt, including a reinserted drag grip.
  if (pendingMoveFocus === focusGeneration || !(focused instanceof HTMLElement)) return
  const row = focused.closest<HTMLElement>('[data-entry-id]')
  const id = row?.dataset.entryId
  if (!id || row !== rowElement(id)) return
  if (ids.length === previous.length && ids.every((value, index) => value === previous[index]))
    return
  const token = interaction
  const generation = focusGeneration
  const index = previous.indexOf(id)
  const before = focused.getBoundingClientRect()
  const wasVisible = before.bottom > 0 && before.top < viewportBottom()
  void nextTick(() => {
    if (!canRestoreFocus(token, generation)) return
    if (document.activeElement === focused) {
      // Inserting a tall sibling can push a still-focused control behind the mobile tab bar.
      if (!wasVisible) return
      const after = focused.getBoundingClientRect()
      const ring = 4
      if (
        after.top !== before.top &&
        (after.top < ring || after.bottom + ring > viewportBottom())
      ) {
        if (focused === row) focusRow(id)
        else focused.scrollIntoView({ block: 'center', behavior: 'instant' })
      }
      return
    }
    if (document.activeElement !== document.body) return
    if (focused !== row && focused.isConnected && !focused.matches(':disabled')) {
      focusCheck(focused)
      return
    }
    const current = order.value
    focusRow(current.includes(id) ? id : current[Math.min(index, current.length - 1)])
  })
})

function finishRemoval(removed: boolean): void {
  const pending = removal.value
  if (!pending) return
  const token = interaction
  removal.value = null
  void nextTick(() => {
    if (disposed || interaction !== token || readiness.resuming) return
    const { trigger, reviewed } = pending
    if (!removed && trigger.isConnected && !trigger.matches(':disabled')) {
      focusCheck(trigger)
      return
    }
    // Both the old and the new rendering contain survivors, regardless of echo timing.
    const survivors = order.value.filter((id) => id !== reviewed.entry.id)
    const neighbor = survivors[Math.min(pending.number - 1, survivors.length - 1)]
    focusRow(!removed && order.value.includes(reviewed.entry.id) ? reviewed.entry.id : neighbor)
  })
}

function closeRemoval(): void {
  if (!removing.value) finishRemoval(false)
}

function staleRemoval(): void {
  if (!removal.value) return
  reportRowFailure(removal.value.reviewed.entry.id, 'changed')
  finishRemoval(false)
}

watch(removalCurrent, (current) => {
  // A live echo of our own delete can arrive before its receipt.
  if (removal.value && !removing.value && !current) staleRemoval()
})

async function confirmRemoval(): Promise<void> {
  const pending = removal.value
  if (!pending || removing.value || busy.value || held.value || asking.value || readiness.resuming)
    return
  const deps = owner.deps()
  if (!deps || !removalCurrent.value) {
    staleRemoval()
    return
  }
  removing.value = true
  busy.value = true
  try {
    const result = await removeSetlistEntry(deps, pending.reviewed)
    if (disposed || removal.value !== pending) return
    if (result.kind === 'ok') {
      rowStatus.value = format('setlist.entry.removed', { title: pending.title, n: pending.number })
    } else {
      reportRowFailure(pending.reviewed.entry.id, result.kind)
    }
    finishRemoval(result.kind === 'ok')
  } finally {
    removing.value = false
    busy.value = false
  }
}

async function moveEntry(
  entryId: string,
  expectedOrder: readonly string[],
  to: number,
): Promise<void> {
  const from = expectedOrder.indexOf(entryId)
  if (
    from < 0 ||
    to < 0 ||
    to >= expectedOrder.length ||
    from === to ||
    !setlist.value ||
    busy.value ||
    held.value ||
    readiness.resuming ||
    removal.value
  )
    return
  const token = beginAction()
  const deps = owner.deps()
  const trigger = document.activeElement
  const generation = focusGeneration
  pendingMoveFocus = generation
  const orderedIds = [...expectedOrder]
  orderedIds.splice(from, 1)
  orderedIds.splice(to, 0, entryId)
  busy.value = true
  try {
    const result =
      deps && order.value.includes(entryId)
        ? await reorderSetlistEntries(deps, {
            setlistId: setlist.value.id,
            movedEntryId: entryId,
            expectedOrder,
            orderedIds,
          })
        : ({ kind: 'changed' } as const)
    if (disposed || token !== interaction) return
    if (result.kind === 'ok') {
      rowStatus.value = format('setlist.entry.moved', {
        title: result.value.title ?? t('setlist.unnamedArrangement'),
        from: from + 1,
        to: to + 1,
      })
    } else {
      reportRowFailure(entryId, result.kind)
    }
  } finally {
    pendingMoveFocus = null
    busy.value = false
  }

  // A peer can reverse a committed move before its receipt arrives. Focus once by ID
  // after the receipt renders; never wait for a future order to differ from the original.
  await nextTick()
  if (
    !canRestoreFocus(token, generation) ||
    (document.activeElement !== document.body && document.activeElement !== trigger)
  )
    return
  const ids = order.value
  focusRow(ids.includes(entryId) ? entryId : ids[Math.min(from, ids.length - 1)])
}

function onMoveEntry(entryId: string, direction: 'up' | 'down'): void {
  const from = order.value.indexOf(entryId)
  void moveEntry(entryId, order.value, direction === 'up' ? from - 1 : from + 1)
}

function onDragStart(entryId: string, event: DragEvent): void {
  if (!event.dataTransfer || held.value || busy.value || readiness.resuming) {
    event.preventDefault()
    return
  }
  const token = crypto.randomUUID()
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData(dragType, token)
  dragState.value = { entryId, order: order.value, token }
}

function onDragEnd(): void {
  dragState.value = null
}

function onDropEntry(targetEntryId: string, event: DragEvent): void {
  const drag = dragState.value
  dragState.value = null
  if (!drag || event.dataTransfer?.getData(dragType) !== drag.token) return
  void moveEntry(drag.entryId, drag.order, drag.order.indexOf(targetEntryId))
}

async function onRestoreSong(songId: string): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    message.value = t(failureKey('stale'))
    return
  }
  busy.value = true
  message.value = null
  try {
    const result = await setFlag(deps, songId, 'isArchived', false)
    if (result.kind !== 'ok') message.value = t(failureKey(result.kind))
  } finally {
    busy.value = false
  }
}

async function onToggleArchived(): Promise<void> {
  if (setlist.value === null) return
  const deps = owner.deps()
  if (deps === null) {
    message.value = t(failureKey('stale'))
    return
  }
  busy.value = true
  message.value = null
  try {
    const result = await setSetlistArchived(
      deps,
      setlist.value.id,
      !(setlist.value.isArchived ?? false),
    )
    if (result.kind !== 'ok') message.value = t(failureKey(result.kind))
  } finally {
    busy.value = false
  }
}

async function prepareSnapshot(): Promise<boolean> {
  const saved = await flush()
  if (disposed) return false
  if (saved) return true
  snapshotBlocked.value = true
  exportPanel.value?.reset()
  focusUnresolved()
  return false
}

async function onDuplicate(): Promise<void> {
  if (setlist.value === null || held.value) return
  const original = setlist.value
  const deps = owner.deps()
  if (deps === null) {
    message.value = t(failureKey('stale'))
    return
  }
  busy.value = true
  message.value = null
  snapshotting.value = true
  try {
    if (!(await prepareSnapshot()) || setlistId.value !== original.id || !owner.deps()) return
    const copyName = fitUtf16(`${original.name} ${t('setlist.copySuffix')}`, LIMITS.setlistName)
    const result = await duplicateSetlist(deps, original.id, copyName)
    if (disposed || setlistId.value !== original.id || !owner.deps()) return
    if (result.kind === 'ok') {
      await router.push({ name: 'setlist', params: { setlistId: result.value } })
      return
    }
    message.value = t(failureKey(result.kind))
  } finally {
    snapshotting.value = false
    busy.value = false
  }
}

async function onConfirmDelete(): Promise<void> {
  if (setlist.value === null || dirty.value || held.value) return
  const deps = owner.deps()
  if (deps === null) {
    message.value = t(failureKey('stale'))
    return
  }
  busy.value = true
  message.value = null
  try {
    const result = await deleteSetlist(deps, setlist.value.id)
    if (result.kind === 'ok') {
      deleteOpen.value = false
      await router.replace({ name: 'setlists' })
      return
    }
    message.value = t(failureKey(result.kind))
  } finally {
    busy.value = false
  }
}

async function prepareExport(): Promise<PreparedFile | null> {
  const deps = owner.deps()
  const original = setlistId.value
  if (!deps || held.value) {
    exportPanel.value?.reset()
    return null
  }
  message.value = null
  snapshotting.value = true
  try {
    if (!(await prepareSnapshot())) return null
    const drafts = checkpoint()
    const output = await readOutput(deps.access, deps.session, { setlistId: original })
    const fresh = output?.setlist
    const current = () =>
      !disposed &&
      !dirty.value &&
      drafts === checkpoint() &&
      original === setlistId.value &&
      owner.deps()?.session === deps.session
    if (!output || !current() || !fresh?.setlist || fresh.incomplete) {
      exportPanel.value?.reset()
      return null
    }
    const result = await exportSetlistBundle(fresh, t('name.untitled'))
    return { ...result.file, verify: async () => current() && (await output.verify()) && current() }
  } catch (error: unknown) {
    if (
      error instanceof SetlistBundleError &&
      (error.code === 'tooLarge' || error.code === 'tooManyEntries')
    ) {
      message.value = t('setlist.exportTooLarge')
      exportPanel.value?.reset()
      return null
    }
    throw error
  } finally {
    snapshotting.value = false
  }
}

function exportErrorCopy(error: unknown): string {
  return error instanceof SetlistBundleError && error.code === 'invalidText'
    ? t('setlist.exportInvalidText')
    : t('export.failed')
}

function startExport(): void {
  exportPanel.value?.start(prepareExport)
}

function onExportDismiss(): void {
  void nextTick(() => {
    moreTrigger()?.focus()
  })
}
</script>

<template>
  <section class="mx-auto flex max-w-3xl flex-col gap-6">
    <div>
      <RouterLink
        :to="{ name: 'setlists' }"
        class="inline-flex min-h-11 items-center gap-2 text-sm font-medium text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft class="size-4" aria-hidden="true" />
        {{ t('setlists.backToList') }}
      </RouterLink>
    </div>

    <LibraryGate>
      <div
        id="setlist-launch-notice"
        ref="launchNotice"
        tabindex="-1"
        class="rounded-md focus:outline-2 focus:outline-ring"
        data-testid="launch-notice"
      >
        <LiveRegion
          role="alert"
          :text="
            detail?.incomplete
              ? t('setlist.check.unavailable')
              : launchError
                ? t(launchError)
                : null
          "
          class="text-sm font-medium"
        />
      </div>
      <LiveRegion class="sr-only" role="alert" :text="orphanAlert" />
      <LiveRegion class="sr-only" :text="rowStatus" data-testid="entry-change-status" />
      <LiveRegion
        role="alert"
        :class="failedEntryId ? 'sr-only' : 'text-destructive'"
        :text="rowError"
        data-testid="entry-change-error"
      />
      <div
        v-for="[id, cue] in detail?.incomplete ? [] : orphans"
        :key="id"
        class="flex flex-col gap-2 rounded-lg border p-3"
        data-testid="orphan-notes"
      >
        <p class="font-medium wrap-anywhere">
          {{ format('setlist.entry.songNumber', { n: cue.number }) }} {{ cue.title }}
        </p>
        <p>
          {{ t(cue.state.text.trim() ? 'setlist.notes.removed' : 'setlist.notes.removedEmpty') }}
        </p>
        <p :id="`orphan-${id}`" tabindex="-1" class="select-text whitespace-pre-wrap wrap-anywhere">
          {{ cue.state.text.trim() ? cue.state.text : t('setlist.notes.empty') }}
        </p>
        <Button
          type="button"
          variant="outline"
          :disabled="held || cue.state.saving"
          :aria-label="
            format('setlist.entry.control', {
              action: t('action.discard'),
              title: cue.title || t('setlist.unnamedArrangement'),
              n: cue.number,
            })
          "
          @click="cue.discard()"
          >{{ t('action.discard') }}</Button
        >
      </div>
      <template v-if="detail !== null && setlist === null && !detail.incomplete">
        <div class="flex flex-col gap-3 rounded-lg border bg-card p-6">
          <h1 ref="missingHeading" tabindex="-1" class="text-xl font-semibold">
            {{ t('setlists.notFound') }}
          </h1>
          <div>
            <RouterLink :to="{ name: 'setlists' }" :class="buttonVariants({ variant: 'outline' })">
              {{ t('setlists.backToList') }}
            </RouterLink>
          </div>
        </div>
      </template>

      <article v-else-if="setlist !== null" class="flex flex-col gap-6">
        <header class="flex flex-col gap-3">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="flex min-w-0 flex-1 flex-col gap-1">
              <div class="flex flex-wrap items-center gap-2">
                <h1
                  ref="headingEl"
                  tabindex="-1"
                  class="text-2xl font-semibold tracking-tight wrap-anywhere"
                >
                  {{ setlist.name }}
                </h1>
                <Badge v-if="setlist.isArchived" variant="outline">
                  {{ t('setlist.archivedBadge') }}
                </Badge>
              </div>
              <time
                v-if="setlist.date"
                :datetime="setlist.date"
                data-testid="setlist-date"
                class="text-sm text-muted-foreground"
              >
                {{ formatCalendarDate(setlist.date) }}
              </time>
            </div>

            <div
              class="flex max-w-full flex-wrap items-center gap-1.5"
              role="group"
              :aria-label="t('setlist.actions')"
            >
              <Button
                type="button"
                class="min-h-11 px-3"
                :disabled="detail?.incomplete || summary.usable === 0"
                data-testid="start-performance"
                @click="requestStart($event)"
              >
                <Play aria-hidden="true" />
                {{ t('setlist.startPerformance') }}
              </Button>

              <Button
                ref="addSong"
                type="button"
                variant="outline"
                class="min-h-11 px-3"
                :aria-label="t('setlist.addSong')"
                data-testid="add-song-to-setlist"
                @click="openAddPicker"
              >
                <Plus aria-hidden="true" />
                <span class="hidden sm:inline">{{ t('setlist.addSong') }}</span>
              </Button>

              <DropdownMenu>
                <DropdownMenuTrigger as-child>
                  <Button
                    ref="moreTriggerRef"
                    variant="outline"
                    size="icon"
                    class="size-11"
                    :aria-label="t('setlist.moreActions')"
                    data-testid="setlist-more"
                  >
                    <Ellipsis aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  :inert="readiness.resuming"
                  data-testid="setlist-menu"
                  @close-auto-focus="
                    (event) => {
                      if (snapshotBlocked) event.preventDefault()
                    }
                  "
                >
                  <DropdownMenuGroup>
                    <DropdownMenuItem @select="openEditDialog">
                      {{ t('setlist.editDetails') }}
                    </DropdownMenuItem>
                    <DropdownMenuItem :disabled="held || busy" @select="onDuplicate">
                      {{ t('setlist.duplicate') }}
                    </DropdownMenuItem>
                    <DropdownMenuItem @select="onToggleArchived">
                      {{ setlist.isArchived ? t('setlist.restore') : t('setlist.archive') }}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuLabel>{{ t('print.group.printExport') }}</DropdownMenuLabel>
                    <DropdownMenuItem
                      :disabled="detail?.incomplete || entries.length === 0"
                      data-testid="setlist-print-floor"
                      @select="
                        void router.replace({
                          name: 'setlist-print',
                          params: { setlistId: setlist.id },
                          query: { mode: 'floor' },
                        })
                      "
                    >
                      {{ t('print.action.floorSheet') }}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      :disabled="detail?.incomplete || entries.length === 0"
                      data-testid="setlist-print-booklet"
                      @select="
                        void router.replace({
                          name: 'setlist-print',
                          params: { setlistId: setlist.id },
                          query: { mode: 'booklet' },
                        })
                      "
                    >
                      {{ t('print.action.booklet') }}
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      :disabled="held || busy || detail?.incomplete"
                      @select="startExport"
                    >
                      {{ t('setlist.exportBundle') }}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                  <DropdownMenuSeparator />
                  <DropdownMenuGroup>
                    <DropdownMenuItem
                      variant="destructive"
                      :disabled="dirty || held"
                      @select="deleteOpen = true"
                    >
                      {{ t('setlist.delete') }}
                    </DropdownMenuItem>
                  </DropdownMenuGroup>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div
            v-if="entries.length && !detail?.incomplete"
            class="flex flex-col gap-1 rounded-lg border bg-card px-3 py-2 text-sm"
            data-testid="setlist-check"
          >
            <div
              id="setlist-availability"
              class="flex flex-wrap items-baseline gap-x-4 gap-y-1 tabular-nums"
            >
              <strong class="font-semibold">{{
                format('setlist.check.local', { usable: summary.usable, total: summary.totalCount })
              }}</strong>
              <span v-if="summary.missing">{{
                format('setlist.check.missing', { count: summary.missing })
              }}</span>
              <span v-if="summary.archived">{{
                format('setlist.check.archived', { count: summary.archived })
              }}</span>
              <span v-if="runtimeLabel !== null" data-testid="setlist-runtime">{{
                runtimeLabel
              }}</span>
              <span v-if="summary.unknown">{{
                format('setlist.check.unknown', { count: summary.unknown })
              }}</span>
            </div>
            <p class="text-xs text-muted-foreground" data-testid="setlist-last-sync">
              {{
                account.lastSyncedAt === null
                  ? t('setlist.check.noSync')
                  : format('setlist.check.synced', { date: formatDateTime(account.lastSyncedAt) })
              }}
            </p>
            <p v-if="!summary.usable">{{ t('setlist.check.none') }}</p>
            <p v-else-if="summary.missing" id="missing-guidance">
              {{
                t(entries[0]?.status === 'missing' ? 'setlist.check.opener' : 'setlist.check.order')
              }}
            </p>
            <div
              v-if="pendingStart"
              ref="confirmation"
              tabindex="-1"
              role="group"
              :aria-label="format('setlist.check.start', { n: pendingStart.number })"
              :aria-describedby="
                summary.missing ? 'setlist-availability missing-guidance' : 'setlist-availability'
              "
              class="flex flex-wrap gap-2 rounded-md py-1 focus:outline-2 focus:outline-ring"
              data-testid="confirm-start"
              @keydown.esc="cancelStart"
            >
              <Button type="button" @click="perform(pendingStart.target)">{{
                format('setlist.check.start', { n: pendingStart.number })
              }}</Button>
              <Button type="button" variant="outline" @click="cancelStart">{{
                t('action.cancel')
              }}</Button>
            </div>
            <details v-if="summary.issues.length">
              <summary class="min-h-11 cursor-pointer py-3 font-medium text-primary">
                {{ t('setlist.check.review') }}
              </summary>
              <div class="flex flex-wrap gap-2">
                <!-- Chromium can suspend theme transitions indefinitely inside closed details. -->
                <Button
                  v-for="issue in summary.issues"
                  :key="issue.item.entry.id"
                  type="button"
                  variant="outline"
                  class="max-w-full flex-wrap justify-start text-left whitespace-normal transition-none"
                  @click="reviewEntry(issue.item.entry.id)"
                >
                  {{ issueLabel(issue) }}
                </Button>
              </div>
            </details>
          </div>

          <p
            v-if="setlist.notes"
            class="rounded-lg border bg-card p-3 text-sm whitespace-pre-wrap"
            data-testid="setlist-notes"
          >
            {{ setlist.notes }}
          </p>
        </header>

        <LiveRegion role="alert" :text="message" class="text-destructive" />
        <LiveRegion
          role="alert"
          :text="snapshotBlocked ? t('setlist.notes.review') : null"
          class="text-destructive"
        />

        <ExportPanel
          ref="exportPanel"
          :owner-key="exportOwner"
          :label="t('setlist.exportBundle')"
          :prepare="prepareExport"
          :error-copy="exportErrorCopy"
          :note="exportNote"
          triggered
          @dismiss="onExportDismiss"
        />

        <div
          v-if="entries.length === 0 && !detail?.incomplete"
          class="flex flex-col items-center gap-3 rounded-lg border bg-card p-8 text-center"
          data-testid="setlist-empty-entries"
        >
          <p class="text-muted-foreground">{{ t('setlist.emptyEntries') }}</p>
          <Button type="button" class="min-h-11" @click="openAddPicker">
            <Plus aria-hidden="true" />
            {{ t('setlist.addSong') }}
          </Button>
        </div>

        <ol v-else class="flex flex-col gap-3" data-testid="setlist-entries">
          <SetlistEntryRow
            v-for="({ item, cue }, index) in rows"
            :key="item.entry.id"
            :item="item"
            :cue="cue"
            managed-notes
            :action-error="failedEntryId === item.entry.id ? rowError : null"
            :offline="!readiness.online"
            :reset-selects="resetSelects"
            :held="held || removing"
            :index="index"
            :total="entries.length"
            :setlist-id="setlist.id"
            :show-capo="showCapo"
            :instrument="instrument.value.value"
            :notation="notation.value.value"
            :busy="busy || held || readiness.resuming"
            @perform="requestStart($event, item.entry.id)"
            @move="(dir) => onMoveEntry(item.entry.id, dir)"
            @remove="requestRemoval(item, $event)"
            @pick-another="openReplacePicker(item)"
            @restore-song="onRestoreSong"
            @update-entry="(patch) => onUpdateEntry(item, patch)"
            @drag-start="onDragStart"
            @drag-end="onDragEnd"
            @drop-on="onDropEntry"
          />
        </ol>

        <SetlistFormDialog
          v-model:open="editOpen"
          mode="edit"
          :setlist-id="setlist.id"
          :initial-name="setlist.name"
          :initial-date="setlist.date"
          :initial-notes="setlist.notes"
          :initial-revision="localRevOf(setlist)"
          :saving="busy"
          :error="editError"
          @submit="onEditSubmit"
        />

        <SongPickerDialog
          v-model:open="pickerOpen"
          :mode="pickerTargetEntry === null ? 'add' : 'replace'"
          :error="pickerError"
          :status="pickerStatus"
          @select="onPickerSelect"
        />

        <ConfirmDialog
          v-model:open="deleteOpen"
          :title="format('setlist.confirmDelete.title', { name: setlist.name })"
          :body="t('setlist.confirmDelete.body')"
          :confirm="t('setlist.delete')"
          destructive
          :return-focus="moreTrigger"
          @confirm="onConfirmDelete"
        />
      </article>
      <AlertDialog v-if="removal" :open="true" @update:open="closeRemoval">
        <AlertDialogContent
          data-testid="remove-entry-dialog"
          class="flex max-h-[90dvh] flex-col overflow-y-auto wrap-anywhere [@media(max-height:260px)]:gap-2 [@media(max-height:260px)]:p-2"
          @close-auto-focus.prevent
        >
          <AlertDialogHeader class="min-h-14 overflow-y-auto" tabindex="0">
            <AlertDialogTitle>{{
              format('setlist.entry.confirmTitle', { n: removal.number, title: removal.title })
            }}</AlertDialogTitle>
            <AlertDialogDescription>{{ t('setlist.entry.confirmBody') }}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter class="shrink-0 flex-wrap [@media(max-height:260px)]:flex-row">
            <AlertDialogCancel :disabled="removing">{{ t('action.cancel') }}</AlertDialogCancel>
            <Button
              type="button"
              variant="destructive"
              class="whitespace-normal [@media(max-height:260px)]:flex-1"
              :disabled="
                removing || busy || held || asking || readiness.resuming || !removalCurrent
              "
              data-testid="entry-confirm-remove"
              @click="confirmRemoval"
            >
              {{ t('setlist.entry.remove') }}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </LibraryGate>
    <AlertDialog
      :open="asking"
      @update:open="
        (open) => {
          if (!open) answer(false)
        }
      "
    >
      <AlertDialogContent
        data-testid="leave-notes"
        class="sm:max-w-xl"
        @close-auto-focus="onLeaveClose"
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{{ t('setlist.notes.leaveTitle') }}</AlertDialogTitle>
          <AlertDialogDescription>{{ t('setlist.notes.leaveBody') }}</AlertDialogDescription>
        </AlertDialogHeader>
        <LiveRegion role="alert" :text="retryFailed ? t('setlist.notes.review') : null" />
        <AlertDialogFooter class="flex-wrap">
          <AlertDialogCancel :disabled="retrying || readiness.resuming">{{
            t('setlist.notes.stay')
          }}</AlertDialogCancel>
          <Button
            v-if="canRetry || retrying"
            type="button"
            :disabled="retrying || readiness.resuming"
            @click="retryLeave"
          >
            {{ retrying ? t('save.saving') : t('setlist.notes.retryLeave') }}
          </Button>
          <Button
            type="button"
            variant="destructive"
            :disabled="retrying || readiness.resuming"
            @click="answer(true)"
          >
            {{ t('setlist.notes.discardLeave') }}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
</template>
