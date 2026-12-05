/**
 * Attribute-aware checks for the built index.html (PLAN.md §7.2). Pure functions, so
 * they are unit-tested against mutated HTML. Attributes may appear in any order and
 * with any quoting; comments are ignored; entities in values are decoded.
 */

export interface HtmlTag {
  /** Lowercased tag name. */
  readonly name: string
  /** Lowercased attribute names mapped to decoded values (first occurrence wins). */
  readonly attrs: ReadonlyMap<string, string>
  readonly start: number
  /** Index just past the closing `>`. */
  readonly end: number
}

const TAG =
  /<([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>/g
const ATTRIBUTE = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, body: string) => {
    if (body.startsWith('#x') || body.startsWith('#X')) {
      return String.fromCodePoint(Number.parseInt(body.slice(2), 16))
    }
    if (body.startsWith('#')) return String.fromCodePoint(Number.parseInt(body.slice(1), 10))
    return NAMED_ENTITIES[body.toLowerCase()] ?? entity
  })
}

export function scanTags(html: string): HtmlTag[] {
  // Blank out comments, keeping every index stable.
  const source = html.replace(/<!--[\s\S]*?-->/g, (comment) => ' '.repeat(comment.length))
  const tags: HtmlTag[] = []
  for (const match of source.matchAll(TAG)) {
    const attrs = new Map<string, string>()
    for (const attribute of (match[2] ?? '').matchAll(ATTRIBUTE)) {
      const name = (attribute[1] ?? '').toLowerCase()
      if (name !== '' && !attrs.has(name)) {
        attrs.set(name, decodeEntities(attribute[2] ?? attribute[3] ?? attribute[4] ?? ''))
      }
    }
    tags.push({
      name: (match[1] ?? '').toLowerCase(),
      attrs,
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return tags
}

/**
 * A URL that names a scheme (`https:`, `data:`) or resolves to another origin
 * (`//host`, `/\host`) leaves the origin. It is the manifest check's own test, so
 * index.html, CSS and the manifest agree exactly (PR Council Rounds 2–3).
 */
export function isForeignUrl(value: string): boolean {
  return !isSameOriginUrl(value)
}

const URL_ATTRIBUTES = ['src', 'href', 'srcset', 'poster', 'data', 'action', 'formaction']

function urlsOf(tag: HtmlTag): string[] {
  const urls: string[] = []
  for (const name of URL_ATTRIBUTES) {
    const value = tag.attrs.get(name)
    if (value === undefined) continue
    if (name === 'srcset') {
      for (const candidate of value.split(',')) urls.push(candidate.trim().split(/\s+/)[0] ?? '')
    } else {
      urls.push(value)
    }
  }
  return urls
}

export interface IndexHtmlReport {
  readonly failures: string[]
  /** The module entry script's `src`, for the BUILD_ID check. */
  readonly entryScript: string | null
}

export function checkIndexHtml(html: string, contentSecurityPolicy: string): IndexHtmlReport {
  const failures: string[] = []
  const tags = scanTags(html)

  const headIndex = tags.findIndex((tag) => tag.name === 'head')
  const head = tags[headIndex]
  const first = headIndex === -1 ? undefined : tags[headIndex + 1]
  const between =
    head === undefined || first === undefined
      ? 'missing'
      : html.slice(head.end, first.start).replace(/<!--[\s\S]*?-->/g, '')
  if (
    first?.name !== 'meta' ||
    first.attrs.get('http-equiv')?.toLowerCase() !== 'content-security-policy' ||
    first.attrs.get('content') !== contentSecurityPolicy ||
    between.trim() !== ''
  ) {
    failures.push('The CSP <meta> must be the first child of <head>, with the baseline policy.')
  }

  const charset = tags.find((tag) => tag.name === 'meta' && tag.attrs.has('charset'))
  if (charset === undefined || charset.end > 1024) {
    failures.push('<meta charset> must sit within the first 1024 bytes.')
  }

  if (tags.find((tag) => tag.name === 'html')?.attrs.get('lang') !== 'en') {
    failures.push('index.html needs <html lang="en">.')
  }

  const viewport =
    tags
      .find((tag) => tag.name === 'meta' && tag.attrs.get('name')?.toLowerCase() === 'viewport')
      ?.attrs.get('content') ?? ''
  if (!viewport.includes('viewport-fit=cover') || /maximum-scale|user-scalable/i.test(viewport)) {
    failures.push('The viewport needs viewport-fit=cover and must allow zoom.')
  }

  const manifestLink = tags.find(
    (tag) =>
      tag.name === 'link' &&
      (tag.attrs.get('rel') ?? '').toLowerCase().split(/\s+/).includes('manifest'),
  )
  if (manifestLink?.attrs.get('crossorigin') !== 'use-credentials') {
    failures.push('The manifest link needs crossorigin="use-credentials".')
  }

  let entryScript: string | null = null
  for (const tag of tags.filter((candidate) => candidate.name === 'script')) {
    const close = html.toLowerCase().indexOf('</script', tag.end)
    const body = close === -1 ? '' : html.slice(tag.end, close)
    const src = tag.attrs.get('src')
    if (src === undefined || body.trim() !== '') failures.push('index.html has an inline script.')
    if (entryScript === null && src !== undefined && tag.attrs.get('type') === 'module') {
      entryScript = src
    }
  }

  if (tags.some((tag) => tag.name === 'style')) failures.push('index.html has a <style> element.')
  if (tags.some((tag) => tag.attrs.has('style'))) failures.push('index.html has a style attribute.')
  for (const tag of tags) {
    for (const url of urlsOf(tag)) {
      if (isForeignUrl(url)) failures.push(`index.html points to another origin: ${url}.`)
    }
  }

  return { failures, entryScript }
}

/** Two placeholder origins: URLs are resolved against them, never fetched. */
const PLACEHOLDER_ORIGINS = ['https://alabaster-a.invalid', 'https://alabaster-b.invalid'] as const

/**
 * True only for a URL that stays on the app's own origin once resolved, so
 * protocol-relative (`//other.example/x`), absolute and scheme URLs all fail
 * (PR Council Round 1). The URL is resolved by the WHATWG parser against two
 * different placeholder origins and must stay on each: a URL that names any host or
 * scheme, even one of the placeholders, leaves at least one of them. The parser
 * applies the browser's own preprocessing (leading C0 controls and spaces, tabs and
 * newlines anywhere, backslashes), so no hand-written prefix check is needed (PR
 * Council Rounds 2–3). `/`-relative paths and plain relative paths pass.
 */
export function isSameOriginUrl(value: string): boolean {
  return PLACEHOLDER_ORIGINS.every((origin) => {
    try {
      return new URL(value, `${origin}/`).origin === origin
    } catch {
      return false
    }
  })
}

/** Every URL in the web manifest is same-origin, and each icon exists in dist. */
export function checkWebManifest(
  manifest: Record<string, unknown>,
  files: readonly string[],
): string[] {
  const failures: string[] = []
  for (const field of [
    'id',
    'name',
    'short_name',
    'description',
    'start_url',
    'scope',
    'display',
  ]) {
    if (typeof manifest[field] !== 'string') failures.push(`The web manifest needs "${field}".`)
  }
  for (const field of ['id', 'start_url', 'scope']) {
    const value = manifest[field]
    if (typeof value === 'string' && (!value.startsWith('/') || !isSameOriginUrl(value))) {
      failures.push(`"${field}" must be a same-origin path: ${value}.`)
    }
  }
  const icons = Array.isArray(manifest.icons) ? (manifest.icons as { src?: unknown }[]) : []
  if (icons.length === 0) failures.push('The web manifest needs icons.')
  for (const icon of icons) {
    const src = typeof icon.src === 'string' ? icon.src : ''
    if (!src.startsWith('/') || !isSameOriginUrl(src)) {
      failures.push(`Icon ${src} must be a same-origin path.`)
    } else if (!files.includes(new URL(src, `${PLACEHOLDER_ORIGINS[0]}/`).pathname.slice(1))) {
      failures.push(`Icon ${src} does not exist in dist.`)
    }
  }
  return failures
}

/**
 * Identity header names the app must never send or name (A3 PLAN.md §7). Only the server reads
 * them; a build that mentions one could be trying to send it.
 */
const IDENTITY_HEADERS =
  /x-test-identity|cf-access-jwt-assertion|cf-access-authenticated-user-email/i

/** The identity header names a built file mentions, lowercased. */
export function identityHeaderMentions(text: string): string[] {
  const found = new Set<string>()
  for (const match of text.matchAll(new RegExp(IDENTITY_HEADERS, 'gi'))) {
    found.add(match[0].toLowerCase())
  }
  return [...found]
}
