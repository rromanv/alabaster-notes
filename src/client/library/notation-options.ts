import { t, type CopyKey } from '@/copy/en'
import { NOTATION_SYSTEMS, type NotationSystem } from '@/music/light'

export const NOTATION_LABELS: Readonly<Record<NotationSystem, CopyKey>> = {
  english: 'notation.english',
  solfege: 'notation.solfege',
  german: 'notation.german',
  nashville: 'notation.nashville',
  roman: 'notation.roman',
}

export interface NotationOption {
  readonly value: NotationSystem
  readonly labelKey: CopyKey
}

export const NOTATION_OPTIONS: readonly NotationOption[] = NOTATION_SYSTEMS.map((value) => ({
  value,
  labelKey: NOTATION_LABELS[value],
}))

export function notationShortName(notation: NotationSystem): string {
  if (notation === 'roman') return t('notation.short.roman')
  return t('notation.short.nashville')
}
