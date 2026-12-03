import { mount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { createPinia, setActivePinia, type Pinia } from 'pinia'
import type { Component } from 'vue'
import { createMemoryHistory, type Router } from 'vue-router'

import { createAppRouter } from '@/router'
import { useReadinessStore, type ReadinessServices, type ReadinessStore } from '@/stores/readiness'

export interface Mounted {
  readonly wrapper: VueWrapper
  readonly store: ReadinessStore
  readonly router: Router
  readonly services: ReadinessServices & { calls: string[] }
}

export function fakeServices(): ReadinessServices & { calls: string[] } {
  const calls: string[] = []
  return {
    calls,
    retryShell: () => {
      calls.push('retryShell')
      return Promise.resolve()
    },
    retryStorage: () => {
      calls.push('retryStorage')
      return Promise.resolve()
    },
    reload: () => {
      calls.push('reload')
    },
  }
}

export function freshStore(): { pinia: Pinia; store: ReadinessStore } {
  const pinia = createPinia()
  setActivePinia(pinia)
  return { pinia, store: useReadinessStore(pinia) }
}

/** Mounts a component with the real router (memory history) and a fresh store. */
export async function mountWithApp(
  component: Component,
  path = '/library',
  setup: (store: ReadinessStore) => void = () => undefined,
): Promise<Mounted> {
  const { pinia, store } = freshStore()
  const services = fakeServices()
  store.connect(services)
  setup(store)
  const router = createAppRouter(createMemoryHistory())
  await router.push(path)
  await router.isReady()
  const wrapper = mount(component, {
    attachTo: document.body,
    global: { plugins: [pinia, router] },
  })
  await flushPromises()
  return { wrapper, store, router, services }
}
