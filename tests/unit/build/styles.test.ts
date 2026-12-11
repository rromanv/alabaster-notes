import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

/** Theme tokens, Performance Mode parity, print paper-ink contract, and motion rules (MR F15/F17, E0, E3). */
const CSS = readFileSync(
  fileURLToPath(new URL('../../../src/client/styles/main.css', import.meta.url)),
  'utf8',
)
const PRINT_CSS = readFileSync(
  fileURLToPath(new URL('../../../src/client/styles/print.css', import.meta.url)),
  'utf8',
)

interface Oklch {
  readonly l: number
  readonly c: number
  readonly h: number
}

interface Oklab {
  readonly l: number
  readonly a: number
  readonly b: number
}

function oklchToOklab({ l, c, h }: Oklch): Oklab {
  const rad = (h * Math.PI) / 180
  return { l, a: c * Math.cos(rad), b: c * Math.sin(rad) }
}

/** OKLab → relative luminance (WCAG 2), through linear sRGB. */
function oklabLuminance({ l, a, b }: Oklab): number {
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const clamp = (v: number) => Math.min(1, Math.max(0, v))
  const r = clamp(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_)
  const g = clamp(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_)
  const bl = clamp(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_)
  return 0.2126 * r + 0.7152 * g + 0.0722 * bl
}

function mixOklab(first: Oklab, weight: number, second: Oklab): Oklab {
  const w = weight / 100
  return {
    l: first.l * w + second.l * (1 - w),
    a: first.a * w + second.a * (1 - w),
    b: first.b * w + second.b * (1 - w),
  }
}

function contrast(a: Oklab, b: Oklab): number {
  const la = oklabLuminance(a)
  const lb = oklabLuminance(b)
  const [hi, lo] = la > lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

function rawDecl(block: string, name: string): string {
  const match = new RegExp(`--${name}:\\s*([^;]+);`).exec(block)
  if (match?.[1] === undefined) throw new Error(`--${name} not found`)
  return match[1].trim()
}

function oklchToken(block: string, name: string): Oklch {
  const raw = rawDecl(block, name)
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(raw)
  if (match === null) {
    throw new Error(`--${name} must be literal 3-number oklch(L C H), got "${raw}"`)
  }
  return { l: Number(match[1]), c: Number(match[2]), h: Number(match[3]) }
}

function resolveOklab(block: string, name: string): Oklab {
  const raw = rawDecl(block, name)
  const lit = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(raw)
  if (lit !== null) {
    return oklchToOklab({ l: Number(lit[1]), c: Number(lit[2]), h: Number(lit[3]) })
  }
  const mix = /^color-mix\(in oklab, var\(--([\w-]+)\) ([\d.]+)%, var\(--([\w-]+)\)\)$/.exec(raw)
  if (mix?.[1] !== undefined && mix[3] !== undefined) {
    const first = resolveOklab(block, mix[1])
    const pct = Number(mix[2])
    const second = resolveOklab(block, mix[3])
    return mixOklab(first, pct, second)
  }
  throw new Error(`--${name} has unsupported token expression: "${raw}"`)
}

function sliceBetweenIn(source: string, startMarker: string, endMarker?: string): string {
  const start = source.indexOf(startMarker)
  if (start === -1) throw new Error(`Marker not found: ${startMarker}`)
  if (endMarker === undefined) return source.slice(start)
  const end = source.indexOf(endMarker, start + startMarker.length)
  if (end === -1) throw new Error(`End marker not found after ${startMarker}: ${endMarker}`)
  return source.slice(start, end)
}

function sliceBetween(startMarker: string, endMarker?: string): string {
  return sliceBetweenIn(CSS, startMarker, endMarker)
}

const light = sliceBetween(
  ':root {',
  "@media (prefers-color-scheme: dark) {\n  :root:where(:not([data-theme='light'])) {",
)
const dark = sliceBetween(
  "@media (prefers-color-scheme: dark) {\n  :root:where(:not([data-theme='light'])) {",
  "html[data-theme='light']",
)
const appDark = sliceBetween("html[data-theme='dark'] {", '@theme inline')
const perfLight = sliceBetween("html[data-perf-theme='light'] {", "html[data-perf-theme='dark']")
const perfDark = sliceBetween(
  "html[data-perf-theme='dark'] {",
  "html[data-perf-contrast='high'][data-perf-theme='light']",
)
const perfHighLight = sliceBetween(
  "html[data-perf-contrast='high'][data-perf-theme='light'],",
  "@media (prefers-color-scheme: dark) {\n  html[data-perf-contrast='high'][data-perf-theme='system']",
)
const perfHighSystemDark = sliceBetween(
  "@media (prefers-color-scheme: dark) {\n  html[data-perf-contrast='high'][data-perf-theme='system']:where(:not([data-theme='light'])) {",
  "html[data-perf-contrast='high'][data-perf-theme='dark']",
)
const perfHighDark = sliceBetween(
  "html[data-perf-contrast='high'][data-perf-theme='dark'],",
  "[data-perf-font='14']",
)
const printPaper = sliceBetweenIn(PRINT_CSS, '[data-print-paper] {', '/* Stage Floor Sheet')
const printMediaBody = sliceBetweenIn(
  PRINT_CSS,
  'body,\n  [data-print-paper] {',
  '/* Hide Performance Mode',
)

const ALL_NINE_CONTEXTS: ReadonlyArray<readonly [string, string]> = [
  ['light (:root)', light],
  ['dark (@media)', dark],
  ['app dark ([data-theme="dark"])', appDark],
  ['perf light', perfLight],
  ['perf dark', perfDark],
  ['perf high-contrast light/system', perfHighLight],
  ['perf high-contrast system dark', perfHighSystemDark],
  ['perf high-contrast dark', perfHighDark],
  ['print paper-ink ([data-print-paper])', printPaper],
]

const SHARED_BASE_TOKENS = [
  'background',
  'foreground',
  'card',
  'card-foreground',
  'popover',
  'popover-foreground',
  'raised',
  'primary',
  'primary-foreground',
  'secondary',
  'secondary-foreground',
  'muted',
  'muted-foreground',
  'accent',
  'accent-foreground',
  'chord',
  'key-pill',
  'key-pill-fg',
  'bridge',
  'bridge-text',
  'star-fill',
  'star-stroke',
  'section-chorus-bg',
  'section-chorus-fg',
  'section-chorus-surface',
  'section-chorus-border',
  'section-bridge-bg',
  'section-bridge-fg',
  'section-bridge-surface',
  'section-bridge-border',
  'section-verse-bg',
  'section-verse-fg',
  'destructive',
  'destructive-foreground',
  'border',
  'input',
  'ring',
  'perf-chord-default',
  'perf-chord-accent',
  'perf-chord-contrast',
] as const

describe('theme tokens (Hybrid Integrated Accent Bridge + app dark + all 7 Performance contexts)', () => {
  it('never uses polar color-mix(in oklch, ...) that shifts white tints toward pink', () => {
    expect(CSS).not.toContain('color-mix(in oklch')
  })

  it('scopes prefers-color-scheme dark queries with :where() and binds Tailwind dark: variant to data-theme', () => {
    expect(CSS).toContain('@custom-variant dark')
    expect(CSS).toContain(":root:where(:not([data-theme='light']))")
    expect(CSS).toContain(
      "html[data-perf-contrast='high'][data-perf-theme='system']:where(:not([data-theme='light']))",
    )
  })

  it.each(ALL_NINE_CONTEXTS)('meets WCAG 2.2 AA contrast across %s', (_label, block) => {
    const bg = resolveOklab(block, 'background')
    const card = resolveOklab(block, 'card')
    const raised = resolveOklab(block, 'raised')
    const fg = resolveOklab(block, 'foreground')
    const mutedFg = resolveOklab(block, 'muted-foreground')
    const primary = resolveOklab(block, 'primary')
    const primaryFg = resolveOklab(block, 'primary-foreground')
    const destructive = resolveOklab(block, 'destructive')
    const destructiveFg = resolveOklab(block, 'destructive-foreground')
    const ring = resolveOklab(block, 'ring')
    const chord = resolveOklab(block, 'chord')
    const keyPill = resolveOklab(block, 'key-pill')
    const keyPillFg = resolveOklab(block, 'key-pill-fg')
    const bridgeText = resolveOklab(block, 'bridge-text')
    const starStroke = resolveOklab(block, 'star-stroke')
    const chorusBg = resolveOklab(block, 'section-chorus-bg')
    const chorusFg = resolveOklab(block, 'section-chorus-fg')
    const chorusSurface = resolveOklab(block, 'section-chorus-surface')
    const bridgeBg = resolveOklab(block, 'section-bridge-bg')
    const bridgeFg = resolveOklab(block, 'section-bridge-fg')
    const bridgeSurface = resolveOklab(block, 'section-bridge-surface')
    const verseBg = resolveOklab(block, 'section-verse-bg')
    const verseFg = resolveOklab(block, 'section-verse-fg')

    expect(contrast(fg, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(fg, card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(fg, raised)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(fg, chorusSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(fg, bridgeSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(mutedFg, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(mutedFg, card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(mutedFg, raised)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(mutedFg, chorusSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(mutedFg, bridgeSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(primaryFg, primary)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(primary, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(primary, raised)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(destructiveFg, destructive)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(destructive, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(destructive, card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(ring, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(chord, card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(chord, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(chord, raised)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(chord, chorusSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(chord, bridgeSurface)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(keyPillFg, keyPill)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(bridgeText, card)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(bridgeText, bg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(bridgeText, raised)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(starStroke, card)).toBeGreaterThanOrEqual(3.0)
    expect(contrast(starStroke, raised)).toBeGreaterThanOrEqual(3.0)
    expect(contrast(chorusFg, chorusBg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(bridgeFg, bridgeBg)).toBeGreaterThanOrEqual(4.5)
    expect(contrast(verseFg, verseBg)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(ALL_NINE_CONTEXTS)(
    'keeps Neutral, Warm, and High-contrast Performance chord colors distinct and >= 4.5:1 in %s',
    (_label, block) => {
      const bg = resolveOklab(block, 'background')
      const card = resolveOklab(block, 'card')
      const chorusSurface = resolveOklab(block, 'section-chorus-surface')
      const bridgeSurface = resolveOklab(block, 'section-bridge-surface')
      const def = oklchToken(block, 'perf-chord-default')
      const warm = oklchToken(block, 'perf-chord-accent')
      const hi = oklchToken(block, 'perf-chord-contrast')

      expect(def.c).toBeLessThanOrEqual(0.02)
      expect(warm.c).toBeGreaterThanOrEqual(0.1)
      expect(hi.c).toBeGreaterThanOrEqual(0.1)
      expect(rawDecl(block, 'perf-chord-default')).not.toBe(rawDecl(block, 'perf-chord-accent'))
      expect(rawDecl(block, 'perf-chord-accent')).not.toBe(rawDecl(block, 'perf-chord-contrast'))
      expect(rawDecl(block, 'perf-chord-default')).not.toBe(rawDecl(block, 'perf-chord-contrast'))

      for (const token of [def, warm, hi]) {
        const lab = oklchToOklab(token)
        expect(contrast(lab, card)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(lab, bg)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(lab, chorusSurface)).toBeGreaterThanOrEqual(4.5)
        expect(contrast(lab, bridgeSurface)).toBeGreaterThanOrEqual(4.5)
      }
    },
  )

  it('keeps Light key-pill foreground >= 4.5:1 even over a raised surface tint', () => {
    const keyPillOnRaised = mixOklab(
      resolveOklab(light, 'chord'),
      10,
      resolveOklab(light, 'raised'),
    )
    expect(contrast(resolveOklab(light, 'key-pill-fg'), keyPillOnRaised)).toBeGreaterThanOrEqual(
      4.5,
    )
  })

  it('keeps App Dark, Performance Light/Dark, High-Contrast System Dark, and Print Paper tokens aligned', () => {
    expect(oklchToken(perfHighLight, 'background').l).toBeGreaterThan(0.95)
    expect(oklchToken(perfHighSystemDark, 'background').l).toBeLessThan(0.15)
    for (const name of SHARED_BASE_TOKENS) {
      expect(rawDecl(appDark, name)).toBe(rawDecl(dark, name))
      expect(rawDecl(perfLight, name)).toBe(rawDecl(light, name))
      expect(rawDecl(perfDark, name)).toBe(rawDecl(dark, name))
      expect(rawDecl(perfHighSystemDark, name)).toBe(rawDecl(perfHighDark, name))
      // Every paper-ink token must be a plain 3-number oklch literal (no inherited color-mix).
      expect(oklchToken(printPaper, name)).toBeDefined()
      expect(rawDecl(printMediaBody, name)).toBe(rawDecl(printPaper, name))
    }
  })

  it('maps every semantic token into Tailwind @theme inline', () => {
    const themeBlock = sliceBetween('@theme inline {', '@layer base')
    for (const mapped of [
      '--color-raised: var(--raised);',
      '--color-chord: var(--chord);',
      '--color-key-pill: var(--key-pill);',
      '--color-key-pill-fg: var(--key-pill-fg);',
      '--color-bridge: var(--bridge);',
      '--color-bridge-text: var(--bridge-text);',
      '--color-star-fill: var(--star-fill);',
      '--color-star-stroke: var(--star-stroke);',
      '--color-section-chorus-bg: var(--section-chorus-bg);',
      '--color-section-chorus-fg: var(--section-chorus-fg);',
      '--color-section-chorus-surface: var(--section-chorus-surface);',
      '--color-section-chorus-border: var(--section-chorus-border);',
      '--color-section-bridge-bg: var(--section-bridge-bg);',
      '--color-section-bridge-fg: var(--section-bridge-fg);',
      '--color-section-bridge-surface: var(--section-bridge-surface);',
      '--color-section-bridge-border: var(--section-bridge-border);',
      '--color-section-verse-bg: var(--section-verse-bg);',
      '--color-section-verse-fg: var(--section-verse-fg);',
      '--color-destructive-foreground: var(--destructive-foreground);',
    ]) {
      expect(themeBlock).toContain(mapped)
    }
  })

  it('suppresses programmatic focus outlines only on :focus and sets scroll-padding for bulk bar', () => {
    expect(CSS).toContain(":is(h1, h2, h3, main, [data-programmatic-focus])[tabindex='-1']:focus {")
    expect(CSS).not.toContain("[tabindex='-1']:focus-visible")
    expect(CSS).toContain("html:has([data-testid='bulk-action-bar'])")
    expect(CSS).toContain('scroll-padding-bottom:')
  })
})

describe('reduced motion', () => {
  const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'))

  it('keeps dialogs, menus, and popovers from zooming or sliding, and stops the spinner', () => {
    expect(block).toContain("[data-slot='dialog-content']")
    expect(block).toContain("[data-slot='alert-dialog-content']")
    expect(block).toContain("[data-slot='dropdown-menu-content']")
    expect(block).toContain("[data-slot='popover-content']")
    expect(block).toMatch(/--tw-enter-scale: 1 !important/)
    expect(block).toMatch(/--tw-enter-translate-y: 0 !important/)
    expect(block).toMatch(/\[data-slot='spinner'\] \{\s*animation: none;/)
  })
})
