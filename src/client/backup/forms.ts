import { z } from 'zod'

import { IMPORT_EXTENSIONS, MAX_IMPORT_FILES } from '@/import/read-files'
import type { EntityType } from '../../shared/entities'
import { IdSchema } from '../../shared/ids'
import { LIMITS } from '../../shared/limits'
import { canonicalJson, encodedSize, portableText } from '../../shared/lossless-json'
import {
  BackupError,
  MAX_BACKUP_CHART_BYTES,
  PortableSetlistEntryBodySchema,
  PortableSongBodySchema,
} from './schema'

const field = z.string().max(LIMITS.chartSource)
const setlistFields = z.strictObject({ name: field, date: field, notes: field })
const revision = z.number().int().nonnegative()
const sourceText = field.refine(
  (text) => portableText(text) && encodedSize(text) <= MAX_BACKUP_CHART_BYTES,
)
const format = z.enum(['chordpro', 'onsong', 'chordsOverLyrics', 'lyricsOnly'])
const segment = z.strictObject({
  position: z
    .string()
    .regex(/^[1-9]\d*(?:\.[1-9]\d*)*$/)
    .nullable(),
  text: sourceText,
  problem: z
    .enum(['empty', 'pasteLimit', 'tooLarge', 'tooMany', 'readFailed', 'unreadable'])
    .nullable(),
})
const hints = { suggestedArrangementName: field.optional(), songTitleHint: field.optional() }
const card = z.strictObject({
  ...hints,
  name: field.nullable(),
  sourceName: field.optional(),
  extension: z.enum(IMPORT_EXTENSIONS).nullable(),
  original: sourceText,
  detected: format,
  format,
  edited: sourceText.nullable(),
  pending: sourceText.nullable(),
  accepted: z.array(z.enum(['title', 'artist'])).max(2),
  uncertainLines: z.array(z.number().int().positive()),
  title: field.nullable(),
  chartKey: field.nullable(),
  arrangementName: field.nullable(),
  displayed: z.strictObject({
    title: field,
    key: field,
    arrangementName: field,
    source: sourceText,
  }),
  choice: z.enum(['skip', 'new', 'arrangement']),
  explicit: z.boolean(),
  group: revision.nullable(),
  target: z
    .discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('song'), id: IdSchema }),
      z.strictObject({ kind: z.literal('card'), index: revision }),
    ])
    .nullable(),
  sameChart: z.array(IdSchema),
  sameTitle: z.array(IdSchema),
  sameTitleInImport: z.array(revision),
})
const review = z.strictObject({
  kind: z.literal('import'),
  drafts: z.boolean(),
  paste: z.strictObject({
    remaining: z.array(segment).min(1),
    current: revision,
    added: revision.nullable(),
  }),
  cards: z.array(card).max(MAX_IMPORT_FILES),
  groups: z
    .array(z.strictObject({ removed: z.array(z.strictObject({ ...hints, source: sourceText })) }))
    .max(MAX_IMPORT_FILES),
})
const songFields = z.strictObject({
  title: field,
  alternateTitle: field,
  language: field,
  notes: field,
  sourceReference: field,
  draft: z.boolean(),
  tags: z.array(field),
  newTags: field,
  artists: z.array(field),
  composers: z.array(field),
  key: field,
  tempo: field,
  time: field,
  duration: field,
  copyright: field,
})

// Local revisions identify equal observations on this replica only. The archive
// carries opaque equality references, never a usable write precondition.
function forms<Version extends z.ZodType<string | number>>(version: Version) {
  const entry = z.strictObject({ version, body: PortableSetlistEntryBodySchema })
  const songSource = z.strictObject({
    id: IdSchema,
    version,
    body: PortableSongBodySchema,
    arrangement: z
      .strictObject({
        id: IdSchema,
        version,
        name: z.string().min(1).max(LIMITS.arrangementName),
        text: sourceText,
        createdAt: revision.optional(),
      })
      .nullable(),
    tags: z.array(
      z.strictObject({
        id: IdSchema,
        version,
        label: z.string().min(1).max(LIMITS.tag),
        link: IdSchema,
        linkVersion: version,
      }),
    ),
  })
  return z.discriminatedUnion('kind', [
    review,
    z.strictObject({
      kind: z.literal('song'),
      original: songFields,
      entered: songFields,
      sources: z.array(songSource),
    }),
    z.strictObject({
      kind: z.literal('setlist'),
      source: z.strictObject({ id: IdSchema, version }).nullable(),
      original: z.strictObject({
        name: field,
        date: field.nullable().optional(),
        notes: field.nullable().optional(),
      }),
      entered: setlistFields,
    }),
    z.strictObject({
      kind: z.literal('entry-notes'),
      id: IdSchema,
      base: entry,
      stored: entry,
      title: z.string().max(LIMITS.title),
      number: z.number().int().positive(),
      orphaned: z.boolean(),
      conflict: z.boolean(),
      composition: z.strictObject({ text: field, dirty: z.boolean() }).nullable(),
      entered: field,
    }),
  ])
}

const inputSchema = forms(revision)
export const portableForm = forms(IdSchema).refine(
  (form) => encodedSize(canonicalJson(form)) <= MAX_BACKUP_CHART_BYTES,
)
export type FormInput = z.infer<typeof inputSchema>
export type ReviewInput = Extract<FormInput, { kind: 'import' }>
export type SongFormInput = Extract<FormInput, { kind: 'song' }>
type PortableForm = z.infer<typeof portableForm>
type Alias = (value: string) => string

function invalid(): never {
  throw new BackupError('invalidManifest', 'Incomplete form evidence.')
}

export function portableInput(input: FormInput, alias: Alias) {
  const parsed = inputSchema.safeParse(input)
  if (!parsed.success) invalid()
  const mapped = mapForm(parsed.data, alias)
  if (encodedSize(canonicalJson(mapped)) > MAX_BACKUP_CHART_BYTES)
    throw new BackupError('tooLarge', 'Form exceeds its size limit.')
  return mapped
}

export function mapForm(form: FormInput | PortableForm, alias: Alias): PortableForm {
  const version = (id: string, value: string | number) =>
    alias(typeof value === 'number' ? canonicalJson([id, value]) : value)
  if (form.kind === 'import')
    return {
      ...form,
      cards: form.cards.map((item) => ({
        ...item,
        target:
          item.target?.kind === 'song' ? { kind: 'song', id: alias(item.target.id) } : item.target,
        sameChart: item.sameChart.map(alias),
        sameTitle: item.sameTitle.map(alias),
      })),
    }
  if (form.kind === 'song') {
    return {
      ...form,
      sources: form.sources.map(({ id, version: rev, body, arrangement, tags }) => ({
        id: alias(id),
        version: version(id, rev),
        body,
        arrangement: arrangement
          ? {
              ...arrangement,
              id: alias(arrangement.id),
              version: version(arrangement.id, arrangement.version),
            }
          : null,
        tags: tags.map((tag) => ({
          id: alias(tag.id),
          version: version(tag.id, tag.version),
          label: tag.label,
          link: alias(tag.link),
          linkVersion: version(tag.link, tag.linkVersion),
        })),
      })),
    }
  }
  if (form.kind === 'setlist') {
    const { source } = form
    return {
      ...form,
      source: source ? { id: alias(source.id), version: version(source.id, source.version) } : null,
    }
  }
  const entry = (row: typeof form.base) => ({
    version: version(form.id, row.version),
    body: {
      ...row.body,
      setlistId: alias(row.body.setlistId),
      arrangementId: alias(row.body.arrangementId),
    },
  })
  return { ...form, id: alias(form.id), base: entry(form.base), stored: entry(form.stored) }
}

export function validateForm(
  form: PortableForm,
  use: (id: string, type: EntityType) => void,
  bases: Map<string, string>,
) {
  const bind = (ref: string, id: string, body: object) => {
    const present = canonicalJson([id, body])
    if (bases.has(ref) && bases.get(ref) !== present) invalid()
    bases.set(ref, present)
  }
  if (form.kind === 'import') {
    const { paste, cards, groups } = form
    if (paste.current >= paste.remaining.length) invalid()
    const used = new Set<number>()
    for (const [position, item] of cards.entries()) {
      if (item.group !== null) {
        if (!groups[item.group]) invalid()
        used.add(item.group)
      }
      if (item.target?.kind === 'song') use(item.target.id, 'song')
      if (
        item.target?.kind === 'card' &&
        (!cards[item.target.index] || item.target.index === position)
      )
        invalid()
      for (const id of [...item.sameTitle, ...item.sameChart]) use(id, 'song')
      if (item.sameTitleInImport.some((index) => !cards[index] || index === position)) invalid()
      for (const values of [
        item.accepted,
        item.uncertainLines,
        item.sameChart,
        item.sameTitle,
        item.sameTitleInImport,
      ]) {
        if (new Set<string | number>(values).size !== values.length) invalid()
      }
    }
    if (groups.length !== used.size) invalid()
    return
  }
  if (form.kind === 'song') {
    const latest = form.sources.at(-1)
    const { original } = form
    if (
      latest &&
      (original.title !== latest.body.title ||
        original.alternateTitle !== (latest.body.alternateTitle ?? '') ||
        original.notes !== (latest.body.notes ?? '') ||
        original.sourceReference !== (latest.body.sourceReference ?? '') ||
        original.language !== (latest.body.language ?? '') ||
        original.draft !== latest.body.isDraft ||
        canonicalJson(original.tags) !== canonicalJson(latest.tags.map((tag) => tag.label)))
    )
      invalid()
    const first = form.sources[0]?.arrangement
    for (const { id, version, body, arrangement, tags } of form.sources) {
      if (id !== latest?.id) invalid()
      use(id, 'song')
      bind(version, id, body)
      if (arrangement) {
        if (first && first.id !== arrangement.id) invalid()
        use(arrangement.id, 'arrangement')
        bind(arrangement.version, arrangement.id, {
          song: id,
          name: arrangement.name,
          text: arrangement.text,
          createdAt: arrangement.createdAt ?? null,
        })
      }
      if (new Set(tags.map((tag) => tag.link)).size !== tags.length) invalid()
      for (const tag of tags) {
        use(tag.id, 'tag')
        use(tag.link, 'songTag')
        bind(tag.version, tag.id, { label: tag.label })
        bind(tag.linkVersion, tag.link, { song: id, tag: tag.id })
      }
    }
    return
  }
  if (form.kind === 'setlist') {
    if (form.source) {
      use(form.source.id, 'setlist')
      bind(form.source.version, form.source.id, form.original)
    }
    return
  }
  if (form.base.body.setlistId !== form.stored.body.setlistId) invalid()
  use(form.id, 'setlistEntry')
  for (const { version, body } of [form.base, form.stored]) {
    use(body.setlistId, 'setlist')
    use(body.arrangementId, 'arrangement')
    bind(version, form.id, body)
  }
}
