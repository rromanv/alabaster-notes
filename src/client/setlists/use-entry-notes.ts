import { useEventListener } from '@vueuse/core'
import { computed, onScopeDispose, ref, shallowReactive, watch, type Ref } from 'vue'
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRouter,
  type RouteLocationNormalized,
} from 'vue-router'

import type { SetlistDetail } from '@/db/library/live'
import type { WriteDeps } from '@/db/library/operations'
import { entryNotesVersion, saveEntryNotes } from '@/db/library/setlist-operations'
import { formOrigin } from '@/editor/form-origin'
import { registerDirtyForm } from '@/editor/unsaved'
import { useReadinessStore } from '@/stores/readiness'

import { createEntryNotes, type EntryNotes } from './entry-notes'

export function useEntryNotes(
  setlistId: Ref<string>,
  detail: Ref<SetlistDetail | null>,
  deps: () => WriteDeps | null,
  prepareStart: (target: string | null) => (current: () => boolean) => Promise<boolean>,
) {
  const router = useRouter()
  const readiness = useReadinessStore()
  const notes = shallowReactive(
    new Map<string, EntryNotes & { title: string; number: number; orphaned: boolean }>(),
  )
  let owns: ReturnType<typeof formOrigin> = null
  const dirty = computed(() => [...notes.values()].some((cue) => cue.state.dirty))
  const rows = computed(() =>
    (detail.value?.entries ?? []).map((item) => {
      const cue = notes.get(item.entry.id)
      if (!cue) throw new Error('Missing setlist entry state')
      return { item, cue }
    }),
  )
  const orphans = computed(() => {
    const present = new Set(rows.value.map(({ item }) => item.entry.id))
    return [...notes].filter(([id, cue]) => !present.has(id) && cue.state.dirty)
  })
  const canRetry = computed(() => rows.value.some(({ cue }) => cue.retryable()))
  const leaving = ref(false)
  const asking = ref(false)
  const retrying = ref(false)
  const retryFailed = ref(false)
  const staying = ref(false)
  let heldFor: RouteLocationNormalized | null = null
  let departure: Promise<boolean> | null = null
  let decide: ((leave: boolean) => void) | null = null
  let disposed = false
  const history = router.options.history
  let movement = 0
  let lastPop: { path: string; delta: number } | null = null
  let restoreAfterPop = 0
  let restoring: Promise<void> | null = null
  let restored: (() => void) | null = null
  onScopeDispose(
    history.listen((path, _from, info) => {
      movement += info.delta
      lastPop = { path, delta: info.delta }
    }),
  )
  useEventListener(window, 'popstate', () => {
    restored?.()
    restored = null
    restoring = null
    if (restoreAfterPop) {
      history.go(restoreAfterPop, false)
      restoreAfterPop = 0
    }
  })

  // A cancelled Back has already moved the browser. A superseding link must
  // push/replace from the original detail slot, not from the Back destination.
  function restoreForLink(): Promise<void> | null {
    if (!movement || restoring) return restoring
    history.go(-movement, false)
    movement = 0
    // Memory history moves synchronously and does not dispatch popstate.
    if (typeof history.state.position !== 'number') return null
    restoring = new Promise((resolve) => {
      restored = resolve
    })
    return restoring
  }

  function reset(): void {
    for (const cue of notes.values()) cue.dispose()
    notes.clear()
    owns = null
  }
  watch(setlistId, reset, { flush: 'sync' })
  watch(
    detail,
    (next) => {
      if (!next) return
      if (next.entries.length) owns ??= formOrigin(deps())
      const present = new Set<string>()
      for (const [index, { entry, song }] of next.entries.entries()) {
        const { id, setlistId: parent, libraryId } = entry
        const title = song?.title ?? entry.songTitle ?? ''
        present.add(id)
        const existing = notes.get(id)
        if (existing) {
          existing.orphaned = false
          existing.title = title
          existing.number = index + 1
          existing.observe(entryNotesVersion(entry))
          continue
        }
        const cue = createEntryNotes(entryNotesVersion(entry), (base, text) => {
          const owner = deps()
          if (!owner || owner.session.libraryId !== libraryId || setlistId.value !== parent) {
            return Promise.resolve({ kind: 'stale', reason: 'switched' })
          }
          return saveEntryNotes(owner, { setlistId: parent, entryId: id, base, text })
        })
        // The collection outlives the row when an entry disappears. Register the
        // controller once and retain its original base, including before IME commit.
        const origin = owns
        const item = shallowReactive({
          ...cue,
          title,
          number: index + 1,
          orphaned: false,
          dispose() {
            unregister()
            cue.dispose()
          },
        })
        const unregister = registerDirtyForm(
          () => cue.state.dirty,
          () => [cue.snapshot(), item.orphaned, item.title, item.number, detail.value?.incomplete],
          () =>
            origin
              ? {
                  owns: origin,
                  read: () => {
                    const { base, stored, entered, conflict, composition, saving } = cue.snapshot()
                    if (
                      saving ||
                      !detail.value ||
                      detail.value.incomplete ||
                      deps()?.session.libraryId !== libraryId ||
                      parent !== setlistId.value ||
                      base.body?.setlistId !== parent ||
                      stored.body?.setlistId !== parent ||
                      stored.rev < base.rev
                    )
                      return null
                    return {
                      kind: 'entry-notes',
                      id,
                      base: { version: base.rev, body: base.body },
                      stored: { version: stored.rev, body: stored.body },
                      entered,
                      composition,
                      conflict,
                      orphaned: item.orphaned,
                      title: item.title,
                      number: item.number,
                    }
                  },
                }
              : null,
        )
        notes.set(id, item)
      }
      for (const [id, cue] of notes) {
        if (present.has(id)) continue
        if (cue.state.dirty) cue.orphaned = true
        else {
          cue.dispose()
          notes.delete(id)
        }
      }
    },
    { immediate: true, flush: 'sync' },
  )

  async function flush(reason: 'action' | 'retry' | 'hidden' = 'action'): Promise<boolean> {
    // Blur finalizes native IME input before the hold makes the field readonly.
    // A background flush must never commit a candidate still being composed.
    if (reason === 'action') {
      for (const [id, cue] of notes) {
        if (!cue.state.composing) continue
        document.getElementById(`entry-notes-${id}`)?.blur()
        cue.endComposition()
      }
    }
    const current = [...notes.values()]
    await Promise.all(current.map((cue) => (reason === 'retry' ? cue.retry() : cue.flush())))
    return !disposed && !dirty.value
  }

  function focusUnresolved(): void {
    if (disposed) return
    const row = rows.value.find(({ cue }) => cue.state.dirty)
    if (row) {
      row.cue.focus()
    } else if (detail.value?.incomplete) {
      document.getElementById('setlist-launch-notice')?.focus()
    } else if (orphans.value[0]) {
      document.getElementById(`orphan-${orphans.value[0][0]}`)?.focus()
    }
  }

  function answer(leave: boolean): void {
    if (retrying.value || !decide) return
    staying.value = !leave
    asking.value = false
    decide(leave)
    decide = null
  }

  async function retryLeave(): Promise<void> {
    if (!decide || !canRetry.value || retrying.value) return
    const decision = decide
    retryFailed.value = false
    retrying.value = true
    const saved = await flush('retry')
    if (decision !== decide) return
    retrying.value = false
    if (saved) answer(true)
    else retryFailed.value = true
  }

  function mayLeave(): Promise<boolean> {
    const pending: Promise<boolean> = flush().then((saved) => {
      if (saved || disposed || departure !== pending) return saved
      retryFailed.value = false
      asking.value = true
      return new Promise<boolean>((resolve) => {
        decide = resolve
      })
    })
    return pending
  }

  // Vue Router supersedes earlier destinations before entering this guard. Share
  // one save/decision, but let only the newest navigation release the editing hold.
  async function guard(to: RouteLocationNormalized): Promise<boolean> {
    heldFor = to
    leaving.value = true
    staying.value = false
    const pop = lastPop?.path === to.fullPath ? lastPop : null
    lastPop = null
    const checkStart =
      to.name === 'perform-setlist' && to.params.setlistId === setlistId.value
        ? prepareStart(typeof to.query.entry === 'string' ? to.query.entry : null)
        : null
    departure ??= mayLeave()
    const leave = await departure
    // Superseded guards must cancel, not abort: aborting each one schedules
    // concurrent history.go calls, which WebKit can coalesce into a single step.
    if (heldFor !== to) return true
    if (!pop) await restoreForLink()
    if (heldFor !== to) return true
    if (leave && checkStart) {
      const allowed = await checkStart(() => heldFor === to && !disposed)
      if (heldFor !== to || allowed) return true
    } else if (leave) {
      return true
    }
    // Router undoes only the last aborted pop. Restore any preceding cancelled
    // movements after its popstate, without prompting for the same notes again.
    if (pop?.delta) restoreAfterPop = pop.delta - movement
    return false
  }
  function release(to: RouteLocationNormalized): void {
    if (heldFor !== to) return
    movement = 0
    departure = null
    heldFor = null
    leaving.value = false
  }
  onBeforeRouteLeave(guard)
  onBeforeRouteUpdate(async (to) => {
    if (to.params.setlistId !== setlistId.value) return guard(to)
    // Forward can return to this editor while Back is still flushing or asking.
    // Supersede that guard before settling it so the router cancels its pop.
    heldFor = to
    departure = null
    retrying.value = false
    answer(false)
    restoreAfterPop = 0
    const fromHistory = lastPop?.path === to.fullPath
    lastPop = null
    if (!fromHistory) await restoreForLink()
    movement = 0
    return true
  })
  onScopeDispose(router.afterEach(release))
  onScopeDispose(
    router.onError((_error, to) => {
      release(to)
    }),
  )
  useEventListener(window, 'beforeunload', (event) => {
    if (dirty.value) event.preventDefault()
  })
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'hidden' && dirty.value && !leaving.value) void flush('hidden')
  })
  watch(
    () => readiness.resuming || readiness.libraryStorage !== null,
    (unavailable) => {
      if (!unavailable && !leaving.value) {
        for (const cue of notes.values()) cue.retryClosed()
      }
    },
  )
  onScopeDispose(() => {
    disposed = true
    restored?.()
    decide?.(false)
    decide = null
    reset()
  })

  return {
    rows,
    notes,
    orphans,
    dirty,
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
  }
}
