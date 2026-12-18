import { z } from 'zod'

import { buildHardenedZipBlob, readHardenedZip } from '@/archive/zip'
import type { FullBackupSnapshot } from '@/db/library/live'
import { arrangementCopyName } from '@/db/library/fit-name'
import { bodyOf, TABLE_OF } from '@/db/library/records'
import { referencesOf, validBody } from '../../shared/api/sync-v2'
import { EntityTypeSchema, type EntityType } from '../../shared/entities'
import { IdSchema } from '../../shared/ids'
import { LIMITS } from '../../shared/limits'
import type { UnresolvedDraftInput } from './archive'
import { mapForm, portableForm, portableInput, validateForm, type FormInput } from './forms'
import {
  canonicalJson,
  encodedSize,
  parsePortableJson,
  portableText,
} from '../../shared/lossless-json'
import {
  BACKUP_FORMAT,
  BACKUP_ZIP_LIMITS,
  BackupError,
  BackupManifestSchema,
  draftFitsArrangementBody,
  BackupSongSchema,
  BackupSetlistSchema,
  BackupSetlistEntrySchema,
  BackupArrangementSchema,
  optionalFields,
  type ParsedBackup,
  MAX_BACKUP_CHART_BYTES,
  MAX_BACKUP_MANIFEST_BYTES,
  PORTABLE_CONFLICT_BODY_SCHEMAS,
  type BackupManifest,
} from './schema'

export const RECORD_PAGE_BYTES = 1024 * 1024
const ref = IdSchema
const time = z.number().int().nonnegative()
const draftText = z
  .string()
  .max(LIMITS.chartSource)
  .refine((text) => portableText(text) && encodedSize(text) <= MAX_BACKUP_CHART_BYTES)
const draftRecord = z.strictObject({
  kind: z.enum(['unsaved', 'conflict', 'recovery']),
  song: ref,
  arrangement: ref.nullable(),
  title: z.string().min(1).max(LIMITS.title),
  name: z.string().min(1).max(LIMITS.arrangementName).nullable(),
  base: z.strictObject({ ref, text: draftText }).nullable(),
  text: draftText,
})
const version = z.strictObject({
  ref,
  entity: ref,
  version: ref.optional(),
  basis: z.strictObject({ version: ref.nullable(), predecessor: ref.nullable() }).optional(),
  type: EntityTypeSchema,
  state: z.enum(['absent', 'unknown', 'live', 'tombstone']),
  role: z.enum([
    'before',
    'desired',
    'retained',
    'alternative',
    'observed',
    'local',
    'endpoint',
    'fact',
  ]),
  links: z.array(ref).max(2).default([]),
  updatedAt: time.nullable().optional(),
  deletedAt: time.nullable().optional(),
  body: z.record(z.string(), z.unknown()).nullable(),
})
const evidence = z.strictObject({
  ref,
  kind: z.enum(['intent', 'comparison', 'pin', 'held', 'staged', 'draft', 'form']),
  form: portableForm.optional(),
  draft: draftRecord.optional(),
  scope: z.enum(['merge', 'replace']).optional(),
  order: z.strictObject({ setlist: ref, entries: z.array(ref).min(1).max(24) }).optional(),
  decision: z
    .strictObject({
      source: ref,
      latestSave: ref.optional(),
      preference: z.enum(['local', 'remote', 'both']),
      copySuffix: z.string().min(1).max(32).optional(),
    })
    .optional(),
  disposition: z.enum(['protected', 'released']).optional(),
  releasedAt: time.optional(),
  createdAt: time.optional(),
  reason: z
    .enum([
      'revision-mismatch',
      'deleted',
      'live-children',
      'parent-deleted',
      'REVISION',
      'REFERENCE',
      'LIVE_CHILDREN',
      'TYPE',
      'INVALID_GUARD',
      'CAPACITY',
    ])
    .optional(),
  fragment: z
    .strictObject({
      group: ref,
      ordinal: z.number().int().nonnegative(),
      size: z.number().int().min(1).max(25),
    })
    .optional(),
  predecessors: z.array(ref).max(25),
  versions: z.array(version).max(100),
  outcome: z.enum(['pending', 'attempted', 'accepted', 'conflict', 'rejected', 'unknown']),
})
export type Evidence = z.infer<typeof evidence>
type Occurrence = Evidence['versions'][number]
const entry = z.strictObject({
  path: z.string().max(240),
  kind: z.enum(['records', 'chart', 'draft']),
  expandedBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  recordCount: z.number().int().nonnegative(),
})
const manifestSchema = z.strictObject({
  format: z.literal(BACKUP_FORMAT),
  schemaVersion: z.literal(2),
  coverage: z.literal('complete'),
  exportedAt: z.string().max(64),
  appVersion: z.string().min(1).max(64),
  extensions: z
    .array(
      z.strictObject({
        kind: z.literal('forms'),
        version: z.literal(1),
        count: z.number().int().positive(),
      }),
    )
    .max(1),
  members: z.array(entry).max(BACKUP_ZIP_LIMITS.maxEntries - 1),
  counts: z.strictObject({
    entities: z.number().int().nonnegative(),
    evidence: z.number().int().nonnegative(),
    drafts: z.number().int().nonnegative(),
  }),
  library: BackupManifestSchema.omit({
    format: true,
    schemaVersion: true,
    exportedAt: true,
    appVersion: true,
    openConflicts: true,
  }).extend({
    songs: z.array(
      BackupSongSchema.partial({ alternateTitle: true, notes: true, sourceReference: true }).extend(
        { activityAt: time.optional() },
      ),
    ),
    arrangements: z.array(BackupArrangementSchema.extend({ createdAt: time.optional() })),
    setlists: z.array(BackupSetlistSchema.partial({ date: true, notes: true, isArchived: true })),
    setlistEntries: z.array(
      BackupSetlistEntrySchema.partial({ notes: true, arrangementName: true, songTitle: true }),
    ),
  }),
})
const encoder = new TextEncoder()
function refuse(): never {
  throw new BackupError('invalidManifest', 'Recovery graph is not portable.')
}
function tooLarge(): never {
  throw new BackupError('tooLarge', 'Backup exceeds its size limit.')
}
async function hash(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest('SHA-256', new Uint8Array(bytes))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function portable(type: EntityType, body: Record<string, unknown>) {
  if (!validBody(type, body) || !PORTABLE_CONFLICT_BODY_SCHEMAS[type].safeParse(body).success)
    refuse()
  return body
}

/** Aliases preserve relationships, never server IDs, queue IDs or revisions. */
function aliases() {
  const map = new Map<string, string>()
  return (key: string) => {
    let result = map.get(key)
    if (!result) {
      result = crypto.randomUUID()
      map.set(key, result)
    }
    return result
  }
}
const fields = ['id', 'songId', 'arrangementId', 'setlistId', 'tagId'] as const
export function remap<T extends object>(record: T, alias: (id: string) => string): T {
  const copy = { ...record }
  for (const field of fields) {
    const value: unknown = Reflect.get(record, field)
    if (typeof value === 'string') Reflect.set(copy, field, alias(value))
  }
  return copy
}

export function remapManifest(
  manifest: BackupManifest,
  alias: (id: string) => string,
): BackupManifest {
  return BackupManifestSchema.parse({
    ...manifest,
    songs: manifest.songs.map((row) => remap(row, alias)),
    arrangements: manifest.arrangements.map((row) => remap(row, alias)),
    setlists: manifest.setlists.map((row) => remap(row, alias)),
    setlistEntries: manifest.setlistEntries.map((row) => remap(row, alias)),
    tags: manifest.tags.map((row) => remap(row, alias)),
    songTags: manifest.songTags.map((row) => remap(row, alias)),
    unresolvedEdits: manifest.unresolvedEdits.map((row) => remap(row, alias)),
    openConflicts: manifest.openConflicts.map((pair) => ({
      ...pair,
      id: alias(pair.id),
      entityId: alias(pair.entityId),
      local: remap(pair.local, alias),
      remote: remap(pair.remote, alias),
    })),
  })
}

function checkAncestry(group: Evidence, byRef: Map<string, Evidence>) {
  if (group.kind !== 'intent') {
    if (group.order || group.predecessors.length || group.versions.some((item) => item.basis))
      refuse()
    return
  }
  const parents = new Set<string>()
  const targets = new Set<string>()
  for (const item of group.versions) {
    const target = ['desired', 'retained', 'observed'].includes(item.role)
    if (target !== !!item.basis) refuse()
    if (!item.basis) continue
    if (targets.has(item.entity)) refuse()
    targets.add(item.entity)
    const { predecessor } = item.basis
    if (!predecessor) continue
    const parent = byRef.get(predecessor)
    if (
      !parent ||
      parent.kind !== 'intent' ||
      parent.decision ||
      !parent.versions.some(
        (prior) => prior.entity === item.entity && prior.type === item.type && prior.basis,
      )
    )
      refuse()
    parents.add(predecessor)
  }
  const before = group.versions.filter((item) => item.role === 'before')
  if (group.order) {
    const { setlist, entries } = group.order
    const items = before.filter((item) => item.type === 'setlistEntry')
    if (
      group.decision ||
      items.length !== entries.length ||
      new Set(entries).size !== entries.length ||
      !before.some(
        (item) => item.type === 'setlist' && item.entity === setlist && item.state === 'live',
      )
    )
      refuse()
    let previous = -1
    for (const id of entries) {
      const item = items.find((row) => row.entity === id)
      if (
        item?.state !== 'live' ||
        item.body?.setlistId !== setlist ||
        typeof item.body.position !== 'number' ||
        item.body.position < previous
      )
        refuse()
      previous = item.body.position
    }
  }
  if (
    !targets.size ||
    targets.size !== before.length ||
    new Set(before.map((item) => item.entity)).size !== targets.size ||
    before.some((item) => !targets.has(item.entity))
  )
    refuse()
  if (group.decision) {
    const remote = group.versions.find((item) => item.role === 'alternative') ?? refuse()
    if (remote.type === 'arrangement' || remote.type === 'setlistEntry') {
      const local = before.find((item) => item.entity === remote.entity)
      if (!local?.body) refuse()
      const links = referencesOf(remote.type, local.body)
      const direct = links.length
      if (
        remote.body &&
        canonicalJson(links) !== canonicalJson(referencesOf(remote.type, remote.body))
      )
        refuse()
      if (
        remote.type === 'setlistEntry' &&
        (!remote.body ||
          group.decision.preference === 'both' ||
          canonicalJson({ ...remote.body, notes: null }) !==
            canonicalJson({ ...local.body, notes: null }))
      )
        refuse()
      const source = byRef.get(group.decision.source) ?? refuse()
      for (const [index, edge] of links.entries()) {
        const observed = group.versions.find(
          (item) => item.role === 'observed' && item.entity === edge.id,
        )
        const prior = before.find((item) => item.entity === edge.id)
        const missing = edge.optional && observed?.state === 'absent'
        if (
          !observed?.basis ||
          observed.type !== edge.type ||
          (missing
            ? observed.basis.version !== null ||
              observed.updatedAt !== null ||
              source.kind !== 'intent' ||
              !source.versions.some(
                (item) =>
                  item.entity === edge.id && item.role === 'fact' && item.state === 'absent',
              )
            : !observed.basis.version || observed.state !== 'live') ||
          !prior ||
          prior.state !== observed.state ||
          prior.updatedAt !== observed.updatedAt ||
          canonicalJson(prior.body) !== canonicalJson(observed.body)
        )
          refuse()
        if (
          index < direct &&
          source.kind === 'intent' &&
          !source.versions.some(
            (item) =>
              item.role === 'observed' &&
              item.entity === edge.id &&
              item.state === observed.state &&
              item.basis?.version === observed.basis?.version &&
              canonicalJson(item.body) === canonicalJson(observed.body),
          )
        )
          refuse()
        links.push(...referencesOf(observed.type, observed.body))
      }
      if (targets.size !== 1 + links.length + Number(group.decision.preference === 'both')) refuse()
    }
    if (
      parents.size ||
      !remote.version ||
      !group.versions.some(
        (item) => item.entity === remote.entity && item.basis?.version === remote.version,
      )
    )
      refuse()
  } else if (
    parents.size !== group.predecessors.length ||
    group.predecessors.some((id) => !parents.has(id))
  )
    refuse()
}

// Staged pages may have stopped in the middle of a command. Match only actual
// siblings from that command, independent of page, group order or import order.
function fragmentMembers(records: Evidence[]) {
  const families = new Map<
    string,
    { kind: Evidence['kind']; size: number; ordinals: Set<number>; items: Occurrence[] }
  >()
  for (const record of records) {
    const fragment = record.fragment
    if (!fragment) continue
    const { group, size, ordinal } = fragment
    const family = families.get(group) ?? {
      kind: record.kind,
      size,
      ordinals: new Set<number>(),
      items: [] as Occurrence[],
    }
    const main = record.versions.filter((item) => item.role === 'alternative')
    const prior = record.versions.filter((item) => item.role === 'before')
    if (
      family.kind !== record.kind ||
      size !== family.size ||
      ordinal >= size ||
      family.ordinals.has(ordinal) ||
      main.length !== 1 ||
      prior.length > 1 ||
      (record.kind === 'staged' && prior.length) ||
      record.outcome !== 'unknown' ||
      record.reason ||
      record.versions.some((item) => !['alternative', 'before', 'endpoint'].includes(item.role))
    )
      refuse()
    const member = main[0] ?? refuse()
    if (
      family.items.some((item) => item.entity === member.entity) ||
      prior.some(
        (item) =>
          item.entity !== member.entity || item.state !== 'live' || item.version === member.version,
      )
    )
      refuse()
    family.items.push(member, ...prior)
    family.ordinals.add(ordinal)
    families.set(group, family)
  }
  return families
}

export function validateEvidence(input: readonly unknown[], manifest?: BackupManifest): Evidence[] {
  const records = z.array(evidence).max(50000).parse(input)
  const ids = new Set<string>()
  const types = new Map<string, EntityType>()
  const use = (id: string, type: EntityType) => {
    if (types.has(id) && types.get(id) !== type) refuse()
    types.set(id, type)
  }
  if (manifest) {
    for (const type of EntityTypeSchema.options)
      for (const row of manifest[TABLE_OF[type]]) {
        if (types.has(row.id)) refuse()
        use(row.id, type)
      }
  }
  const groups = new Map<string, string[]>()
  const bases = new Map<string, string>()
  const revisions = new Map<string, { entity: string; facts?: string; body?: string }>()
  function revision(key: string, entity: string, item?: Occurrence) {
    const saved = revisions.get(key) ?? { entity }
    if (saved.entity !== entity) refuse()
    if (item) {
      const facts = canonicalJson([item.state, item.updatedAt ?? null, item.deletedAt ?? null])
      if (saved.facts && saved.facts !== facts) refuse()
      saved.facts = facts
      if (item.body) {
        const body = canonicalJson(item.body)
        if (saved.body && saved.body !== body) refuse()
        saved.body = body
      }
    }
    revisions.set(key, saved)
  }
  const byRef = new Map(records.map((record) => [record.ref, record]))
  const fragments = fragmentMembers(records)
  for (const group of records) {
    if ((group.kind === 'form') !== !!group.form || (group.versions.length === 0) !== !!group.form)
      refuse()
    if (group.form) {
      if (
        group.outcome !== 'unknown' ||
        group.predecessors.length ||
        group.reason ||
        group.createdAt !== undefined
      )
        refuse()
      validateForm(group.form, use, bases)
    }
    if ((group.kind === 'draft') !== !!group.draft) refuse()
    if (group.draft) {
      const { song, arrangement, base, text, title } = group.draft
      use(song, 'song')
      if (arrangement) use(arrangement, 'arrangement')
      if (
        group.outcome !== 'unknown' ||
        group.reason ||
        group.predecessors.length ||
        !draftFitsArrangementBody(text, title) ||
        group.versions.length !== (arrangement ? 2 : 1) ||
        group.versions.some(
          (item, index) =>
            item.role !== 'endpoint' ||
            item.state !== 'unknown' ||
            item.entity !== (index === 0 ? song : arrangement),
        )
      )
        refuse()
      if (base) {
        if (!arrangement || !draftFitsArrangementBody(base.text, title)) refuse()
        const version = canonicalJson([song, arrangement, base.text])
        if (bases.has(base.ref) && bases.get(base.ref) !== version) refuse()
        bases.set(base.ref, version)
      }
    }
    if ((group.kind === 'pin') !== !!group.scope) refuse()
    if (group.decision) {
      const { source, preference } = group.decision
      const original = byRef.get(source)
      let reviewed = original
      if (group.decision.latestSave) {
        reviewed = byRef.get(group.decision.latestSave)
        const visited = new Set<string>()
        let save = reviewed
        while (save && save !== original) {
          if (
            visited.has(save.ref) ||
            save.kind !== 'intent' ||
            save.decision ||
            save.outcome !== 'pending' ||
            save.predecessors.length !== 1 ||
            !save.versions.some(
              (item) =>
                item.role === 'desired' &&
                item.type === 'arrangement' &&
                item.entity ===
                  group.versions.find((version) => version.role === 'alternative')?.entity &&
                item.basis?.predecessor === save?.predecessors[0],
            )
          )
            refuse()
          visited.add(save.ref)
          save = byRef.get(save.predecessors[0] ?? refuse())
        }
        if (!visited.size || !save || original?.outcome !== 'conflict') refuse()
      }
      const remote = group.versions.filter((item) => item.role === 'alternative')
      const target = remote[0]
      const effects = group.versions.filter(
        (item) => item.role === 'desired' || item.role === 'retained',
      )
      const local = group.versions.find(
        (item) => item.role === 'before' && item.entity === target?.entity,
      )
      const desiredBody = local?.state === 'tombstone' ? null : local?.body
      const { copySuffix } = group.decision
      const arrangementCopy = preference === 'both' && target?.type === 'arrangement'
      if (arrangementCopy !== !!copySuffix) refuse()
      const effectBody =
        copySuffix && typeof desiredBody?.name === 'string'
          ? { ...desiredBody, name: arrangementCopyName(desiredBody.name, copySuffix) }
          : desiredBody
      if (
        group.kind !== 'intent' ||
        !original ||
        !(
          (original.kind === 'intent' && original.outcome === 'conflict') ||
          (original.kind === 'held' && original.outcome === 'unknown')
        ) ||
        original.decision ||
        group.predecessors[0] !== source ||
        group.predecessors.slice(1).some((id) => {
          const failed = byRef.get(id)
          return failed?.decision?.source !== source || failed.outcome !== 'conflict'
        }) ||
        !target ||
        remote.length !== 1 ||
        !local ||
        !reviewed?.versions.some(
          (item) =>
            item.role === (original.kind === 'held' ? 'before' : 'desired') &&
            item.entity === target.entity &&
            item.state === local.state &&
            canonicalJson(item.body) === canonicalJson(desiredBody),
        ) ||
        (local.state === 'tombstone' &&
          !original.versions.some(
            (item) =>
              item.role === 'before' &&
              item.entity === target.entity &&
              item.state === 'live' &&
              canonicalJson(item.body) === canonicalJson(local.body),
          )) ||
        (preference === 'remote'
          ? effects.length !== 0
          : effects.length !== 1 ||
            effects.some(
              (item) =>
                item.type !== target.type ||
                (item.entity === target.entity) !== (preference === 'local') ||
                item.state !== local.state ||
                canonicalJson(item.body) !== canonicalJson(effectBody),
            ))
      )
        refuse()
    }
    if (
      (group.kind === 'pin') !== !!group.disposition ||
      (group.disposition === 'released') !== (group.releasedAt !== undefined)
    )
      refuse()
    if (ids.has(group.ref) || new Set(group.predecessors).size !== group.predecessors.length)
      refuse()
    ids.add(group.ref)
    groups.set(group.ref, group.predecessors)
    if ((group.kind === 'staged' || group.kind === 'held') !== !!group.fragment) refuse()
    if (group.kind === 'comparison') {
      const sides = group.versions.filter((item) => item.role !== 'endpoint')
      const local = sides.find((item) => item.role === 'local')
      const remote = sides.find((item) => item.role === 'alternative')
      if (
        group.outcome !== 'conflict' ||
        sides.length !== 2 ||
        !local ||
        !remote ||
        local.entity !== remote.entity ||
        local.type !== remote.type
      )
        refuse()
    }
    const siblings = group.fragment ? fragments.get(group.fragment.group)?.items : undefined
    checkAncestry(group, byRef)
    for (const item of group.versions) {
      if (ids.has(item.ref)) refuse()
      ids.add(item.ref)
      use(item.entity, item.type)
      if (item.basis?.version) revision(item.basis.version, item.entity)
      const known =
        item.role === 'fact' ||
        group.kind === 'held' ||
        group.kind === 'staged' ||
        (group.kind === 'intent' && item.role === 'alternative')
      if (
        known &&
        item.role !== 'endpoint' &&
        (item.state === 'live' || item.state === 'tombstone') !== !!item.version
      )
        refuse()
      if (item.version) {
        if (!known && !(group.kind === 'comparison' && item.role === 'alternative')) refuse()
        if (item.role === 'endpoint') refuse()
        revision(item.version, item.entity, item)
      }
      if (
        (item.state === 'live' && !item.body && item.role !== 'fact') ||
        (item.role === 'fact' && item.body !== null) ||
        (item.state !== 'live' && item.state !== 'tombstone' && item.body)
      )
        refuse()
      if (item.body) portable(item.type, item.body)
      const edges = referencesOf(item.type, item.body)
      if (edges.length !== item.links.length) refuse()
      for (const [index, edge] of edges.entries()) {
        const endpoint = endpointFor(group.versions, item, edge, siblings)
        if (!endpoint || endpoint.ref !== item.links[index]) refuse()
      }
    }
  }
  for (const key of revisions.keys())
    if (ids.has(key) || types.has(key) || bases.has(key) || fragments.has(key)) refuse()
  for (const id of fragments.keys()) if (ids.has(id) || types.has(id)) refuse()
  for (const id of bases.keys()) if (ids.has(id) || types.has(id) || fragments.has(id)) refuse()
  for (const id of types.keys()) if (ids.has(id)) refuse()
  for (const group of records)
    for (const item of group.versions) {
      for (const link of referencesOf(item.type, item.body)) {
        if (types.get(link.id) !== link.type && !(link.optional && !types.has(link.id))) refuse()
      }
    }
  // Iterate rather than recurse through potentially long predecessor chains.
  const incoming = new Map<string, number>()
  const children = new Map<string, string[]>()
  for (const [id, parents] of groups) {
    incoming.set(id, parents.length)
    for (const parent of parents) {
      if (!groups.has(parent) || byRef.get(parent)?.form) refuse()
      const list = children.get(parent) ?? []
      list.push(id)
      children.set(parent, list)
    }
  }
  const roots = [...incoming].filter(([, count]) => count === 0).map(([id]) => id)
  for (const id of roots)
    for (const child of children.get(id) ?? []) {
      const left = (incoming.get(child) ?? refuse()) - 1
      incoming.set(child, left)
      if (left === 0) roots.push(child)
    }
  if (roots.length !== records.length) refuse()
  return records
}

/** Imported evidence gets a separate namespace on every import, even when the same
 * archive is selected twice. No archive alias becomes an active destination key. */
export function remapEvidence(input: readonly unknown[]): Evidence[] {
  const records = validateEvidence(input)
  const alias = aliases()
  return records.map((group) => ({
    ...group,
    ref: alias(group.ref),
    ...(group.order
      ? { order: { setlist: alias(group.order.setlist), entries: group.order.entries.map(alias) } }
      : {}),
    ...(group.form ? { form: mapForm(group.form, alias) } : {}),
    ...(group.draft
      ? {
          draft: {
            ...group.draft,
            song: alias(group.draft.song),
            arrangement: group.draft.arrangement ? alias(group.draft.arrangement) : null,
            base: group.draft.base
              ? { ...group.draft.base, ref: alias(group.draft.base.ref) }
              : null,
          },
        }
      : {}),
    ...(group.decision
      ? {
          decision: {
            ...group.decision,
            source: alias(group.decision.source),
            ...(group.decision.latestSave ? { latestSave: alias(group.decision.latestSave) } : {}),
          },
        }
      : {}),
    predecessors: group.predecessors.map(alias),
    ...(group.fragment
      ? { fragment: { ...group.fragment, group: alias(group.fragment.group) } }
      : {}),
    versions: group.versions.map((item) => ({
      ...item,
      ref: alias(item.ref),
      entity: alias(item.entity),
      ...(item.version ? { version: alias(item.version) } : {}),
      ...(item.basis
        ? {
            basis: {
              version: item.basis.version ? alias(item.basis.version) : null,
              predecessor: item.basis.predecessor ? alias(item.basis.predecessor) : null,
            },
          }
        : {}),
      links: item.links.map(alias),
      body: item.body ? remap(item.body, alias) : null,
    })),
  }))
}

// Equal bodies on the same key are still different occurrences. A preimage
// belongs to the earlier graph, never to the desired side of an atomic edit.
function endpointFor(
  versions: Occurrence[],
  item: Occurrence,
  edge: { id: string; type: EntityType },
  siblings?: Occurrence[],
) {
  const match = (role: Occurrence['role']) =>
    (role === 'endpoint' ? versions : (siblings ?? versions)).find(
      (target) => target.entity === edge.id && target.type === edge.type && target.role === role,
    )
  if (item.role === 'desired' || item.role === 'retained' || item.role === 'observed')
    return match('desired') ?? match('retained') ?? match('observed') ?? match('endpoint')
  if (
    item.role === 'alternative' &&
    (item.type === 'arrangement' || item.type === 'setlistEntry') &&
    !siblings
  )
    return match('observed') ?? match('endpoint')
  return match(item.role) ?? match('endpoint')
}

function bindEndpoints(versions: Occurrence[], siblings?: Occurrence[]) {
  for (const item of versions) {
    for (const edge of referencesOf(item.type, item.body)) {
      let target = endpointFor(versions, item, edge, siblings)
      // A detached historical side is not evidence about the current parent.
      if (!target) {
        target = {
          ref: crypto.randomUUID(),
          type: edge.type,
          entity: edge.id,
          state: 'unknown',
          role: 'endpoint',
          body: null,
          links: [],
        }
        versions.push(target)
      }
      item.links.push(target.ref)
    }
  }
}

function inventory(snapshot: FullBackupSnapshot, alias: (id: string) => string): Evidence[] {
  const { intents, attempted, remote, pins, retained } = snapshot.recovery ?? refuse()
  const groups = aliases()
  const revisions = aliases()
  const revision = (id: string, value: number | null) => {
    if (value === null) return null
    if (!Number.isSafeInteger(value) || value <= 0) refuse()
    return revisions(canonicalJson([id, value]))
  }
  const records: Evidence[] = []
  for (const intent of intents) {
    const versions: Evidence['versions'] = []
    const basis = ({ id, base }: { id: string; base: number | null }) => {
      const parent = intent.parents[id]
      return { version: revision(id, base), predecessor: parent ? groups(parent) : null }
    }
    for (const { target, body, deleted, updatedAt } of intent.before) {
      versions.push({
        ref: crypto.randomUUID(),
        links: [],
        updatedAt,
        entity: alias(target.id),
        type: target.type,
        role: 'before',
        state: deleted ? 'tombstone' : body ? 'live' : 'absent',
        body: body ? remap(portable(target.type, body), alias) : null,
      })
    }
    for (const member of intent.desired.members) {
      if (member.op === 'retain') {
        const source = intent.before.find((row) => row.target.id === member.id)?.body ?? refuse()
        versions.push({
          ref: crypto.randomUUID(),
          entity: alias(member.id),
          type: member.type,
          role: 'retained',
          basis: basis(member),
          links: [],
          updatedAt: intent.before.find((row) => row.target.id === member.id)?.updatedAt ?? null,
          state: 'live',
          body: remap(portable(member.type, source), alias),
        })
      } else
        versions.push({
          ref: crypto.randomUUID(),
          entity: alias(member.id),
          type: member.type,
          role: 'desired',
          basis: basis(member),
          links: [],
          updatedAt: intent.createdAt,
          state: member.op === 'delete' ? 'tombstone' : 'live',
          body: member.op === 'put' ? remap(portable(member.type, member.body), alias) : null,
        })
    }
    for (const guard of intent.desired.guards) {
      const source = intent.before.find((row) => row.target.id === guard.id) ?? refuse()
      versions.push({
        ref: crypto.randomUUID(),
        entity: alias(guard.id),
        type: guard.type,
        role: 'observed',
        basis: basis(guard),
        links: [],
        updatedAt: source.updatedAt,
        state: source.deleted ? 'tombstone' : source.body ? 'live' : 'absent',
        body: source.body ? remap(portable(guard.type, source.body), alias) : null,
      })
    }
    const resolution = intent.resolution
    if (resolution) {
      const { body, fact } = resolution.remote
      versions.push({
        ref: crypto.randomUUID(),
        type: fact.type,
        entity: alias(fact.id),
        state: fact.state,
        role: 'alternative',
        version: revision(fact.id, fact.revision) ?? refuse(),
        body: body ? remap(portable(fact.type, body), alias) : null,
        links: [],
        updatedAt: fact.updatedAt,
        deletedAt: fact.deletedAt,
      })
    }
    const outcome = intent.outcome?.status
    if (intent.outcome) {
      for (const fact of [...intent.outcome.members, ...intent.outcome.guards]) {
        versions.push({
          ref: crypto.randomUUID(),
          entity: alias(fact.id),
          type: fact.type,
          state: fact.state,
          role: 'fact',
          ...(fact.revision === null
            ? {}
            : { version: revision(fact.id, fact.revision) ?? refuse() }),
          body: null,
          updatedAt: fact.updatedAt,
          deletedAt: fact.deletedAt,
          links: [],
        })
      }
    }
    bindEndpoints(versions)
    records.push({
      ref: groups(intent.id),
      kind: 'intent',
      ...(intent.desired.order
        ? {
            order: {
              setlist: alias(intent.desired.order.setlistId),
              entries: intent.desired.order.entries.map(alias),
            },
          }
        : {}),
      createdAt: intent.createdAt,
      ...(intent.outcome?.reason && intent.outcome.reason !== 'ID_REUSE'
        ? { reason: intent.outcome.reason }
        : {}),
      ...(resolution
        ? {
            decision: {
              source: groups(resolution.original),
              ...(resolution.saves?.length
                ? { latestSave: groups(resolution.saves.at(-1) ?? refuse()) }
                : {}),
              ...(resolution.copySuffix ? { copySuffix: resolution.copySuffix } : {}),
              preference:
                resolution.choice === 'use-server'
                  ? ('remote' as const)
                  : resolution.choice === 'keep-mine' || resolution.choice === 'keep-deleted'
                    ? ('local' as const)
                    : ('both' as const),
            },
          }
        : {}),
      predecessors: [
        ...intent.predecessors,
        ...(resolution ? [resolution.original, ...resolution.supersedes.slice(-1)] : []),
      ].map(groups),
      versions,
      outcome:
        outcome === 'already-applied'
          ? 'accepted'
          : (outcome ?? (attempted.has(intent.id) ? 'attempted' : 'pending')),
    })
  }
  for (const pair of snapshot.openConflicts) {
    const type = EntityTypeSchema.parse(pair.entityType)
    const versions: Occurrence[] = []
    for (const side of ['local', 'remote'] as const) {
      const deleted = side === 'local' ? pair.localDeleted : pair.remoteDeleted
      const raw = pair[side]
      const body = deleted && raw === null ? null : PORTABLE_CONFLICT_BODY_SCHEMAS[type].parse(raw)
      versions.push({
        ref: crypto.randomUUID(),
        entity: alias(pair.entityId),
        type,
        state: deleted ? 'tombstone' : 'live',
        role: side === 'local' ? 'local' : 'alternative',
        ...(side === 'remote' && pair.remoteRevision != null
          ? { version: revision(pair.entityId, pair.remoteRevision) ?? refuse() }
          : {}),
        links: [],
        body: body ? remap(portable(type, body), alias) : null,
        updatedAt: (side === 'local' ? pair.localUpdatedAt : pair.remoteUpdatedAt) ?? null,
        deletedAt: side === 'remote' ? (pair.remoteDeletedAt ?? null) : null,
      })
    }
    bindEndpoints(versions)
    records.push({
      ref: crypto.randomUUID(),
      kind: 'comparison',
      outcome: 'conflict',
      createdAt: pair.createdAt,
      ...(pair.conflictReason ? { reason: pair.conflictReason } : {}),
      predecessors: [],
      versions,
    })
  }
  const families = aliases()
  const fragments: Evidence[] = []
  for (const record of remote) {
    const { kind, version } = record
    const prior = record.kind === 'held' ? record.prior : null
    const versions: Occurrence[] = []
    for (const item of [version, prior]) {
      if (!item) continue
      const { fact, body } = item
      versions.push({
        ref: crypto.randomUUID(),
        entity: alias(fact.id),
        type: fact.type,
        role: item === version ? 'alternative' : 'before',
        version: revision(fact.id, fact.revision) ?? refuse(),
        state: fact.state,
        links: [],
        body: body ? remap(portable(fact.type, body), alias) : null,
        updatedAt: fact.updatedAt,
        deletedAt: fact.deletedAt,
      })
    }
    fragments.push({
      ref: record.kind === 'held' ? groups(record.id) : crypto.randomUUID(),
      kind,
      outcome: 'unknown',
      versions,
      predecessors: [],
      fragment: { group: families(version.opId), ordinal: version.ordinal, size: version.size },
    })
  }
  const members = fragmentMembers(fragments)
  for (const fragment of fragments) {
    const family = fragment.fragment ?? refuse()
    bindEndpoints(fragment.versions, members.get(family.group)?.items)
    records.push(fragment)
  }
  for (const pin of pins) {
    const versions: Occurrence[] = pin.versions.map((item) => ({
      ref: crypto.randomUUID(),
      type: item.type,
      entity: alias(item.id),
      role: 'retained',
      state: 'live',
      links: [],
      body: remap(portable(item.type, item.body), alias),
      updatedAt: item.updatedAt,
    }))
    bindEndpoints(versions)
    records.push({
      ref: crypto.randomUUID(),
      kind: 'pin',
      scope: pin.scope,
      ...(pin.releasedAt === undefined
        ? { disposition: 'protected' as const }
        : { disposition: 'released' as const, releasedAt: pin.releasedAt }),
      createdAt: pin.createdAt,
      versions,
      outcome: 'unknown',
      predecessors: [],
    })
  }
  records.push(...remapEvidence(retained))
  return records
}

type FileData = { name: string; text: string }

/** The draft file is an optional copy source. Keep its historical context as
 * inert evidence even if the destination never elects to create that copy. */
function draftInventory(
  drafts: readonly UnresolvedDraftInput[],
  manifest: BackupManifest,
): Evidence[] {
  const bases = aliases()
  if (drafts.length !== manifest.unresolvedEdits.length) refuse()
  return drafts.map((draft, index) => {
    const edit = manifest.unresolvedEdits[index] ?? refuse()
    const { songId: song, arrangementId: arrangement } = edit
    const versions: Occurrence[] = [
      {
        ref: crypto.randomUUID(),
        type: 'song',
        entity: song,
        role: 'endpoint',
        state: 'unknown',
        body: null,
        links: [],
      },
    ]
    if (arrangement)
      versions.push({
        ref: crypto.randomUUID(),
        type: 'arrangement',
        entity: arrangement,
        role: 'endpoint',
        state: 'unknown',
        body: null,
        links: [],
      })
    if (
      (draft.baseRev == null) !== (draft.baseText == null) ||
      (draft.baseRev != null && (!Number.isSafeInteger(draft.baseRev) || draft.baseRev < 0))
    )
      refuse()
    const base =
      draft.baseText == null
        ? null
        : { ref: bases(canonicalJson([song, arrangement, draft.baseRev])), text: draft.baseText }
    return {
      ref: edit.id,
      kind: 'draft',
      outcome: 'unknown',
      predecessors: [],
      versions,
      draft: {
        kind: draft.kind,
        song,
        arrangement,
        title: draft.songTitle,
        name: draft.arrangementName ?? null,
        base,
        text: draft.text,
      },
    }
  })
}

export async function buildEvidenceZip(
  snapshot: FullBackupSnapshot,
  source: BackupManifest,
  files: FileData[],
  validateLibrary: (
    manifest: BackupManifest,
    members: ReadonlyMap<string, Uint8Array>,
    presence: NonNullable<ParsedBackup['presence']>,
  ) => ParsedBackup,
  drafts: readonly UnresolvedDraftInput[],
  forms: readonly FormInput[],
) {
  if (snapshot.partial || !snapshot.recovery) refuse()
  const alias = aliases()
  const manifest = remapManifest(source, alias)
  const { format, exportedAt, appVersion, openConflicts } = manifest
  if (openConflicts.length) refuse()
  const library = {
    songs: source.songs.map(({ id, updatedAt }) => {
      const song = snapshot.songs.get(id) ?? refuse()
      return {
        id: alias(id),
        updatedAt,
        ...bodyOf('song', song),
        ...(song.touchedAt === undefined ? {} : { activityAt: song.touchedAt }),
      }
    }),
    arrangements: manifest.arrangements,
    tags: manifest.tags,
    songTags: manifest.songTags,
    setlists: source.setlists.map(({ id, updatedAt }) => ({
      id: alias(id),
      updatedAt,
      ...bodyOf('setlist', snapshot.setlists.get(id) ?? refuse()),
    })),
    setlistEntries: source.setlistEntries.map(({ id, updatedAt, missing }) => ({
      id: alias(id),
      updatedAt,
      missing,
      ...remap(bodyOf('setlistEntry', snapshot.setlistEntries.get(id) ?? refuse()), alias),
    })),
    preferences: manifest.preferences,
    unresolvedEdits: manifest.unresolvedEdits,
  }
  let entities = 0
  for (const type of EntityTypeSchema.options) {
    const rows = snapshot[TABLE_OF[type]]
    const live = [...rows.values()].filter((row) => row.deletedAt === null)
    if (live.length !== source[TABLE_OF[type]].length) refuse()
    for (const row of live) portable(type, bodyOf(type, row))
    entities += live.length
  }
  const records = validateEvidence(
    [
      ...inventory(snapshot, alias),
      ...draftInventory(drafts, manifest),
      ...forms.map((input): Evidence => ({
        ref: crypto.randomUUID(),
        kind: 'form',
        form: portableInput(input, alias),
        versions: [],
        predecessors: [],
        outcome: 'unknown',
      })),
    ],
    manifest,
  )
  const index: z.infer<typeof entry>[] = []
  const byName = new Map(files.map((file) => [file.name, file.text]))
  const output: FileData[] = []
  let total = 0
  async function add(
    name: string,
    text: string,
    kind: z.infer<typeof entry>['kind'],
    recordCount: number,
  ) {
    if (!portableText(text)) refuse()
    const bytes = encoder.encode(text)
    total += bytes.length
    if (
      total > BACKUP_ZIP_LIMITS.maxExpandedBytes ||
      bytes.length > (kind === 'records' ? RECORD_PAGE_BYTES : MAX_BACKUP_CHART_BYTES)
    )
      tooLarge()
    if (index.length + 2 > BACKUP_ZIP_LIMITS.maxEntries)
      throw new BackupError('tooManyEntries', 'Too many backup members.')
    index.push({
      path: name,
      kind,
      expandedBytes: bytes.length,
      sha256: await hash(bytes),
      recordCount,
    })
    output.push({ name, text })
  }
  for (const row of library.arrangements) {
    const text = byName.get(row.chart) ?? refuse()
    row.chart = `charts/${row.id}.chordpro`
    await add(row.chart, text, 'chart', 1)
  }
  for (const row of library.unresolvedEdits) {
    const text = byName.get(row.draft) ?? refuse()
    row.draft = `drafts/${row.id}.chordpro`
    await add(row.draft, text, 'draft', 1)
  }
  let batch: string[] = [],
    bytes = 2,
    number = 0
  async function flush() {
    if (!batch.length) return
    await add(
      `records/${String(++number).padStart(4, '0')}.json`,
      `[${batch.join(',')}]`,
      'records',
      batch.length,
    )
    batch = []
    bytes = 2
  }
  for (const record of records) {
    const text = canonicalJson(record)
    const length = encodedSize(text)
    if (bytes + length + 1 > RECORD_PAGE_BYTES) await flush()
    batch.push(text)
    bytes += length + 1
  }
  await flush()
  const formCount = records.filter((record) => record.form).length
  const root = manifestSchema.parse({
    format,
    schemaVersion: 2,
    exportedAt,
    appVersion,
    coverage: 'complete',
    extensions: formCount ? [{ kind: 'forms', version: 1, count: formCount }] : [],
    members: index,
    counts: { entities, evidence: records.length, drafts: library.unresolvedEdits.length },
    library,
  })
  const text = canonicalJson(root)
  if (encodedSize(text) > MAX_BACKUP_MANIFEST_BYTES) tooLarge()
  const blob = await buildHardenedZipBlob(
    [{ name: 'backup.json', text }, ...output],
    BACKUP_ZIP_LIMITS,
  )
  const expanded = await readHardenedZip(new Uint8Array(await blob.arrayBuffer()), {
    ...BACKUP_ZIP_LIMITS,
    maxEntryBytes: (name) =>
      name === 'backup.json'
        ? MAX_BACKUP_MANIFEST_BYTES
        : name.startsWith('records/')
          ? RECORD_PAGE_BYTES
          : MAX_BACKUP_CHART_BYTES,
  })
  const rootBytes = expanded.get('backup.json') ?? refuse()
  const written = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(rootBytes)
  if (written !== text) refuse()
  const decoded = await decodeEvidenceZip(
    parsePortableJson(written, MAX_BACKUP_MANIFEST_BYTES),
    expanded,
  )
  const ordinary = validateLibrary(decoded.manifest, decoded.members, decoded.presence)
  if (canonicalJson(ordinary.manifest) !== canonicalJson(manifest)) refuse()
  for (const row of source.arrangements) {
    if (
      ordinary.chartsByArrangementId.get(alias(row.id)) !==
      snapshot.arrangements.get(row.id)?.source
    )
      refuse()
  }
  for (const row of source.unresolvedEdits)
    if (ordinary.draftsByEditId.get(alias(row.id)) !== byName.get(row.draft)) refuse()
  if (
    decoded.records.length !== records.length ||
    decoded.records.some((group, index) => canonicalJson(group) !== canonicalJson(records[index]))
  )
    refuse()
  return blob
}

export async function decodeEvidenceZip(root: unknown, files: ReadonlyMap<string, Uint8Array>) {
  const parsed = manifestSchema.parse(root)
  const members = new Map<string, Uint8Array>()
  const remaining = new Set(files.keys())
  remaining.delete('backup.json')
  const records: unknown[] = []
  const { exportedAt, appVersion, library, counts } = parsed
  const presence: Record<string, string[]> = {}
  const activity: Record<string, number> = {}
  for (const type of ['song', 'setlist', 'setlistEntry'] as const) {
    for (const row of library[TABLE_OF[type]])
      presence[row.id] = optionalFields[type].filter((key) => Object.hasOwn(row, key))
  }
  const manifest = BackupManifestSchema.parse({
    format: BACKUP_FORMAT,
    schemaVersion: 1,
    exportedAt,
    appVersion,
    ...library,
    songs: library.songs.map(({ activityAt, ...song }) => {
      if (activityAt !== undefined) activity[song.id] = activityAt
      return { alternateTitle: null, notes: null, sourceReference: null, ...song }
    }),
    setlists: library.setlists.map((row) => ({
      date: null,
      notes: null,
      isArchived: false,
      ...row,
    })),
    setlistEntries: library.setlistEntries.map((row) => ({
      notes: null,
      arrangementName: null,
      songTitle: null,
      ...row,
    })),
    openConflicts: [],
  })
  const allowed = new Map<string, string>()
  for (const row of library.arrangements) {
    if (row.chart !== `charts/${row.id}.chordpro`) refuse()
    allowed.set(row.chart, 'chart')
  }
  for (const row of library.unresolvedEdits) {
    if (row.draft !== `drafts/${row.id}.chordpro`) refuse()
    allowed.set(row.draft, 'draft')
  }
  for (const member of parsed.members) {
    const bytes = files.get(member.path)
    if (
      !bytes ||
      !remaining.delete(member.path) ||
      member.expandedBytes !== bytes.length ||
      (await hash(bytes)) !== member.sha256
    )
      refuse()
    if (member.kind === 'records') {
      if (!/^records\/\d{4}\.json$/.test(member.path)) refuse()
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
      const page = parsePortableJson(text, RECORD_PAGE_BYTES)
      if (
        !Array.isArray(page) ||
        !page.length ||
        page.length !== member.recordCount ||
        page.length + records.length > 50000
      )
        refuse()
      records.push(...page)
    } else {
      if (allowed.get(member.path) !== member.kind || member.recordCount !== 1) refuse()
      allowed.delete(member.path)
      members.set(member.path, bytes)
    }
  }
  if (
    remaining.size ||
    allowed.size ||
    counts.evidence !== records.length ||
    counts.drafts !== library.unresolvedEdits.length ||
    counts.entities !==
      EntityTypeSchema.options.reduce((sum, type) => sum + library[TABLE_OF[type]].length, 0)
  )
    refuse()
  members.set('backup.json', files.get('backup.json') ?? refuse())
  const verified = validateEvidence(records, manifest)
  if ((parsed.extensions[0]?.count ?? 0) !== verified.filter((record) => record.form).length)
    refuse()
  const indexedDrafts = new Map(verified.map((group) => [group.ref, group.draft]))
  for (const edit of manifest.unresolvedEdits) {
    const draft = indexedDrafts.get(edit.id)
    const bytes = members.get(edit.draft) ?? refuse()
    if (
      !draft ||
      draft.kind !== edit.kind ||
      draft.song !== edit.songId ||
      draft.arrangement !== edit.arrangementId ||
      draft.title !== edit.songTitle ||
      draft.text !== new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    )
      refuse()
  }
  return { members, manifest, presence, activity, records: verified }
}
