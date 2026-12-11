import type {
  ChordSymbol,
  CustomChordDefinition,
  DisplayChord,
  GuitarDiagram,
  InstrumentAdapter,
  MusicKey,
  NotationFormatResult,
  NotationSystem,
  PianoDiagram,
  Unavailable,
} from '@/music'

export interface ChordDiagramSelection {
  readonly anchor: HTMLElement
  /** Chord label as shown on the chart (guitar shape when capo > 0, in active notation). */
  readonly displayText: string
  /** Sounding chord formatted in the active notation system (for Piano tab title). */
  readonly soundingDisplayText: string | null
  /** Canonical English sounding chord name (for subtitle when notation/capo differs). */
  readonly soundingText: string | null
  readonly capo: number
  readonly guitarDiagram: GuitarDiagram | Unavailable
  readonly pianoDiagram: PianoDiagram | Unavailable
}

export interface DiagramMusicApi {
  readonly chordText: (chord: ChordSymbol, root: string, bass: string | null) => string
  readonly formatChordInNotation?: (
    sounding: ChordSymbol,
    shape: ChordSymbol | null,
    regionKey: MusicKey | null,
    notation: NotationSystem,
    options?: { readonly unchanged?: boolean },
  ) => NotationFormatResult
  readonly guitar: InstrumentAdapter<GuitarDiagram>
  readonly piano: InstrumentAdapter<PianoDiagram>
}

export interface ChordSelectionOptions {
  readonly notation?: NotationSystem
  readonly customChords?: readonly CustomChordDefinition[]
}

const NOT_A_CHORD: Unavailable = { status: 'unavailable', reason: 'notAChord' }

/** Builds guitar + piano diagram projections from a lazily loaded `@/music` module without static imports. */
export function buildChordDiagramSelection(
  music: DiagramMusicApi,
  mark: DisplayChord,
  anchor: HTMLElement,
  capo: number,
  options: ChordSelectionOptions = {},
): ChordDiagramSelection {
  const sounding = mark.sounding
  const notation: NotationSystem = options.notation ?? 'english'
  const soundingText =
    sounding === null ? null : music.chordText(sounding, sounding.root, sounding.bass)
  const soundingDisplayText =
    sounding === null
      ? null
      : music.formatChordInNotation !== undefined
        ? music.formatChordInNotation(sounding, null, mark.regionKey, notation).text
        : soundingText
  const guitarDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.guitar.diagram(sounding, {
          capo,
          regionKey: mark.regionKey,
          ...(options.customChords === undefined ? {} : { customChords: options.customChords }),
        })
  const pianoDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.piano.diagram(sounding, { capo: 0, regionKey: mark.regionKey })
  return {
    anchor,
    displayText: mark.text,
    soundingDisplayText,
    soundingText,
    capo,
    guitarDiagram,
    pianoDiagram,
  }
}
