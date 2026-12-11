import { nextTick } from 'vue'
import {
  createRouter,
  createWebHistory,
  START_LOCATION,
  type LocationQuery,
  type Router,
  type RouterHistory,
} from 'vue-router'

import { documentTitle, type CopyKey } from '@/copy'
import { focusHeading, requestHeadingFocus } from '@/lib/route-focus'

export interface SongListOrigin {
  readonly name: 'library' | 'catalog-audit'
  readonly fullPath: string
  readonly query: LocationQuery
}

let songListOrigin: SongListOrigin | null = null

export function getSongListOrigin(): SongListOrigin | null {
  return songListOrigin
}

export function resetSongListOrigin(): void {
  songListOrigin = null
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
  const web = createWebHistory(base)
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
  history: RouterHistory = isStandalonePwa() ? createStandaloneWebHistory() : createWebHistory(),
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

  router.afterEach((to, from, failure) => {
    if (failure !== undefined) return
    // Track the most recent Library or Catalog Audit location before the same-path early return
    // so SongView Back restores the originating list cleanly under both tab and standalone history.
    if (to.name === 'library' || to.name === 'catalog-audit') {
      songListOrigin = {
        name: to.name,
        fullPath: to.fullPath,
        query: { ...to.query },
      }
    }
    // A query change (search, filters, another arrangement) stays on the same screen: its title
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
