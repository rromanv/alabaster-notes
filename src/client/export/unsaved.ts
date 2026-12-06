/**
 * "Export a copy" after a failed save (B2 PLAN.md §6.3, §17 AM6): every field of the unsaved form
 * as plain text, plus the chart. It needs nothing that could fail the same way the save did.
 */
export interface UnsavedField {
  readonly label: string
  readonly value: string
}

export function unsavedCopy(
  fields: readonly UnsavedField[],
  chart: { readonly heading: string; readonly text: string } | null,
): string {
  const lines = fields
    .filter((field) => field.value.trim() !== '')
    .map((field) => `${field.label}: ${field.value}`)
  if (chart !== null) lines.push('', chart.heading, '', chart.text)
  return `${lines.join('\n').trimEnd()}\n`
}
