import { nextTick } from 'vue'
import {
  createRouter,
  isNavigationFailure,
  NavigationFailureType,
  START_LOCATION,
  type LocationQuery,
  type LocationQueryRaw,
  type RouteLocationRaw,
  type Router,
  type RouterHistory,
} from 'vue-router'

import { documentTitle, type CopyKey } from '@/copy'
import { focusHeading, requestHeadingFocus } from '@/lib/route-focus'
import { forgetSearch } from '@/library/private-search'

import { cleanListTarget, createListSafeHistory } from './library-history'

export interface SongListOrigin {
  readonly name: 'library' | 'catalog-audit'
  readonly fullPath: string
  readonly query: LocationQuery
}

let songListOrigin: SongListOrigin | null = null
let result: { songId: string; position: unknown } | null = null
const listActions = new WeakSet<object>()

/** Mark only the list's own filter changes and Song Back, not ordinary Library links. */
export function navigateList(
  router: Router,
  target: { query: LocationQueryRaw } | { fullPath: string },
): void {
  const back = 'fullPath' in target
  const { path, hash, query } = back ? router.resolve(target.fullPath) : router.currentRoute.value
  const to = { path, hash, query: back ? query : target.query }
  if (!back && router.resolve(to).fullPath === router.currentRoute.value.fullPath) return
  listActions.add(to)
  if (back) void router.push(to)
  else void router.replace(to)
}

export function getSongListOrigin(): SongListOrigin | null {
  return songListOrigin
}

function forgetResult(): void {
  result = null
  forgetSearch()
}

export function resetSongListOrigin(): void {
  songListOrigin = null
  forgetResult()
}

export function forgetMissingResult(songId: string): void {
  if (result?.songId === songId) forgetResult()
}

declare module 'vue-router' {
  interface RouteMeta {
    titleKey?: CopyKey
    dynamicTitle?: boolean
    performance?: boolean
    print?: boolean
  }
}

/**
 * Detects an installed standalone Home Screen PWA (iOS/iPadOS `navigator.standalone` or CSS
 * `display-mode: standalone` / `fullscreen`).
 */
export function isStandalonePwa(
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
): boolean {
  if (win === undefined) return false
  const nav = win.navigator as Navigator & { readonly standalone?: boolean }
  if (nav.standalone === true) return true
  if (typeof win.matchMedia === 'function') {
    return (
      win.matchMedia('(display-mode: standalone)').matches ||
      win.matchMedia('(display-mode: fullscreen)').matches
    )
  }
  return false
}

/**
 * Wraps HTML5 web history so `push` delegates to `replace`, keeping `window.history.length` at 1
 * inside an installed standalone PWA. That natively disables iOS WebKit's edge-swipe back/forward
 * gesture without interfering with touch scrolling or text selection, while still updating the URL
 * via `replaceState` so reloads return to the current screen.
 */
export function createStandaloneWebHistory(base?: string): RouterHistory {
  const web = createListSafeHistory(base)
  return {
    get base() {
      return web.base
    },
    get location() {
      return web.location
    },
    get state() {
      return web.state
    },
    push(to, data) {
      web.replace(to, data)
    },
    replace(to, data) {
      web.replace(to, data)
    },
    go(delta, triggerListeners) {
      web.go(delta, triggerListeners)
    },
    listen(callback) {
      return web.listen(callback)
    },
    createHref(location) {
      return web.createHref(location)
    },
    destroy() {
      web.destroy()
    },
  }
}

export function createAppRouter(
  history: RouterHistory = isStandalonePwa()
    ? createStandaloneWebHistory()
    : createListSafeHistory(),
): Router {
  resetSongListOrigin()
  const router = createRouter({
    history,
    routes: [
      { path: '/', redirect: '/library' },
      {
        path: '/library',
        name: 'library',
        component: () => import('@/views/LibraryView.vue'),
        meta: { titleKey: 'nav.library' },
      },
      {
        path: '/songs/new',
        name: 'song-new',
        component: () => import('@/views/SongFormView.vue'),
        meta: { titleKey: 'form.newTitle', dynamicTitle: true },
      },
      {
        path: '/songs/:songId',
        name: 'song',
        component: () => import('@/views/SongView.vue'),
        meta: { titleKey: 'nav.library', dynamicTitle: true },
      },
      {
        path: '/songs/:songId/chart',
        name: 'song-chart',
        component: () => import('@/views/ChartEditorView.vue'),
        meta: { titleKey: 'editor.title', dynamicTitle: true },
      },
      {
        path: '/songs/:songId/edit',
        name: 'song-edit',
        component: () => import('@/views/SongFormView.vue'),
        meta: { titleKey: 'form.editTitle', dynamicTitle: true },
      },
      {
        path: '/songs/:songId/print',
        name: 'song-print',
        component: () => import('@/views/PrintView.vue'),
        meta: { titleKey: 'print.title', dynamicTitle: true, print: true },
      },
      {
        path: '/import',
        name: 'import',
        component: () => import('@/views/ImportView.vue'),
        meta: { titleKey: 'import.title' },
      },
      {
        path: '/tools',
        name: 'tools',
        component: () => import('@/views/ToolsView.vue'),
        meta: { titleKey: 'nav.tools' },
      },
      { path: '/drafts', redirect: '/library?status=drafts' },
      {
        path: '/setlists',
        name: 'setlists',
        component: () => import('@/views/SetlistsView.vue'),
        meta: { titleKey: 'nav.setlists' },
      },
      {
        path: '/setlists/:setlistId',
        name: 'setlist',
        component: () => import('@/views/SetlistDetailView.vue'),
        meta: { titleKey: 'nav.setlists', dynamicTitle: true },
      },
      {
        path: '/setlists/:setlistId/print',
        name: 'setlist-print',
        component: () => import('@/views/PrintView.vue'),
        meta: { titleKey: 'print.title', dynamicTitle: true, print: true },
      },
      {
        path: '/perform/song/:songId',
        name: 'perform-song',
        component: () => import('@/views/PerformanceView.vue'),
        meta: { titleKey: 'perform.title', dynamicTitle: true, performance: true },
      },
      {
        path: '/perform/setlist/:setlistId',
        name: 'perform-setlist',
        component: () => import('@/views/PerformanceView.vue'),
        meta: { titleKey: 'perform.title', dynamicTitle: true, performance: true },
      },
      {
        path: '/settings',
        name: 'settings',
        component: () => import('@/views/SettingsView.vue'),
        meta: { titleKey: 'nav.settings' },
      },
      {
        path: '/settings/catalog-audit',
        name: 'catalog-audit',
        component: () => import('@/views/CatalogAuditView.vue'),
        meta: { titleKey: 'audit.title' },
      },
      {
        path: '/settings/licenses/:package(.*)',
        name: 'license',
        component: () => import('@/views/LicenseView.vue'),
        meta: { titleKey: 'settings.openSource' },
      },
      {
        path: '/:pathMatch(.*)*',
        name: 'not-found',
        component: () => import('@/views/NotFoundView.vue'),
        meta: { titleKey: 'notFound.title' },
      },
    ],
  })

  let intent: 'list' | 'back' | 'traverse' | 'legacy' | null = null
  let position = history.state.position
  const editReturns = new WeakMap<object, NonNullable<typeof result>>()
  // The public APIs resolve raw strings before guards run. Clean old links before that step,
  // and distinguish a fresh Library visit from a return to the very same public URL.
  const push = router.push.bind(router)
  const replace = router.replace.bind(router)
  const resolve = router.resolve.bind(router)
  const cleanTarget = (to: RouteLocationRaw, current?: typeof router.currentRoute.value) =>
    cleanListTarget(to, (target) => resolve(target, current).path)
  router.resolve = (to: RouteLocationRaw, current?: typeof router.currentRoute.value) =>
    resolve(cleanTarget(to, current), current)
  function navigate(to: RouteLocationRaw, move: Router['push']) {
    const clean = cleanTarget(to)
    intent = clean !== to ? 'legacy' : null
    if (typeof to === 'object' && clean === to) {
      const replay = editReturns.get(to)
      editReturns.delete(to)
      if (listActions.delete(to) || (move === replace && replay === result)) intent = 'list'
    }
    return move(clean)
  }
  router.push = (to) => navigate(to, push)
  router.replace = (to) => navigate(to, replace)
  history.listen((_to, _from, info) => {
    intent = info.delta < 0 ? 'back' : 'traverse'
  })
  router.afterEach((to, from, failure) => {
    // A superseding navigation owns the current intent, not the cancelled one.
    if (isNavigationFailure(failure, NavigationFailureType.cancelled)) return
    const action = intent
    intent = null
    const backToResults =
      action === 'back' &&
      result !== null &&
      result.position === history.state.position &&
      to.fullPath === songListOrigin?.fullPath
    if (failure !== undefined) {
      // Edit Details aborts Back, then replaces with the same target object on confirmation.
      // Only that object and the still-active result can resume the verified return.
      if (
        backToResults &&
        result !== null &&
        from.name === 'song-edit' &&
        isNavigationFailure(failure, NavigationFailureType.aborted)
      ) {
        editReturns.set(to, result)
      }
      if (
        action !== 'list' &&
        to.name === 'library' &&
        isNavigationFailure(failure, NavigationFailureType.duplicated)
      ) {
        forgetSearch()
      }
      return
    }
    if (to.name === 'library') {
      const skip =
        action !== 'legacy' &&
        from.name === 'library' &&
        to.fullPath.split('#')[0] === from.fullPath.split('#')[0] &&
        (to.hash === '#main' ||
          (from.hash === '#main' && (action === 'back' || action === 'traverse')))
      const returning = result !== null && (action === 'list' || backToResults)
      if (!skip && !returning && !(from.name === 'library' && action === 'list')) forgetSearch()
      result = null
    } else if (
      (from.name === 'library' || from.name === 'catalog-audit') &&
      to.name === 'song' &&
      typeof to.params.songId === 'string'
    ) {
      if (action === 'back' || action === 'traverse') {
        // Forward to the item's original entry can still use its public Back link.
        if (action === 'back' || history.state.back !== from.fullPath) songListOrigin = null
        forgetResult()
      } else {
        // The owner may have changed without a route change while either list was open.
        songListOrigin = { name: from.name, fullPath: from.fullPath, query: { ...from.query } }
        result = from.name === 'library' ? { songId: to.params.songId, position } : null
      }
    } else if (
      result === null ||
      result.songId !== to.params.songId ||
      !['song', 'song-chart', 'song-edit', 'song-print', 'perform-song'].includes(String(to.name))
    ) {
      forgetResult()
    }
    position = history.state.position
    // Track the most recent Library or Catalog Audit location before the same-path early return
    // so SongView Back restores the originating list cleanly under both tab and standalone history.
    if (to.name === 'library' || to.name === 'catalog-audit') {
      songListOrigin = {
        name: to.name,
        fullPath: to.fullPath,
        query: { ...to.query },
      }
    }
    // A query change (filters, another arrangement) stays on the same screen: its title
    // and focus stay as they are (MR F27).
    if (from !== START_LOCATION && to.path === from.path) return
    // Screens that name a song set their own title once it's read (useTitle).
    document.title = documentTitle(to.meta.titleKey ?? 'app.name')
    // Never move focus on the initial load (PLAN.md §10).
    if (from === START_LOCATION) return
    // A heading that renders later (its song still being read) takes the focus when it arrives.
    requestHeadingFocus(to.path)
    void nextTick(() => {
      focusHeading(document.querySelector<HTMLElement>('main h1'), to.path)
    })
  })

  return router
}
