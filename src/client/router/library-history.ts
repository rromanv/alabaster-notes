import {
  createWebHistory,
  stringifyQuery,
  type RouteLocationRaw,
  type RouterHistory,
} from 'vue-router'

import { readQuery, writeQuery } from '@/library/filters'

type ResolvePath = (target: RouteLocationRaw) => string

function listPath(raw: string, resolvePath?: ResolvePath): string | null {
  const [pathname = ''] = raw.split(/[?#]/, 1)
  // Resolve only the pathname: Vue can log malformed escapes while decoding a query.
  const resolved = pathname.startsWith('/') ? pathname : (resolvePath?.(pathname) ?? pathname)
  // Browsers also fold encoded dot segments. Set the pathname, never a protocol-relative URL.
  const url = new URL(window.location.origin)
  url.pathname = resolved
  const path = url.pathname
  if (path === '//') return '/'
  return /^\/(?:library\/?|drafts\/?)?$/i.test(path) ? path : null
}

/** Read old bookmarks without asking Vue Router to decode (and possibly log) malformed text. */
function cleanPath(raw: string, resolvePath?: ResolvePath): string {
  const separator = raw.indexOf('?')
  if (separator < 0) return raw
  const hash = raw.indexOf('#')
  if (hash >= 0 && hash < separator) return raw
  const path = listPath(raw, resolvePath)
  if (path === null) return raw
  const params = new URLSearchParams(raw.slice(separator + 1, hash < 0 ? undefined : hash))
  if (!params.has('q')) return raw
  const query = stringifyQuery(
    writeQuery(
      readQuery({
        q: params.get('q'),
        browse: params.get('browse'),
        sort: params.get('sort'),
        fav: params.get('fav'),
        lang: params.get('lang'),
        status: params.get('status'),
        tag: params.getAll('tag'),
      }),
    ),
  )
  return path + (query ? `?${query}` : '') + (hash < 0 ? '' : raw.slice(hash))
}

export function cleanListTarget(to: RouteLocationRaw, resolvePath: ResolvePath): RouteLocationRaw {
  if (typeof to === 'string') return cleanPath(to, resolvePath)
  // Object targets use separate query/hash fields. Vue ignores but still decodes any
  // embedded query in `path`, even when a route name takes precedence.
  const target = to.path?.includes('?') ? { ...to, path: to.path.split(/[?#]/, 1)[0] ?? '' } : to
  if (!to.query || !('q' in to.query)) return target

  // Let the matcher interpret relative, empty-name and catch-all routes without the query.
  const path = listPath(resolvePath({ ...target, query: {}, hash: '' }))
  if (path === null) return target
  const { hash, replace, force, state } = to
  return { path, hash, replace, force, state, query: writeQuery(readQuery(to.query)) }
}

function scrubEntry(event?: PopStateEvent): void {
  const { history, location } = window
  const raw = location.pathname + location.search + location.hash
  const clean = cleanPath(raw)
  let changed = raw !== clean
  // Vue caches event.state, not the replacement history.state. Scrub both before its listener
  // runs, even on a song entry whose back link still points to a legacy search.
  const state: unknown = event === undefined ? history.state : event.state
  if (typeof state === 'object' && state !== null) {
    for (const key of ['back', 'current', 'forward']) {
      const value: unknown = Reflect.get(state, key)
      if (typeof value !== 'string') continue
      const next = cleanPath(value)
      if (value === next) continue
      Reflect.set(state, key, next)
      changed = true
    }
  }
  if (changed) history.replaceState(state, '', location.origin + clean)
}

export function createListSafeHistory(base?: string): RouterHistory {
  scrubEntry()
  window.addEventListener('popstate', scrubEntry, true)
  const web = createWebHistory(base)
  const destroy = web.destroy.bind(web)
  web.destroy = () => {
    window.removeEventListener('popstate', scrubEntry, true)
    destroy()
  }
  return web
}
