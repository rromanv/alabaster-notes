<script setup lang="ts">
import { Button } from '@/components/ui/button'
import { format, t } from '@/copy/en'
import type { ChartProblem } from '@/editor/source/lint'

/**
 * Source mode's validation messages, readable without hovering (B3 PLAN.md §4.3, §18 AM10): each
 * issue with its line and a Go to Line button, and chart-wide issues without one.
 */
defineProps<{ problems: readonly ChartProblem[] }>()
const emit = defineEmits<{ goTo: [offset: number] }>()
</script>

<template>
  <section
    v-if="problems.length > 0"
    aria-labelledby="source-issues-heading"
    data-testid="source-issues"
  >
    <h3 id="source-issues-heading" class="text-sm font-semibold">{{ t('source.issues') }}</h3>
    <ul class="mt-2 flex flex-col gap-2">
      <li
        v-for="(problem, index) in problems"
        :key="`${problem.code}-${problem.from ?? 'chart'}-${index}`"
        class="flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm"
      >
        <span>
          {{
            problem.line === null
              ? format('source.issueChart', { message: problem.message })
              : format('source.issueLine', { line: problem.line + 1, message: problem.message })
          }}
        </span>
        <Button
          v-if="problem.from !== null && problem.line !== null"
          variant="outline"
          class="min-h-11"
          @click="emit('goTo', problem.from)"
        >
          {{ format('action.goToLine', { line: problem.line + 1 }) }}
        </Button>
      </li>
    </ul>
  </section>
</template>
