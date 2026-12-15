/**
 * Export filenames (B2 PLAN.md §8.1, §17 AM15, BAK-01). Safe on Windows, macOS and iOS Files:
 * no reserved characters or names, no leading or trailing dots, never empty, never too long.
 */
const FORBIDDEN = /[<>:"/\\|?*\p{Cc}]/gu
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
const MAX_UNITS = 100

/** Cuts to `max` UTF-16 units without splitting a surrogate pair. */
function cut(text: string, max: number): string {
  let out = ''
  for (const char of text) {
    if (out.length + char.length > max) break
    out += char
  }
  return out
}

export function sanitizeFilename(base: string, fallback: string): string {
  let name = base.normalize('NFC').replace(FORBIDDEN, '').replace(/\s+/g, ' ')
  name = name.replace(/^[\s.]+|[\s.]+$/g, '')
  name = cut(name, MAX_UNITS).replace(/[\s.]+$/g, '')
  if (name === '') name = fallback
  // `CON`, and `CON.live` too: Windows reserves the part before the first dot (AM15).
  const stem = name.split('.')[0] ?? name
  if (RESERVED.test(stem)) name = `${stem}_${name.slice(stem.length)}`
  // Repair only the derived path, before deduplication. Manifest metadata stays verbatim.
  return name.replace(/\p{Cs}/gu, '\uFFFD')
}

/** The base name for an arrangement: its song title, plus its name when the song has several. */
export function arrangementBase(title: string, arrangement: string, several: boolean): string {
  return several ? `${title} - ${arrangement}` : title
}

/** Deduplicates names in one batch, ignoring case: `Luz`, `Luz (2)`, `Luz (3)`. */
export function uniqueNames(names: readonly string[], extension: string): string[] {
  const seen = new Set<string>()
  return names.map((name) => {
    let candidate = `${name}${extension}`
    for (let n = 2; seen.has(candidate.toLowerCase()); n += 1)
      candidate = `${name} (${n})${extension}`
    seen.add(candidate.toLowerCase())
    return candidate
  })
}
