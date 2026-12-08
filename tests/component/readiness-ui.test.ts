import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import LibraryGate from '@/components/LibraryGate.vue'
import ReadinessNotice from '@/components/ReadinessNotice.vue'
import RecoveryNotice from '@/components/RecoveryNotice.vue'
import StorageErrorNotice from '@/components/StorageErrorNotice.vue'
import { t } from '@/copy/en'
import { formatAppVersion } from '@/lib/version'
import type { DeviceDatabaseState, LibraryState, ShellState } from '@/readiness/derive'
import { useAccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import SettingsView from '@/views/SettingsView.vue'

import { mountWithApp, type Mounted } from './mount'

let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
  document.body.innerHTML = ''
})

async function gate(
  database: DeviceDatabaseState,
  library: LibraryState,
  online = true,
  shell: ShellState = 'checking',
): Promise<Mounted> {
  mounted = await mountWithApp(
    {
      components: { LibraryGate },
      template: '<LibraryGate><p data-testid="slot-content">ready</p></LibraryGate>',
    },
    '/library',
    (store) => {
      store.database = database
      store.library = library
      store.online = online
      store.shell = shell
    },
  )
  return mounted
}

describe('LibraryGate', () => {
  it.each<[DeviceDatabaseState, string]>([
    ['blocked', t('storage.blocked')],
    ['newer-version', t('storage.reloadRequired')],
    ['closed-by-newer-version', t('storage.reloadRequired')],
    ['unavailable', t('storage.unavailable')],
  ])('shows the storage message as an alert for %s', async (database, text) => {
    const { wrapper } = await gate(database, 'unknown')
    expect(wrapper.get('[role="alert"]').text()).toContain(text)
  })

  it('offers Reload for reload-required and Try again for unavailable', async () => {
    let view = await gate('newer-version', 'unknown')
    await view.wrapper.get('button').trigger('click')
    expect(view.services.calls).toEqual(['reload'])
    view.wrapper.unmount()

    view = await gate('unavailable', 'unknown')
    expect(view.wrapper.get('button').text()).toBe(t('action.tryAgain'))
    await view.wrapper.get('button').trigger('click')
    expect(view.services.calls).toEqual(['retryStorage'])
  })

  it.each<[DeviceDatabaseState, LibraryState]>([
    ['opening', 'unknown'],
    ['reconnecting', 'unknown'],
    ['suspended', 'absent'],
    ['open', 'unknown'],
  ])('shows nothing while %s / %s is still being checked', async (database, library) => {
    const { wrapper } = await gate(database, library)
    expect(wrapper.text()).toBe('')
  })

  it('shows the songbook line for an absent library, online and offline', async () => {
    let view = await gate('open', 'absent', true)
    expect(view.wrapper.get('[role="status"]').text()).toBe(t('readiness.notOnDevice'))
    view.wrapper.unmount()
    view = await gate('open', 'absent', false)
    expect(view.wrapper.get('[role="status"]').text()).toBe(t('readiness.notOnDevice'))
  })

  it('shows Incomplete Setup only offline for an incomplete library', async () => {
    let view = await gate('open', 'incomplete', true)
    expect(view.wrapper.text()).toBe(t('readiness.notOnDevice'))
    view.wrapper.unmount()
    view = await gate('open', 'incomplete', false)
    expect(view.wrapper.text()).toBe(t('readiness.incompleteSetup'))
  })

  it('renders its slot content when the library is complete and a session is active', async () => {
    const view = await mountWithApp(
      {
        components: { LibraryGate },
        template: '<LibraryGate><p data-testid="slot-content">ready</p></LibraryGate>',
      },
      '/library',
      (store) => {
        store.database = 'open'
        store.library = 'complete'
        const account = useAccountStore()
        account.profile = {
          userId: 'u1',
          email: 'alice@example.test',
          libraryId: 'lib1',
        }
        useLibraryStore().session = { userId: 'u1', libraryId: 'lib1' }
      },
    )
    mounted = view
    expect(view.wrapper.get('[data-testid="slot-content"]').text()).toBe('ready')
  })

  it('ignores the shell state', async () => {
    const texts: string[] = []
    for (const shell of [
      'checking',
      'error',
      'verified',
      'outdated',
      'detached',
      'superseded',
    ] as const) {
      const view = await gate('open', 'absent', true, shell)
      texts.push(view.wrapper.text())
      view.wrapper.unmount()
    }
    expect(new Set(texts).size).toBe(1)
  })
})

describe('Settings readiness', () => {
  async function settings(setup: Parameters<typeof mountWithApp>[2]): Promise<Mounted> {
    mounted = await mountWithApp(SettingsView, '/settings', setup)
    return mounted
  }

  it('shows the overall message while checking', async () => {
    const { wrapper } = await settings(() => undefined)
    expect(wrapper.get('[data-testid="overall-line"]').text()).toBe(t('readiness.checking'))
  })

  it('re-checks the app line each time Settings opens, without a user action', async () => {
    const view = await settings(() => undefined)
    expect(view.services.rechecks).toBe(1)
    expect(view.services.calls).toEqual([])
  })

  it('shows both lines for setup-incomplete, songbook first', async () => {
    const { wrapper } = await settings((store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'verified'
    })
    const lines = wrapper.findAll('[role="status"]').map((line) => line.text())
    expect(lines).toEqual([t('readiness.notOnDevice'), t('readiness.appSaved')])
    expect(wrapper.text()).not.toContain(t('readiness.readyOffline.title'))
  })

  it('wires Try again on the app line to a new registration attempt', async () => {
    const view = await settings((store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'error'
    })
    const button = view.wrapper.get('[data-testid="app-line"] button')
    expect(button.text()).toBe(t('action.tryAgain'))
    await button.trigger('click')
    expect(view.services.calls).toEqual(['retryShell'])
  })

  it('wires Reload on an outdated app line', async () => {
    const view = await settings((store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'outdated'
    })
    expect(view.wrapper.get('[data-testid="app-line"]').text()).toContain(
      t('readiness.appOutdated'),
    )
    await view.wrapper.get('[data-testid="app-line"] button').trigger('click')
    expect(view.services.calls).toEqual(['reload'])
  })

  it('wires Reload on a detached app line, without claiming the app is ready offline', async () => {
    const view = await settings((store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'detached'
    })
    const line = view.wrapper.get('[data-testid="app-line"]')
    expect(line.text()).toContain(t('readiness.appDetached'))
    expect(line.text()).not.toContain(t('readiness.appSaved'))
    await view.wrapper.get('[data-testid="app-line"] button').trigger('click')
    expect(view.services.calls).toEqual(['reload'])
  })

  it.each([true, false])(
    'a superseded app line says to close and reopen, with no button (online: %s)',
    async (online) => {
      const view = await settings((store) => {
        store.database = 'open'
        store.library = 'absent'
        store.shell = 'superseded'
        store.online = online
      })
      const line = view.wrapper.get('[data-testid="app-line"]')
      expect(line.text()).toBe(t('readiness.appSuperseded'))
      expect(line.findAll('button')).toHaveLength(0)
    },
  )

  it('shows the offline wording when offline, naming the app rather than the songbook', async () => {
    const { wrapper } = await settings((store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'installing'
      store.online = false
    })
    expect(wrapper.get('[data-testid="app-line"]').text()).toBe(t('readiness.appConnectOffline'))
    expect(wrapper.get('[data-testid="songbook-line"]').text()).toBe(t('readiness.notOnDevice'))
  })

  it('wires Try Again on an incomplete app line to the repair', async () => {
    const view = await settings((store) => {
      store.database = 'open'
      store.library = 'absent'
      store.shell = 'incomplete'
    })
    expect(view.wrapper.get('[data-testid="app-line"]').text()).toContain(
      t('readiness.appIncomplete'),
    )
    await view.wrapper.get('[data-testid="app-line"] button').trigger('click')
    expect(view.services.calls).toEqual(['retryShell'])
  })

  it('shows storage errors as an alert with the semantic version and build id below', async () => {
    const { wrapper } = await settings((store) => {
      store.database = 'unavailable'
    })
    expect(wrapper.get('[role="alert"]').text()).toContain(t('storage.unavailable'))
    expect(wrapper.get('[data-testid="app-version"]').text()).toBe(
      formatAppVersion(__APP_VERSION__, __GIT_SHA__, __DEPLOY_CHANNEL__),
    )
    expect(wrapper.get('[data-testid="app-build"]').text()).toBe(__BUILD_ID__)
  })
})

describe('notices', () => {
  it('StorageErrorNotice is an alert and never takes focus', () => {
    const wrapper = mount(StorageErrorNotice, { props: { entry: { body: 'storage.blocked' } } })
    expect(wrapper.attributes('role')).toBe('alert')
    expect(wrapper.find('[tabindex]').exists()).toBe(false)
  })

  it('ReadinessNotice is a status region and renders a title before the body', () => {
    const wrapper = mount(ReadinessNotice, {
      props: {
        entry: { title: 'readiness.readyOffline.title', body: 'readiness.readyOffline.body' },
      },
    })
    expect(wrapper.attributes('role')).toBe('status')
    expect(wrapper.get('strong').text()).toBe('Ready offline.')
  })

  it('RecoveryNotice is a status region with a keyboard-operable Reload button', async () => {
    const wrapper = mount(RecoveryNotice)
    expect(wrapper.attributes('role')).toBe('status')
    const button = wrapper.get('button')
    expect(button.element.tagName).toBe('BUTTON')
    await button.trigger('click')
    expect(wrapper.emitted('reload')).toHaveLength(1)
  })
})
