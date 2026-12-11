import type { ResolvedSetlistEntry } from '@/db/library/live'
import {
  formatKeyLabelInNotation,
  isKeyValue,
  KEY_VALUE,
  parseTempoBpm,
  readHeader,
  type NotationSystem,
} from '@/music/light'
import { missingArrangementName } from '@/setlists/use-setlists'

export interface NextUpInfo {
  readonly entryId: string
  readonly title: string
  readonly effectiveKey: string | null
  readonly effectiveCapo: number
  readonly tempo: string | null
  readonly tempoIsBpm: boolean
  readonly cue: string | null
  readonly status: ResolvedSetlistEntry['status']
}

const CHROMA_BY_LETTER: Readonly<Record<string, number>> = {
  C: 0,
  D: 2,
  E: 4,
  F: 5,
  G: 7,
  A: 9,
  B: 11,
}
const MAJOR_LABELS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'] as const
const MINOR_LABELS = [
  'Cm',
  'C#m',
  'Dm',
  'Ebm',
  'Em',
  'Fm',
  'F#m',
  'Gm',
  'G#m',
  'Am',
  'Bbm',
  'Bm',
] as const

interface LightKey {
  readonly tonic: string
  readonly mode: 'major' | 'minor'
  readonly chroma: number
}

function parseLightKey(raw: string | null): LightKey | null {
  if (raw === null) return null
  const trimmed = raw.trim()
  if (!isKeyValue(trimmed)) return null
  const match = KEY_VALUE.exec(trimmed)
  if (match === null) return null
  const rawTonic = (match[1] ?? '').replaceAll('♯', '#').replaceAll('♭', 'b')
  const suffix = (match[2] ?? '').trim().toLowerCase()
  const mode: 'major' | 'minor' =
    suffix === 'm' || suffix === 'min' || suffix === 'minor' || suffix === '-' ? 'minor' : 'major'
  const base = CHROMA_BY_LETTER[rawTonic[0] ?? 'C'] ?? 0
  let offset = 0
  for (const ch of rawTonic.slice(1)) {
    if (ch === '#') offset += 1
    else if (ch === 'b') offset -= 1
  }
  const chroma = (((base + offset) % 12) + 12) % 12
  return { tonic: rawTonic, mode, chroma }
}

function formatLightKey(key: LightKey): string {
  return key.mode === 'minor' ? `${key.tonic}m` : key.tonic
}

/**
 * Resolves the effective sounding key for a setlist entry using `@/music/light` alone, matching
 * `resolvePerformanceDisplay` (ignoring overrides on keyless/unparseable charts and preserving the
 * chart's mode on mode mismatch).
 */
export function resolveNextUpKey(
  chartKeyRaw: string | null,
  overrideRaw: string | null,
): string | null {
  const opening = parseLightKey(chartKeyRaw)
  if (opening === null) return null
  const wanted = parseLightKey(overrideRaw)
  if (wanted === null) return formatLightKey(opening)
  if (wanted.mode === opening.mode) return formatLightKey(wanted)
  const delta = (((wanted.chroma - opening.chroma) % 12) + 12) % 12
  const targetChroma = (opening.chroma + delta) % 12
  return opening.mode === 'minor'
    ? (MINOR_LABELS[targetChroma] ?? formatLightKey(opening))
    : (MAJOR_LABELS[targetChroma] ?? formatLightKey(opening))
}

/** Builds metadata for the Performance Mode "Next up" footer from the next setlist entry. */
export function buildNextUpInfo(
  nextEntry: ResolvedSetlistEntry | null,
  options: {
    readonly capoApplicable: boolean
    readonly fallbackArrangementName: string
    readonly notation?: NotationSystem
  },
): NextUpInfo | null {
  if (nextEntry === null) return null
  const title =
    nextEntry.song?.title ??
    nextEntry.entry.songTitle ??
    missingArrangementName(nextEntry, options.fallbackArrangementName)
  const header =
    nextEntry.status === 'missing' || nextEntry.arrangement === null
      ? null
      : readHeader(nextEntry.arrangement.source)
  const rawEffectiveKey =
    header === null ? null : resolveNextUpKey(header.key, nextEntry.entry.keyOverride)
  const effectiveKey =
    rawEffectiveKey === null
      ? null
      : formatKeyLabelInNotation(rawEffectiveKey, options.notation ?? 'english')
  const rawCapo = options.capoApplicable ? (nextEntry.entry.capoOverride ?? 0) : 0
  const effectiveCapo = Math.min(11, Math.max(0, rawCapo))
  const rawTempo = header?.tempo?.trim() || null
  const parsedBpm = parseTempoBpm(rawTempo)
  const tempo = parsedBpm !== null ? String(parsedBpm) : rawTempo
  const tempoIsBpm = parsedBpm !== null
  const cue = nextEntry.entry.notes?.trim() || null

  return {
    entryId: nextEntry.entry.id,
    title,
    effectiveKey,
    effectiveCapo,
    tempo,
    tempoIsBpm,
    cue,
    status: nextEntry.status,
  }
}
