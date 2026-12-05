/**
 * The largest chart the engine parses (PLAN.md §3.1). It equals `ArrangementBodySchema.source`'s
 * cap in src/shared/entities.ts; tests/unit/music/parse.test.ts keeps the two in step.
 */
export const MAX_CHART_CHARS = 60_000

/** How many broken lines the parser blanks before showing the whole chart as written (§3.2). */
export const MAX_REPAIRS = 20
