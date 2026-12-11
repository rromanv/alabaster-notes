<script setup lang="ts">
import { computed, ref } from 'vue'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { NativeSelect } from '@/components/ui/native-select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { t, type CopyKey } from '@/copy'
import {
  DEFAULT_SWIPE_PREFERENCES,
  isDefaultSwipePreferences,
  LIBRARY_SWIPE_ACTIONS,
  normalizeSwipePreferences,
  normalizeSwipeSide,
  SETLIST_SWIPE_ACTIONS,
  type LibrarySwipeAction,
  type SetlistSwipeAction,
  type SwipePreferences,
  type SwipeSideConfig,
} from '@/library/swipe-preferences'
import { useReadinessStore } from '@/stores/readiness'

const props = defineProps<{
  open: boolean
  preferences: SwipePreferences
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  'update:preferences': [value: SwipePreferences]
}>()

const readiness = useReadinessStore()
const activeTab = ref<'library' | 'setlists'>('library')

const ACTION_LABELS: Record<LibrarySwipeAction | SetlistSwipeAction, CopyKey> = {
  favorite: 'settings.swipe.action.favorite',
  addToSetlist: 'settings.swipe.action.addToSetlist',
  addTag: 'settings.swipe.action.addTag',
  archive: 'settings.swipe.action.archive',
  delete: 'settings.swipe.action.delete',
  perform: 'settings.swipe.action.perform',
  duplicate: 'settings.swipe.action.duplicate',
}

const isDefault = computed(() => isDefaultSwipePreferences(props.preferences))

const normalized = computed(() => normalizeSwipePreferences(props.preferences))

function onTabChange(value: unknown): void {
  if (value === 'library' || value === 'setlists') activeTab.value = value
}

function updateLibrarySide(
  direction: 'right' | 'left',
  patch: Partial<SwipeSideConfig<LibrarySwipeAction>>,
): void {
  if (readiness.resuming) return
  const current = normalized.value.library[direction]
  const nextSide = normalizeSwipeSide({ ...current, ...patch })
  emit(
    'update:preferences',
    normalizeSwipePreferences({
      ...normalized.value,
      library: { ...normalized.value.library, [direction]: nextSide },
    }),
  )
}

function updateSetlistSide(
  direction: 'right' | 'left',
  patch: Partial<SwipeSideConfig<SetlistSwipeAction>>,
): void {
  if (readiness.resuming) return
  const current = normalized.value.setlists[direction]
  const nextSide = normalizeSwipeSide({ ...current, ...patch })
  emit(
    'update:preferences',
    normalizeSwipePreferences({
      ...normalized.value,
      setlists: { ...normalized.value.setlists, [direction]: nextSide },
    }),
  )
}

function isLibrarySlot(value: string): value is LibrarySwipeAction | 'none' {
  return value === 'none' || (LIBRARY_SWIPE_ACTIONS as readonly string[]).includes(value)
}

function isSetlistSlot(value: string): value is SetlistSwipeAction | 'none' {
  return value === 'none' || (SETLIST_SWIPE_ACTIONS as readonly string[]).includes(value)
}

function longSwipeChoices<A extends string>(side: SwipeSideConfig<A>): readonly A[] {
  const out: A[] = []
  if (side.primary !== 'none') out.push(side.primary)
  if (side.secondary !== 'none' && side.secondary !== side.primary) out.push(side.secondary)
  return out
}

function resetDefaults(): void {
  if (readiness.resuming) return
  emit('update:preferences', DEFAULT_SWIPE_PREFERENCES)
}
</script>

<template>
  <Dialog :open="open" @update:open="(value) => emit('update:open', value)">
    <DialogContent
      class="flex max-h-[85dvh] flex-col sm:max-w-lg"
      data-testid="swipe-actions-dialog"
    >
      <DialogHeader>
        <DialogTitle>{{ t('settings.swipe.dialogTitle') }}</DialogTitle>
        <DialogDescription>{{ t('settings.swipe.dialogDescription') }}</DialogDescription>
      </DialogHeader>

      <div
        class="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto pr-1"
        :inert="readiness.resuming"
      >
        <ToggleGroup
          type="single"
          variant="filter"
          :spacing="1"
          :model-value="activeTab"
          :aria-label="t('settings.swipeActions')"
          class="grid w-full grid-cols-2"
          data-testid="swipe-dialog-tabs"
          @update:model-value="onTabChange"
        >
          <ToggleGroupItem value="library" class="min-h-11" data-testid="swipe-tab-library">
            {{ t('settings.swipe.tabLibrary') }}
          </ToggleGroupItem>
          <ToggleGroupItem value="setlists" class="min-h-11" data-testid="swipe-tab-setlists">
            {{ t('settings.swipe.tabSetlists') }}
          </ToggleGroupItem>
        </ToggleGroup>

        <template v-if="activeTab === 'library'">
          <section
            v-for="direction in ['right', 'left'] as const"
            :key="direction"
            class="flex flex-col gap-3 rounded-xl border bg-card p-4"
            :data-testid="`swipe-config-library-${direction}`"
          >
            <h3 class="text-sm font-semibold">
              {{
                direction === 'right'
                  ? t('settings.swipe.rightHeading')
                  : t('settings.swipe.leftHeading')
              }}
            </h3>

            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('settings.swipe.primary') }}
              </span>
              <NativeSelect
                class="min-h-11 w-full"
                :model-value="normalized.library[direction].primary"
                :data-testid="`swipe-library-${direction}-primary`"
                @update:model-value="
                  (val) => {
                    const str = String(val)
                    if (isLibrarySlot(str)) updateLibrarySide(direction, { primary: str })
                  }
                "
              >
                <option value="none">{{ t('settings.swipe.none') }}</option>
                <option v-for="action in LIBRARY_SWIPE_ACTIONS" :key="action" :value="action">
                  {{ t(ACTION_LABELS[action]) }}
                </option>
              </NativeSelect>
            </label>

            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('settings.swipe.secondary') }}
              </span>
              <NativeSelect
                class="min-h-11 w-full"
                :disabled="normalized.library[direction].primary === 'none'"
                :model-value="normalized.library[direction].secondary"
                :data-testid="`swipe-library-${direction}-secondary`"
                @update:model-value="
                  (val) => {
                    const str = String(val)
                    if (isLibrarySlot(str)) updateLibrarySide(direction, { secondary: str })
                  }
                "
              >
                <option value="none">{{ t('settings.swipe.none') }}</option>
                <option
                  v-for="action in LIBRARY_SWIPE_ACTIONS.filter(
                    (item) => item !== normalized.library[direction].primary,
                  )"
                  :key="action"
                  :value="action"
                >
                  {{ t(ACTION_LABELS[action]) }}
                </option>
              </NativeSelect>
            </label>

            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('settings.swipe.longSwipe') }}
              </span>
              <NativeSelect
                class="min-h-11 w-full"
                :disabled="longSwipeChoices(normalized.library[direction]).length === 0"
                :model-value="normalized.library[direction].longSwipe"
                :data-testid="`swipe-library-${direction}-long`"
                @update:model-value="
                  (val) => {
                    const str = String(val)
                    if (isLibrarySlot(str)) updateLibrarySide(direction, { longSwipe: str })
                  }
                "
              >
                <option value="none">{{ t('settings.swipe.none') }}</option>
                <option
                  v-for="action in longSwipeChoices(normalized.library[direction])"
                  :key="action"
                  :value="action"
                >
                  {{ t(ACTION_LABELS[action]) }}
                </option>
              </NativeSelect>
            </label>
          </section>
        </template>

        <template v-else>
          <section
            v-for="direction in ['right', 'left'] as const"
            :key="direction"
            class="flex flex-col gap-3 rounded-xl border bg-card p-4"
            :data-testid="`swipe-config-setlists-${direction}`"
          >
            <h3 class="text-sm font-semibold">
              {{
                direction === 'right'
                  ? t('settings.swipe.rightHeading')
                  : t('settings.swipe.leftHeading')
              }}
            </h3>

            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('settings.swipe.primary') }}
              </span>
              <NativeSelect
                class="min-h-11 w-full"
                :model-value="normalized.setlists[direction].primary"
                :data-testid="`swipe-setlists-${direction}-primary`"
                @update:model-value="
                  (val) => {
                    const str = String(val)
                    if (isSetlistSlot(str)) updateSetlistSide(direction, { primary: str })
                  }
                "
              >
                <option value="none">{{ t('settings.swipe.none') }}</option>
                <option v-for="action in SETLIST_SWIPE_ACTIONS" :key="action" :value="action">
                  {{ t(ACTION_LABELS[action]) }}
                </option>
              </NativeSelect>
            </label>

            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('settings.swipe.secondary') }}
              </span>
              <NativeSelect
                class="min-h-11 w-full"
                :disabled="normalized.setlists[direction].primary === 'none'"
                :model-value="normalized.setlists[direction].secondary"
                :data-testid="`swipe-setlists-${direction}-secondary`"
                @update:model-value="
                  (val) => {
                    const str = String(val)
                    if (isSetlistSlot(str)) updateSetlistSide(direction, { secondary: str })
                  }
                "
              >
                <option value="none">{{ t('settings.swipe.none') }}</option>
                <option
                  v-for="action in SETLIST_SWIPE_ACTIONS.filter(
                    (item) => item !== normalized.setlists[direction].primary,
                  )"
                  :key="action"
                  :value="action"
                >
                  {{ t(ACTION_LABELS[action]) }}
                </option>
              </NativeSelect>
            </label>

            <label class="flex flex-col gap-1">
              <span class="text-xs font-medium text-muted-foreground">
                {{ t('settings.swipe.longSwipe') }}
              </span>
              <NativeSelect
                class="min-h-11 w-full"
                :disabled="longSwipeChoices(normalized.setlists[direction]).length === 0"
                :model-value="normalized.setlists[direction].longSwipe"
                :data-testid="`swipe-setlists-${direction}-long`"
                @update:model-value="
                  (val) => {
                    const str = String(val)
                    if (isSetlistSlot(str)) updateSetlistSide(direction, { longSwipe: str })
                  }
                "
              >
                <option value="none">{{ t('settings.swipe.none') }}</option>
                <option
                  v-for="action in longSwipeChoices(normalized.setlists[direction])"
                  :key="action"
                  :value="action"
                >
                  {{ t(ACTION_LABELS[action]) }}
                </option>
              </NativeSelect>
            </label>
          </section>
        </template>
      </div>

      <DialogFooter class="gap-2 sm:justify-between">
        <Button
          type="button"
          variant="outline"
          class="min-h-11"
          :disabled="isDefault || readiness.resuming"
          data-testid="swipe-reset-defaults"
          @click="resetDefaults"
        >
          {{ t('settings.swipe.reset') }}
        </Button>
        <Button type="button" class="min-h-11" @click="emit('update:open', false)">
          {{ t('action.done') }}
        </Button>
      </DialogFooter>
    </DialogContent>
  </Dialog>
</template>
