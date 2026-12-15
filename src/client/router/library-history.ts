import {
  createWebHistory,
  stringifyQuery,
  type RouteLocationRaw,
  type RouterHistory,
} from 'vue-router'

import { readQuery, writeQuery } from '@/library/filters'

const listPath = /^\/(?:library\/?|drafts\/?)?$/i

/** Read old bookmarks without asking Vue Router to decode (and possibly log) malformed text. */
function cleanPath(raw: string, current = '/'): string {
  const separator = raw.indexOf('?')
  if (separator < 0) return raw
  const path = raw.slice(0, separator) || current
  if (!listPath.test(path)) return raw
  const hash = raw.indexOf('#', separator)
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

export function cleanListTarget(to: RouteLocationRaw, current: string): RouteLocationRaw {
  if (typeof to === 'string') return cleanPath(to, current)
  const path = to.path === undefined ? undefined : cleanPath(to.path, current)
  const list =
    'name' in to && to.name != null ? to.name === 'library' : listPath.test(path ?? current)
  if (list && to.query && Object.hasOwn(to.query, 'q')) {
    return { ...to, query: writeQuery(readQuery(to.query)) }
  }
  return path !== undefined && path !== to.path ? { ...to, path } : to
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
  if (changed) history.replaceState(state, '', clean)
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
