import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import ScanImportPanel from '@/components/library/ScanImportPanel.vue'
import ScanReviewDialog from '@/components/library/ScanReviewDialog.vue'
import { t } from '@/copy/en'
import type { classifyScanFile, runScanBatch } from '@/import/ocr/pipeline'
import type { ScanQueueItem } from '@/import/ocr/types'
import { startReview } from '@/import/segments'
import * as assets from '@/pwa/ocr-assets'

const classify = vi.hoisted(() => vi.fn<typeof classifyScanFile>())
const runBatch = vi.hoisted(() => vi.fn<typeof runScanBatch>())

vi.mock('@/import/ocr/pipeline', () => ({
  classifyScanFile: classify,
  runScanBatch: runBatch,
}))

const worker = new EventTarget() as ServiceWorker
const confirmedState = {
  ...assets.emptyState('checking'),
  kind: 'confirmed' as const,
  worker,
  packBytes: { pdf: 1024, core: 1024, eng: 1024, spa: 1024 },
}

beforeEach(() => {
  classify.mockReset().mockResolvedValue({ ok: true, kind: 'image' })
  runBatch.mockReset()
  vi.spyOn(assets, 'getOcrAssetsStatus').mockResolvedValue(confirmedState)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ScanImportPanel Smart Scan toggle & notices', () => {
  it('defaults to On-device mode, switches to Smart Scan, and shows Smart Scan badge & fallback notice', async () => {
    runBatch.mockImplementationOnce((items, options) => {
      expect(options.mode).toBe('smart')
      const item = items[0]
      if (item !== undefined) {
        options.onItemDone?.(item.id, {
          source: '{start_of_verse: Verse 1}\n[G]Hello\n{end_of_verse}',
          uncertainTokens: [],
          previewPages: [],
          sourceKind: 'ai',
          pageCount: 1,
        })
      }
      return Promise.resolve()
    })
    runBatch.mockImplementationOnce((items, options) => {
      expect(options.mode).toBe('smart')
      const item = items[0]
      if (item !== undefined) {
        options.onItemDone?.(item.id, {
          source: 'Fallback line',
          uncertainTokens: [],
          previewPages: [],
          sourceKind: 'ocr',
          pageCount: 1,
          usedFallback: true,
        })
      }
      return Promise.resolve()
    })

    const wrapper = mount(ScanImportPanel, {
      props: { disabled: false, sessionKey: 'local', acceptScans: () => Promise.resolve(0) },
    })
    await flushPromises()

    expect(wrapper.get('[data-testid="scan-mode-hint"]').text()).toBe(
      t('import.scan.mode.localHint'),
    )

    await wrapper.get('[data-testid="scan-mode-smart"]').trigger('click')
    expect(wrapper.get('[data-testid="scan-mode-hint"]').text()).toBe(
      t('import.scan.mode.smartHint'),
    )

    const picker = wrapper.get('[data-testid="import-scan-files"]')
    Object.defineProperty(picker.element, 'files', {
      configurable: true,
      value: [new File(['img'], 'chart.jpg', { type: 'image/jpeg' })],
    })
    await picker.trigger('change')
    await flushPromises()

    expect(wrapper.get('[data-testid="scan-item-ready"]').text()).toContain(
      t('import.scan.source.ai'),
    )

    Object.defineProperty(picker.element, 'files', {
      configurable: true,
      value: [new File(['img'], 'fallback.jpg', { type: 'image/jpeg' })],
    })
    await picker.trigger('change')
    await flushPromises()

    expect(wrapper.get('[data-testid="scan-item-fallback-notice"]').text()).toBe(
      t('import.scan.status.fallbackNotice'),
    )
    wrapper.unmount()
  })
})

describe('ScanReviewDialog Smart Scan badge & parser warnings', () => {
  it('displays Smart Scan badge, verification reminder, and calm parser warnings for Smart Scan items', async () => {
    const source = [
      '{start_of_verse: Verse 1}',
      '[Gweird]Amazing grace',
      '[Sol]Cantamos hoy',
      '{end_of_chorus}',
    ].join('\n')

    const item: ScanQueueItem = {
      id: 'ai-1',
      name: 'two-col.png',
      kind: 'image',
      file: null,
      status: 'ready',
      sourceKind: 'ai',
      pageCount: 1,
      currentPage: 1,
      review: startReview(source),
      editedByUser: false,
      uncertainTokens: [],
      previewPages: [],
      errorReason: null,
      errorPages: null,
    }

    const wrapper = mount(ScanReviewDialog, {
      attachTo: document.body,
      props: {
        open: true,
        item,
        batchIndex: 0,
        batchTotal: 1,
        busy: false,
        accepting: false,
      },
    })
    await flushPromises()

    const dialog = document.body.querySelector('[data-testid="scan-review-dialog"]')
    expect(dialog?.textContent).toContain(t('import.scan.source.ai'))
    expect(dialog?.textContent).toContain(t('import.scan.review.aiReminder'))

    const warnings = document.body.querySelector('[data-testid="scan-review-parser-warnings"]')
    expect(warnings?.textContent).toContain(t('import.scan.review.parserWarningsHeading'))
    expect(warnings?.textContent).toContain('Gweird')
    expect(warnings?.textContent).toContain(t('lint.solfegeChords'))
    expect(warnings?.textContent).toContain(t('lint.sectionMismatch'))

    wrapper.unmount()
  })
})
