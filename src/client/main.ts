// Must stay the first import: it configures Zod before any schema is built (lib/zod-config.ts).
import './lib/zod-config'
import './styles/main.css'
import './styles/print.css'

import { createPinia } from 'pinia'
import { createApp } from 'vue'

import App from './App.vue'
import { initAppLocale } from './lib/locale'
import { initAppTheme } from './lib/theme'
import { startReadiness } from './readiness/runtime'
import { bindChunkRecovery } from './readiness/chunk-recovery'
import { createAppRouter } from './router'
import { useAccountStore } from './stores/account'
import { useLibraryStore } from './stores/library'
import { useReadinessStore } from './stores/readiness'

initAppLocale()
initAppTheme()

const pinia = createPinia()
const router = createAppRouter()
const app = createApp(App).use(pinia).use(router)
const readiness = useReadinessStore(pinia)
const account = useAccountStore(pinia)

// A failed lazy chunk shows a Reload action; it never claims an update exists (PLAN.md §8).
bindChunkRecovery(window, router, () => {
  readiness.reportChunkFailure()
})

// Detect direct `/perform/*` launch synchronously before starting background readiness (C1 PERF-08).
const initialPerformance = router.resolve(window.location.pathname).meta.performance === true

const runtime = startReadiness(
  readiness,
  {
    window,
    freshReplica: import.meta.env.MODE === 'fresh-e2e',
    deps: { indexedDB: window.indexedDB, IDBKeyRange: window.IDBKeyRange },
    serviceWorkerEnabled: import.meta.env.PROD,
    buildId: __BUILD_ID__,
    initialPerformance,
  },
  account,
)

// Keep performance suppression aligned before PerformanceView mounts and across failed navigations.
router.beforeResolve((to) => {
  readiness.setPerformanceActive(to.meta.performance === true)
})
router.afterEach(() => {
  readiness.setPerformanceActive(router.currentRoute.value.meta.performance === true)
})
router.onError(() => {
  readiness.setPerformanceActive(router.currentRoute.value.meta.performance === true)
})

useLibraryStore(pinia).connect(runtime.libraryAccess)

app.mount('#app')
