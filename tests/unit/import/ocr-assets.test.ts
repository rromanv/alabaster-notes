import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  checkOcrPermission,
  downloadOcrPacks,
  emptyState,
  getOcrAssetsStatus,
  isLanguageAvailableOffline,
} from '@/pwa/ocr-assets'
import { OCR_ASSETS_STATUS_REPLY, type WorkerRequest } from '@/pwa/protocol'

function environment(state?: string) {
  const worker = {
    state,
    postMessage: vi.fn<(request: WorkerRequest, ports: MessagePort[]) => void>(),
  }
  const container = Object.assign(new EventTarget(), {
    controller: state ? null : worker,
    getRegistration: () => Promise.resolve(state ? { active: worker } : undefined),
  })
  vi.stubGlobal('navigator', { serviceWorker: container, onLine: true })
  return { container, worker }
}

describe('scan support requires current control and verified replies', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('Worker', vi.fn())
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it.each([
    ['activating', 'unavailable'],
    ['activated', 'detached'],
  ])('never substitutes a registration (%s) for control', async (state, expected) => {
    const { worker } = environment(state)
    const result = getOcrAssetsStatus()
    await vi.advanceTimersByTimeAsync(1500)
    expect((await result).kind).toBe(expected)
    expect(worker.postMessage).not.toHaveBeenCalled()
  })

  it('waits even with no registration, uses a late claim and rejects a replaced controller', async () => {
    const { container, worker } = environment()
    container.controller = null
    const result = getOcrAssetsStatus()
    await vi.advanceTimersByTimeAsync(500)
    container.controller = worker
    container.dispatchEvent(new Event('controllerchange'))
    await vi.advanceTimersByTimeAsync(0)
    expect(worker.postMessage).toHaveBeenCalledOnce()
    container.controller = null
    container.dispatchEvent(new Event('controllerchange'))
    expect((await result).kind).toBe('unavailable')
    worker.postMessage.mock.calls[0]?.[1][0]?.close()
  })

  it('ignores wrong nonce and invalid messages and times out without claiming availability', async () => {
    const { worker } = environment()
    worker.postMessage.mockImplementation(({ nonce }, [port]) => {
      port?.postMessage({ type: OCR_ASSETS_STATUS_REPLY, nonce: 'wrong' })
      port?.postMessage({ type: OCR_ASSETS_STATUS_REPLY, nonce, buildId: __BUILD_ID__, core: true })
    })
    const result = getOcrAssetsStatus()
    await vi.advanceTimersByTimeAsync(5000)
    const status = await result
    expect(status.kind).toBe('timeout')
    expect(isLanguageAvailableOffline('eng', status)).toBe(false)
    const saved = worker.postMessage.mock.calls[0]
    saved?.[1][0]?.postMessage({ nonce: saved[0].nonce, buildId: 'old' })
    saved?.[1][0]?.close()
    expect(worker.postMessage).toHaveBeenCalledOnce()
  })

  it('distinguishes failed posting and version skew, and does not send aborted downloads', async () => {
    const { worker, container } = environment()
    worker.postMessage.mockImplementationOnce(() => {
      throw new Error('post failed')
    })
    expect((await getOcrAssetsStatus()).kind).toBe('unavailable')
    const cancelled = new AbortController()
    cancelled.abort()
    const result = await downloadOcrPacks(
      container.controller as unknown as ServiceWorker,
      ['core'],
      cancelled.signal,
      vi.fn(),
    )
    expect(result.ok).toBe(false)
    expect(worker.postMessage).toHaveBeenCalledOnce()
    worker.postMessage.mockImplementationOnce(({ nonce }, [port]) => {
      port?.postMessage({ type: OCR_ASSETS_STATUS_REPLY, nonce, buildId: 'previous' })
      port?.close()
    })
    expect((await getOcrAssetsStatus()).kind).toBe('outdated')
  })

  it('refuses missing WebAssembly and separates a dev-only online session from production', async () => {
    vi.stubGlobal('navigator', { onLine: true })
    expect((await getOcrAssetsStatus()).kind).toBe('unsupported')
    const signal = new AbortController().signal
    expect(await checkOcrPermission(emptyState('development'), signal)).toBe('unavailable')
    vi.stubEnv('MODE', 'development')
    vi.stubEnv('DEV', true)
    const dev = await getOcrAssetsStatus()
    expect(dev.kind).toBe('development')
    expect(isLanguageAvailableOffline('eng', dev)).toBe(false)
    expect(await checkOcrPermission(dev, signal)).toBe('allowed')
    vi.stubGlobal('navigator', { onLine: false })
    expect(await checkOcrPermission(dev, signal)).toBe('unavailable')
    vi.stubGlobal('WebAssembly', undefined)
    expect((await getOcrAssetsStatus()).kind).toBe('unsupported')
  })
})
