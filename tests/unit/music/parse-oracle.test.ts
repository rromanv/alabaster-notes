import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import { parseChart, type ParsedChart } from '@/music'

/**
 * The frozen oracle (B1.1 PLAN.md §6.2 step 4): every fixture's `ParsedChart` as the parser read
 * it before B1.1 (ChordSheetJS 18 at 7c35cf8), committed as JSON without `source`. The parser
 * must still read each fixture the same way, apart from the expected changes listed here.
 */
const DIR = fileURLToPath(new URL('../../fixtures/chordpro/', import.meta.url))
const PARSED = join(DIR, 'parsed')

type Frozen = Omit<ParsedChart, 'source'>

/** Each expected change names its §3.6 row and checks the frozen value it replaces. */
const EXPECTED_CHANGES: Readonly<Record<string, (frozen: Frozen) => Frozen>> = {
  // D3: one section warning for a section opened inside another, not two.
  'sections-nested': (frozen) => {
    expect(frozen.issues).toEqual([
      { code: 'sectionMismatch', line: 3 },
      { code: 'sectionMismatch', line: 3 },
    ])
    return { ...frozen, issues: [{ code: 'sectionMismatch', line: 3 }] }
  },
}

function sources(): [string, string][] {
  const named = (dir: string) =>
    readdirSync(dir)
      .filter((name) => name.endsWith('.chordpro'))
      .map((name): [string, string] => [name.replace(/\.chordpro$/, ''), join(dir, name)])
  return [...named(DIR), ...named(join(DIR, 'golden'))]
}

describe('the frozen oracle', () => {
  it('covers the 17 fixtures and 3 goldens', () => {
    expect(sources()).toHaveLength(20)
    expect(readdirSync(PARSED).sort()).toEqual(
      sources()
        .map(([name]) => `${name}.json`)
        .sort(),
    )
  })

  it.each(sources())('reads %s as before B1.1', (name, path) => {
    const frozen = JSON.parse(readFileSync(join(PARSED, `${name}.json`), 'utf8')) as Frozen
    const parsed = Object.fromEntries(
      Object.entries(parseChart(readFileSync(path, 'utf8'))).filter(([key]) => key !== 'source'),
    )
    const expected = EXPECTED_CHANGES[name]?.(frozen) ?? frozen
    // Compared through JSON, as the oracle was written.
    expect(JSON.parse(JSON.stringify(parsed))).toEqual(expected)
  })
})
