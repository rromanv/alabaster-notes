import { flushPromises } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'

import AccountSection from '@/components/AccountSection.vue'
import LibraryGate from '@/components/LibraryGate.vue'
import SettingsView from '@/views/SettingsView.vue'
import { format, t } from '@/copy/en'
import { useAccountStore, type AccountStore } from '@/stores/account'
import { useLibraryStore } from '@/stores/library'
import type { useReadinessStore } from '@/stores/readiness'

import { mountWithApp, type Mounted } from './mount'

type ReadinessStore = ReturnType<typeof useReadinessStore>

/** A3 account and songbook UI (A3 PLAN.md §4.6, §15 C6). */
let mounted: Mounted | undefined

afterEach(() => {
  mounted?.wrapper.unmount()
  mounted = undefined
  document.body.innerHTML = ''
})

const ALICE = {
  userId: '10000000-0000-4000-8000-000000000001',
  email: 'alice@example.test',
  libraryId: '20000000-0000-4000-8000-000000000001',
}

const BOB_ID = '10000000-0000-4000-8000-000000000002'

interface Calls {
  readonly list: string[]
}

async function mountWith(
  component: object,
  library: 'absent' | 'incomplete' | 'complete',
  setup: (account: AccountStore, readiness: ReadinessStore) => void,
  online = true,
): Promise<Mounted & { account: AccountStore; calls: Calls }> {
  const calls: Calls = { list: [] }
  let account: AccountStore | undefined
  mounted = await mountWithApp(component, '/settings', (store) => {
    store.database = 'open'
    store.library = library
    store.online = online
    account = useAccountStore()
    account.profile = ALICE
    if (library === 'complete') {
      useLibraryStore().session = { userId: ALICE.userId, libraryId: ALICE.libraryId }
    }
    account.connect({
      tryAgain: () => {
        calls.list.push('tryAgain')
        return Promise.resolve()
      },
      signIn: () => {
        calls.list.push('signIn')
      },
      signOut: () => {
        calls.list.push('signOut')
      },
      switchAccount: (targetUserId, shownOutbox) => {
        calls.list.push(`switch ${targetUserId}`)
        return Promise.resolve(shownOutbox === account?.outbox ? 'switched' : 'ask-again')
      },
      removeLocalData: () => {
        calls.list.push('removeLocalData')
        return Promise.resolve('removed')
      },
      readOutboxToken: () => Promise.resolve({ count: account?.outbox ?? 0, token: '' }),
      retryPendingRemovals: () => {
        calls.list.push('retryPendingRemovals')
        return Promise.resolve()
      },
    })
    setup(account, store)
  })
  if (account === undefined) throw new Error('no account store')
  return { ...mounted, account, calls }
}

const gate = {
  components: { LibraryGate },
  template: '<LibraryGate><p data-testid="slot-content">ok</p></LibraryGate>',
}

describe('AccountSection', () => {
  it('shows whose songbook this is, and the account ID under For support', async () => {
    const { wrapper } = await mountWith(AccountSection, 'complete', () => undefined)
    expect(wrapper.get('[data-testid="account-owner"]').text()).toBe(
      format('account.owner', { email: ALICE.email }),
    )
    expect(wrapper.get('summary').text()).toBe(t('account.support'))
    expect(wrapper.get('[data-testid="account-id"]').text()).toBe(ALICE.userId)
    expect(wrapper.find('[data-testid="account-notice"]').exists()).toBe(false)
  })

  it('signed out: leads with what is safe and offers Sign In', async () => {
    const { wrapper, calls } = await mountWith(AccountSection, 'complete', (a) => {
      a.session = 'signed-out'
    })
    const notice = wrapper.get('[data-testid="account-notice"]')
    expect(notice.text()).toContain(t('account.safe'))
    expect(notice.text()).toContain(t('account.signedOut'))
    await notice.get('button').trigger('click')
    expect(calls.list).toEqual(['signIn'])
  })

  it('offline: no Sign In button', async () => {
    const { wrapper } = await mountWith(
      AccountSection,
      'complete',
      (a) => {
        a.session = 'signed-out'
      },
      false,
    )
    expect(wrapper.get('[data-testid="account-notice"]').find('button').exists()).toBe(false)
  })

  it('an incomplete songbook shows no session notice here (the songbook line has it)', async () => {
    const { wrapper } = await mountWith(AccountSection, 'incomplete', (a) => {
      a.session = 'signed-out'
      a.mismatch = { email: 'bob@example.test', userId: BOB_ID }
    })
    expect(wrapper.find('[data-testid="account-notice"]').exists()).toBe(false)
  })

  it('mismatch: Switch asks Settings for its dialog (MR F31)', async () => {
    const { wrapper } = await mountWith(AccountSection, 'complete', (a) => {
      a.mismatch = { email: 'bob@example.test', userId: BOB_ID }
    })
    await wrapper.get('[data-testid="account-notice"]').get('button').trigger('click')
    expect(wrapper.emitted('switch')).toHaveLength(1)
    expect(document.querySelector('[data-testid="switch-dialog"]')).toBeNull()
  })

  it('mismatch in Settings: Switch opens the dialog; Cancel changes nothing; confirm switches', async () => {
    const { wrapper, calls } = await mountWith(SettingsView, 'complete', (a) => {
      a.mismatch = { email: 'bob@example.test', userId: BOB_ID }
    })
    const notice = wrapper.get('[data-testid="account-notice"]')
    expect(notice.text()).toContain(
      format('account.mismatch', { current: 'bob@example.test', owner: ALICE.email }),
    )
    await notice.get('button').trigger('click')
    await flushPromises()
    const dialog = document.querySelector('[data-testid="switch-dialog"]')
    expect(dialog?.textContent).toContain(
      format('account.switch.title', { current: 'bob@example.test' }),
    )
    expect(dialog?.textContent).toContain(format('account.switch.body', { owner: ALICE.email }))
    const buttons = [...(dialog?.querySelectorAll('button') ?? [])]
    expect(document.activeElement?.textContent.trim()).toBe(t('action.cancel'))
    buttons.find((b) => b.textContent.trim() === t('action.cancel'))?.click()
    await flushPromises()
    expect(calls.list).toEqual([])
    await notice.get('button').trigger('click')
    await flushPromises()
    const confirm = [
      ...document.querySelectorAll<HTMLButtonElement>('[data-testid="switch-dialog"] button'),
    ].find((b) => b.textContent.trim() === t('account.switch.confirm'))
    confirm?.click()
    await flushPromises()
    expect(calls.list).toEqual([`switch ${BOB_ID}`])
  })
})

describe('SettingsView songbook line', () => {
  it('an incomplete mismatch: Switch opens the confirmation dialog, never a retry', async () => {
    const { wrapper, calls } = await mountWith(SettingsView, 'incomplete', (a, readiness) => {
      readiness.shell = 'verified'
      a.session = 'signed-in'
      a.mismatch = { email: 'bob@example.test', userId: BOB_ID }
    })
    const line = wrapper.get('[data-testid="songbook-line"]')
    expect(line.text()).toContain(
      format('account.mismatchIncomplete', { current: 'bob@example.test', owner: ALICE.email }),
    )
    await line.get('button').trigger('click')
    await flushPromises()
    const dialog = document.querySelector('[data-testid="switch-dialog"]')
    expect(dialog?.textContent).toContain(
      format('account.switch.bodyIncomplete', { owner: ALICE.email }),
    )
    expect(calls.list).toEqual([])
    ;[...document.querySelectorAll<HTMLButtonElement>('[data-testid="switch-dialog"] button')]
      .find((b) => b.textContent.trim() === t('account.switch.confirm'))
      ?.click()
    await flushPromises()
    expect(calls.list).toEqual([`switch ${BOB_ID}`])
  })
})

describe('LibraryGate with A3 signals', () => {
  it('renders its slot content when the songbook is complete', async () => {
    const { wrapper } = await mountWith(gate, 'complete', (a) => {
      a.counts = { songs: 150, drafts: 20, setlists: 3 }
    })
    expect(wrapper.get('[data-testid="slot-content"]').text()).toBe('ok')
  })

  it('downloading shows the approved line with a named progress bar', async () => {
    const { wrapper } = await mountWith(gate, 'incomplete', (a) => {
      a.bootstrap = 'downloading'
      a.progress = { received: 40, total: 100 }
    })
    expect(wrapper.text()).toContain(t('readiness.downloading'))
    const bar = wrapper.get('[data-testid="download-progress"]')
    expect(bar.attributes('aria-label')).toBe(t('readiness.downloading'))
    expect(bar.attributes('max')).toBe('100')
    expect(bar.attributes('value')).toBe('40')
  })

  it.each([
    ['signed-out', 'enroll.signInToFinish', 'signIn'],
    ['denied', 'access.denied', 'tryAgain'],
  ] as const)('%s: the songbook line and its action', async (session, body, call) => {
    const { wrapper, calls } = await mountWith(gate, 'incomplete', (a) => {
      a.session = session
    })
    expect(wrapper.text()).toContain(t(body))
    await wrapper.get('button').trigger('click')
    expect(calls.list).toEqual([call])
  })
})
