const MAX_DURATION_SECONDS = 86_399
const MIN_SEC_RE = /^(\d{1,3}):([0-5]\d)$/
const HOUR_MIN_SEC_RE = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/
const PLAIN_SECONDS_RE = /^(\d{1,5})$/

/**
 * Parses a ChordPro `{duration}` value (`M:SS`, `H:MM:SS`, or positive integer seconds) into
 * whole seconds in `1..86399`. Returns `null` for empty, zero, out-of-range, or invalid text.
 */
export function parseDurationSeconds(raw: string | null | undefined): number | null {
  if (raw === null || raw === undefined) return null
  const text = raw.trim()
  if (text === '') return null

  let seconds: number | null = null
  const hm = HOUR_MIN_SEC_RE.exec(text)
  if (hm !== null) {
    seconds = Number(hm[1]) * 3600 + Number(hm[2]) * 60 + Number(hm[3])
  } else {
    const ms = MIN_SEC_RE.exec(text)
    if (ms !== null) {
      seconds = Number(ms[1]) * 60 + Number(ms[2])
    } else {
      const plain = PLAIN_SECONDS_RE.exec(text)
      if (plain !== null) seconds = Number(plain[1])
    }
  }

  if (
    seconds === null ||
    !Number.isFinite(seconds) ||
    seconds < 1 ||
    seconds > MAX_DURATION_SECONDS
  ) {
    return null
  }
  return seconds
}

/** Formats positive whole seconds as `M:SS` under one hour, or `H:MM:SS` at one hour and above. */
export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds))
  const hours = Math.floor(safe / 3600)
  const minutes = Math.floor((safe % 3600) / 60)
  const seconds = safe % 60
  const ss = String(seconds).padStart(2, '0')
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, '0')}:${ss}`
  }
  return `${minutes}:${ss}`
}
