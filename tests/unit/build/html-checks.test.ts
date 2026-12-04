import { describe, expect, it } from 'vitest'

import { CONTENT_SECURITY_POLICY } from '../../../scripts/csp.ts'
import {
  checkIndexHtml,
  checkWebManifest,
  decodeEntities,
  identityHeaderMentions,
  isForeignUrl,
  isSameOriginUrl,
  scanTags,
} from '../../../scripts/html-checks.ts'

/** A minimal page that passes every check, built the way Vite emits it. */
function page(head: string, body = '<div id="app"></div>'): string {
  return `<!doctype html>
<html lang="en" dir="ltr">
  <head>${head}</head>
  <body>${body}</body>
</html>`
}

const CSP_META = `<meta http-equiv="Content-Security-Policy" content="${CONTENT_SECURITY_POLICY.replaceAll("'", '&#39;')}">`
const REST = `
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
    <link rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials">
    <script type="module" crossorigin src="/assets/index-abc.js"></script>`

const valid = page(`\n    ${CSP_META}${REST}\n  `)

function failuresOf(html: string): string[] {
  return checkIndexHtml(html, CONTENT_SECURITY_POLICY).failures
}

describe('index.html checks (PLAN.md §7.2)', () => {
  it('accepts the page Vite emits and reports the entry script', () => {
    expect(checkIndexHtml(valid, CONTENT_SECURITY_POLICY)).toEqual({
      failures: [],
      entryScript: '/assets/index-abc.js',
    })
  })

  it('accepts attributes in any order and with single quotes', () => {
    const reordered = valid
      .replace(
        CSP_META,
        `<meta content='${CONTENT_SECURITY_POLICY.replaceAll("'", '&apos;')}' http-equiv='content-security-policy'>`,
      )
      .replace(
        'rel="manifest" href="/manifest.webmanifest" crossorigin="use-credentials"',
        `crossorigin='use-credentials' href='/manifest.webmanifest' rel='manifest'`,
      )
    expect(failuresOf(reordered)).toEqual([])
  })

  it.each<[string, string]>([
    ['a double-quoted src', '<img src="https://evil.test/x.png" alt="">'],
    ['a single-quoted src', `<img src='https://evil.test/x.png' alt=''>`],
    ['an unquoted href', '<a href=//evil.test/x>x</a>'],
    ['a srcset candidate', '<img srcset="/a.png 1x, https://evil.test/b.png 2x" alt="">'],
    ['a data: URL', '<img src="data:image/png;base64,AAAA" alt="">'],
  ])('flags another origin in %s', (_label, element) => {
    expect(failuresOf(valid.replace('<div id="app"></div>', element))).toEqual([
      expect.stringMatching(/points to another origin/),
    ])
  })

  it.each<[string, string, RegExp]>([
    ['an inline script', '<script>alert(1)</script>', /inline script/],
    ['a script with a body', '<script src="/a.js">alert(1)</script>', /inline script/],
    ['a style element', '<style>body{}</style>', /<style> element/],
    ['a style attribute', `<p style='color:red'>x</p>`, /style attribute/],
  ])('flags %s', (_label, element, message) => {
    expect(failuresOf(valid.replace('<div id="app"></div>', element))).toEqual([
      expect.stringMatching(message),
    ])
  })

  it('requires the CSP meta to be the first child of <head>', () => {
    const late = page(
      `\n    <meta charset="UTF-8" />${CSP_META}${REST.replace('<meta charset="UTF-8" />', '')}`,
    )
    expect(failuresOf(late)).toEqual([expect.stringMatching(/CSP <meta>/)])
    const loosened = valid.replace(
      'script-src &#39;self&#39;',
      'script-src &#39;self&#39; &#39;unsafe-inline&#39;',
    )
    expect(failuresOf(loosened)).toEqual([expect.stringMatching(/CSP <meta>/)])
  })

  it('ignores markup inside comments', () => {
    expect(
      failuresOf(valid.replace('<div id="app"></div>', '<!-- <script>x</script> --><div></div>')),
    ).toEqual([])
  })

  it('requires lang, a zoomable viewport-fit=cover viewport and a credentialed manifest link', () => {
    expect(failuresOf(valid.replace('lang="en"', 'lang="es"'))).toEqual([
      expect.stringMatching(/lang/),
    ])
    expect(
      failuresOf(valid.replace('viewport-fit=cover', 'viewport-fit=cover, maximum-scale=1')),
    ).toEqual([expect.stringMatching(/viewport/)])
    expect(failuresOf(valid.replace(' crossorigin="use-credentials"', ''))).toEqual([
      expect.stringMatching(/manifest link/),
    ])
  })
})

describe('html helpers', () => {
  it('decodes named and numeric entities', () => {
    expect(decodeEntities('&#39;self&#39; &apos;a&apos; &quot;b&quot; &#x27;c&#x27; &amp;')).toBe(
      `'self' 'a' "b" 'c' &`,
    )
  })

  it('treats schemes and protocol-relative URLs as foreign', () => {
    expect(['https://x', 'HTTP://x', '//x', 'data:x', 'javascript:x'].map(isForeignUrl)).toEqual([
      true,
      true,
      true,
      true,
      true,
    ])
    expect(['/a.js', 'assets/a.js', '#main', '?x=1'].map(isForeignUrl)).toEqual([
      false,
      false,
      false,
      false,
    ])
  })

  it('lowercases tag and attribute names', () => {
    const [tag] = scanTags('<META HTTP-EQUIV="X" Content="y">')
    expect(tag?.name).toBe('meta')
    expect(Object.fromEntries(tag?.attrs ?? [])).toEqual({ 'http-equiv': 'X', content: 'y' })
  })
})

describe('web manifest URLs (PR Council Round 1)', () => {
  const files = ['icons/icon-192.png', 'icons/icon-512.png']
  const good = {
    id: '/',
    name: 'Alabaster Notes',
    short_name: 'Alabaster',
    description: 'Song notes',
    start_url: '/library',
    scope: '/',
    display: 'standalone',
    icons: [{ src: '/icons/icon-192.png' }, { src: '/icons/icon-512.png' }],
  }

  it('accepts the shipped shape', () => {
    expect(checkWebManifest(good, files)).toEqual([])
  })

  it.each([
    ['start_url', '//example.invalid/library'],
    ['start_url', 'https://example.invalid/library'],
    ['scope', '/\\example.invalid/'],
    ['id', 'library'],
    ['start_url', 'javascript:alert(1)'],
  ])('rejects %s = %s', (field, value) => {
    expect(checkWebManifest({ ...good, [field]: value }, files)).toEqual([
      `"${field}" must be a same-origin path: ${value}.`,
    ])
  })

  it.each([
    '//example.invalid/icon.png',
    'https://example.invalid/icon.png',
    'data:image/png;base64,AA',
  ])('rejects a foreign icon %s', (src) => {
    expect(checkWebManifest({ ...good, icons: [{ src }] }, files)).toEqual([
      `Icon ${src} must be a same-origin path.`,
    ])
  })

  it('rejects a missing icon file and an empty icon list', () => {
    expect(checkWebManifest({ ...good, icons: [{ src: '/icons/nope.png' }] }, files)).toEqual([
      'Icon /icons/nope.png does not exist in dist.',
    ])
    expect(checkWebManifest({ ...good, icons: [] }, files)).toEqual([
      'The web manifest needs icons.',
    ])
  })

  it('isSameOriginUrl resolves before comparing origins', () => {
    expect(isSameOriginUrl('/library')).toBe(true)
    expect(isSameOriginUrl('//example.invalid/library')).toBe(false)
    expect(isSameOriginUrl('/\\example.invalid')).toBe(false)
  })

  it('rejects an authority that names the placeholder host itself (PR Council R2)', () => {
    expect(isSameOriginUrl('//alabaster.invalid/library')).toBe(false)
    expect(isSameOriginUrl('/\t/alabaster.invalid/library')).toBe(false)
    expect(isSameOriginUrl('https://alabaster-a.invalid/library')).toBe(false)
    expect(isSameOriginUrl('https://alabaster-b.invalid/library')).toBe(false)
    expect(checkWebManifest({ ...good, start_url: '//alabaster.invalid/library' }, files)).toEqual([
      '"start_url" must be a same-origin path: //alabaster.invalid/library.',
    ])
  })
})

describe('index.html and CSS URLs use the same resolution (PR Council R2)', () => {
  it.each([
    '/a.js',
    'assets/a.js',
    './a.js',
    '../fonts/x.woff2',
    '#main',
    '?x=1',
    '/a/b:c',
    'a/b:c',
    '',
  ])('keeps %s on the origin', (value) => {
    expect(isForeignUrl(value)).toBe(false)
  })

  it.each([
    '/\\evil.example/a.js',
    '\\\\evil.example/a.js',
    '/\t/evil.example/a.js',
    // PR Council R3: browser preprocessing before the scheme or authority.
    'ht\ttps://alabaster.invalid/x',
    '\u0000//alabaster.invalid/x',
    ' https://alabaster-a.invalid/x',
    'https://alabaster-a.invalid/x',
    'java\tscript:alert(1)',
  ])('treats %s as foreign', (value) => {
    expect(isForeignUrl(value)).toBe(true)
  })
})

describe('identityHeaderMentions (A3 PLAN.md §7)', () => {
  it.each([
    ['x.headers.set("X-Test-Identity","alice")', ['x-test-identity']],
    ['h["Cf-Access-Jwt-Assertion"]=t', ['cf-access-jwt-assertion']],
    ['a="CF-ACCESS-AUTHENTICATED-USER-EMAIL"', ['cf-access-authenticated-user-email']],
    ['x-test-identity;X-TEST-IDENTITY', ['x-test-identity']],
  ])('finds the header in %s', (text, expected) => {
    expect(identityHeaderMentions(text)).toEqual(expected)
  })

  it('finds nothing in an ordinary bundle', () => {
    expect(
      identityHeaderMentions('fetch("/api/me",{headers:{Accept:"application/json"}})'),
    ).toEqual([])
  })
})
