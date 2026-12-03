import './styles/main.css'

import { createPinia } from 'pinia'
import { createApp } from 'vue'

import App from './App.vue'
import { startReadiness } from './readiness/runtime'
import { createAppRouter, isChunkLoadError } from './router'
import { useReadinessStore } from './stores/readiness'

const pinia = createPinia()
const router = createAppRouter()
const app = createApp(App).use(pinia).use(router)
const readiness = useReadinessStore(pinia)

// A failed lazy chunk shows a Reload action; it never claims an update exists (PLAN.md §8).
router.onError((error: unknown) => {
  if (isChunkLoadError(error)) readiness.recovery = 'chunk-failed'
})
window.addEventListener('vite:preloadError', () => {
  readiness.recovery = 'chunk-failed'
})

startReadiness(readiness, {
  window,
  deps: { indexedDB: window.indexedDB, IDBKeyRange: window.IDBKeyRange },
  serviceWorkerEnabled: import.meta.env.PROD,
  buildId: __BUILD_ID__,
})

app.mount('#app')
