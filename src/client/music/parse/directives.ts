import type { CommentStyle, DirectiveKind } from '../types'

/**
 * Directive classification (PLAN.md §3.3). `parse/tag.ts` already expands some short names; this
 * table finishes the job (`ci`, `cb`, …) and decides what each directive does.
 */
const ALIASES: Readonly<Record<string, string>> = {
  t: 'title',
  st: 'subtitle',
  c: 'comment',
  ci: 'comment_italic',
  cb: 'comment_box',
  soc: 'start_of_chorus',
  eoc: 'end_of_chorus',
  sov: 'start_of_verse',
  eov: 'end_of_verse',
  sob: 'start_of_bridge',
  eob: 'end_of_bridge',
  soh: 'start_of_harmony',
  eoh: 'end_of_harmony',
  sot: 'start_of_tab',
  eot: 'end_of_tab',
  sog: 'start_of_grid',
  eog: 'end_of_grid',
  np: 'new_page',
  npp: 'new_physical_page',
  ns: 'new_song',
  colb: 'column_break',
  col: 'columns',
  g: 'grid',
  ng: 'no_grid',
}

export function normaliseName(name: string): string {
  const lower = name.toLowerCase()
  return Object.hasOwn(ALIASES, lower) ? (ALIASES[lower] ?? lower) : lower
}

export const METADATA_NAMES = new Set([
  'title',
  'subtitle',
  'sorttitle',
  'artist',
  'composer',
  'lyricist',
  'arranger',
  'album',
  'year',
  'duration',
  'copyright',
  'tempo',
  'time',
  'language',
])

const COMMENT_STYLES: Readonly<Record<string, CommentStyle>> = {
  comment: 'plain',
  comment_italic: 'italic',
  comment_box: 'box',
  highlight: 'highlight',
}

/** Formatting and output directives a reader can safely ignore (kept, not shown). */
const FORMATTING = new Set([
  'textfont',
  'textsize',
  'textcolour',
  'textcolor',
  'chordfont',
  'chordsize',
  'chordcolour',
  'chordcolor',
  'tabfont',
  'tabsize',
  'tabcolour',
  'gridfont',
  'gridsize',
  'gridcolour',
  'titles',
  'columns',
  'column_break',
  'new_page',
  'new_physical_page',
  'pagetype',
  'grid',
  'no_grid',
  'define',
  'chord',
  'new_song',
  'image',
  'diagrams',
])

export interface Classified {
  readonly kind: DirectiveKind
  readonly known: boolean
  readonly commentStyle?: CommentStyle
}

/**
 * Classifies a directive by its normalised name. `viaMeta` is true for `{meta: name value}`;
 * selector-qualified directives (`{title-es: …}`) are kept but never feed metadata or keys.
 */
export function classify(name: string, viaMeta: boolean, selector: string | null): Classified {
  const known =
    viaMeta ||
    name.startsWith('x_') ||
    name.startsWith('start_of_') ||
    name.startsWith('end_of_') ||
    METADATA_NAMES.has(name) ||
    Object.hasOwn(COMMENT_STYLES, name) ||
    FORMATTING.has(name) ||
    ['key', 'capo', 'transpose', 'chorus'].includes(name)
  // Selector-qualified `{soh-Female}` / `{eoh-Female}` stay kept (never open/close sections).
  if (selector !== null && (name === 'start_of_harmony' || name === 'end_of_harmony')) {
    return { kind: 'kept', known }
  }
  // Section delimiters keep their meaning with a selector (`{sog-guitar}`): every section is
  // shown, so a selector never hides where a block starts or ends (PR Round 3).
  if (name.startsWith('start_of_')) return { kind: 'sectionStart', known }
  if (name.startsWith('end_of_')) return { kind: 'sectionEnd', known }
  if (selector !== null) return { kind: 'kept', known }
  if (name === 'key') return { kind: 'key', known }
  if (name === 'capo') return { kind: 'capoHint', known }
  if (name === 'transpose') return { kind: 'transposeInstruction', known }
  if (name === 'chorus') return { kind: 'chorusRecall', known }
  const commentStyle = Object.hasOwn(COMMENT_STYLES, name) ? COMMENT_STYLES[name] : undefined
  if (commentStyle !== undefined) return { kind: 'comment', known, commentStyle }
  if (viaMeta || METADATA_NAMES.has(name) || name.startsWith('x_'))
    return { kind: 'metadata', known }
  return { kind: 'kept', known }
}

/** `start_of_verse` / `end_of_verse` → `verse`. */
export function sectionKindOf(name: string): string {
  return name.replace(/^(?:start|end)_of_/, '')
}
