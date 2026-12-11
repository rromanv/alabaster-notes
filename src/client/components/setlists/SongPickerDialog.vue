<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'

import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { compareStrings, t } from '@/copy'
import type { ArrangementRecord } from '@/db/records'
import { readHeader } from '@/music/light'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

const props = defineProps<{
  open: boolean
  mode: 'add' | 'replace'
  error?: string | null
  status?: string | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  select: [arrangementId: string]
}>()

const library = useLibraryStore()
const readiness = useReadinessStore()
const query = ref('')
const includeDrafts = ref(false)
const arrangementsBySong = shallowRef<ReadonlyMap<string, readonly ArrangementRecord[]>>(new Map())
const chosenBySong = ref<Record<string, string>>({})

async function loadArrangements(): Promise<void> {
  const songIds = library.listSongs.filter((song) => !song.isArchived).map((song) => song.id)
  if (songIds.length === 0) {
    arrangementsBySong.value = new Map()
    return
  }
  try {
    const all = await library.arrangementsOf(songIds)
    const grouped = new Map<string, ArrangementRecord[]>()
    for (const arr of all) {
      const list = grouped.get(arr.songId) ?? []
      list.push(arr)
      grouped.set(arr.songId, list)
    }
    arrangementsBySong.value = grouped
  } catch {
    arrangementsBySong.value = new Map()
  }
}

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      query.value = ''
      includeDrafts.value = false
      chosenBySong.value = {}
      void loadArrangements()
    }
  },
)

const candidateSongs = computed(() => {
  const trimmed = query.value.trim()
  const searchOrder = trimmed === '' ? null : library.search(trimmed)
  const allowedIds = searchOrder === null ? null : new Set(searchOrder)
  const list = library.listSongs.filter((song) => {
    if (song.isArchived) return false
    if (!includeDrafts.value && song.isDraft) return false
    if (allowedIds !== null && !allowedIds.has(song.id)) return false
    return (arrangementsBySong.value.get(song.id)?.length ?? 0) > 0
  })
  if (searchOrder !== null) {
    const rank = new Map(searchOrder.map((id, idx) => [id, idx]))
    return [...list].sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
  }
  return [...list].sort((a, b) => compareStrings(a.title, b.title))
})

function selectedArrangement(songId: string): ArrangementRecord | null {
  const arrs = arrangementsBySong.value.get(songId) ?? []
  const wanted = chosenBySong.value[songId]
  return arrs.find((a) => a.id === wanted) ?? arrs[0] ?? null
}

function keyLabel(arr: ArrangementRecord | null): string | null {
  if (arr === null) return null
  return readHeader(arr.source).key
}

function pick(songId: string): void {
  if (readiness.resuming) return
  const chosen = selectedArrangement(songId)
  if (chosen === null) return
  emit('select', chosen.id)
}
</script>

<template>
  <Dialog :open="props.open" @update:open="(value) => emit('update:open', value)">
    <DialogContent class="max-h-[85dvh] flex flex-col" data-testid="song-picker-dialog">
      <DialogHeader>
        <DialogTitle>
          {{
            props.mode === 'add' ? t('setlist.picker.addTitle') : t('setlist.picker.replaceTitle')
          }}
        </DialogTitle>
        <DialogDescription>{{ t('setlist.picker.description') }}</DialogDescription>
      </DialogHeader>

      <div class="flex flex-col gap-3" :inert="readiness.resuming">
        <Alert
          v-if="props.error"
          role="alert"
          variant="destructive"
          data-testid="song-picker-error"
        >
          <p>{{ props.error }}</p>
        </Alert>
        <p
          v-else-if="props.status"
          role="status"
          class="text-sm text-muted-foreground"
          data-testid="song-picker-status"
        >
          {{ props.status }}
        </p>

        <Input
          v-model="query"
          type="search"
          :disabled="readiness.resuming"
          :placeholder="t('setlist.picker.searchPlaceholder')"
          :aria-label="t('setlist.picker.searchPlaceholder')"
          data-testid="song-picker-search"
        />
        <div class="flex min-h-11 items-center gap-3">
          <Checkbox
            id="picker-include-drafts"
            :disabled="readiness.resuming"
            :model-value="includeDrafts"
            data-testid="song-picker-include-drafts"
            @update:model-value="(val) => (includeDrafts = val === true)"
          />
          <Label for="picker-include-drafts" class="flex min-h-11 items-center">
            {{ t('setlist.picker.includeDrafts') }}
          </Label>
        </div>
      </div>

      <div
        class="mt-2 flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto pr-1"
        :inert="readiness.resuming"
      >
        <p
          v-if="candidateSongs.length === 0"
          class="py-6 text-center text-sm text-muted-foreground"
          data-testid="song-picker-empty"
        >
          {{ t('setlist.picker.empty') }}
        </p>

        <div
          v-for="song in candidateSongs"
          :key="song.id"
          class="flex flex-col gap-2 rounded-lg border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
          data-testid="song-picker-row"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-1">
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-medium wrap-anywhere">{{ song.title }}</span>
              <Badge v-if="song.isDraft" variant="outline">{{ t('song.draft') }}</Badge>
              <Badge v-if="keyLabel(selectedArrangement(song.id))" variant="secondary">
                {{ keyLabel(selectedArrangement(song.id)) }}
              </Badge>
            </div>
            <NativeSelect
              v-if="(arrangementsBySong.get(song.id)?.length ?? 0) > 1"
              :disabled="readiness.resuming"
              :model-value="selectedArrangement(song.id)?.id ?? ''"
              :aria-label="t('setlist.entry.arrangement')"
              class="max-w-xs"
              @update:model-value="
                (id) => {
                  if (typeof id === 'string') chosenBySong[song.id] = id
                }
              "
            >
              <option
                v-for="arr in arrangementsBySong.get(song.id) ?? []"
                :key="arr.id"
                :value="arr.id"
              >
                {{ arr.name }}
              </option>
            </NativeSelect>
          </div>
          <Button
            type="button"
            class="shrink-0"
            :disabled="readiness.resuming"
            data-testid="song-picker-select"
            @click="pick(song.id)"
          >
            {{ props.mode === 'add' ? t('setlist.picker.add') : t('setlist.picker.choose') }}
          </Button>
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
