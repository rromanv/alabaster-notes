import { t } from '@/copy/en'
import { textFile, type PreparedFile } from '@/export/download'
import { sanitizeFilename } from '@/export/filename'

/**
 * Export a Copy from the editor (B3 PLAN.md §9.2, §18 AM11): the text on screen, exactly, in a
 * file named for the song the way B2 names exports.
 */
export function chartCopy(title: string, text: string): PreparedFile {
  return textFile(`${sanitizeFilename(title, t('name.untitled'))}.chordpro`, text)
}
