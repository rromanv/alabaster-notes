import type { CopyKey } from '@/copy'

export const PEDAL_ACTIONS = [
  'pageDown',
  'pageUp',
  'nextSong',
  'prevSong',
  'toggleAutoScroll',
  'nextSection',
  'prevSection',
] as const

export type PedalAction = (typeof PEDAL_ACTIONS)[number]

export type PedalBindings = Readonly<Record<PedalAction, string | null>>

export const DEFAULT_PEDAL_BINDINGS: PedalBindings = {
  pageDown: 'PageDown',
  pageUp: 'PageUp',
  nextSong: 'ArrowRight',
  prevSong: 'ArrowLeft',
  toggleAutoScroll: null,
  nextSection: null,
  prevSection: null,
}

export type PedalPresetId = 'standard' | 'arrowsVertical' | 'twoButtonArrows'

export const PEDAL_PRESETS: Readonly<Record<PedalPresetId, PedalBindings>> = {
  standard: DEFAULT_PEDAL_BINDINGS,
  arrowsVertical: {
    pageDown: 'ArrowDown',
    pageUp: 'ArrowUp',
    nextSong: 'ArrowRight',
    prevSong: 'ArrowLeft',
    toggleAutoScroll: null,
    nextSection: null,
    prevSection: null,
  },
  twoButtonArrows: {
    pageDown: 'ArrowRight',
    pageUp: 'ArrowLeft',
    nextSong: null,
    prevSong: null,
    toggleAutoScroll: null,
    nextSection: null,
    prevSection: null,
  },
}

const DISALLOWED_KEYS = new Set([
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'AltGraph',
  'CapsLock',
  'NumLock',
  'ScrollLock',
  'Fn',
  'FnLock',
  'Dead',
  'Process',
  'Escape',
  'Tab',
  'Unidentified',
])

export const PEDAL_KEY_COPY_KEYS: Readonly<Record<string, CopyKey>> = {
  PageDown: 'pedal.key.pageDown',
  PageUp: 'pedal.key.pageUp',
  ArrowDown: 'pedal.key.arrowDown',
  ArrowUp: 'pedal.key.arrowUp',
  ArrowRight: 'pedal.key.arrowRight',
  ArrowLeft: 'pedal.key.arrowLeft',
  Space: 'pedal.key.space',
  Enter: 'pedal.key.enter',
  Home: 'pedal.key.home',
  End: 'pedal.key.end',
  Backspace: 'pedal.key.backspace',
  Delete: 'pedal.key.delete',
}

const KEY_LABELS: Readonly<Record<string, string>> = {
  PageDown: 'Page Down',
  PageUp: 'Page Up',
  ArrowDown: 'Down Arrow',
  ArrowUp: 'Up Arrow',
  ArrowRight: 'Right Arrow',
  ArrowLeft: 'Left Arrow',
  Space: 'Space',
  Enter: 'Enter',
  Home: 'Home',
  End: 'End',
  Backspace: 'Backspace',
  Delete: 'Delete',
}

/** Returns the localized copy key for a known normalized pedal key, or `null`. */
export function pedalKeyCopyKey(key: string): CopyKey | null {
  return PEDAL_KEY_COPY_KEYS[key] ?? null
}

/** Normalizes a stored or event key token into a canonical bindable identifier, or `null`. */
export function normalizeStoredPedalKey(raw: string): string | null {
  if (raw === ' ' || raw === 'Spacebar' || raw === 'Space') return 'Space'
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed.length > 32 || DISALLOWED_KEYS.has(trimmed)) return null
  if (/^[a-zA-Z]$/.test(trimmed)) return trimmed.toLowerCase()
  return trimmed
}

/** Normalizes a DOM keyboard event (preferring `event.key` for iPadOS HID compatibility). */
export function normalizePedalKey(event: Pick<KeyboardEvent, 'key' | 'code'>): string | null {
  const key = event.key
  if (key !== '' && key !== 'Unidentified') {
    return normalizeStoredPedalKey(key)
  }
  if (event.code !== '' && event.code !== 'Unidentified') {
    return normalizeStoredPedalKey(event.code)
  }
  return null
}

/** Human-friendly display label for a normalized pedal key. */
export function formatPedalKey(key: string): string {
  const known = KEY_LABELS[key]
  if (known !== undefined) return known
  if (/^[a-z]$/.test(key)) return key.toUpperCase()
  return key
}

/**
 * Merges a partial binding map onto defaults and clears duplicate keys in action priority order
 * so two actions never compete for the same pedal trigger.
 */
export function deduplicatePedalBindings(
  partial: Partial<Record<PedalAction, string | null>>,
): PedalBindings {
  const seen = new Set<string>()
  const out: Record<PedalAction, string | null> = { ...DEFAULT_PEDAL_BINDINGS }
  for (const action of PEDAL_ACTIONS) {
    const raw = Object.hasOwn(partial, action) ? partial[action] : DEFAULT_PEDAL_BINDINGS[action]
    const normalized = raw === null || raw === undefined ? null : normalizeStoredPedalKey(raw)
    if (normalized !== null && !seen.has(normalized)) {
      seen.add(normalized)
      out[action] = normalized
    } else {
      out[action] = null
    }
  }
  return out
}

/** Assigns `key` (or `null` to clear) to `action`, clearing any previous owner of that key. */
export function bindPedalKey(
  current: PedalBindings,
  action: PedalAction,
  key: string | null,
): { readonly next: PedalBindings; readonly clearedAction: PedalAction | null } {
  const normalized = key === null ? null : normalizeStoredPedalKey(key)
  let clearedAction: PedalAction | null = null
  const next: Record<PedalAction, string | null> = { ...current }
  if (normalized !== null) {
    for (const candidate of PEDAL_ACTIONS) {
      if (candidate !== action && next[candidate] === normalized) {
        next[candidate] = null
        clearedAction = candidate
      }
    }
  }
  next[action] = normalized
  return { next, clearedAction }
}

/** Resolves the bound action for a normalized pedal key, or `null` if unbound. */
export function actionForPedalKey(bindings: PedalBindings, key: string): PedalAction | null {
  for (const action of PEDAL_ACTIONS) {
    if (bindings[action] === key) return action
  }
  return null
}

/** Returns the matching preset ID if `bindings` matches one exactly, or `null` for custom. */
export function activePedalPreset(bindings: PedalBindings): PedalPresetId | null {
  const ids: readonly PedalPresetId[] = ['standard', 'arrowsVertical', 'twoButtonArrows']
  for (const id of ids) {
    const preset = PEDAL_PRESETS[id]
    if (PEDAL_ACTIONS.every((action) => bindings[action] === preset[action])) {
      return id
    }
  }
  return null
}
