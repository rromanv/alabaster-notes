<script setup lang="ts">
import { ArrowLeft, CheckCircle2, ChevronRight, Sparkles, Tag, UserRound } from '@lucide/vue'
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { RouterLink } from 'vue-router'

import LibraryGate from '@/components/LibraryGate.vue'
import LiveRegion from '@/components/LiveRegion.vue'
import { Alert } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Spinner } from '@/components/ui/spinner'
import { format, formatPlural, t } from '@/copy'
import type { LibrarySession } from '@/db/library/access'
import { observe, readCatalogAuditSnapshot, type Observer } from '@/db/library/live'
import { unifyArtistSpelling, unifyTagSpelling } from '@/db/library/operations'
import {
  auditCatalog,
  MAX_ARTIST_LENGTH,
  type ArtistSpellingGroup,
  type CatalogAuditReport,
  type CatalogAuditSnapshot,
  type TagSpellingGroup,
} from '@/library/catalog-audit'
import { failureKey } from '@/library/messages'
import { useOwnerSession } from '@/library/use-owner'
import { isWritableValue } from '@/music/light'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

import { LIMITS } from '../../shared/limits'

const library = useLibraryStore()
const readiness = useReadinessStore()
const owner = useOwnerSession()

const snapshot = shallowRef<CatalogAuditSnapshot | null>(null)
const loading = ref(true)
const readError = ref<'perform.notReady' | 'storage.unavailable' | null>(null)
const busyKey = ref<string | null>(null)
const statusText = ref('')
const errorText = ref<string | null>(null)

const artistDrafts = ref<Record<string, string>>({})
const tagDrafts = ref<Record<string, string>>({})

let observer: Observer | null = null
let debounceTimer: ReturnType<typeof setTimeout> | null = null

function stopObserver(): void {
  if (debounceTimer !== null) {
    clearTimeout(debounceTimer)
    debounceTimer = null
  }
  observer?.stop()
  observer = null
}

function startObserver(): void {
  stopObserver()
  const access = library.access()
  const session = library.session
  snapshot.value = null
  readError.value = null
  if (access === null || session === null) {
    loading.value = false
    return
  }
  loading.value = true
  const handle = access.library()
  const current = () => library.session === session && access.library() === handle
  let first = true
  observer = observe(
    () => handle,
    (db) => readCatalogAuditSnapshot(db, session),
    (next) => {
      if (!current()) return
      if (debounceTimer !== null) clearTimeout(debounceTimer)
      if (next.unavailable) {
        snapshot.value = null
        readError.value = 'perform.notReady'
        loading.value = false
        return
      }
      if (first) {
        first = false
        snapshot.value = next
        loading.value = false
        readError.value = null
        return
      }
      debounceTimer = setTimeout(() => {
        debounceTimer = null
        if (!current()) return
        snapshot.value = next
        loading.value = false
        readError.value = null
      }, 150)
    },
    () => {
      if (!current()) return
      handle?.markUnavailable()
      loading.value = false
      readError.value = 'storage.unavailable'
    },
  )
}

watch(
  () => library.session,
  () => {
    artistDrafts.value = {}
    tagDrafts.value = {}
    statusText.value = ''
    errorText.value = null
    startObserver()
  },
  { immediate: true },
)

onBeforeUnmount(stopObserver)

const report = computed<CatalogAuditReport | null>(() =>
  snapshot.value === null ? null : auditCatalog(snapshot.value),
)

const allClear = computed(
  () =>
    report.value !== null &&
    report.value.artistGroups.length === 0 &&
    report.value.tagGroups.length === 0 &&
    report.value.missingKey.length === 0 &&
    report.value.missingArtist.length === 0,
)

function artistTargetFor(group: ArtistSpellingGroup): string {
  return artistDrafts.value[group.key] ?? group.suggested
}

function setArtistTarget(key: string, value: string): void {
  artistDrafts.value = { ...artistDrafts.value, [key]: value }
}

function tagTargetFor(group: TagSpellingGroup): string {
  return tagDrafts.value[group.key] ?? group.suggested
}

function setTagTarget(key: string, value: string): void {
  tagDrafts.value = { ...tagDrafts.value, [key]: value }
}

function songCountLabel(count: number): string {
  return formatPlural(count, { one: 'audit.groupCount.one', other: 'audit.groupCount.other' })
}

async function refreshNow(session: LibrarySession): Promise<void> {
  const handle = library.access()?.library() ?? null
  const db = handle?.db ?? null
  if (handle === null || db === null || handle.state !== 'open') return
  if (library.session !== session) return
  try {
    const next = await readCatalogAuditSnapshot(db, session)
    if (library.session !== session || library.access()?.library()?.db !== db) return
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer)
      debounceTimer = null
    }
    snapshot.value = next.unavailable ? null : next
    loading.value = false
    readError.value = next.unavailable ? 'perform.notReady' : null
  } catch {
    // Live observer remains active and reports storage errors.
  }
}

async function onUnifyArtist(group: ArtistSpellingGroup): Promise<void> {
  if (busyKey.value !== null || readiness.resuming) return
  const target = artistTargetFor(group).trim()
  if (target === '' || target.length > MAX_ARTIST_LENGTH || !isWritableValue(target)) {
    errorText.value = format('audit.invalidArtist', { max: MAX_ARTIST_LENGTH })
    return
  }
  const deps = owner.deps()
  if (deps === null) {
    errorText.value = t(failureKey('stale'))
    return
  }
  busyKey.value = `artist:${group.key}`
  errorText.value = null
  try {
    const result = await unifyArtistSpelling(
      deps,
      group.variants.map((variant) => variant.spelling),
      target,
      group.arrangementIds,
    )
    if (library.session !== deps.session) return
    if (result.kind !== 'ok') {
      errorText.value = t(failureKey(result.kind))
      return
    }
    const { updatedSongCount, skippedCount } = result.value
    const skippedNote =
      skippedCount > 0
        ? formatPlural(skippedCount, {
            one: 'audit.artistUnifiedSkipped.one',
            other: 'audit.artistUnifiedSkipped.other',
          })
        : null
    if (updatedSongCount === 0 && skippedNote !== null) {
      statusText.value = skippedNote
    } else {
      const updatedNote = formatPlural(
        updatedSongCount,
        { one: 'audit.artistUnified.one', other: 'audit.artistUnified.other' },
        { name: target },
      )
      statusText.value = skippedNote === null ? updatedNote : `${updatedNote} ${skippedNote}`
    }
    artistDrafts.value = Object.fromEntries(
      Object.entries(artistDrafts.value).filter(([key]) => key !== group.key),
    )
    await refreshNow(deps.session)
  } finally {
    busyKey.value = null
  }
}

async function onUnifyTag(group: TagSpellingGroup): Promise<void> {
  if (busyKey.value !== null || readiness.resuming) return
  const target = tagTargetFor(group).trim()
  if (target === '' || target.length > LIMITS.tag) {
    errorText.value = t('audit.invalidTag')
    return
  }
  const deps = owner.deps()
  if (deps === null) {
    errorText.value = t(failureKey('stale'))
    return
  }
  busyKey.value = `tag:${group.key}`
  errorText.value = null
  try {
    const result = await unifyTagSpelling(deps, group.tagIds, target)
    if (library.session !== deps.session) return
    if (result.kind !== 'ok') {
      errorText.value = t(failureKey(result.kind))
      return
    }
    const { updatedSongCount } = result.value
    statusText.value =
      updatedSongCount === 0
        ? format('audit.tagUnifiedNoSongs', { name: target })
        : formatPlural(
            updatedSongCount,
            { one: 'audit.tagUnified.one', other: 'audit.tagUnified.other' },
            { name: target },
          )
    tagDrafts.value = Object.fromEntries(
      Object.entries(tagDrafts.value).filter(([key]) => key !== group.key),
    )
    await refreshNow(deps.session)
  } finally {
    busyKey.value = null
  }
}
</script>

<template>
  <LibraryGate>
    <section
      aria-labelledby="catalog-audit-heading"
      :inert="readiness.resuming"
      class="mx-auto flex max-w-3xl flex-col gap-6"
      data-testid="catalog-audit-view"
    >
      <header class="flex flex-col gap-2">
        <RouterLink
          :to="{ name: 'settings' }"
          class="inline-flex min-h-11 w-fit items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground"
          data-testid="audit-back-settings"
        >
          <ArrowLeft class="size-4" aria-hidden="true" />
          <span>{{ t('audit.backToSettings') }}</span>
        </RouterLink>
        <h1 id="catalog-audit-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">
          {{ t('audit.title') }}
        </h1>
        <p class="max-w-2xl text-sm text-muted-foreground">
          {{ t('audit.subtitle') }}
        </p>
      </header>

      <LiveRegion :text="statusText" class="sr-only" />
      <p
        v-if="statusText !== ''"
        class="rounded-xl border bg-card px-4 py-3 text-sm text-card-foreground"
        data-testid="audit-status"
      >
        {{ statusText }}
      </p>

      <Alert v-if="errorText !== null" role="alert" variant="destructive" data-testid="audit-error">
        <p>{{ errorText }}</p>
      </Alert>

      <div
        v-if="loading"
        class="flex items-center gap-2 text-sm text-muted-foreground"
        data-testid="audit-loading"
      >
        <Spinner />
        <span>{{ t('audit.loading') }}</span>
      </div>

      <Alert v-else-if="readError" role="alert" variant="destructive">
        <p>{{ t(readError) }}</p>
      </Alert>

      <div
        v-else-if="allClear"
        class="flex items-start gap-3 rounded-xl border bg-card p-5"
        data-testid="audit-all-clear"
      >
        <CheckCircle2 class="mt-0.5 size-5 shrink-0 text-primary" aria-hidden="true" />
        <div class="flex flex-col gap-1">
          <p class="text-sm font-semibold">{{ t('audit.allClearTitle') }}</p>
          <p class="text-sm text-muted-foreground">{{ t('audit.allClearBody') }}</p>
        </div>
      </div>

      <template v-else-if="report !== null">
        <section
          aria-labelledby="audit-artists-heading"
          class="flex flex-col gap-2"
          data-testid="audit-artists-section"
        >
          <h2 id="audit-artists-heading" class="flex items-center gap-2 text-sm font-semibold">
            <UserRound class="size-4 text-muted-foreground" aria-hidden="true" />
            <span>{{ t('audit.artistsHeading') }}</span>
            <Badge v-if="report.artistGroups.length > 0" variant="secondary" class="tabular-nums">
              {{ report.artistGroups.length }}
            </Badge>
          </h2>
          <p
            v-if="report.artistGroups.length === 0"
            class="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground"
          >
            {{ t('audit.artistsEmpty') }}
          </p>
          <ul v-else class="divide-y divide-border rounded-xl border bg-card">
            <li
              v-for="group in report.artistGroups"
              :key="group.key"
              class="flex flex-col gap-3 p-4"
              data-testid="audit-artist-group"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="min-w-0 text-sm font-medium wrap-anywhere">{{ group.suggested }}</span>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {{ songCountLabel(group.totalSongs) }}
                </span>
              </div>
              <div
                class="flex flex-wrap gap-2"
                role="group"
                :aria-label="t('audit.chooseSpelling')"
              >
                <Button
                  v-for="variant in group.variants"
                  :key="variant.spelling"
                  type="button"
                  class="h-auto min-h-11 max-w-full gap-1.5 whitespace-normal text-left wrap-anywhere"
                  :variant="artistTargetFor(group) === variant.spelling ? 'default' : 'outline'"
                  :disabled="busyKey !== null"
                  @click="setArtistTarget(group.key, variant.spelling)"
                >
                  <span>{{ variant.spelling }}</span>
                  <span class="text-xs opacity-80 tabular-nums">{{ variant.songCount }}</span>
                </Button>
              </div>
              <form class="flex flex-wrap items-end gap-2" @submit.prevent="onUnifyArtist(group)">
                <label class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="text-xs font-medium text-muted-foreground">
                    {{ t('audit.customSpellingLabel') }}
                  </span>
                  <Input
                    :model-value="artistTargetFor(group)"
                    :maxlength="MAX_ARTIST_LENGTH"
                    :disabled="busyKey !== null"
                    class="min-h-11"
                    data-testid="audit-artist-input"
                    @update:model-value="(val) => setArtistTarget(group.key, String(val))"
                  />
                </label>
                <Button
                  type="submit"
                  class="min-h-11 shrink-0"
                  :disabled="busyKey !== null || artistTargetFor(group).trim() === ''"
                  data-testid="audit-artist-unify"
                >
                  {{ busyKey === `artist:${group.key}` ? t('audit.unifying') : t('audit.unify') }}
                </Button>
              </form>
            </li>
          </ul>
        </section>

        <section
          aria-labelledby="audit-tags-heading"
          class="flex flex-col gap-2"
          data-testid="audit-tags-section"
        >
          <h2 id="audit-tags-heading" class="flex items-center gap-2 text-sm font-semibold">
            <Tag class="size-4 text-muted-foreground" aria-hidden="true" />
            <span>{{ t('audit.tagsHeading') }}</span>
            <Badge v-if="report.tagGroups.length > 0" variant="secondary" class="tabular-nums">
              {{ report.tagGroups.length }}
            </Badge>
          </h2>
          <p
            v-if="report.tagGroups.length === 0"
            class="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground"
          >
            {{ t('audit.tagsEmpty') }}
          </p>
          <ul v-else class="divide-y divide-border rounded-xl border bg-card">
            <li
              v-for="group in report.tagGroups"
              :key="group.key"
              class="flex flex-col gap-3 p-4"
              data-testid="audit-tag-group"
            >
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="min-w-0 text-sm font-medium wrap-anywhere">{{ group.suggested }}</span>
                <span class="text-xs text-muted-foreground tabular-nums">
                  {{ songCountLabel(group.totalSongs) }}
                </span>
              </div>
              <div
                class="flex flex-wrap gap-2"
                role="group"
                :aria-label="t('audit.chooseSpelling')"
              >
                <Button
                  v-for="variant in group.variants"
                  :key="variant.tagId"
                  type="button"
                  class="h-auto min-h-11 max-w-full gap-1.5 whitespace-normal text-left wrap-anywhere"
                  :variant="tagTargetFor(group) === variant.label ? 'default' : 'outline'"
                  :disabled="busyKey !== null"
                  @click="setTagTarget(group.key, variant.label)"
                >
                  <span>{{ variant.label }}</span>
                  <span class="text-xs opacity-80 tabular-nums">{{ variant.songCount }}</span>
                </Button>
              </div>
              <form class="flex flex-wrap items-end gap-2" @submit.prevent="onUnifyTag(group)">
                <label class="flex min-w-0 flex-1 flex-col gap-1">
                  <span class="text-xs font-medium text-muted-foreground">
                    {{ t('audit.customSpellingLabel') }}
                  </span>
                  <Input
                    :model-value="tagTargetFor(group)"
                    :disabled="busyKey !== null"
                    :maxlength="LIMITS.tag"
                    class="min-h-11"
                    data-testid="audit-tag-input"
                    @update:model-value="(val) => setTagTarget(group.key, String(val))"
                  />
                </label>
                <Button
                  type="submit"
                  class="min-h-11 shrink-0"
                  :disabled="busyKey !== null || tagTargetFor(group).trim() === ''"
                  data-testid="audit-tag-unify"
                >
                  {{ busyKey === `tag:${group.key}` ? t('audit.unifying') : t('audit.unify') }}
                </Button>
              </form>
            </li>
          </ul>
        </section>

        <section
          aria-labelledby="audit-missing-key-heading"
          class="flex flex-col gap-2"
          data-testid="audit-missing-key-section"
        >
          <h2 id="audit-missing-key-heading" class="flex items-center gap-2 text-sm font-semibold">
            <Sparkles class="size-4 text-muted-foreground" aria-hidden="true" />
            <span>{{ t('audit.missingKeyHeading') }}</span>
            <Badge v-if="report.missingKey.length > 0" variant="secondary" class="tabular-nums">
              {{ report.missingKey.length }}
            </Badge>
          </h2>
          <p
            v-if="report.missingKey.length === 0"
            class="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground"
          >
            {{ t('audit.missingEmpty') }}
          </p>
          <ul v-else class="divide-y divide-border rounded-xl border bg-card">
            <li v-for="item in report.missingKey" :key="item.id">
              <RouterLink
                :to="{ name: 'song', params: { songId: item.id } }"
                class="flex min-h-11 items-center justify-between gap-2 px-4 py-2 text-sm transition-colors hover:bg-raised"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <span class="truncate font-medium">{{ item.title }}</span>
                  <Badge v-if="item.isDraft" variant="outline" class="px-1.5 py-0 text-[11px]">
                    {{ t('song.draft') }}
                  </Badge>
                </span>
                <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </section>

        <section
          aria-labelledby="audit-missing-artist-heading"
          class="flex flex-col gap-2"
          data-testid="audit-missing-artist-section"
        >
          <h2
            id="audit-missing-artist-heading"
            class="flex items-center gap-2 text-sm font-semibold"
          >
            <UserRound class="size-4 text-muted-foreground" aria-hidden="true" />
            <span>{{ t('audit.missingArtistHeading') }}</span>
            <Badge v-if="report.missingArtist.length > 0" variant="secondary" class="tabular-nums">
              {{ report.missingArtist.length }}
            </Badge>
          </h2>
          <p
            v-if="report.missingArtist.length === 0"
            class="rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground"
          >
            {{ t('audit.missingEmpty') }}
          </p>
          <ul v-else class="divide-y divide-border rounded-xl border bg-card">
            <li v-for="item in report.missingArtist" :key="item.id">
              <RouterLink
                :to="{ name: 'song', params: { songId: item.id } }"
                class="flex min-h-11 items-center justify-between gap-2 px-4 py-2 text-sm transition-colors hover:bg-raised"
              >
                <span class="flex min-w-0 items-center gap-2">
                  <span class="truncate font-medium">{{ item.title }}</span>
                  <Badge v-if="item.isDraft" variant="outline" class="px-1.5 py-0 text-[11px]">
                    {{ t('song.draft') }}
                  </Badge>
                </span>
                <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </section>
      </template>
    </section>
  </LibraryGate>
</template>
