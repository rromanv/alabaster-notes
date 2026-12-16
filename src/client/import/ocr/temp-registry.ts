import type { Size } from './image-header'
import {
  MAX_PREVIEW_BYTES,
  MAX_PREVIEW_IMAGE_DIM,
  PREVIEW_SHARE,
  ScanExtractionError,
} from './types'

export interface ObjectUrlOps {
  readonly createObjectURL: (blob: Blob) => string
  readonly revokeObjectURL: (url: string) => void
}

const DEFAULT_OPS: ObjectUrlOps = {
  createObjectURL: (blob) => URL.createObjectURL(blob),
  revokeObjectURL: (url) => {
    URL.revokeObjectURL(url)
  },
}

/**
 * Single owner of temporary `blob:` object URLs during scan/PDF review (G1 IMP-07).
 * Accepts injectable URL callbacks so Node unit tests verify every lifecycle path without DOM mocks.
 */
export class TempAssetRegistry {
  readonly #ops: ObjectUrlOps
  readonly #byItem = new Map<string, Map<string, number>>()
  #bytes = 0

  constructor(ops: ObjectUrlOps = DEFAULT_OPS) {
    this.#ops = ops
  }

  remainingBytes(): number {
    return MAX_PREVIEW_BYTES - this.#bytes
  }

  register(itemId: string, blob: Blob, { width, height }: Size): string {
    const cost = blob.size + width * height * 4
    if (
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      Math.min(width, height) < 1 ||
      Math.max(width, height) > MAX_PREVIEW_IMAGE_DIM ||
      !blob.size ||
      cost > Math.min(PREVIEW_SHARE, this.remainingBytes())
    ) {
      throw new ScanExtractionError('previewFull')
    }
    const url = this.#ops.createObjectURL(blob)
    let urls = this.#byItem.get(itemId)
    if (urls === undefined) {
      urls = new Map<string, number>()
      this.#byItem.set(itemId, urls)
    }
    urls.set(url, cost)
    this.#bytes += cost
    return url
  }

  urlsFor(itemId: string): readonly string[] {
    const urls = this.#byItem.get(itemId)
    return urls === undefined ? [] : [...urls.keys()]
  }

  revokeItem(itemId: string): number {
    const urls = this.#byItem.get(itemId)
    if (urls === undefined) return 0
    this.#byItem.delete(itemId)
    let count = 0
    for (const [url, cost] of urls) {
      this.#bytes -= cost
      this.#ops.revokeObjectURL(url)
      count += 1
    }
    return count
  }

  revokeAll(): number {
    let count = 0
    for (const itemId of [...this.#byItem.keys()]) {
      count += this.revokeItem(itemId)
    }
    return count
  }

  activeCount(): number {
    let total = 0
    for (const urls of this.#byItem.values()) total += urls.size
    return total
  }
}
