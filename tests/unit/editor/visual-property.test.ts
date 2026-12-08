// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Editor } from '@tiptap/core'
import type { Node as PMNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { afterAll, describe, expect, it } from 'vitest'

import { pasteText } from '@/editor/visual/clipboard'
import { insertChord, removeChord, replaceChord } from '@/editor/visual/commands'
import { createVisualEditor } from '@/editor/visual/create'
import { project } from '@/editor/visual/project'
import { blockText, docText, effectiveEol } from '@/editor/visual/serialize'
import { canonicalOfDoc, canonicalOfProjection, sameStructure } from '@/editor/visual/structure'

/**
 * The property test (B3 PLAN.md §13.1): seeded random edits on every fixture. After each step,
 * the document equals its own re-projection (§3.3 invariant 2), every locked line that was
 * there is still there with the same text, in order (invariant 3), and every line away from the
 * edit is byte-identical, terminator included (§13.1).
 */
// jsdom replaces `URL`, so the fixtures are found from the working directory.
const DIR = join(process.cwd(), 'tests/fixtures/chordpro')
const FIXTURES = readdirSync(DIR)
  .filter((name) => name.endsWith('.chordpro'))
  .map((name) => ({ name, source: readFileSync(join(DIR, name), 'utf8') }))

const TYPED = ['a', 'ñ', ' ', '  ', '[', ']', '{', '}', '#', '\\', '*', '%', '"', 'é']
const PASTES = ['hola', ' [D]mi ', '\n', '{c: x}\n[G]a', '[', '{start_of_tab}\n']
const STEPS = 150
/** Each fixture runs with these seeds (more were run at 400 steps while building, B3 §13.1). */
const SEEDS = [1, 2]

/** A small seeded generator, so a failure can be replayed. */
function random(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0
    return state / 2 ** 32
  }
}

function kept(doc: PMNode): { key: string; raw: string }[] {
  const out: { key: string; raw: string }[] = []
  doc.forEach((node) => {
    if (node.type.name === 'kept')
      out.push({ key: String(node.attrs.key), raw: String(node.attrs.raw) })
  })
  return out
}

/** Every text position inside a lyric line. */
function lyricPositions(doc: PMNode): number[] {
  const out: number[] = []
  doc.forEach((node, offset) => {
    if (node.type.name !== 'lyric') return
    for (let pos = offset + 1; pos <= offset + 1 + node.content.size; pos += 1) out.push(pos)
  })
  return out
}

function chordPositions(doc: PMNode): number[] {
  const out: number[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'chord') out.push(pos)
  })
  return out
}

const editors: Editor[] = []
afterAll(() => {
  for (const editor of editors) editor.destroy()
})

/** Each block's text with its terminator, as written. */
function written(doc: PMNode): string[] {
  const out: string[] = []
  doc.forEach((node, _offset, index) => out.push(blockText(node) + effectiveEol(doc, index)))
  return out
}

/** Applies one random edit and returns the document position it acted at. */
function step(editor: Editor, next: () => number): number {
  const pick = <T>(items: readonly T[]): T | undefined => items[Math.floor(next() * items.length)]
  const view = editor.view
  const at = pick(lyricPositions(view.state.doc))
  if (at !== undefined) {
    view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at))))
  }
  const { from, to } = view.state.selection
  switch (Math.floor(next() * 8)) {
    case 0:
    case 1: {
      const text = pick(TYPED) ?? 'a'
      const handled = view.someProp('handleTextInput', (handle) =>
        handle(view, from, to, text, () => view.state.tr.insertText(text, from, to)),
      )
      if (handled !== true) view.dispatch(view.state.tr.insertText(text, from, to))
      break
    }
    case 2:
      editor.commands.keyboardShortcut('Enter')
      break
    case 3:
      if (from > 1) view.dispatch(view.state.tr.delete(from - 1, from))
      break
    case 4:
      if (from + 1 < view.state.doc.content.size)
        view.dispatch(view.state.tr.delete(from, from + 1))
      break
    case 5:
      insertChord(editor, pick(['G', 'Em7', 'D/F#', 'N.C.', '*Softly']) ?? 'G')
      break
    case 6: {
      const chord = pick(chordPositions(view.state.doc))
      if (chord !== undefined) {
        if (next() < 0.5) replaceChord(editor, chord, 'Am')
        else removeChord(editor, chord)
        return chord
      }
      break
    }
    default:
      pasteText(editor, pick(PASTES) ?? 'x')
  }
  return from
}

/** One seeded run of random edits on one fixture. */
function run(name: string, source: string, seed: number): void {
  const projection = project(source)
  expect(projection).not.toBeNull()
  if (projection === null) return
  const element = document.createElement('div')
  document.body.append(element)
  const editor = createVisualEditor({
    element,
    projection,
    label: 'Chart',
    handlers: {
      onChange: () => undefined,
      onContext: () => undefined,
      onRefuse: () => undefined,
      onUndo: () => undefined,
      onRedo: () => undefined,
      onSave: () => undefined,
      onChordEntry: () => undefined,
    },
  })
  editors.push(editor)
  const next = random(name.length * 7919 + seed)
  for (let index = 0; index < STEPS; index += 1) {
    const before = kept(editor.state.doc)
    const lines = written(editor.state.doc)
    const startDoc = editor.state.doc
    const acted = step(editor, next)
    // The block the edit acted in; Backspace and Delete can join it with one neighbour.
    const block = startDoc.resolve(Math.min(acted, startDoc.content.size)).index(0)
    const doc = editor.state.doc
    const text = docText(doc)
    const again = project(text)
    if (again === null)
      throw new Error(`${name} step ${index}: no projection for ${JSON.stringify(text)}`)
    if (!sameStructure(canonicalOfDoc(doc), canonicalOfProjection(again))) {
      throw new Error(`${name} step ${index}: the document differs from ${JSON.stringify(text)}`)
    }
    const after = kept(doc)
    let cursor = 0
    for (const entry of before) {
      const found = after.findIndex((candidate, at) => at >= cursor && candidate.key === entry.key)
      if (found === -1 || after[found]?.raw !== entry.raw) {
        throw new Error(
          `${name} step ${index}: a locked line changed: ${JSON.stringify(entry.raw)}`,
        )
      }
      cursor = found + 1
    }
    const now = written(doc)
    for (let at = 0; at < block - 1; at += 1) {
      if (now[at] !== lines[at])
        throw new Error(`${name} step ${index}: line ${at} before the edit changed`)
    }
    for (let back = 1; back < lines.length - (block + 1); back += 1) {
      if (now[now.length - back] !== lines[lines.length - back])
        throw new Error(`${name} step ${index}: a line ${back} from the end changed`)
    }
  }
}

describe('visual editor, random edits', () => {
  it.each(FIXTURES.map((entry) => [entry.name, entry.source] as const))(
    '%s stays its own re-projection and keeps every locked line',
    (name, source) => {
      for (const seed of SEEDS) run(name, source, seed)
    },
  )
})
