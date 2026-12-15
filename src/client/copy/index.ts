import { ref } from 'vue'

import { catalog as enCatalog, type CopyKey, type CopyParams } from './en.ts'
import { catalog as esCatalog } from './es.ts'
import { extractPlaceholders, formatTemplate } from './format-string.ts'
import { APP_LOCALES, isAppLocale, type AppLocale } from './locale.ts'

export { APP_LOCALES, isAppLocale }
export type { AppLocale, CopyKey, CopyParams }

const CATALOGS: Readonly<Record<AppLocale, Readonly<Record<CopyKey, string>>>> = {
  en: enCatalog,
  es: esCatalog,
}

/** Reactive active UI locale; read by `t()`, `format()`, and all locale formatters. */
export const currentLocale = ref<AppLocale>('en')

export function setActiveLocale(locale: AppLocale): void {
  currentLocale.value = locale
}

/**
 * Resolves the BCP 47 tag for `Intl.*` formatters: preserves the browser's regional tag only
 * when its primary language matches the active app language, otherwise pins `'en'` or `'es'`.
 */
export function resolveIntlLocale(locale: AppLocale = currentLocale.value): string {
  const browserLang = typeof navigator === 'undefined' ? '' : navigator.language.trim()
  if (browserLang !== '') {
    const primary = browserLang.split(/[-_]/)[0]?.toLowerCase()
    if (primary === locale) return browserLang
  }
  return locale
}

const numberFormats = new Map<string, Intl.NumberFormat>()
const dateFormats = new Map<string, Intl.DateTimeFormat>()
const dateTimeFormats = new Map<string, Intl.DateTimeFormat>()
const calendarDateFormats = new Map<string, Intl.DateTimeFormat>()
const pluralRulesCache = new Map<string, Intl.PluralRules>()
const collators = new Map<string, Intl.Collator>()

function getNumberFormat(
  intlLocale: string,
  options?: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = options === undefined ? intlLocale : `${intlLocale}:${JSON.stringify(options)}`
  let cached = numberFormats.get(key)
  if (cached === undefined) {
    cached = new Intl.NumberFormat(intlLocale, options)
    numberFormats.set(key, cached)
  }
  return cached
}

function getDateFormat(intlLocale: string): Intl.DateTimeFormat {
  let cached = dateFormats.get(intlLocale)
  if (cached === undefined) {
    cached = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium' })
    dateFormats.set(intlLocale, cached)
  }
  return cached
}

function getDateTimeFormat(intlLocale: string): Intl.DateTimeFormat {
  let cached = dateTimeFormats.get(intlLocale)
  if (cached === undefined) {
    cached = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeStyle: 'short' })
    dateTimeFormats.set(intlLocale, cached)
  }
  return cached
}

function getCalendarDateFormat(intlLocale: string): Intl.DateTimeFormat {
  let cached = calendarDateFormats.get(intlLocale)
  if (cached === undefined) {
    cached = new Intl.DateTimeFormat(intlLocale, { dateStyle: 'medium', timeZone: 'UTC' })
    calendarDateFormats.set(intlLocale, cached)
  }
  return cached
}

function getPluralRules(intlLocale: string): Intl.PluralRules {
  let cached = pluralRulesCache.get(intlLocale)
  if (cached === undefined) {
    cached = new Intl.PluralRules(intlLocale)
    pluralRulesCache.set(intlLocale, cached)
  }
  return cached
}

function getCollator(intlLocale: string): Intl.Collator {
  let cached = collators.get(intlLocale)
  if (cached === undefined) {
    cached = new Intl.Collator(intlLocale, { sensitivity: 'base', numeric: true })
    collators.set(intlLocale, cached)
  }
  return cached
}

export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  locale: AppLocale = currentLocale.value,
): string {
  return getNumberFormat(resolveIntlLocale(locale), options).format(value)
}

export function formatDate(value: Date | number, locale: AppLocale = currentLocale.value): string {
  return getDateFormat(resolveIntlLocale(locale)).format(
    typeof value === 'number' ? new Date(value) : value,
  )
}

export function formatDateTime(
  value: Date | number,
  locale: AppLocale = currentLocale.value,
): string {
  return getDateTimeFormat(resolveIntlLocale(locale)).format(
    typeof value === 'number' ? new Date(value) : value,
  )
}

const CALENDAR_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/

/** Formats a canonical `YYYY-MM-DD` calendar date in UTC to avoid local-timezone day shifts. */
export function formatCalendarDate(
  isoDate: string,
  locale: AppLocale = currentLocale.value,
): string {
  const match = CALENDAR_DATE_RE.exec(isoDate)
  if (match === null) return isoDate
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const utc = new Date(Date.UTC(year, month - 1, day))
  if (
    utc.getUTCFullYear() !== year ||
    utc.getUTCMonth() !== month - 1 ||
    utc.getUTCDate() !== day
  ) {
    return isoDate
  }
  return getCalendarDateFormat(resolveIntlLocale(locale)).format(utc)
}

export function compareStrings(
  a: string,
  b: string,
  locale: AppLocale = currentLocale.value,
): number {
  return getCollator(resolveIntlLocale(locale)).compare(a, b)
}

export function t(key: CopyKey): string {
  return CATALOGS[currentLocale.value][key]
}

/** Recognize generated labels saved before an interface language change. */
export function translationsOf(key: CopyKey): readonly string[] {
  return APP_LOCALES.map((locale) => CATALOGS[locale][key])
}

export function placeholders(key: CopyKey): string[] {
  return extractPlaceholders(CATALOGS[currentLocale.value][key])
}

export function format(key: CopyKey, params: CopyParams = {}): string {
  const locale = currentLocale.value
  return formatTemplate(key, CATALOGS[locale][key], params, (value) =>
    formatNumber(value, undefined, locale),
  )
}

export interface PluralCopyKeys {
  readonly one: CopyKey
  readonly other: CopyKey
  readonly zero?: CopyKey
}

/**
 * Selects a plural copy key via `Intl.PluralRules` and supplies `{count}` only when the chosen
 * template declares it, preventing strict extra-parameter errors on `.one`/`.zero` templates.
 */
export function formatPlural(
  count: number,
  keys: PluralCopyKeys,
  extraParams: CopyParams = {},
): string {
  const locale = currentLocale.value
  let chosen: CopyKey
  if (count === 0 && keys.zero !== undefined) {
    chosen = keys.zero
  } else {
    const category = getPluralRules(resolveIntlLocale(locale)).select(count)
    chosen = category === 'one' ? keys.one : keys.other
  }
  const names = extractPlaceholders(CATALOGS[locale][chosen])
  const hasExtra = Object.keys(extraParams).length > 0
  if (names.length === 0 && !hasExtra) return t(chosen)
  const params: Record<string, string | number> = { ...extraParams }
  if (names.includes('count') && !('count' in params)) {
    params.count = count
  }
  return format(chosen, params)
}

/** Joins a screen name with the app name for `document.title`. */
export function documentTitle(screen: CopyKey): string {
  return screen === 'app.name' ? t('app.name') : documentTitleFor(t(screen))
}

/** A title from the musician's own text, such as a song title (MR F27). */
export function documentTitleFor(text: string): string {
  return `${text} · ${t('app.name')}`
}
