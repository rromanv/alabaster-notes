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
  readonly #byItem = new Map<string, Set<string>>()

  constructor(ops: ObjectUrlOps = DEFAULT_OPS) {
    this.#ops = ops
  }

  register(itemId: string, blob: Blob): string {
    const url = this.#ops.createObjectURL(blob)
    let urls = this.#byItem.get(itemId)
    if (urls === undefined) {
      urls = new Set<string>()
      this.#byItem.set(itemId, urls)
    }
    urls.add(url)
    return url
  }

  urlsFor(itemId: string): readonly string[] {
    const urls = this.#byItem.get(itemId)
    return urls === undefined ? [] : [...urls]
  }

  revokeItem(itemId: string): number {
    const urls = this.#byItem.get(itemId)
    if (urls === undefined) return 0
    this.#byItem.delete(itemId)
    let count = 0
    for (const url of urls) {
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
