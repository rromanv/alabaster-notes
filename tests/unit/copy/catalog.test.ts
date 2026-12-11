import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import {
  compareStrings,
  format as reactiveFormat,
  formatCalendarDate,
  formatDate,
  formatDateTime,
  formatNumber,
  formatPlural,
  setActiveLocale,
  t as reactiveT,
} from '@/copy'
import {
  approved,
  catalog,
  format as enFormat,
  placeholders as enPlaceholders,
  proposed,
  type CopyKey,
} from '@/copy/en'
import {
  approved as esApproved,
  catalog as esCatalog,
  format as esFormat,
  placeholders as esPlaceholders,
  proposed as esProposed,
} from '@/copy/es'
import {
  BACKUP_PREFERENCE_KEYS,
  PREFERENCE_DEFAULTS,
  PREFERENCE_SCHEMAS,
} from '@/db/library/preferences'
import { PEDAL_KEY_COPY_KEYS, pedalKeyCopyKey } from '@/performance/pedals'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const COPY_MD = readFileSync(join(ROOT, 'COPY.md'), 'utf8')
const COPY_DIR_MARKER = `${sep}src${sep}client${sep}copy${sep}`

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|vue)$/.test(name) ? [path] : []
  })
}

afterEach(() => {
  setActiveLocale('en')
})

describe('copy catalog', () => {
  /**
   * COPY.md writes placeholders as `[query]` or an example (`[G]`); the catalog uses `{query}`
   * (B2 PLAN.md §10, B3 PLAN.md §11).
   */
  const COPY_PLACEHOLDERS: Readonly<Record<string, string>> = {
    query: '[query]',
    key: '[G]',
    name: '[Name]',
    date: '[Date]',
    title: '[Song Title]',
  }

  it.each(Object.entries(approved))('approved %s appears verbatim in COPY.md', (_key, value) => {
    const asWritten = value.replace(/\{([a-zA-Z]+)\}/g, (_match, name: string) => {
      const mapped = COPY_PLACEHOLDERS[name]
      if (mapped === undefined) throw new Error(`No COPY.md placeholder for {${name}}`)
      return mapped
    })
    expect(COPY_MD).toContain(asWritten)
  })

  it('keeps COPY.md typography (curly apostrophes, real ellipses)', () => {
    for (const value of Object.values(catalog)) {
      expect(value).not.toMatch(/'/)
      expect(value).not.toMatch(/\.\.\./)
    }
  })

  it.each(Object.entries(proposed))('proposed %s passes the voice check', (_key, value) => {
    expect(value).not.toMatch(/IndexedDB|Dexie|service worker|\bcache\b|database/i)
    expect(value).not.toMatch(/\b[1-5]\d\d\b/)
    expect(value).not.toContain('!')
    expect(value.trim()).toBe(value)
    expect(value.length).toBeGreaterThan(0)
  })

  it('has no key in both groups', () => {
    const overlap = Object.keys(approved).filter((key) => key in proposed)
    expect(overlap).toEqual([])
  })

  it('uses every key somewhere outside src/client/copy/', () => {
    const sources = [
      ...sourceFiles(join(ROOT, 'src/client')).filter((path) => !path.includes(COPY_DIR_MARKER)),
      join(ROOT, 'vite.config.ts'),
    ]
      .map((path) => readFileSync(path, 'utf8'))
      .join('\n')
    const unused = (Object.keys(catalog) as CopyKey[]).filter(
      (key) => !sources.includes(`'${key}'`) && !sources.includes(`"${key}"`),
    )
    expect(unused).toEqual([])
  })
})

describe('Spanish catalog parity, typography, and voice (E6)', () => {
  it('matches English keys 1:1 across approved, proposed, and catalog', () => {
    expect(Object.keys(esApproved).sort()).toEqual(Object.keys(approved).sort())
    expect(Object.keys(esProposed).sort()).toEqual(Object.keys(proposed).sort())
    expect(Object.keys(esCatalog).sort()).toEqual(Object.keys(catalog).sort())
  })

  it('matches placeholder sets 1:1 for every key', () => {
    const mismatches: string[] = []
    for (const key of Object.keys(catalog) as CopyKey[]) {
      const enNames = [...enPlaceholders(key)].sort()
      const esNames = [...esPlaceholders(key)].sort()
      if (enNames.join(',') !== esNames.join(',')) {
        mismatches.push(`${key}: en={${enNames.join(',')}} es={${esNames.join(',')}}`)
      }
    }
    expect(mismatches).toEqual([])
  })

  it('keeps COPY.md typography, calm Spanish voice, and opening question marks', () => {
    const jargon =
      /IndexedDB|Dexie|service worker|(?<!\p{L})cach[eé](?!\p{L})|database|base de datos/iu
    for (const [key, value] of Object.entries(esCatalog)) {
      expect(value, `${key}: straight apostrophe`).not.toMatch(/'/)
      expect(value, `${key}: ASCII ellipsis`).not.toMatch(/\.\.\./)
      expect(value, `${key}: developer jargon`).not.toMatch(jargon)
      expect(value, `${key}: HTTP status code`).not.toMatch(/\b[1-5]\d\d\b/)
      expect(value, `${key}: exclamation mark`).not.toMatch(/[!¡]/)
      if (value.includes('?')) {
        expect(value, `${key}: missing opening ¿`).toContain('¿')
      }
      expect(value.trim(), `${key}: untrimmed`).toBe(value)
      expect(value.length, `${key}: empty`).toBeGreaterThan(0)
    }
  })

  it('localizes all 12 pedal key labels cleanly in English and Spanish', () => {
    expect(Object.keys(PEDAL_KEY_COPY_KEYS)).toHaveLength(12)
    const pageDownKey = pedalKeyCopyKey('PageDown')
    const spaceKey = pedalKeyCopyKey('Space')
    if (pageDownKey === null || spaceKey === null) throw new Error('expected pedal copy keys')
    setActiveLocale('en')
    expect(reactiveT(pageDownKey)).toBe('Page Down')
    setActiveLocale('es')
    expect(reactiveT(pageDownKey)).toBe('Av Pág')
    expect(reactiveT(spaceKey)).toBe('Espacio')
    expect(pedalKeyCopyKey('x')).toBeNull()
  })
})

describe('reactive locale formatting, pluralization, collation, and preferences (E6)', () => {
  it('switches reactive copy, number formatting, and pluralization cleanly between en and es', () => {
    setActiveLocale('en')
    expect(reactiveT('nav.settings')).toBe('Settings')
    expect(reactiveFormat('library.count.other', { count: 1250 })).toBe('1,250 songs')
    expect(enFormat('library.count.other', { count: 1250 })).toBe('1,250 songs')
    expect(
      formatPlural(1, { one: 'action.filtersActive.one', other: 'action.filtersActive.other' }),
    ).toBe('Filters (1 active)')
    expect(
      formatPlural(3, { one: 'action.filtersActive.one', other: 'action.filtersActive.other' }),
    ).toBe('Filters (3 active)')
    expect(
      formatPlural(0, {
        zero: 'setlists.songCount.zero',
        one: 'setlists.songCount.one',
        other: 'setlists.songCount.other',
      }),
    ).toBe('No songs yet')
    expect(formatNumber(440.0, { minimumFractionDigits: 1, maximumFractionDigits: 1 }, 'en')).toBe(
      '440.0',
    )

    setActiveLocale('es')
    expect(reactiveT('nav.settings')).toBe('Ajustes')
    expect(esFormat('library.selectedCount', { count: 2 })).toBe('Selección: 2')
    expect(
      formatPlural(1, { one: 'action.filtersActive.one', other: 'action.filtersActive.other' }),
    ).toBe('Filtros (1 activo)')
    expect(
      formatPlural(3, { one: 'action.filtersActive.one', other: 'action.filtersActive.other' }),
    ).toBe('Filtros (3 activos)')
    // Spanish Intl.PluralRules returns "many" for 1,000,000; formatPlural maps it safely to "other".
    expect(
      formatPlural(1_000_000, { one: 'library.count.one', other: 'library.count.other' }),
    ).toContain('canciones')
    expect(formatNumber(440.0, { minimumFractionDigits: 1, maximumFractionDigits: 1 }, 'es')).toBe(
      '440,0',
    )
  })

  it('formats dates, timestamps, and UTC calendar dates in English and Spanish without timezone shift', () => {
    const sample = Date.UTC(2026, 11, 20, 15, 30)
    expect(formatDate(sample, 'en')).toContain('2026')
    expect(formatDate(sample, 'es')).toContain('2026')
    expect(formatDateTime(sample, 'es')).toContain('2026')
    expect(formatCalendarDate('2026-12-20', 'en')).toBe(
      new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2026, 11, 20)),
      ),
    )
    expect(formatCalendarDate('2026-12-20', 'es')).toBe(
      new Intl.DateTimeFormat('es', { dateStyle: 'medium', timeZone: 'UTC' }).format(
        new Date(Date.UTC(2026, 11, 20)),
      ),
    )
    expect(formatCalendarDate('not-a-date', 'es')).toBe('not-a-date')
  })

  it('orders Spanish titles using Spanish collation (n < ñ < o)', () => {
    const words = ['Oso', 'Ñandú', 'Nube']
    expect([...words].sort((a, b) => compareStrings(a, b, 'es'))).toEqual(['Nube', 'Ñandú', 'Oso'])
  })

  it('validates app.language preference and includes it as a portable backup preference', () => {
    expect(PREFERENCE_DEFAULTS['app.language']).toBe('en')
    expect(PREFERENCE_SCHEMAS['app.language'].safeParse('en').success).toBe(true)
    expect(PREFERENCE_SCHEMAS['app.language'].safeParse('es').success).toBe(true)
    expect(PREFERENCE_SCHEMAS['app.language'].safeParse('fr').success).toBe(false)
    expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('app.language')).toBe(true)
  })
})
