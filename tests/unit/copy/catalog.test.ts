import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { approved, catalog, proposed, type CopyKey } from '@/copy/en'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const COPY_MD = readFileSync(join(ROOT, 'COPY.md'), 'utf8')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sourceFiles(path)
    return /\.(ts|vue)$/.test(name) ? [path] : []
  })
}

describe('copy catalog', () => {
  it.each(Object.entries(approved))('approved %s appears verbatim in COPY.md', (_key, value) => {
    expect(COPY_MD).toContain(value)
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

  it('uses every key somewhere outside the catalog', () => {
    const sources = [
      ...sourceFiles(join(ROOT, 'src/client')).filter((path) => !path.endsWith('copy/en.ts')),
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
