import { z } from 'zod'

import type { CopyKey } from '@/copy/en'
import { isWritableValue, parseDurationSeconds } from '@/music/light'

import { LIMITS } from '../../shared/limits'

/** Limits the form adds for what a musician types (B2 PLAN.md §6.3, MR F2). */
export const FORM_LIMITS = { notes: 5_000, credit: 300, copyright: 500 } as const

export interface SongFormValues {
  readonly title: string
  readonly alternateTitle: string
  readonly notes: string
  readonly sourceReference: string
  readonly newTags: string
  readonly artists: readonly string[]
  readonly composers: readonly string[]
  readonly tempo: string
  readonly time: string
  readonly duration: string
  readonly copyright: string
}

/** The fields that can show an error; tags typed in `newTags` report as `tags`. */
export type SongFormField = Exclude<keyof SongFormValues, 'newTags'> | 'tags'

const fits = (max: number) => (value: string) => value.trim().length <= max
const message = (key: CopyKey) => ({ message: key })

/**
 * The song form's rules as a Zod schema built from the shared limits (MR F30). Title, alternate
 * title, source and tags are always checked; the rest only once changed, so a chart imported with
 * a long credit or a legacy tempo still saves after an unrelated edit. Within a field, the first
 * failing rule is the one shown.
 */
function songFormSchema(changed: ReadonlySet<string>) {
  const ifChanged =
    (field: string, check: (value: string) => boolean) =>
    (value: string): boolean =>
      !changed.has(field) || check(value)
  const credits = (field: 'artists' | 'composers') =>
    z
      .array(z.string())
      .refine(
        (values) => !changed.has(field) || values.every(fits(FORM_LIMITS.credit)),
        message('form.error.tooLong'),
      )
      .refine(
        (values) => !changed.has(field) || values.every(isWritableValue),
        message('form.error.braces'),
      )
  return z.object({
    title: z
      .string()
      .refine((value) => value.trim() !== '', message('form.error.title'))
      .refine(fits(LIMITS.title), message('form.error.tooLong'))
      .refine(ifChanged('title', isWritableValue), message('form.error.braces')),
    alternateTitle: z.string().refine(fits(LIMITS.alternateTitle), message('form.error.tooLong')),
    notes: z.string().refine(
      ifChanged('notes', (value) => value.length <= FORM_LIMITS.notes),
      message('form.error.tooLong'),
    ),
    sourceReference: z.string().refine(fits(LIMITS.sourceReference), message('form.error.tooLong')),
    newTags: z
      .string()
      .refine((value) => value.split(',').every(fits(LIMITS.tag)), message('form.error.tooLong')),
    artists: credits('artists'),
    composers: credits('composers'),
    tempo: z.string().refine(
      ifChanged('tempo', (value) => {
        const text = value.trim()
        return text === '' || (/^\d{1,3}$/.test(text) && Number(text) >= 1 && Number(text) <= 400)
      }),
      message('form.error.tempo'),
    ),
    time: z.string().refine(
      ifChanged('time', (value) => value.trim() === '' || /^\d{1,2}\/\d{1,2}$/.test(value.trim())),
      message('form.error.time'),
    ),
    duration: z.string().refine(
      ifChanged('duration', (value) => value.trim() === '' || parseDurationSeconds(value) !== null),
      message('form.error.duration'),
    ),
    copyright: z
      .string()
      .refine(ifChanged('copyright', fits(FORM_LIMITS.copyright)), message('form.error.tooLong'))
      .refine(ifChanged('copyright', isWritableValue), message('form.error.braces')),
  })
}

/** Each field's error, as a copy key; `changed` lists the fields the musician changed. */
export function validateSongForm(
  values: SongFormValues,
  changed: ReadonlySet<string>,
): Partial<Record<SongFormField, CopyKey>> {
  const result = songFormSchema(changed).safeParse(values)
  if (result.success) return {}
  const out: Partial<Record<SongFormField, CopyKey>> = {}
  for (const issue of result.error.issues) {
    const key = issue.path[0]
    const field = (key === 'newTags' ? 'tags' : key) as SongFormField
    out[field] ??= issue.message as CopyKey
  }
  return out
}
