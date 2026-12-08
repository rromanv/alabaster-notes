/** Pure Gregorian calendar date check for `YYYY-MM-DD` (runtime-neutral, zero Date.parse quirks). */
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const MONTH_DAYS = [0, 31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const

export function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

export function isRealCalendarDate(value: string): boolean {
  const match = ISO_DATE_RE.exec(value)
  if (match === null) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1) return false
  const maxDay = month === 2 && isLeapYear(year) ? 29 : (MONTH_DAYS[month] ?? 0)
  return day <= maxDay
}
