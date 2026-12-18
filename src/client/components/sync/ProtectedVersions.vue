<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  ref,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue'

import LiveRegion from '@/components/LiveRegion.vue'
import ConfirmDialog from '@/components/library/ConfirmDialog.vue'
import { Button } from '@/components/ui/button'
import { format, formatDateTime, formatNumber, formatPlural, t, type CopyKey } from '@/copy'
import { inspectPins, releasePin, type PinReview } from '@/db/library/recovery'
import { useLibraryStore } from '@/stores/library'
import { protectedItem } from '@/sync/conflict-display'

const props = defineProps<{ token: string; blocked: boolean }>()
const library = useLibraryStore()
const titleId = useId()
const expanded = ref(false)
const busy = ref(false)
const confirming = ref(false)
// Release requires the exact inspected object, not a reactive proxy or a row index.
const selected = shallowRef<PinReview | null>(null)
const reviews = shallowRef<PinReview[] | null>(null)
const failure = ref<CopyKey | null>(null)
const released = ref(0)
const inspectButton = useTemplateRef<{ $el: HTMLElement }>('inspectButton')
let request = 0
const items = computed(() => reviews.value?.map(protectedItem) ?? [])
const canRelease = computed(() => !!library.writeDeps()?.access.locks)
const announcement = computed(() =>
  released.value
    ? formatPlural(released.value, {
        one: 'sync.protected.released.one',
        other: 'sync.protected.released.other',
      })
    : null,
)

async function refresh() {
  const mine = ++request
  const deps = library.writeDeps()
  reviews.value = null
  if (props.blocked || !expanded.value) return
  if (!deps) {
    failure.value = 'sync.protected.releaseFailed'
    return
  }
  try {
    const current = await inspectPins(deps)
    if (mine === request && library.session === deps.session) reviews.value = current
  } catch {
    if (mine === request && library.session === deps.session)
      failure.value = 'sync.protected.releaseFailed'
  }
}

watch(
  [() => library.session, () => props.blocked],
  () => {
    request++
    confirming.value = false
    selected.value = null
    reviews.value = null
    failure.value = null
    expanded.value = false
    released.value = 0
  },
  { flush: 'sync' },
)
watch(
  () => props.token,
  () => {
    if (!expanded.value || busy.value) return
    if (confirming.value) {
      confirming.value = false
      selected.value = null
      failure.value = 'sync.protected.releaseChanged'
      inspectButton.value?.$el.focus()
    }
    void refresh()
  },
)
watch(confirming, (open) => {
  if (!open) selected.value = null
})
onBeforeUnmount(() => {
  request++
})

function toggle() {
  expanded.value = !expanded.value
  failure.value = null
  released.value = 0
  void refresh()
}
function review(pin: PinReview) {
  if (busy.value || props.blocked || !canRelease.value || !reviews.value?.includes(pin)) return
  selected.value = pin
  failure.value = null
  released.value = 0
  confirming.value = true
}
async function confirm() {
  const pin = selected.value
  const deps = library.writeDeps()
  if (!deps || !pin || busy.value || props.blocked || !reviews.value?.includes(pin)) return
  const mine = ++request
  busy.value = true
  try {
    const result = await releasePin(deps, pin)
    if (mine !== request || library.session !== deps.session) return
    if (result.kind === 'ok') released.value = pin.versions.length
    else if (result.kind === 'changed' || result.kind === 'stale')
      failure.value = 'sync.protected.releaseChanged'
    else
      failure.value =
        result.kind === 'storage-full' ? 'storage.full' : 'sync.protected.releaseFailed'
  } finally {
    busy.value = false
    if (request === mine && library.session === deps.session) {
      await refresh()
      await nextTick()
      if (library.session === deps.session) inspectButton.value?.$el.focus()
    }
  }
}
</script>

<template>
  <section class="flex min-w-0 flex-col gap-2 p-4 text-sm" :aria-labelledby="titleId">
    <h3 :id="titleId" class="font-semibold">{{ t('sync.protected.heading') }}</h3>
    <Button
      ref="inspectButton"
      variant="outline"
      class="min-h-11 w-fit max-w-full whitespace-normal"
      :aria-expanded="expanded"
      :disabled="blocked || busy"
      data-testid="protected-inspect"
      @click="toggle"
    >
      {{ expanded ? t('action.done') : t('sync.protected.inspectAction') }}
    </Button>
    <LiveRegion :text="failure ? t(failure) : null" role="alert" />
    <LiveRegion :text="announcement" />
    <template v-if="expanded">
      <p v-if="!canRelease" class="text-muted-foreground">{{ t('sync.error.locksUnavailable') }}</p>
      <p v-if="reviews && !items.length" role="status">{{ t('sync.protected.empty') }}</p>
      <template v-if="items.length">
        <p class="text-muted-foreground">{{ t('sync.protected.body') }}</p>
        <ul
          class="grid min-w-0 gap-2"
          :aria-label="t('sync.protected.listLabel')"
          data-testid="protected-list"
        >
          <li
            v-for="({ review: pin, title, versions }, index) in items"
            :key="`${token}-${index}`"
            class="min-w-0 rounded-lg border p-3 wrap-anywhere"
          >
            <details>
              <summary
                class="min-h-11 cursor-pointer"
                :aria-describedby="`${titleId}-description-${index}`"
                :aria-label="format('sync.protected.inspectItem', { title })"
              >
                <strong>{{ title }}</strong>
                <span :id="`${titleId}-description-${index}`">
                  <span class="block text-muted-foreground"
                    >{{
                      t(
                        pin.scope === 'merge'
                          ? 'sync.protected.scope.merge'
                          : 'sync.protected.scope.replace',
                      )
                    }}
                    ·
                    {{
                      format('sync.protected.protectedAt', { date: formatDateTime(pin.createdAt) })
                    }}</span
                  >
                  <span class="block"
                    >{{
                      formatPlural(versions.length, {
                        one: 'sync.protected.count.one',
                        other: 'sync.protected.count.other',
                      })
                    }}
                    ·
                    {{
                      formatNumber(pin.bodyBytes, {
                        style: 'unit',
                        unit: 'byte',
                        unitDisplay: 'long',
                      })
                    }}</span
                  >
                  <span class="block">{{
                    t(
                      pin.diverged
                        ? 'sync.protected.status.diverged'
                        : 'sync.protected.status.matches',
                    )
                  }}</span>
                </span>
              </summary>
              <div v-for="(version, ordinal) in versions" :key="ordinal" class="my-3 border-t pt-2">
                <h4 class="font-medium">{{ version.kind }} · {{ version.date }}</h4>
                <dl class="grid gap-1">
                  <div v-for="field in version.fields" :key="field.label">
                    <dt class="text-xs text-muted-foreground">{{ field.label }}</dt>
                    <dd class="whitespace-pre-wrap">{{ field.text }}</dd>
                  </div>
                </dl>
              </div>
              <Button
                variant="outline"
                class="min-h-11"
                data-testid="protected-release"
                :disabled="blocked || busy || !canRelease"
                :aria-label="format('sync.protected.releaseItemLabel', { title })"
                @click="review(pin)"
                >{{ t('sync.protected.releaseAction') }}</Button
              >
            </details>
          </li>
        </ul>
      </template>
    </template>
    <ConfirmDialog
      v-model:open="confirming"
      :title="
        formatPlural(selected?.versions.length ?? 0, {
          one: 'sync.protected.releaseTitle.one',
          other: 'sync.protected.releaseTitle.other',
        })
      "
      :body="
        selected
          ? `${format('sync.protected.releaseItemLabel', { title: protectedItem(selected).title })}. ${t('sync.protected.releaseBody')}`
          : ''
      "
      :cancel="t('sync.protected.releaseCancel')"
      :confirm="t('sync.protected.releaseAction')"
      destructive
      @confirm="confirm"
    />
  </section>
</template>
