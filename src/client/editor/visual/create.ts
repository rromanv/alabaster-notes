import { Editor, Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

import type { StepKind } from '../history'

import { clipboardHandlers, type ClipboardRefusal } from './clipboard'
import { contextOf, type VisualContext } from './commands'
import { Guard, type Refusal } from './guard'
import { COMMAND, FROM_SESSION } from './meta'
import { NormalizeEndings } from './normalize'
import type { Projection } from './project'
import { CHART_NODES, toContent } from './schema'
import { SectionCards } from './section-cards'
import { docText } from './serialize'
import { spaceChords } from './spacing'

/**
 * The visual editor (B3 PLAN.md §3), built from one projection. It reports what the musician
 * typed as text, never as a structure, and refuses keys that would change how a line reads before
 * the screen changes (§18 AM5). This is the only place an `Editor` is created (§18 AM12).
 */
export type VisualRefusal = Refusal | ClipboardRefusal

export interface VisualHandlers {
  onChange(text: string, kind: StepKind): void
  onContext(context: VisualContext): void
  onRefuse(reason: VisualRefusal, role: string | null): void
  onUndo(): unknown
  onRedo(): unknown
  onSave(): void
  /** `[` was typed: open the palette's chord field. */
  onChordEntry(): void
}

export interface VisualOptions {
  readonly element: HTMLElement
  readonly projection: Projection
  readonly label: string
  readonly handlers: VisualHandlers
}

function chordAfter(view: EditorView, pos: number): boolean {
  return view.state.doc.resolve(pos).nodeAfter?.type.name === 'chord'
}

/** A key the visual editor answers itself, or `null` to let it through. */
function refusalFor(view: EditorView, to: number, text: string): 'chord' | 'syntax' | null {
  if (text.includes('[')) return 'chord'
  if (/[{#]/.test(text)) return 'syntax'
  if (text.endsWith('\\') && chordAfter(view, to)) return 'syntax'
  return null
}

const Spacing = Extension.create({
  name: 'chordSpacing',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('chordSpacing'),
        view(view) {
          let frame: number | null = null
          const schedule = (): void => {
            if (frame !== null || typeof requestAnimationFrame !== 'function') return
            frame = requestAnimationFrame(() => {
              frame = null
              spaceChords(view.dom)
            })
          }
          const observer =
            typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
          observer?.observe(view.dom)
          schedule()
          return {
            update(next, previous) {
              if (!next.state.doc.eq(previous.doc)) schedule()
            },
            destroy() {
              observer?.disconnect()
              if (frame !== null) cancelAnimationFrame(frame)
            },
          }
        },
      }),
    ]
  },
})

export function createVisualEditor(options: VisualOptions): Editor {
  const { handlers } = options
  let editor: Editor | null = null
  const Keys = Extension.create({
    name: 'chartKeys',
    addKeyboardShortcuts() {
      return {
        'Mod-z': () => {
          handlers.onUndo()
          return true
        },
        'Shift-Mod-z': () => {
          handlers.onRedo()
          return true
        },
        'Mod-y': () => {
          handlers.onRedo()
          return true
        },
        'Mod-s': () => {
          handlers.onSave()
          return true
        },
      }
    },
  })
  const clipboard = clipboardHandlers({
    editor: () => editor,
    onRefuse: (reason) => {
      handlers.onRefuse(reason, null)
    },
  })
  editor = new Editor({
    element: options.element,
    extensions: [
      ...CHART_NODES,
      Guard.configure({
        onRefuse: (reason, role) => {
          handlers.onRefuse(reason, role)
        },
      }),
      NormalizeEndings,
      Keys,
      SectionCards,
      Spacing,
    ],
    content: toContent(options.projection),
    injectCSS: false,
    enableInputRules: false,
    enablePasteRules: false,
    enableCoreExtensions: { clipboardTextSerializer: false, paste: false, drop: false },
    editorProps: {
      attributes: {
        role: 'textbox',
        'aria-multiline': 'true',
        'aria-label': options.label,
        class: 'ce-visual',
        spellcheck: 'true',
      },
      handleTextInput(view, _from, to, text) {
        const refusal = refusalFor(view, to, text)
        if (refusal === 'chord') handlers.onChordEntry()
        else if (refusal === 'syntax') handlers.onRefuse('syntax', null)
        return refusal !== null
      },
      handleDOMEvents: {
        ...clipboard,
        beforeinput(view, event) {
          const input = event
          if (input.inputType === 'historyUndo') {
            input.preventDefault()
            handlers.onUndo()
            return true
          }
          if (input.inputType === 'historyRedo') {
            input.preventDefault()
            handlers.onRedo()
            return true
          }
          // Keys that would change how a line reads never reach the screen (§18 AM5).
          if (input.inputType.startsWith('insert') && input.data !== null) {
            const refusal = refusalFor(view, view.state.selection.to, input.data)
            if (refusal !== null) {
              input.preventDefault()
              if (refusal === 'chord') handlers.onChordEntry()
              else handlers.onRefuse('syntax', null)
              return true
            }
          }
          return false
        },
      },
    },
    onUpdate({ editor: current, transaction }) {
      if (transaction.getMeta(FROM_SESSION) === true) return
      handlers.onChange(
        docText(current.state.doc),
        transaction.getMeta(COMMAND) === true ? 'command' : 'typing',
      )
    },
    onSelectionUpdate({ editor: current }) {
      handlers.onContext(contextOf(current.state))
    },
    onFocus({ editor: current }) {
      handlers.onContext(contextOf(current.state))
    },
  })
  return editor
}
