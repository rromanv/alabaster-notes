<script setup lang="ts">
import {
  ChevronRight,
  Info,
  Monitor,
  Moon,
  SlidersHorizontal,
  Sparkles,
  Sun,
  WifiOff,
} from '@lucide/vue'
import { computed, onMounted, ref } from 'vue'
import { RouterLink } from 'vue-router'

import AccountSection from '@/components/AccountSection.vue'
import BrandMark from '@/components/BrandMark.vue'
import BackupSection from '@/components/backup/BackupSection.vue'
import PerformancePedalDialog from '@/components/performance/PerformancePedalDialog.vue'
import ReadinessNotice from '@/components/ReadinessNotice.vue'
import SwipeActionsDialog from '@/components/settings/SwipeActionsDialog.vue'
import SignOutDialog from '@/components/SignOutDialog.vue'
import StorageErrorNotice from '@/components/StorageErrorNotice.vue'
import SwitchAccountDialog from '@/components/SwitchAccountDialog.vue'
import SyncSection from '@/components/sync/SyncSection.vue'
import { Button, buttonVariants } from '@/components/ui/button'
import { NativeSelect } from '@/components/ui/native-select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { format, isAppLocale, t } from '@/copy'
import type { AppTheme } from '@/db/library/preferences'
import { noticeLabel } from '@/legal/label'
import { NOTICES } from '@/legal/notices.generated'
import { useAppLocale } from '@/lib/locale'
import { useAppTheme } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { formatAppVersion } from '@/lib/version'
import { INSTRUMENT_OPTIONS } from '@/library/instrument-options'
import { NOTATION_OPTIONS } from '@/library/notation-options'
import { isDefaultSwipePreferences, type SwipePreferences } from '@/library/swipe-preferences'
import { usePreference } from '@/library/use-preference'
import { isInstrumentId, isNotationSystem } from '@/music/light'
import { formatPedalKey, pedalKeyCopyKey, type PedalBindings } from '@/performance/pedals'
import { settingsReadinessView, type RecoveryAction } from '@/readiness/copy-map'
import { useSongbookNotices } from '@/readiness/use-songbook-notices'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import { useReadinessStore } from '@/stores/readiness'

const account = useAccountStore()
const readiness = useReadinessStore()
const library = useLibraryStore()
const switching = ref(false)
const signingOut = ref(false)
const { signals, onSongbookAction, onStorageAction } = useSongbookNotices(() => {
  switching.value = true
})
const view = computed(() =>
  settingsReadinessView(readiness.readiness, readiness.online, signals.value),
)
const appTheme = useAppTheme()
const appLocale = useAppLocale()
const instrument = usePreference('instrument')
const notation = usePreference('notation')
const pedalBindings = usePreference('perf.pedalBindings')
const pedalsOpen = ref(false)
const swipeActions = usePreference('ui.swipeActions')
const swipeOpen = ref(false)
const versionLine = formatAppVersion(__APP_VERSION__, __GIT_SHA__, __DEPLOY_CHANNEL__)
const buildLine = __BUILD_ID__

function pedalKeyLabel(key: string): string {
  const copyKey = pedalKeyCopyKey(key)
  return copyKey === null ? formatPedalKey(key) : t(copyKey)
}

const pedalSummary = computed(() => {
  const bindings = pedalBindings.value.value
  if (bindings.pageDown !== null && bindings.pageUp !== null) {
    return format('perform.pedalsSummary', {
      down: pedalKeyLabel(bindings.pageDown),
      up: pedalKeyLabel(bindings.pageUp),
    })
  }
  return t('perform.pedalsSummaryUnset')
})

const swipeSummary = computed(() =>
  isDefaultSwipePreferences(swipeActions.value.value)
    ? t('settings.swipeActionsSummaryDefault')
    : t('settings.swipeActionsSummaryCustom'),
)

function onPedalBindingsChange(next: PedalBindings): void {
  if (readiness.resuming) return
  void pedalBindings.set(next)
}

function onSwipeActionsChange(next: SwipePreferences): void {
  if (readiness.resuming) return
  void swipeActions.set(next)
}

// The app line reflects what is stored right now, not only what was stored at launch.
onMounted(() => {
  void readiness.recheckShell()
})

function onAppAction(action: RecoveryAction): void {
  if (action === 'reload') readiness.reload()
  else void readiness.retryShell()
}

function onAppearanceChange(value: unknown): void {
  if (readiness.resuming) return
  if (value === 'system' || value === 'light' || value === 'dark') {
    void appTheme.set(value satisfies AppTheme)
  }
}

function onLanguageChange(value: unknown): void {
  if (readiness.resuming) return
  if (isAppLocale(value)) {
    void appLocale.set(value)
  }
}

function onInstrumentChange(value: unknown): void {
  if (readiness.resuming) return
  if (isInstrumentId(value)) {
    void instrument.set(value)
  }
}

function onNotationChange(value: unknown): void {
  if (readiness.resuming) return
  if (isNotationSystem(value)) {
    void notation.set(value)
  }
}
</script>

<template>
  <section aria-labelledby="settings-heading" class="mx-auto flex max-w-3xl flex-col gap-6">
    <h1 id="settings-heading" tabindex="-1" class="text-xl font-semibold tracking-tight">
      {{ t('nav.settings') }}
    </h1>

    <section
      aria-labelledby="preferences-heading"
      :inert="readiness.resuming"
      class="flex flex-col gap-2"
      data-testid="settings-preferences"
    >
      <h2 id="preferences-heading" class="flex items-center gap-2 text-sm font-semibold">
        <SlidersHorizontal class="size-4 text-muted-foreground" aria-hidden="true" />
        <span>{{ t('settings.preferencesHeading') }}</span>
      </h2>
      <div class="divide-y divide-border rounded-xl border bg-card">
        <div class="flex flex-wrap items-center justify-between gap-3 p-4">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span id="settings-appearance-label" class="text-sm font-medium">
              {{ t('settings.appearance') }}
            </span>
            <p class="text-sm text-muted-foreground">{{ t('settings.appearanceHelp') }}</p>
          </div>
          <ToggleGroup
            type="single"
            variant="filter"
            :disabled="readiness.resuming"
            :model-value="appTheme.value.value"
            aria-labelledby="settings-appearance-label"
            data-testid="settings-appearance"
            @update:model-value="onAppearanceChange"
          >
            <ToggleGroupItem value="system" data-testid="settings-appearance-system">
              <Monitor class="size-4" aria-hidden="true" />
              <span>{{ t('perform.theme.system') }}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="light" data-testid="settings-appearance-light">
              <Sun class="size-4" aria-hidden="true" />
              <span>{{ t('perform.theme.light') }}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="dark" data-testid="settings-appearance-dark">
              <Moon class="size-4" aria-hidden="true" />
              <span>{{ t('perform.theme.dark') }}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div class="flex flex-wrap items-center justify-between gap-3 p-4">
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span id="settings-language-label" class="text-sm font-medium">
              {{ t('settings.language') }}
            </span>
            <p class="text-sm text-muted-foreground">{{ t('settings.languageHelp') }}</p>
          </div>
          <ToggleGroup
            type="single"
            variant="filter"
            :spacing="1"
            :disabled="readiness.resuming"
            :model-value="appLocale.value.value"
            aria-labelledby="settings-language-label"
            data-testid="settings-language"
            @update:model-value="onLanguageChange"
          >
            <ToggleGroupItem
              value="en"
              lang="en"
              class="min-h-11"
              data-testid="settings-language-en"
            >
              {{ t('settings.language.en') }}
            </ToggleGroupItem>
            <ToggleGroupItem
              value="es"
              lang="es"
              class="min-h-11"
              data-testid="settings-language-es"
            >
              {{ t('settings.language.es') }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div
          v-if="library.session !== null"
          class="flex flex-wrap items-center justify-between gap-3 p-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span id="settings-instrument-label" class="text-sm font-medium">
              {{ t('palette.instrument') }}
            </span>
            <p class="text-sm text-muted-foreground">{{ t('settings.instrumentHelp') }}</p>
          </div>
          <ToggleGroup
            type="single"
            variant="filter"
            :spacing="1"
            :disabled="readiness.resuming"
            :model-value="instrument.value.value"
            aria-labelledby="settings-instrument-label"
            class="grid w-full grid-cols-2 sm:inline-flex sm:w-auto"
            data-testid="settings-instrument"
            @update:model-value="onInstrumentChange"
          >
            <ToggleGroupItem
              v-for="option in INSTRUMENT_OPTIONS"
              :key="option.value"
              :value="option.value"
              class="min-h-11"
              :data-testid="`settings-instrument-${option.value}`"
            >
              {{ t(option.labelKey) }}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div
          v-if="library.session !== null"
          class="flex flex-wrap items-center justify-between gap-3 p-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <label for="settings-notation-select" class="text-sm font-medium">
              {{ t('settings.notation') }}
            </label>
            <p class="text-sm text-muted-foreground">{{ t('settings.notationHelp') }}</p>
          </div>
          <NativeSelect
            id="settings-notation-select"
            class="min-h-11 w-full sm:w-56"
            :disabled="readiness.resuming"
            :model-value="notation.value.value"
            :aria-label="t('settings.notation')"
            data-testid="settings-notation"
            @update:model-value="onNotationChange"
          >
            <option v-for="option in NOTATION_OPTIONS" :key="option.value" :value="option.value">
              {{ t(option.labelKey) }}
            </option>
          </NativeSelect>
        </div>

        <div
          v-if="library.session !== null"
          class="flex flex-wrap items-center justify-between gap-3 p-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="text-sm font-medium">{{ t('perform.pedals') }}</span>
            <p class="text-sm text-muted-foreground" data-testid="settings-pedals-summary">
              {{ pedalSummary }}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            class="min-h-11"
            :disabled="readiness.resuming"
            data-testid="settings-open-pedals"
            @click="pedalsOpen = true"
          >
            {{ t('perform.pedalsConfigure') }}
          </Button>
        </div>

        <div
          v-if="library.session !== null"
          class="flex flex-wrap items-center justify-between gap-3 p-4"
        >
          <div class="flex min-w-0 flex-1 flex-col gap-0.5">
            <span class="text-sm font-medium">{{ t('settings.swipeActions') }}</span>
            <p class="text-sm text-muted-foreground" data-testid="settings-swipe-summary">
              {{ swipeSummary }}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            class="min-h-11"
            :disabled="readiness.resuming"
            data-testid="settings-open-swipe"
            @click="swipeOpen = true"
          >
            {{ t('settings.swipeActionsConfigure') }}
          </Button>
        </div>
      </div>

      <PerformancePedalDialog
        v-if="library.session !== null"
        v-model:open="pedalsOpen"
        :bindings="pedalBindings.value.value"
        @update:bindings="onPedalBindingsChange"
      />
      <SwipeActionsDialog
        v-if="library.session !== null"
        v-model:open="swipeOpen"
        :preferences="swipeActions.value.value"
        @update:preferences="onSwipeActionsChange"
      />
    </section>

    <section
      v-if="library.session !== null"
      aria-labelledby="catalog-quality-heading"
      :inert="readiness.resuming"
      class="flex flex-col gap-2"
      data-testid="settings-catalog-quality"
    >
      <h2 id="catalog-quality-heading" class="flex items-center gap-2 text-sm font-semibold">
        <Sparkles class="size-4 text-muted-foreground" aria-hidden="true" />
        <span>{{ t('settings.catalogQuality') }}</span>
      </h2>
      <div class="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
        <p class="min-w-0 flex-1 text-sm text-muted-foreground">
          {{ t('settings.catalogQualityHelp') }}
        </p>
        <RouterLink
          :to="{ name: 'catalog-audit' }"
          :class="cn(buttonVariants({ variant: 'outline' }), 'min-h-11 shrink-0')"
          data-testid="settings-open-catalog-audit"
        >
          {{ t('settings.catalogQualityOpen') }}
        </RouterLink>
      </div>
    </section>

    <SyncSection />

    <BackupSection />

    <section aria-labelledby="offline-heading" class="flex flex-col gap-2">
      <h2 id="offline-heading" class="flex items-center gap-2 text-sm font-semibold">
        <WifiOff class="size-4 text-muted-foreground" aria-hidden="true" />
        <span>{{ t('settings.offlineHeading') }}</span>
      </h2>
      <div class="flex flex-col gap-3" data-testid="offline-readiness" :data-view="view.kind">
        <StorageErrorNotice
          v-if="view.kind === 'storage-error'"
          :entry="view.entry"
          @action="onStorageAction"
        />
        <ReadinessNotice
          v-else-if="view.kind === 'overall'"
          :entry="view.entry"
          class="rounded-xl"
          data-testid="overall-line"
        />
        <template v-else>
          <ReadinessNotice
            :entry="view.songbook"
            class="rounded-xl"
            data-testid="songbook-line"
            @action="onSongbookAction"
          />
          <ReadinessNotice
            :entry="view.app"
            class="rounded-xl"
            data-testid="app-line"
            @action="onAppAction"
          />
        </template>
      </div>
      <SwitchAccountDialog v-model:open="switching" />
    </section>

    <AccountSection
      @switch="switching = true"
      @sign-out="signingOut = true"
      @remove-local="
        () => {
          account.removedNotice = null
          account.removeDialogOpen = true
        }
      "
    />
    <SignOutDialog v-model:open="signingOut" />

    <section aria-labelledby="about-heading" class="flex flex-col gap-2">
      <h2 id="about-heading" class="flex items-center gap-2 text-sm font-semibold">
        <Info class="size-4 text-muted-foreground" aria-hidden="true" />
        <span>{{ t('settings.aboutHeading') }}</span>
      </h2>
      <div class="divide-y divide-border rounded-xl border bg-card">
        <div class="flex items-center gap-3.5 p-4" data-testid="about-brand">
          <BrandMark class="size-10 shrink-0" />
          <div class="flex min-w-0 flex-col gap-0.5">
            <p class="text-base font-semibold tracking-tight">{{ t('app.name') }}</p>
            <p class="text-sm italic text-muted-foreground">{{ t('app.tagline') }}</p>
          </div>
        </div>
        <dl class="divide-y divide-border">
          <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
            <dt class="text-sm text-muted-foreground">{{ t('settings.version') }}</dt>
            <dd data-testid="app-version" class="font-mono text-sm tabular-nums break-all">
              {{ versionLine }}
            </dd>
          </div>
          <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-3">
            <dt class="text-sm text-muted-foreground">{{ t('settings.build') }}</dt>
            <dd data-testid="app-build" class="font-mono text-sm tabular-nums break-all">
              {{ buildLine }}
            </dd>
          </div>
        </dl>

        <section
          aria-labelledby="open-source-heading"
          class="flex flex-col gap-3 p-4"
          data-testid="open-source"
        >
          <div class="flex flex-col gap-0.5">
            <h3 id="open-source-heading" class="text-sm font-semibold">
              {{ t('settings.openSource') }}
            </h3>
            <p class="text-sm text-muted-foreground">{{ t('settings.openSourceBody') }}</p>
          </div>
          <ul class="grid grid-cols-1 gap-1 sm:grid-cols-2" data-testid="notices">
            <li v-for="notice in NOTICES" :key="notice.id">
              <RouterLink
                :to="{ name: 'license', params: { package: notice.id } }"
                class="flex min-h-11 items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-sm transition-colors hover:bg-raised"
              >
                <span class="min-w-0 break-words underline decoration-border underline-offset-4">
                  {{ noticeLabel(notice) }}
                </span>
                <ChevronRight class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </RouterLink>
            </li>
          </ul>
        </section>
      </div>
    </section>
  </section>
</template>
