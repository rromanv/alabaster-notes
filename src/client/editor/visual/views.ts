import type { Node as PMNode } from '@tiptap/pm/model'
import type { NodeView } from '@tiptap/pm/view'

import { format, t, type CopyKey } from '@/copy/en'
import { sectionTone } from '@/library/section-map'
import { analyzeChord } from '@/music'

/**
 * Node views (B3 PLAN.md §3.5, §3.2): a chord's label above its anchor, and a locked line shown as
 * written with what it is and where to change it. Everything is set with `textContent`.
 */
function span(className: string): HTMLSpanElement {
  const element = document.createElement('span')
  element.className = className
  return element
}

export function chordView(initial: PMNode): NodeView {
  let node = initial
  const dom = span('ce-chord')
  dom.contentEditable = 'false'
  const label = span('ce-chord-label')
  const spoken = span('sr-only')
  const shown = span('ce-chord-name')
  shown.setAttribute('aria-hidden', 'true')
  label.append(spoken, shown)
  dom.append(label)
  const render = (): void => {
    const inner = String(node.attrs.inner)
    const cue = inner.startsWith('*')
    const text = cue ? inner.slice(1) : inner.trim()
    shown.textContent = text
    spoken.textContent = format(
      cue ? 'editor.cueName' : 'editor.chordName',
      cue ? { cue: text } : { chord: text },
    )
    dom.classList.toggle('ce-cue', cue)
    dom.classList.toggle('ce-as-written', !cue && analyzeChord(text).kind === 'text')
  }
  render()
  return {
    dom,
    update(next) {
      if (next.type !== node.type) return false
      node = next
      render()
      return true
    },
    selectNode() {
      dom.classList.add('ce-selected')
    },
    deselectNode() {
      dom.classList.remove('ce-selected')
    },
    // Spacing margins are set on this element; ProseMirror ignores them (§18 AM13).
    ignoreMutation: () => true,
  }
}

const HEADINGS: Readonly<Record<string, CopyKey>> = {
  verse: 'section.verse',
  chorus: 'section.chorus',
  bridge: 'section.bridge',
  harmony: 'section.harmony',
  tab: 'section.tab',
  grid: 'section.grid',
  intro: 'section.intro',
  instrumental: 'section.instrumental',
  outro: 'section.outro',
}

/** A section's name as the chart shows it: its label, its kind's heading, or its kind. */
export function sectionName(label: string | null, kind: string | null): string {
  if (label !== null && label !== '') return label
  if (kind !== null && Object.hasOwn(HEADINGS, kind)) {
    const key = HEADINGS[kind]
    if (key !== undefined) return t(key)
  }
  return kind ?? ''
}

const DESCRIPTIONS: Readonly<Record<string, CopyKey>> = {
  details: 'editor.locked.details',
  meta: 'editor.locked.source',
  sectionStart: 'editor.locked.section',
  sectionEnd: 'editor.locked.section',
  note: 'editor.locked.source',
  literal: 'editor.locked.source',
  custom: 'editor.locked.custom',
}

const ROLE_LABELS: Readonly<Record<string, CopyKey>> = {
  details: 'editor.role.details',
  meta: 'editor.role.meta',
  note: 'editor.role.note',
  literal: 'editor.role.block',
  custom: 'editor.role.custom',
}

export function lockedDescription(role: string): string {
  const key = Object.hasOwn(DESCRIPTIONS, role) ? DESCRIPTIONS[role] : undefined
  return t(key ?? 'editor.locked.custom')
}

export function keptView(initial: PMNode): NodeView {
  let node = initial
  let currentRole: string | null = null
  const dom = document.createElement('div')
  dom.className = 'ce-kept'
  dom.contentEditable = 'false'
  const title = span('ce-kept-title')
  const raw = document.createElement('pre')
  raw.className = 'ce-kept-raw'
  const description = span('sr-only')
  dom.append(title, raw, description)
  const render = (): void => {
    const role = String(node.attrs.role)
    const label = (node.attrs.label as string | null) ?? null
    const kind = (node.attrs.kind as string | null) ?? null
    if (currentRole !== role) {
      if (currentRole !== null) dom.classList.remove(`ce-kept-${currentRole}`)
      dom.classList.add(`ce-kept-${role}`)
      currentRole = role
    }
    dom.dataset.role = role
    const name = sectionName(label, kind)
    const isCommentSection = role === 'note' && label !== null && label !== ''
    const isSectionHeading = (role === 'sectionStart' && name !== '') || isCommentSection
    const section = role === 'sectionStart' || role === 'sectionEnd' || isCommentSection
    // Every locked line says what it is (§3.7); section headings show their badge cleanly while
    // keeping raw bytes intact, and a stray end with no section to name shows its text instead.
    if (isSectionHeading) {
      title.textContent = name
      dom.dataset.sectionHeading = 'true'
      dom.dataset.tone = sectionTone({ kind, label })
    } else if (role === 'sectionEnd') {
      title.textContent = name === '' ? '' : format('editor.sectionEnd', { name })
      delete dom.dataset.sectionHeading
      dom.dataset.tone = sectionTone({ kind, label })
    } else {
      delete dom.dataset.sectionHeading
      delete dom.dataset.tone
      if (role === 'literal' && name !== '') title.textContent = name
      else if (kind === 'define') title.textContent = t('editor.role.define')
      else if (kind === 'chorusRecall') title.textContent = t('editor.role.chorusRecall')
      else if (kind === 'vocalCue') title.textContent = t('section.harmony')
      else title.textContent = t(ROLE_LABELS[role] ?? 'editor.role.custom')
    }
    title.hidden = title.textContent === ''
    raw.hidden = section && !title.hidden
    raw.textContent = String(node.attrs.raw)
    description.textContent = lockedDescription(isCommentSection ? 'sectionStart' : role)
  }
  render()
  return {
    dom,
    update(next) {
      if (next.type !== node.type) return false
      node = next
      render()
      return true
    },
    selectNode() {
      dom.classList.add('ce-selected')
    },
    deselectNode() {
      dom.classList.remove('ce-selected')
    },
    ignoreMutation: () => true,
  }
}
