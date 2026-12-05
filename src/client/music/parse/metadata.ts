import type { ChartMetadata, DirectiveRef, KeyEvent } from '../types'

/**
 * The directive → metadata mapping (PLAN.md §3.4), documented for B2's indexed fields.
 *
 * | Field | Directives |
 * | --- | --- |
 * | title, subtitle | `title`/`t`, `subtitle`/`st` (all values, in order) |
 * | artist, composer, lyricist, album, year, duration, copyright | same names |
 * | key | the first `{key}` / `{meta: key}` (the sounding key) |
 * | tempo, tempoBpm, time | `tempo`, `time` |
 * | capo | `capo`: the chart's own suggestion, never applied |
 * | language | `meta: language` |
 * | custom | any other `meta: name value` and `x_*` |
 */
const LIST_FIELDS = [
  'title',
  'subtitle',
  'artist',
  'composer',
  'lyricist',
  'album',
  'year',
  'duration',
  'copyright',
] as const

type ListField = (typeof LIST_FIELDS)[number]

function isListField(name: string): name is ListField {
  return (LIST_FIELDS as readonly string[]).includes(name)
}

export function readMetadata(
  directives: readonly DirectiveRef[],
  keyEvents: readonly KeyEvent[],
  capo: number | null,
): ChartMetadata {
  const lists: Record<ListField, string[]> = {
    title: [],
    subtitle: [],
    artist: [],
    composer: [],
    lyricist: [],
    album: [],
    year: [],
    duration: [],
    copyright: [],
  }
  // A Map, so names like `__proto__` stay ordinary keys.
  const custom = new Map<string, string[]>()
  let tempo: string | null = null
  let time: string | null = null
  let language: string | null = null
  for (const directive of directives) {
    if (directive.kind !== 'metadata') continue
    const { name, value } = directive
    if (isListField(name)) lists[name].push(value)
    else if (name === 'tempo') tempo ??= value
    else if (name === 'time') time ??= value
    else if (name === 'language') language ??= value
    else custom.set(name, [...(custom.get(name) ?? []), value])
  }
  const bpm = tempo !== null && /^\d{1,3}$/.test(tempo) ? Number(tempo) : null
  return {
    ...lists,
    key: keyEvents[0]?.key ?? null,
    tempo,
    tempoBpm: bpm,
    time,
    capo,
    language,
    custom: Object.fromEntries(custom),
  }
}

export function emptyMetadata(): ChartMetadata {
  return readMetadata([], [], null)
}
