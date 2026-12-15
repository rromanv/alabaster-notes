import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import ScanImportPanel from '@/components/library/ScanImportPanel.vue'
import { t } from '@/copy/en'
import type { runScanBatch } from '@/import/ocr/pipeline'
import * as assets from '@/pwa/ocr-assets'

// Exercise the panel's real lazy admission callbacks, without decoding images in jsdom.
const admitted = vi.fn<(id: string, lang: string, signal?: AbortSignal) => Promise<void>>()
const classify = vi.hoisted(() =>
  vi.fn<
    () => Promise<{ ok: true; kind: 'image' } | { ok: false; reason: 'dimensions' | 'header' }>
  >(),
)
vi.mock('@/import/ocr/pipeline', () => ({
  classifyScanFile: classify,
  runScanBatch: async (...[items, options]: Parameters<typeof runScanBatch>) => {
    const allowed = (await options.ensureOcrReady()) && (await options.canScan())
    for (const { id } of items) {
      if (allowed) await admitted(id, options.lang, options.signal)
      else options.onItemWaitingAssets?.(id, false)
    }
  },
}))

const worker = new EventTarget() as ServiceWorker
const bytes = { pdf: 2 * 1024 ** 2, core: 3 * 1024 ** 2, eng: 1024 ** 2, spa: 2 * 1024 ** 2 }
const missing = {
  ...assets.emptyState('checking'),
  kind: 'confirmed',
  worker,
  packBytes: bytes,
} as const
let wrapper: ReturnType<typeof mountPanel>
function mountPanel() {
  return mount(ScanImportPanel, {
    props: { disabled: false, sessionKey: 'local', acceptScans: () => Promise.resolve(0) },
  })
}
const element = (id: string) => wrapper.get(`[data-testid="${id}"]`)
async function pick() {
  const picker = element('import-scan-files')
  Object.defineProperty(picker.element, 'files', {
    configurable: true,
    value: [new File(['test'], 'labels.png')],
  })
  await picker.trigger('change')
  await flushPromises()
}

beforeEach(() => {
  classify.mockReset().mockResolvedValue({ ok: true, kind: 'image' })
  admitted.mockReset().mockResolvedValue(undefined)
  vi.spyOn(assets, 'getOcrAssetsStatus').mockResolvedValue(missing)
  vi.spyOn(assets, 'downloadOcrPacks')
})
afterEach(() => {
  vi.useRealTimers()
  wrapper.unmount()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

it.each(['dimensions', 'header'] as const)(
  'announces repeated %s rejections without crossing session changes',
  async (reason) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    classify.mockResolvedValue({ ok: false, reason })
    wrapper = mountPanel()
    const live = element('scan-failure-status')
    const message = t(
      reason === 'dimensions' ? 'import.scan.error.dimensions' : 'import.scan.error.header',
    )
    expect(live.attributes('role')).toBe('status')
    expect(live.classes()).toContain('sr-only')
    for (let index = 0; index < 2; index++) {
      await pick()
      expect(element('scan-intake-errors').text()).toContain(message)
      expect(live.text()).toBe('')
      await vi.advanceTimersByTimeAsync(125)
      expect(live.text()).toContain(message)
    }
    await pick()
    await wrapper.setProps({ sessionKey: 'new' })
    await vi.advanceTimersByTimeAsync(150)
    expect(live.text()).toBe('')
    expect(wrapper.text()).not.toContain('labels.png')
    expect(admitted).not.toHaveBeenCalled()
  },
)

it('only permits explicit development use for the waiting files and selected language', async () => {
  vi.stubEnv('MODE', 'development')
  vi.stubEnv('DEV', true)
  vi.mocked(assets.getOcrAssetsStatus).mockResolvedValue({
    ...assets.emptyState('development'),
    packBytes: bytes,
  })
  wrapper = mountPanel()
  await pick()
  await vi.waitFor(() => {
    expect(element('scan-download-prompt').text()).toContain('4 MB')
  })
  await element('scan-lang-spa').trigger('click')
  expect(element('scan-download-prompt').text()).toContain('5 MB')
  expect(admitted).not.toHaveBeenCalled()
  await element('scan-download-confirm').trigger('click')
  await flushPromises()
  expect(admitted).toHaveBeenCalledExactlyOnceWith('scan-1', 'spa', expect.any(AbortSignal))
  await pick()
  expect(element('scan-download-prompt').text()).toContain('5 MB')
  expect(admitted).toHaveBeenCalledOnce()
  expect(assets.downloadOcrPacks).not.toHaveBeenCalled()
  expect(wrapper.text()).not.toContain(t('import.scan.pack.available'))
})

it('warns before and during online reader startup, and cancels without reusing consent', async () => {
  vi.stubEnv('MODE', 'development')
  vi.stubEnv('DEV', true)
  vi.mocked(assets.getOcrAssetsStatus).mockResolvedValue({
    ...assets.emptyState('development'),
    packBytes: bytes,
  })
  let finish!: () => void
  admitted.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve
    }),
  )
  wrapper = mountPanel()
  await pick()
  const warning = t('import.scan.pack.continues')
  await vi.waitFor(() => {
    expect(element('scan-download-prompt').text()).toContain(warning)
  })
  await element('scan-download-confirm').trigger('click')
  await vi.waitFor(() => {
    expect(admitted).toHaveBeenCalledOnce()
  })
  expect(wrapper.find('[data-testid="scan-download-prompt"]').exists()).toBe(false)
  expect(wrapper.text()).toContain(warning)
  await element('scan-cancel-btn').trigger('click')
  expect(admitted.mock.calls[0]?.[2]?.aborted).toBe(true)
  finish()
  await flushPromises()
  expect(wrapper.find('[data-testid="scan-queue"]').exists()).toBe(false)
  await pick()
  expect(element('scan-download-prompt').text()).toContain(warning)
  expect(admitted).toHaveBeenCalledOnce()
})

it('requires a new click when the recheck expands the missing pack set', async () => {
  vi.mocked(assets.getOcrAssetsStatus).mockResolvedValue({ ...missing, pdf: true, core: true })
  wrapper = mountPanel()
  await pick()
  await vi.waitFor(() => {
    expect(element('scan-download-prompt').text()).toContain('1 MB')
  })
  vi.mocked(assets.getOcrAssetsStatus).mockResolvedValue(missing)
  await element('scan-download-confirm').trigger('click')
  await flushPromises()
  expect(element('scan-download-prompt').text()).toContain('6 MB')
  expect(element('scan-banner-error').text()).toBe(t('import.scan.pack.changed'))
  expect(assets.downloadOcrPacks).not.toHaveBeenCalled()
  expect(admitted).not.toHaveBeenCalled()
})

it.each(['cancel', 'switch', 'pagehide'])('drops a stale preflight after %s', async (action) => {
  wrapper = mountPanel()
  await pick()
  await vi.waitFor(() => {
    expect(element('scan-download-confirm').text()).toBe(t('import.scan.prompt.confirm'))
  })
  let finish!: (status: assets.OcrAssetsState) => void
  vi.mocked(assets.getOcrAssetsStatus).mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve
    }),
  )
  await element('scan-download-confirm').trigger('click')
  if (action === 'cancel') await element('scan-cancel-btn').trigger('click')
  else if (action === 'switch') await wrapper.setProps({ sessionKey: 'next' })
  else window.dispatchEvent(new Event('pagehide'))
  finish(missing)
  await flushPromises()
  expect(assets.downloadOcrPacks).not.toHaveBeenCalled()
  expect(admitted).not.toHaveBeenCalled()
  expect(wrapper.find('[data-testid="scan-queue"]').exists()).toBe(false)
})
