import type { CopyKey } from '@/copy/en'
import { INSTRUMENTS, type InstrumentId } from '@/music/light'

export const INSTRUMENT_LABELS: Readonly<Record<InstrumentId, CopyKey>> = {
  guitar: 'instrument.guitar',
  ukulele: 'instrument.ukulele',
  bass: 'instrument.bass',
  piano: 'instrument.piano',
}

export interface InstrumentOption {
  readonly value: InstrumentId
  readonly labelKey: CopyKey
}

export const INSTRUMENT_OPTIONS: readonly InstrumentOption[] = INSTRUMENTS.map((value) => ({
  value,
  labelKey: INSTRUMENT_LABELS[value],
}))
