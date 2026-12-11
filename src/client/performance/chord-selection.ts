import type {
  BassDiagram,
  ChordSymbol,
  CustomChordDefinition,
  DisplayChord,
  GuitarDiagram,
  InstrumentAdapter,
  MusicKey,
  NotationFormatResult,
  NotationSystem,
  PianoDiagram,
  UkuleleDiagram,
  Unavailable,
} from '@/music'

export interface ChordDiagramSelection {
  readonly anchor: HTMLElement
  /** Chord label as shown on the chart (shape when capo > 0, in active notation). */
  readonly displayText: string
  /** Sounding chord formatted in the active notation system (for non-capo tabs). */
  readonly soundingDisplayText: string | null
  /** Canonical English sounding chord name (for subtitle when notation/capo differs). */
  readonly soundingText: string | null
  readonly notation: NotationSystem
  readonly capo: number
  readonly guitarDiagram: GuitarDiagram | Unavailable
  readonly ukuleleDiagram: UkuleleDiagram | Unavailable
  readonly bassDiagram: BassDiagram | Unavailable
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
  readonly ukulele: InstrumentAdapter<UkuleleDiagram>
  readonly bass: InstrumentAdapter<BassDiagram>
  readonly piano: InstrumentAdapter<PianoDiagram>
}

export interface ChordSelectionOptions {
  readonly notation?: NotationSystem
  readonly customChords?: readonly CustomChordDefinition[]
}

const NOT_A_CHORD: Unavailable = { status: 'unavailable', reason: 'notAChord' }

/** Builds chord diagram projections across all instruments from a lazily loaded `@/music` module. */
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
  const ukuleleDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.ukulele.diagram(sounding, { capo, regionKey: mark.regionKey })
  const bassDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.bass.diagram(sounding, { capo: 0, regionKey: mark.regionKey })
  const pianoDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.piano.diagram(sounding, { capo: 0, regionKey: mark.regionKey })
  return {
    anchor,
    displayText: mark.text,
    soundingDisplayText,
    soundingText,
    notation,
    capo,
    guitarDiagram,
    ukuleleDiagram,
    bassDiagram,
    pianoDiagram,
  }
}
