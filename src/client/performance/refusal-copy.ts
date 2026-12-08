import type { CopyKey } from '@/copy/en'
import type { TransposeSourceRefusal } from '@/music'

/** Exhaustive plainspoken copy mapping for `transposeSource` refusals (C1 PLAN.md §4). */
export const TRANSPOSE_REFUSAL_COPY = {
  unreadable: 'perform.saveRefused.unreadable',
  unclosedBlock: 'perform.saveRefused.unclosedBlock',
  ambiguousChord: 'perform.saveRefused.ambiguousChord',
  transposeInstruction: 'perform.saveRefused.transposeInstruction',
  chordGrid: 'perform.saveRefused.chordGrid',
  conditionalKey: 'perform.saveRefused.conditionalKey',
  invalidKey: 'perform.saveRefused.invalidKey',
  noKey: 'perform.saveRefused.noKey',
  modeMismatch: 'perform.saveRefused.modeMismatch',
} as const satisfies Record<TransposeSourceRefusal, CopyKey>
