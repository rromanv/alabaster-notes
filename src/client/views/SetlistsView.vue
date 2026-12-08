<script setup lang="ts">
import { Download, Play, Plus } from '@lucide/vue'
import { computed, ref, watch } from 'vue'
import { RouterLink, useRouter } from 'vue-router'

import EmptyState from '@/components/EmptyState.vue'
import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import SetlistFormDialog from '@/components/setlists/SetlistFormDialog.vue'
import SetlistImportDialog from '@/components/setlists/SetlistImportDialog.vue'
import { Badge } from '@/components/ui/badge'
import { Button, buttonVariants } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, t } from '@/copy/en'
import { createSetlist } from '@/db/library/setlist-operations'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { cn } from '@/lib/utils'
import { useSetlists } from '@/setlists/use-setlists'

const router = useRouter()
const owner = useOwnerSession()
const items = useSetlists()

const filter = ref<'active' | 'archived'>('active')
const createOpen = ref(false)
const importOpen = ref(false)
const saving = ref(false)
const errorMessage = ref<string | null>(null)
const createError = ref<string | null>(null)

const visible = computed(() => {
  const list = items.value ?? []
  const wantArchived = filter.value === 'archived'
  return list
    .filter((entry) => (entry.setlist.isArchived ?? false) === wantArchived)
    .sort((a, b) => {
      const dateA = a.setlist.date ?? ''
      const dateB = b.setlist.date ?? ''
      if (dateA !== dateB) return dateB.localeCompare(dateA)
      return b.setlist.updatedAt - a.setlist.updatedAt
    })
})

const totalActive = computed(
  () => (items.value ?? []).filter((entry) => !(entry.setlist.isArchived ?? false)).length,
)
const totalArchived = computed(
  () => (items.value ?? []).filter((entry) => entry.setlist.isArchived === true).length,
)

watch(totalArchived, (count) => {
  if (count === 0 && filter.value === 'archived') filter.value = 'active'
})

watch(createOpen, (isOpen) => {
  if (isOpen) createError.value = null
})

const countText = computed(() => {
  const count = visible.value.length
  return count === 1 ? t('setlists.count.one') : format('setlists.count.other', { count })
})

function songCountLabel(count: number): string {
  if (count === 0) return t('setlists.songCount.zero')
  return count === 1 ? t('setlists.songCount.one') : format('setlists.songCount.other', { count })
}

function setlistSubtitle(date: string | null | undefined, count: number): string {
  const songs = songCountLabel(count)
  return date ? `${date} · ${songs}` : songs
}

async function onCreate(payload: {
  readonly name: string
  readonly date: string | null
  readonly notes: string | null
}): Promise<void> {
  const deps = owner.deps()
  if (deps === null) {
    createError.value = t(failureKey('stale'))
    return
  }
  saving.value = true
  createError.value = null
  try {
    const result = await createSetlist(deps, payload)
    if (result.kind === 'ok') {
      createOpen.value = false
      await router.push({ name: 'setlist', params: { setlistId: result.value } })
      return
    }
    createError.value = t(failureKey(result.kind))
  } finally {
    saving.value = false
  }
}

async function onImported(setlistId: string): Promise<void> {
  await router.push({ name: 'setlist', params: { setlistId } })
}

function onFilterChange(value: unknown): void {
  if (value === 'active' || value === 'archived') filter.value = value
}
</script>

<template>
  <section aria-labelledby="setlists-heading" class="mx-auto flex max-w-3xl flex-col gap-6">
    <div class="flex flex-wrap items-center justify-between gap-3">
      <h1 id="setlists-heading" tabindex="-1" class="text-2xl font-semibold tracking-tight">
        {{ t('nav.setlists') }}
      </h1>
      <div v-if="items !== null" class="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          data-testid="import-setlist"
          @click="importOpen = true"
        >
          <Download aria-hidden="true" />
          {{ t('setlists.import') }}
        </Button>
        <Button
          type="button"
          class="min-h-11"
          data-testid="create-setlist"
          @click="createOpen = true"
        >
          <Plus aria-hidden="true" />
          {{ t('action.createSetlist') }}
        </Button>
      </div>
    </div>

    <LibraryGate>
      <div class="flex flex-col gap-4">
        <div
          v-if="totalActive > 0 || totalArchived > 0"
          class="flex flex-wrap items-center justify-between gap-3"
        >
          <p class="text-sm text-muted-foreground" data-testid="setlist-count">{{ countText }}</p>
          <ToggleGroup
            v-if="totalArchived > 0"
            type="single"
            variant="filter"
            :model-value="filter"
            :aria-label="t('nav.setlists')"
            data-testid="setlists-filter"
            @update:model-value="onFilterChange"
          >
            <ToggleGroupItem value="active" data-testid="setlists-filter-active">
              {{ t('setlists.filter.active') }}
            </ToggleGroupItem>
            <ToggleGroupItem value="archived" data-testid="setlists-filter-archived">
              {{ t('setlists.filter.archived') }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <LiveRegion role="alert" :text="errorMessage" class="text-destructive" />

        <EmptyState
          v-if="items !== null && visible.length === 0 && filter === 'active'"
          headline="empty.setlists.headline"
          body="empty.setlists.body"
        >
          <Button type="button" class="min-h-11" @click="createOpen = true">
            {{ t('action.createSetlist') }}
          </Button>
        </EmptyState>

        <p
          v-else-if="items !== null && visible.length === 0 && filter === 'archived'"
          class="rounded-lg border bg-card p-6 text-center text-muted-foreground"
        >
          {{ t('setlists.emptyArchived') }}
        </p>

        <ul v-else-if="visible.length > 0" class="flex flex-col gap-2" data-testid="setlist-list">
          <li
            v-for="item in visible"
            :key="item.setlist.id"
            class="flex items-center justify-between gap-3 rounded-lg border bg-card p-3 sm:p-4"
            data-testid="setlist-row"
          >
            <RouterLink
              :to="{ name: 'setlist', params: { setlistId: item.setlist.id } }"
              class="flex min-h-11 min-w-0 flex-1 flex-col justify-center gap-1 rounded-md"
            >
              <div class="flex flex-wrap items-center gap-2">
                <span class="font-medium wrap-anywhere">{{ item.setlist.name }}</span>
                <Badge v-if="item.setlist.isArchived" variant="outline">
                  {{ t('setlist.archivedBadge') }}
                </Badge>
              </div>
              <span class="text-sm text-muted-foreground">
                {{ setlistSubtitle(item.setlist.date, item.entryCount) }}
              </span>
            </RouterLink>

            <RouterLink
              v-if="item.entryCount > 0"
              :to="{ name: 'perform-setlist', params: { setlistId: item.setlist.id } }"
              :class="cn(buttonVariants({ variant: 'outline', size: 'icon' }), 'size-11 shrink-0')"
              :aria-label="`${t('setlist.startPerformance')}: ${item.setlist.name}`"
              data-testid="setlist-quick-perform"
            >
              <Play aria-hidden="true" />
            </RouterLink>
          </li>
        </ul>
      </div>

      <SetlistFormDialog
        v-model:open="createOpen"
        mode="create"
        :saving="saving"
        :error="createError"
        @submit="onCreate"
      />
      <SetlistImportDialog v-model:open="importOpen" @imported="onImported" />
    </LibraryGate>
  </section>
</template>
