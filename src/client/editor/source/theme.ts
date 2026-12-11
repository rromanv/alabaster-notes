import { EditorView } from '@codemirror/view'

/**
 * Source mode's look (B3 PLAN.md §4.1). It reads the app's colours, which inherit into the shadow
 * root, so light and dark follow the app. `@codemirror/lint` draws its underlines as `data:` SVG
 * images, which the CSP's `img-src 'self'` blocks; they're replaced with text decorations here.
 * Its own light-only autocomplete and lint colours are overridden too.
 */
export const sourceTheme = EditorView.theme({
  '&': {
    color: 'var(--foreground)',
    backgroundColor: 'var(--background)',
    border: '1px solid var(--input)',
    borderRadius: 'calc(var(--radius) - 2px)',
    minHeight: '16rem',
    fontSize: '1rem',
  },
  '&.cm-focused': { outline: '2px solid var(--ring)', outlineOffset: '2px' },
  '.cm-content': {
    fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
    padding: '0.75rem 0',
    caretColor: 'var(--foreground)',
  },
  '.cm-line': {
    padding: '0 0.75rem',
    scrollMarginTop: '8rem',
    scrollMarginBottom: '4rem',
  },
  '.cm-gutters': {
    backgroundColor: 'var(--muted)',
    color: 'var(--muted-foreground)',
    borderRight: '1px solid var(--border)',
  },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--foreground)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'var(--accent)',
  },
  '.cm-specialChar': { color: 'var(--destructive)' },
  '.cm-cp-chord': { color: 'var(--primary)', fontWeight: '600' },
  '.cm-cp-cue': { color: 'var(--muted-foreground)', fontStyle: 'italic' },
  '.cm-cp-directive': { color: 'var(--muted-foreground)' },
  '.cm-cp-comment': { color: 'var(--muted-foreground)', fontStyle: 'italic' },
  '.cm-cp-meta': { textDecoration: 'underline dotted' },
  '.cm-cp-literal': { color: 'var(--foreground)' },
  '.cm-cp-unreadable': { textDecoration: 'underline dotted var(--destructive)' },
  '.cm-lintRange-error, .cm-lintRange-warning, .cm-lintRange-info, .cm-lintRange-hint': {
    backgroundImage: 'none',
    textDecorationLine: 'underline',
    textDecorationStyle: 'wavy',
    textDecorationThickness: '1px',
  },
  '.cm-lintRange-error, .cm-lintRange-warning': { textDecorationColor: 'var(--destructive)' },
  '.cm-lintRange-info, .cm-lintRange-hint': { textDecorationColor: 'var(--muted-foreground)' },
  '.cm-lintRange-active': { backgroundColor: 'var(--accent)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: 'var(--accent)',
    color: 'var(--accent-foreground)',
  },
  '.cm-diagnostic': { color: 'var(--popover-foreground)' },
})
