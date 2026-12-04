import { describe, expect, it } from 'vitest'

import { isCrossSiteBlocked, mayLink } from '../../../src/server/http/same-origin'

const url = new URL('https://alabaster-notes.example.workers.dev/api/me')
const SELF = url.origin
const OTHER = 'https://evil.test'

function headers(entries: Record<string, string | undefined>): Headers {
  const result = new Headers()
  for (const [name, value] of Object.entries(entries))
    if (value !== undefined) result.set(name, value)
  return result
}

describe('isCrossSiteBlocked (PLAN.md §6)', () => {
  const SITES = ['same-origin', 'same-site', 'cross-site', 'none', undefined] as const
  const ORIGINS = { match: SELF, mismatch: OTHER, null: 'null', absent: undefined } as const

  it.each(['GET', 'HEAD', 'OPTIONS'])('never blocks the safe method %s', (method) => {
    for (const site of SITES) {
      for (const origin of Object.values(ORIGINS)) {
        expect(
          isCrossSiteBlocked(method, url, headers({ 'Sec-Fetch-Site': site, Origin: origin })),
        ).toBe(false)
      }
    }
  })

  const cells = ['POST', 'PUT', 'PATCH', 'DELETE'].flatMap((method) =>
    SITES.flatMap((site) =>
      Object.entries(ORIGINS).map(([originName, origin]) => ({ method, site, originName, origin })),
    ),
  )

  it.each(cells)(
    '$method Sec-Fetch-Site=$site Origin=$originName',
    ({ method, site, originName, origin }) => {
      const blocked = isCrossSiteBlocked(
        method,
        url,
        headers({ 'Sec-Fetch-Site': site, Origin: origin }),
      )
      const allowed =
        site === 'same-origin'
          ? originName === 'match' || originName === 'absent'
          : site === undefined && originName === 'match'
      expect(blocked).toBe(!allowed)
    },
  )
})

describe('mayLink (PLAN.md §5.4, §17 B5)', () => {
  const pass: [string, Record<string, string | undefined>][] = [
    [
      'app fetch: same-origin cors empty',
      { 'Sec-Fetch-Site': 'same-origin', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
    ],
    [
      'app fetch with matching Origin',
      {
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Dest': 'empty',
        Origin: SELF,
      },
    ],
    [
      'typed URL',
      { 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
    ],
    [
      'Access sign-in redirect',
      {
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
      },
    ],
    [
      'same-site navigation',
      { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
    ],
    ['non-browser client', {}],
  ]
  const refuse: [string, Record<string, string | undefined>][] = [
    [
      'cross-site fetch',
      { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
    ],
    [
      'cross-site no-cors image',
      { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'image' },
    ],
    [
      'cross-site script',
      { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' },
    ],
    [
      'cross-site iframe navigation',
      { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' },
    ],
    [
      'same-site fetch',
      { 'Sec-Fetch-Site': 'same-site', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
    ],
    [
      'navigation with a mismatched Origin',
      {
        'Sec-Fetch-Site': 'cross-site',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Dest': 'document',
        Origin: OTHER,
      },
    ],
    ['same-origin with a mismatched Origin', { 'Sec-Fetch-Site': 'same-origin', Origin: OTHER }],
    ['no Fetch Metadata but an Origin', { Origin: SELF }],
    ['mode without site', { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' }],
    ['only Sec-Fetch-User', { 'Sec-Fetch-User': '?1' }],
    ['only Sec-Fetch-Storage-Access', { 'Sec-Fetch-Storage-Access': 'none' }],
    [
      'unknown site value',
      { 'Sec-Fetch-Site': 'weird', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
    ],
  ]

  it.each(pass)('links on %s', (_name, entries) => {
    expect(mayLink('GET', url, headers(entries))).toBe(true)
  })

  it.each(refuse)('refuses %s', (_name, entries) => {
    expect(mayLink('GET', url, headers(entries))).toBe(false)
  })

  it.each(['HEAD', 'POST'])('refuses %s even for the app itself', (method) => {
    expect(mayLink(method, url, headers({ 'Sec-Fetch-Site': 'same-origin' }))).toBe(false)
  })
})
