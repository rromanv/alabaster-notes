import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import ScanImportPanel from '@/components/library/ScanImportPanel.vue'
import { t } from '@/copy/en'
import type { runScanBatch } from '@/import/ocr/pipeline'
import * as assets from '@/pwa/ocr-assets'

// Exercise the panel's real lazy admission callbacks, without decoding images in jsdom.
const admitted = vi.fn()
vi.mock('@/import/ocr/pipeline', () => ({
  classifyScanFile: () => Promise.resolve({ ok: true, kind: 'image' }),
  runScanBatch: async (...[items, options]: Parameters<typeof runScanBatch>) => {
    const allowed = (await options.ensureOcrReady()) && (await options.canScan())
    for (const { id } of items) {
      if (allowed) admitted(id, options.lang)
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
  admitted.mockClear()
  vi.spyOn(assets, 'getOcrAssetsStatus').mockResolvedValue(missing)
  vi.spyOn(assets, 'downloadOcrPacks')
})
afterEach(() => {
  wrapper.unmount()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
})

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
  expect(admitted).toHaveBeenCalledExactlyOnceWith('scan-1', 'spa')
  await pick()
  expect(element('scan-download-prompt').text()).toContain('5 MB')
  expect(admitted).toHaveBeenCalledOnce()
  expect(assets.downloadOcrPacks).not.toHaveBeenCalled()
  expect(wrapper.text()).not.toContain(t('import.scan.pack.available'))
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
