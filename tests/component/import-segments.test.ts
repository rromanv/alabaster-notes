import { DOMWrapper } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { format, t } from '@/copy/en'
import { hasDirtyForms } from '@/editor/unsaved'
import type { runScanBatch } from '@/import/ocr/pipeline'
import { MAX_CHART_CHARS, MAX_SOURCE_BYTES } from '@/import/read-files'

import { BOB } from '../support/fake-api'
import { libraryApp, type LibraryApp } from './library-harness'

// Supply synthetic extraction results; leave the real queue, URL registry and library checks in place.
vi.mock('@/import/ocr/pipeline', () => ({
  classifyScanFile: () => Promise.resolve({ ok: true, kind: 'pdf' }),
  runScanBatch: async (...[items, options]: Parameters<typeof runScanBatch>) => {
    for (const { id, file } of items) {
      const url = options.registry.register(id, new Blob(['preview']))
      options.onItemDone?.(id, {
        source: await file.text(),
        sourceKind: 'pdf-text',
        pageCount: 1,
        uncertainTokens: [],
        previewPages: [{ url, pageNumber: 1, width: 1, height: 1 }],
      })
    }
  },
}))

let app: LibraryApp
const revoke = vi.fn<(url: string) => void>()
const large = 'x'.repeat(MAX_CHART_CHARS + 1)
const wide = '界'.repeat(MAX_SOURCE_BYTES / 3 + 1)
const batch = (...parts: string[]) => parts.join('\n{new_song}\n')
const mixed = batch('sample one', large, 'sample three')
const cards = () => app.wrapper.findAll('[data-testid="import-card"] h2').map((card) => card.text())
const paste = () => app.wrapper.get<HTMLTextAreaElement>('[data-testid="import-paste"]')

beforeEach(async () => {
  let counter = 0
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:sample-${++counter}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revoke.mockClear())
  app = await libraryApp([], '/import')
})

afterEach(() => {
  app.close()
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

function element(id: string) {
  const target = document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
  if (!target) throw new Error(`Missing ${id}`)
  return new DOMWrapper(target)
}

async function click(id: string) {
  element(id).element.click()
  await app.settle()
}

async function scans(...texts: string[]) {
  const files = texts.map((text, index) => new File([text], `sample-${index + 1}.pdf`))
  const picker = element('import-scan-files')
  Object.defineProperty(picker.element, 'files', { value: files, configurable: true })
  await picker.trigger('change')
  await vi.waitFor(() => {
    expect(app.wrapper.findAll('[data-testid="scan-item-ready"]')).toHaveLength(texts.length)
  })
}

it('retains the middle part and queues a corrected paste once, even with a double click', async () => {
  await paste().setValue(mixed)
  const button = element('review-paste').element
  button.click()
  button.click()
  await app.settle()
  const name = t('import.pastedName')
  expect(cards()).toEqual([`${name} (#1)`, `${name} (#3)`])
  expect(paste().element.value).toBe(large)
  expect(element('paste-recovery').text()).toContain(
    format('import.review.summary', { added: 2, remaining: 1 }),
  )
  expect(element('paste-recovery').text()).toContain(t('import.review.tooLarge'))
  await paste().setValue('xx\0yy')
  await click('review-paste')
  expect(element('paste-recovery').text()).toContain(
    format('import.review.unreadable', { position: 3 }),
  )
  await paste().setValue('fixed')
  await click('review-paste')
  expect(paste().element.value).toBe('')
  expect(cards()).toEqual([`${name} (#1)`, `${name} (#3)`, `${name} (#2)`])
})

it('keeps the original preview through partial acceptance and invalid corrections in the dialog', async () => {
  await scans(mixed)
  await click('scan-item-review-btn')
  await click('scan-review-accept')
  const editor = element('scan-review-dialog').get('textarea')
  expect(editor.element.value).toBe(large)
  expect(element('scan-review-dialog').text()).toContain(t('import.review.tooLarge'))
  expect(cards()).toEqual(['sample-1.pdf (#1)', 'sample-1.pdf (#3)'])
  expect(revoke).not.toHaveBeenCalled()
  await editor.setValue('x\0y')
  await click('scan-review-accept')
  expect(element('scan-review-dialog').text()).toContain(
    format('import.review.unreadable', { position: 2 }),
  )
  await editor.setValue('fixed')
  await click('scan-review-accept')
  expect(cards()).toEqual(['sample-1.pdf (#1)', 'sample-1.pdf (#3)', 'sample-1.pdf (#2)'])
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
})

it('accounts for every ready scan after an all-oversized file, including capacity and retry', async () => {
  await paste().setValue(batch(...Array.from({ length: 99 }, (_, index) => `sample ${index}`)))
  await click('review-paste')
  expect(cards()).toHaveLength(99)
  await scans(batch(large, wide), mixed, 'last sample')
  await click('scan-accept-all-btn')
  expect(cards()).toHaveLength(100)
  expect(cards().at(-1)).toBe('sample-2.pdf (#1)')
  expect(element('scan-import-panel').text()).toContain(
    format('import.review.summary', { added: 1, remaining: 5 }),
  )
  expect(revoke).not.toHaveBeenCalled()
  await click('scan-accept-all-btn')
  expect(element('scan-import-panel').text()).toContain(
    format('import.review.summary', { added: 0, remaining: 5 }),
  )
  await click('import-clear-all')
  await click('scan-accept-all-btn')
  expect(cards()).toEqual(['sample-2.pdf (#3)', 'sample-3.pdf'])
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-3')
  await click('scan-clear-all-btn')
  expect(revoke).toHaveBeenCalledTimes(3)
  expect(element('scan-import-panel').attributes('data-temp-url-count')).toBe('0')
}, 15000)

it('keeps the correct source positions while navigating, editing and discarding parts', async () => {
  await paste().setValue(batch(large, 'queued', wide))
  await click('review-paste')
  const controls = element('paste-recovery')
  await paste().setValue('fixed first')
  await controls.get(`[aria-label="${t('import.review.next')}"]`).trigger('click')
  expect(paste().element.value).toBe(wide)
  expect(controls.text()).toContain(format('import.review.position', { position: '3' }))
  const discard = controls
    .findAll('button')
    .find((button) => button.text() === t('import.review.discard'))
  if (!discard) throw new Error('Missing discard action')
  await discard.trigger('click')
  expect(paste().element.value).toBe('fixed first')
  await click('review-paste')
  const name = t('import.pastedName')
  expect(cards()).toEqual([`${name} (#2)`, `${name} (#1)`])
})

it('retains a failed scan check without misreporting it as a full list', async () => {
  await scans(mixed)
  vi.spyOn(app.library, 'songsNow').mockRejectedValueOnce(new TypeError('test read failed'))
  await click('scan-item-accept-btn')
  expect(cards()).toHaveLength(0)
  expect(element('scan-item-ready').text()).toContain(t('import.review.readFailed'))
  expect(element('scan-item-ready').text()).not.toContain(t('import.review.tooMany'))
  expect(revoke).not.toHaveBeenCalled()
  await click('scan-item-accept-btn')
  expect(cards()).toEqual(['sample-1.pdf (#1)', 'sample-1.pdf (#3)'])
  expect(element('scan-item-ready').text()).toContain(t('import.review.tooLarge'))
  await click('scan-item-discard-btn')
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
})

it('requires consent to leave and revokes only after navigation succeeds', async () => {
  await scans(large)
  await click('scan-item-accept-btn')
  expect(hasDirtyForms()).toBe(true)
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false)
  for (const action of [t('action.keepEditing'), t('action.leave')]) {
    const navigation = app.router.push('/library')
    await app.settle()
    const button = element('confirm-dialog')
      .findAll('button')
      .find((item) => item.text() === action)
    if (!button) throw new Error('Missing leave choice')
    button.element.click()
    await navigation
    await app.settle()
    if (action === t('action.keepEditing')) {
      expect(app.router.currentRoute.value.path).toBe('/import')
      expect(revoke).not.toHaveBeenCalled()
      await click('scan-item-review-btn')
      expect(element('scan-review-dialog').get('textarea').element.value).toBe(large)
    }
  }
  expect(app.router.currentRoute.value.path).toBe('/library')
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
  expect(hasDirtyForms()).toBe(false)
})

it('clears all retained review state and pending consent when the account changes', async () => {
  await paste().setValue(mixed)
  await click('review-paste')
  await scans(large)
  const navigation = app.router.push('/settings')
  await app.settle()
  expect(element('confirm-dialog').exists()).toBe(true)
  await app.switchTo(BOB)
  await navigation
  expect(paste().element.value).toBe('')
  expect(cards()).toHaveLength(0)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
  expect(hasDirtyForms()).toBe(false)
})

it('does not admit a delayed scan after pagehide', async () => {
  await scans('sample')
  let resume = () => {}
  const held = new Promise<void>((resolve) => {
    resume = resolve
  })
  const read = vi.spyOn(app.library, 'songsNow').mockImplementationOnce(async () => {
    await held
    return []
  })
  element('scan-item-accept-btn').element.click()
  await vi.waitFor(() => {
    expect(read).toHaveBeenCalled()
  })
  window.dispatchEvent(new Event('pagehide'))
  resume()
  await app.settle()
  expect(cards()).toHaveLength(0)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
})
