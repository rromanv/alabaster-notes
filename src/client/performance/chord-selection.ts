import type {
  ChordSymbol,
  DisplayChord,
  GuitarDiagram,
  InstrumentAdapter,
  PianoDiagram,
  Unavailable,
} from '@/music'

export interface ChordDiagramSelection {
  readonly anchor: HTMLElement
  readonly displayText: string
  readonly soundingText: string | null
  readonly capo: number
  readonly guitarDiagram: GuitarDiagram | Unavailable
  readonly pianoDiagram: PianoDiagram | Unavailable
}

export interface DiagramMusicApi {
  readonly chordText: (chord: ChordSymbol, root: string, bass: string | null) => string
  readonly guitar: InstrumentAdapter<GuitarDiagram>
  readonly piano: InstrumentAdapter<PianoDiagram>
}

const NOT_A_CHORD: Unavailable = { status: 'unavailable', reason: 'notAChord' }

/** Builds guitar + piano diagram projections from a lazily loaded `@/music` module without static imports. */
export function buildChordDiagramSelection(
  music: DiagramMusicApi,
  mark: DisplayChord,
  anchor: HTMLElement,
  capo: number,
): ChordDiagramSelection {
  const sounding = mark.sounding
  const soundingText =
    sounding === null ? null : music.chordText(sounding, sounding.root, sounding.bass)
  const guitarDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.guitar.diagram(sounding, { capo, regionKey: mark.regionKey })
  const pianoDiagram =
    sounding === null
      ? NOT_A_CHORD
      : music.piano.diagram(sounding, { capo: 0, regionKey: mark.regionKey })
  return {
    anchor,
    displayText: mark.text,
    soundingText,
    capo,
    guitarDiagram,
    pianoDiagram,
  }
}
