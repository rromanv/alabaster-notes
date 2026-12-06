// Must stay the first import: it configures Zod before any schema is built (lib/zod-config.ts).
import './lib/zod-config'
import './styles/main.css'

import { createPinia } from 'pinia'
import { createApp } from 'vue'

import App from './App.vue'
import { startReadiness } from './readiness/runtime'
import { bindChunkRecovery } from './readiness/chunk-recovery'
import { createAppRouter } from './router'
import { useAccountStore } from './stores/account'
import { useLibraryStore } from './stores/library'
import { useReadinessStore } from './stores/readiness'

const pinia = createPinia()
const router = createAppRouter()
const app = createApp(App).use(pinia).use(router)
const readiness = useReadinessStore(pinia)
const account = useAccountStore(pinia)

// A failed lazy chunk shows a Reload action; it never claims an update exists (PLAN.md §8).
bindChunkRecovery(window, router, () => {
  readiness.reportChunkFailure()
})

const runtime = startReadiness(
  readiness,
  {
    window,
    deps: { indexedDB: window.indexedDB, IDBKeyRange: window.IDBKeyRange },
    serviceWorkerEnabled: import.meta.env.PROD,
    buildId: __BUILD_ID__,
  },
  account,
)
useLibraryStore(pinia).connect(runtime.libraryAccess)

app.mount('#app')
