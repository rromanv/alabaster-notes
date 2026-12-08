import { nextTick } from 'vue'
import {
  createRouter,
  createWebHistory,
  START_LOCATION,
  type Router,
  type RouterHistory,
} from 'vue-router'

import { documentTitle, type CopyKey } from '@/copy/en'
import { focusHeading, requestHeadingFocus } from '@/lib/route-focus'

declare module 'vue-router' {
  interface RouteMeta {
    titleKey?: CopyKey
    performance?: boolean
  }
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
        path: '/songs/:songId/chart',
        name: 'song-chart',
        component: () => import('@/views/ChartEditorView.vue'),
        meta: { titleKey: 'editor.title' },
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
        path: '/setlists/:setlistId',
        name: 'setlist',
        component: () => import('@/views/SetlistDetailView.vue'),
        meta: { titleKey: 'nav.setlists' },
      },
      {
        path: '/perform/song/:songId',
        name: 'perform-song',
        component: () => import('@/views/PerformanceView.vue'),
        meta: { titleKey: 'perform.title', performance: true },
      },
      {
        path: '/perform/setlist/:setlistId',
        name: 'perform-setlist',
        component: () => import('@/views/PerformanceView.vue'),
        meta: { titleKey: 'perform.title', performance: true },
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
