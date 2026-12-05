import { nextTick } from 'vue'
import {
  createRouter,
  createWebHistory,
  START_LOCATION,
  type Router,
  type RouterHistory,
} from 'vue-router'

import { documentTitle, type CopyKey } from '@/copy/en'

declare module 'vue-router' {
  interface RouteMeta {
    titleKey?: CopyKey
  }
}

/** Matches the dynamic-import failures Chromium, WebKit and Gecko report. */
const CHUNK_LOAD_FAILURE =
  /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|Unable to preload CSS/i

export function isChunkLoadError(error: unknown): boolean {
  return error instanceof Error && CHUNK_LOAD_FAILURE.test(error.message)
}

export function createAppRouter(history: RouterHistory = createWebHistory()): Router {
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
        meta: { titleKey: 'form.newTitle' },
      },
      {
        path: '/songs/:songId',
        name: 'song',
        component: () => import('@/views/SongView.vue'),
        meta: { titleKey: 'nav.library' },
      },
      {
        path: '/songs/:songId/edit',
        name: 'song-edit',
        component: () => import('@/views/SongFormView.vue'),
        meta: { titleKey: 'form.editTitle' },
      },
      {
        path: '/import',
        name: 'import',
        component: () => import('@/views/ImportView.vue'),
        meta: { titleKey: 'import.title' },
      },
      {
        path: '/drafts',
        name: 'drafts',
        component: () => import('@/views/DraftsView.vue'),
        meta: { titleKey: 'nav.drafts' },
      },
      {
        path: '/setlists',
        name: 'setlists',
        component: () => import('@/views/SetlistsView.vue'),
        meta: { titleKey: 'nav.setlists' },
      },
      {
        path: '/settings',
        name: 'settings',
        component: () => import('@/views/SettingsView.vue'),
        meta: { titleKey: 'nav.settings' },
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
    document.title = documentTitle(to.meta.titleKey ?? 'app.name')
    // Never move focus on the initial load (PLAN.md §10).
    if (from === START_LOCATION) return
    // A query change (search, filters) stays on the same screen; focus stays where it is.
    if (to.path === from.path) return
    void nextTick(() => {
      document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true })
    })
  })

  return router
}
