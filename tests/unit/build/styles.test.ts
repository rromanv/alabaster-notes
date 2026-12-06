import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/** Theme tokens and motion rules in main.css (MR PLAN-MIDREVIEW.md F15, F17). */
const CSS = readFileSync(
  fileURLToPath(new URL('../../../src/client/styles/main.css', import.meta.url)),
  'utf8',
)

/** OKLCH → relative luminance (WCAG 2), through linear sRGB. */
function luminance(l: number, c: number, h: number): number {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_)
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_)
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_)
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl
}

function contrast(a: number, b: number): number {
  const [hi, lo] = a > b ? [a, b] : [b, a]
  return (hi + 0.05) / (lo + 0.05)
}

function token(block: string, name: string): number {
  const match = new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ([\\d.]+)\\)`).exec(block)
  if (match === null) throw new Error(`--${name} not found`)
  return luminance(Number(match[1]), Number(match[2]), Number(match[3]))
}

const light = CSS.slice(CSS.indexOf(':root {'), CSS.indexOf('@media (prefers-color-scheme: dark)'))
const dark = CSS.slice(CSS.indexOf('@media (prefers-color-scheme: dark)'), CSS.indexOf('@theme'))

describe('theme tokens', () => {
  it.each([
    ['light', light],
    ['dark', dark],
  ])('the destructive button text reaches 4.5:1 in %s mode', (_name, block) => {
    expect(contrast(token(block, 'destructive'), token(block, 'destructive-foreground'))).toBeGreaterThanOrEqual(4.5)
  })

  it('maps the destructive foreground into Tailwind', () => {
    expect(CSS).toContain('--color-destructive-foreground: var(--destructive-foreground);')
  })
})

describe('reduced motion', () => {
  const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'))

  it('keeps dialogs from zooming or sliding, and stops the spinner', () => {
    expect(block).toContain("[data-slot='dialog-content']")
    expect(block).toContain("[data-slot='alert-dialog-content']")
    expect(block).toMatch(/--tw-enter-scale: 1 !important/)
    expect(block).toMatch(/--tw-enter-translate-y: 0 !important/)
    expect(block).toMatch(/\[data-slot='spinner'\] \{\s*animation: none;/)
  })
})
