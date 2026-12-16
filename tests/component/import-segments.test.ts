import { DOMWrapper, flushPromises } from '@vue/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { format, t } from '@/copy/en'
import { hasDirtyForms } from '@/editor/unsaved'
import type { runScanBatch } from '@/import/ocr/pipeline'
import { MAX_SCAN_BATCH_FILES, type UncertainToken } from '@/import/ocr/types'
import { MAX_CHART_CHARS, MAX_SOURCE_BYTES } from '@/import/read-files'

import { BOB } from '../support/fake-api'
import { libraryApp, type LibraryApp } from './library-harness'

// Supply synthetic extraction results; leave the real queue, URL registry and library checks in place.
const classify = vi.hoisted(() => vi.fn(() => Promise.resolve({ ok: true, kind: 'pdf' })))
let holdSecond: Promise<void> | undefined
let flags: UncertainToken[] = []
vi.mock('@/import/ocr/pipeline', () => ({
  classifyScanFile: classify,
  runScanBatch: async (...[items, options]: Parameters<typeof runScanBatch>) => {
    for (const [index, { id, file }] of items.entries()) {
      if (!file) throw new Error('Missing queued file')
      options.onItemStart?.(id)
      if (index === 1) await holdSecond
      if (options.signal?.aborted) return
      if ((await file.text()) === 'exhausted') {
        options.onItemError?.(id, 'previewFull')
        continue
      }
      const url = options.registry.register(id, new Blob(['preview']), { width: 1, height: 1 })
      options.onItemDone?.(id, {
        source: await file.text(),
        sourceKind: 'pdf-text',
        pageCount: 1,
        uncertainTokens: flags,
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
  holdSecond = undefined
  flags = []
  classify.mockClear()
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

async function selectFiles(id: string, files: File[]) {
  const picker = element(id)
  Object.defineProperty(picker.element, 'files', { value: files, configurable: true })
  await picker.trigger('change')
}

async function pick(...texts: string[]) {
  const files = texts.map((text, index) => new File([text], `sample-${index + 1}.pdf`))
  await selectFiles('import-scan-files', files)
}

async function scans(...texts: string[]) {
  await pick(...texts)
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
  const status = element('paste-complete')
  expect(status.attributes('role')).toBe('status')
  expect(status.text()).toBe(format('import.review.summary', { added: 1, remaining: 0 }))
  await paste().setValue('next sample')
  expect(status.text()).toBe('')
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
  await editor.setValue('\u{10400}x\0y')
  await click('scan-review-accept')
  expect(element('scan-recovery').text()).toContain(
    format('import.review.unreadable', { position: 3 }),
  )
  await editor.setValue('fixed')
  await click('scan-review-accept')
  expect(cards()).toEqual(['sample-1.pdf (#1)', 'sample-1.pdf (#3)', 'sample-1.pdf (#2)'])
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
})

it('keeps a correction and its temporary URL when another file exceeds preview space', async () => {
  await scans(mixed)
  await click('scan-item-review-btn')
  await click('scan-review-accept')
  await element('scan-review-dialog').get('textarea').setValue('corrected inventory')
  await app.wrapper.getComponent({ name: 'ScanReviewDialog' }).vm.$emit('update:open', false)
  await app.settle()
  await pick('exhausted')
  await vi.waitFor(() => {
    expect(element('scan-item-failed').text()).toContain(t('import.scan.error.previewFull'))
    expect(element('scan-failure-status').text()).toContain(t('import.scan.error.previewFull'))
  })
  expect(revoke).not.toHaveBeenCalled()
  await click('scan-item-review-btn')
  expect(element('scan-review-dialog').get('textarea').element.value).toBe('corrected inventory')
  expect(element('scan-review-image').attributes('src')).toBe('blob:sample-1')
  await click('scan-review-accept')
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
  expect(cards()).toHaveLength(3)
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
  const held = deferred()
  const read = vi.spyOn(app.library, 'songsNow').mockImplementationOnce(async () => {
    await held.promise
    return []
  })
  element('scan-item-accept-btn').element.click()
  await vi.waitFor(() => {
    expect(read).toHaveBeenCalled()
  })
  window.dispatchEvent(new Event('pagehide'))
  held.release()
  await app.settle()
  expect(cards()).toHaveLength(0)
  expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
})

function deferred() {
  let release = () => {}
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

it.each(['import-files', 'import-scan-files'])(
  'can discard a queued scan during a slow mixed read from %s without losing corrections',
  async (picker) => {
    await paste().setValue(mixed)
    await click('review-paste')
    await scans('previous inventory')
    const read = deferred()
    const text = new File(['order 41'], 'order.TXT')
    const original = text.arrayBuffer.bind(text)
    vi.spyOn(text, 'arrayBuffer').mockImplementationOnce(async () => {
      await read.promise
      return original()
    })
    await selectFiles(picker, [
      new File(['photo'], 'label.JPG'),
      text,
      new File(['order 42'], 'order.PDF'),
    ])
    try {
      await vi.waitFor(() => {
        expect(app.wrapper.findAll('[data-testid="scan-item-queued"]')).toHaveLength(2)
      })
      expect(element('import-scan-notice').text()).toBe(t('import.route.mixed'))
      expect(element('import-scan-camera-btn').element.matches(':disabled')).toBe(true)
      await element('scan-item-queued')
        .get('[data-testid="scan-item-discard-btn"]')
        .trigger('click')
      expect(element('scan-item-queued').text()).toContain('order.PDF')
      expect(element('scan-item-ready').text()).toContain('sample-1.pdf')
    } finally {
      read.release()
    }
    await vi.waitFor(() => {
      expect(app.wrapper.findAll('[data-testid="scan-item-ready"]')).toHaveLength(2)
    })
    expect(element('scan-queue').text()).not.toContain('label.JPG')
    expect(element('scan-queue').text()).toContain('order.PDF')
    expect(element('scan-import-panel').attributes('data-temp-url-count')).toBe('2')
    expect(cards()).toEqual([
      `${t('import.pastedName')} (#1)`,
      `${t('import.pastedName')} (#3)`,
      'order.TXT',
    ])
    expect(paste().element.value).toBe(large)
    expect(revoke).not.toHaveBeenCalled()
  },
)

it('reports a busy scan path while still admitting text and permits a deliberate retry', async () => {
  const held = deferred()
  classify.mockImplementationOnce(async () => {
    await held.promise
    return { ok: true, kind: 'pdf' }
  })
  await pick('first label')
  const other = new File(['label'], 'next', { type: 'application/pdf' })
  try {
    await vi.waitFor(() => {
      expect(classify).toHaveBeenCalledOnce()
    })
    expect(element('import-scan-camera-btn').element.matches(':disabled')).toBe(true)
    await selectFiles('import-files', [other, new File(['packet 23'], 'packet.txt')])
    await app.settle()
    expect(element('import-scan-notice').text()).toBe(t('import.route.busy'))
    expect(cards()).toEqual(['packet.txt'])
    expect(classify).toHaveBeenCalledOnce()
    await click('scan-cancel-btn')
  } finally {
    held.release()
  }
  await selectFiles('import-files', [other])
  await vi.waitFor(() => {
    expect(element('scan-item-ready').text()).toContain('next')
  })
  expect(element('import-scan-notice').text()).toBe(t('import.route.scans'))
  expect(classify).toHaveBeenCalledTimes(2)
  expect(element('scan-queue').text()).not.toContain('sample-1.pdf')
})

it('keeps the full scan queue and its edited item when adding a mixed selection', async () => {
  await scans(...Array.from({ length: MAX_SCAN_BATCH_FILES }, (_, index) => `label ${index}`))
  await click('scan-item-review-btn')
  await element('scan-review-dialog').get('textarea').setValue('corrected label')
  app.wrapper.getComponent({ name: 'ScanReviewDialog' }).vm.$emit('update:open', false)
  await app.settle()
  await selectFiles('import-files', [
    new File(['overflow'], 'extra.pdf'),
    new File(['record'], 'record.txt'),
  ])
  await app.settle()
  expect(element('scan-intake-errors').text()).toContain(
    format('import.scan.error.tooMany', { max: MAX_SCAN_BATCH_FILES }),
  )
  expect(cards()).toEqual(['record.txt'])
  expect(classify).toHaveBeenCalledTimes(MAX_SCAN_BATCH_FILES)
  expect(revoke).not.toHaveBeenCalled()
  await click('scan-item-review-btn')
  expect(element('scan-review-dialog').get('textarea').element.value).toBe('corrected label')
})

it.each(['session switch', 'pagehide'])(
  'ignores stale picker returns after %s, then accepts a fresh pick',
  async (boundary) => {
    const inputs = ['import-scan-files', 'import-files', 'import-scan-camera'].map(
      (id) => element(id).element,
    )
    await click('import-scan-files-btn')
    if (boundary === 'session switch') await app.switchTo(BOB)
    else {
      window.dispatchEvent(new Event('pagehide'))
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }))
    }
    await app.settle()
    const files = [new File(['old label'], 'old.txt'), new File(['old image'], 'old.png')]
    for (const old of inputs) {
      Object.defineProperty(old, 'files', { value: files, configurable: true })
      old.dispatchEvent(new Event('change', { bubbles: true }))
    }
    await app.settle()
    expect(cards()).toEqual([])
    expect(classify).not.toHaveBeenCalled()
    expect(element('import-scan-notice').text()).toBe('')
    await selectFiles('import-scan-files', [new File(['new label'], 'new.txt')])
    await app.settle()
    expect(cards()).toEqual(['new.txt'])
  },
)

it('reports scans-only retry and treats text-only returns independently while scanning', async () => {
  const held = deferred()
  holdSecond = held.promise
  await pick('prior label', 'processing label')
  try {
    await vi.waitFor(() => {
      expect(element('scan-item-processing').text()).toContain('sample-2.pdf')
    })
    const picker = element('import-scan-files').element
    for (const file of [new File(['image'], 'retry.png'), new File(['label'], 'label.txt')]) {
      Object.defineProperty(picker, 'files', { value: [file], configurable: true })
      picker.dispatchEvent(new Event('change', { bubbles: true }))
      await app.settle()
      if (file.name === 'retry.png') {
        expect(element('import-scan-notice').text()).toBe(t('import.route.busy'))
        expect(document.activeElement).toBe(element('import-scan-notice').element)
        expect(classify).toHaveBeenCalledTimes(2)
      } else {
        expect(element('import-chart-notice').text()).toBe(t('import.route.charts'))
        expect(cards()).toEqual(['label.txt'])
      }
    }
  } finally {
    held.release()
  }
  await app.settle()
  expect(app.wrapper.findAll('[data-testid="scan-item-ready"]')).toHaveLength(2)
  expect(classify).toHaveBeenCalledTimes(2)
})

async function expectPickerLocked() {
  const input = element('import-scan-files').element
  expect(input.matches(':disabled')).toBe(true)
  const before = cards()
  const calls = classify.mock.calls.length
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [new File(['late label'], 'late.txt'), new File(['late image'], 'late.jpg')],
  })
  input.dispatchEvent(new Event('change', { bubbles: true }))
  await app.settle()
  expect(cards()).toEqual(before)
  expect(classify).toHaveBeenCalledTimes(calls)
  expect(element('import-scan-notice').text()).toBe('')
}

it.each([false, true])(
  'holds inputs during delayed navigation and restores on abort (dirty=%s)',
  async (dirty) => {
    if (dirty) {
      await paste().setValue('pending')
      await click('review-paste')
      await scans('scan')
      await click('scan-item-review-btn')
    }
    const destination = deferred()
    const entered = deferred()
    const unregister = app.router.beforeResolve(async () => {
      entered.release()
      await destination.promise
      return false
    })
    const navigation = app.router.push('/settings')
    try {
      if (dirty) {
        await app.settle()
        await expectPickerLocked()
        const confirm = element('confirm-dialog')
          .findAll('button')
          .find((button) => button.text() === t('action.leave'))
        if (!confirm) throw new Error('Missing leave action')
        confirm.element.click()
      }
      await entered.promise
      expect(paste().element.matches(':disabled')).toBe(true)
      await expectPickerLocked()
      if (dirty) {
        expect(element('import-title').element.matches(':disabled')).toBe(true)
        expect(element('scan-review-textarea').element.hasAttribute('readonly')).toBe(true)
      }
    } finally {
      destination.release()
      unregister()
    }
    await navigation
    expect(paste().element.matches(':disabled')).toBe(false)
    if (dirty) {
      expect(element('scan-review-textarea').element.hasAttribute('readonly')).toBe(false)
      expect(revoke).not.toHaveBeenCalled()
    }
  },
)

it('processes a scan classified during a slow paste check without another file pick', async () => {
  const classification = deferred()
  const read = deferred()
  classify.mockImplementationOnce(async () => {
    await classification.promise
    return { ok: true, kind: 'pdf' }
  })
  const index = vi.spyOn(app.library, 'songsNow').mockImplementationOnce(async () => {
    await read.promise
    return []
  })
  await pick('pending scan')
  await vi.waitFor(() => {
    expect(classify).toHaveBeenCalledOnce()
  })
  await paste().setValue('pending paste')
  await click('review-paste')
  expect(index).toHaveBeenCalledOnce()
  classification.release()
  await app.settle()
  read.release()
  await app.settle()
  expect(cards()).toHaveLength(1)
  expect(element('scan-item-ready').exists()).toBe(true)
  await click('scan-item-accept-btn')
  expect(cards()).toHaveLength(2)
  expect(revoke).toHaveBeenCalledOnce()
})

it.each(['close', 'switch'])(
  'defers a later failure while reviewing and handles %s without stale speech',
  async (action) => {
    const later = deferred()
    holdSecond = later.promise
    await pick('office inventory', 'exhausted')
    await vi.waitFor(() => {
      expect(element('scan-item-processing').exists()).toBe(true)
    })
    await click('scan-item-review-btn')
    expect(element('scan-review-dialog').exists()).toBe(true)
    // The account switch also waits on zero-delay timers between database reads.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'], shouldAdvanceTime: true })
    try {
      later.release()
      await flushPromises()
      await vi.advanceTimersByTimeAsync(150)
      expect(element('scan-item-failed').text()).toContain(t('import.scan.error.previewFull'))
      expect(element('scan-failure-status').text()).toBe('')
      if (action === 'close') {
        app.wrapper.getComponent({ name: 'ScanReviewDialog' }).vm.$emit('update:open', false)
        await vi.advanceTimersByTimeAsync(150)
        expect(element('scan-failure-status').text()).toContain(t('import.scan.error.previewFull'))
      } else {
        await app.switchTo(BOB)
        await vi.advanceTimersByTimeAsync(150)
        expect(element('scan-failure-status').text()).toBe('')
        expect(app.wrapper.text()).not.toContain('sample-2.pdf')
      }
    } finally {
      vi.useRealTimers()
    }
  },
)

it('keeps early scans editable and individually actionable while a later scan is processing', async () => {
  const later = deferred()
  holdSecond = later.promise
  try {
    await pick('first', 'later')
    await vi.waitFor(() => {
      expect(element('scan-item-processing').exists()).toBe(true)
    })
    expect(element('scan-item-accept-btn').element.matches(':disabled')).toBe(false)
    await click('scan-item-review-btn')
    const editor = element('scan-review-dialog').get('textarea')
    expect(editor.element.readOnly).toBe(false)
    await editor.setValue(mixed)
    await click('scan-review-accept')
    expect(editor.element.value).toBe(large)
    await editor.setValue('fixed')
    await click('scan-review-accept')
    expect(cards()).toEqual(['sample-1.pdf (#1)', 'sample-1.pdf (#3)', 'sample-1.pdf (#2)'])
    expect(revoke).toHaveBeenCalledExactlyOnceWith('blob:sample-1')
  } finally {
    later.release()
    await app.settle()
  }
  expect(element('scan-item-ready').text()).toContain('sample-2.pdf')
})

it('drops shifted scan flags even when no part was accepted', async () => {
  flags = [
    {
      line: 2,
      page: 1,
      token: 'sample',
      reason: 'lowConfidence',
      confidence: 30,
      normalizedBbox: { x0: 0, y0: 0, x1: 0.2, y1: 0.2 },
    },
  ]
  await scans(`{ns}\n${large}`)
  await click('scan-item-review-btn')
  expect(element('scan-review-flags').exists()).toBe(true)
  await click('scan-review-accept')
  expect(element('scan-review-dialog').get('textarea').element.value).toBe(large)
  expect(element('scan-review-dialog').find('[data-testid="scan-review-flags"]').exists()).toBe(
    false,
  )
  expect(revoke).not.toHaveBeenCalled()
})

it('resets the live text inside the open dialog before repeating the same error', async () => {
  await scans('sample')
  await click('scan-item-review-btn')
  const held = deferred()
  vi.spyOn(app.library, 'songsNow')
    .mockRejectedValueOnce(new Error('first read'))
    .mockImplementationOnce(async () => {
      await held.promise
      throw new Error('second read')
    })
  await click('scan-review-accept')
  const recovery = element('scan-recovery')
  expect(recovery.text()).toContain(t('import.review.readFailed'))
  await click('scan-review-accept')
  expect(recovery.get('[role="status"]').text()).toBe('')
  expect(recovery.text()).not.toContain(t('import.review.readFailed'))
  held.release()
  await app.settle()
  expect(recovery.text()).toContain(t('import.review.readFailed'))
  expect(revoke).not.toHaveBeenCalled()
})
