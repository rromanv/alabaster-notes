/**
 * Chord label spacing (B3 PLAN.md §3.5). Anchors are zero-width; a label sits above its anchor.
 * Space goes before an anchor only where its label would overlap the previous label on the same
 * row, and after the last anchor on a row only where its label would run past the line box, so
 * lines wrap instead of overflowing. Pure: the measurements come from the caller.
 */
export interface Anchor {
  /** The anchor's x, before any spacing. */
  readonly x: number
  /** The row's top, to tell rows apart. */
  readonly top: number
  readonly labelWidth: number
}

export interface Spacing {
  readonly before: readonly number[]
  readonly after: readonly number[]
}

export const LABEL_GAP = 4
const SAME_ROW = 2

export function spacingFor(
  anchors: readonly Anchor[],
  lineRight: number,
  gap = LABEL_GAP,
): Spacing {
  const before = anchors.map(() => 0)
  const after = anchors.map(() => 0)
  let shift = 0
  let rowTop: number | null = null
  let previousRight: number | null = null
  anchors.forEach((anchor, index) => {
    if (rowTop === null || Math.abs(anchor.top - rowTop) > SAME_ROW) {
      rowTop = anchor.top
      shift = 0
      previousRight = null
    }
    const x = anchor.x + shift
    if (previousRight !== null && x < previousRight + gap) {
      before[index] = previousRight + gap - x
      shift += before[index] ?? 0
    }
    const right = anchor.x + shift + anchor.labelWidth
    previousRight = right
    const next = anchors[index + 1]
    const lastOnRow = next === undefined || Math.abs(next.top - anchor.top) > SAME_ROW
    if (lastOnRow && right > lineRight) after[index] = right - lineRight
  })
  return { before, after }
}

/** Measures and spaces every chord in `root`: one read pass, then one write pass. */
export function spaceChords(root: HTMLElement): void {
  const lines = [...root.querySelectorAll<HTMLElement>('.ce-lyric')]
  const work = lines.map((line) => {
    const chords = [...line.querySelectorAll<HTMLElement>('.ce-chord')]
    for (const chord of chords) {
      chord.style.marginLeft = ''
      chord.style.marginRight = ''
    }
    return { line, chords }
  })
  const measured = work.map(({ line, chords }) => ({
    chords,
    right: line.getBoundingClientRect().right,
    anchors: chords.map((chord) => {
      const box = chord.getBoundingClientRect()
      const label = chord.querySelector<HTMLElement>('.ce-chord-label')
      return { x: box.left, top: box.top, labelWidth: label?.getBoundingClientRect().width ?? 0 }
    }),
  }))
  for (const { chords, right, anchors } of measured) {
    const { before, after } = spacingFor(anchors, right)
    chords.forEach((chord, index) => {
      const left = before[index] ?? 0
      const trailing = after[index] ?? 0
      if (left > 0) chord.style.marginLeft = `${left}px`
      if (trailing > 0) chord.style.marginRight = `${trailing}px`
    })
  }
}
