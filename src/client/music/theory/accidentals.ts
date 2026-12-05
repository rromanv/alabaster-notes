import type { AccidentalStyle } from '../types'

/** `♯`/`♭` → `#`/`b`, for Tonal, which reads ASCII only (PLAN.md §4.1). */
export function toAscii(text: string): string {
  return text.replaceAll('♯', '#').replaceAll('♭', 'b')
}

/** The style a token was written in: unicode if it used `♯` or `♭` anywhere. */
export function styleOf(text: string): AccidentalStyle {
  return /[♯♭]/.test(text) ? 'unicode' : 'ascii'
}

/** An ASCII note name in the given style (PLAN.md §4.2). Only accidentals change. */
export function inStyle(note: string, style: AccidentalStyle): string {
  if (style === 'ascii' || note.length < 2) return note
  return note.charAt(0) + note.slice(1).replaceAll('#', '♯').replaceAll('b', '♭')
}
