/**
 * An in-memory CacheStorage for worker unit tests. `match` honours `Vary` unless
 * `ignoreVary` is set, like the real Cache API, so tests can prove the worker's
 * canonical lookup does not depend on request headers.
 */
interface Stored {
  readonly requestHeaders: Headers
  readonly response: Response
}

function keyOf(request: RequestInfo | URL): string {
  if (typeof request === 'string') return request
  if (request instanceof URL) return request.href
  return request.url
}

function headersOf(request: RequestInfo | URL): Headers {
  return typeof request === 'object' && 'headers' in request ? request.headers : new Headers()
}

export class FakeCache {
  readonly entries = new Map<string, Stored>()
  /** URLs passed to put(), in call order (A2: the completion marker must be last). */
  readonly putOrder: string[] = []

  match(
    request: RequestInfo | URL,
    options: CacheQueryOptions = {},
  ): Promise<Response | undefined> {
    const stored = this.entries.get(keyOf(request))
    if (stored === undefined) return Promise.resolve(undefined)
    if (options.ignoreVary !== true) {
      const vary = stored.response.headers.get('vary')
      for (const header of (vary ?? '').split(',').map((name) => name.trim())) {
        if (header === '') continue
        if (header === '*') return Promise.resolve(undefined)
        if (headersOf(request).get(header) !== stored.requestHeaders.get(header)) {
          return Promise.resolve(undefined)
        }
      }
    }
    return Promise.resolve(stored.response.clone())
  }

  put(request: RequestInfo | URL, response: Response): Promise<void> {
    this.putOrder.push(keyOf(request))
    this.entries.set(keyOf(request), { requestHeaders: headersOf(request), response })
    return Promise.resolve()
  }

  delete(request: RequestInfo | URL): Promise<boolean> {
    return Promise.resolve(this.entries.delete(keyOf(request)))
  }

  keys(): Promise<Request[]> {
    return Promise.resolve([...this.entries.keys()].map((url) => new Request(url)))
  }
}

export class FakeCacheStorage {
  readonly caches = new Map<string, FakeCache>()
  /** Names passed to delete(), in order. */
  readonly deleted: string[] = []

  open(name: string): Promise<FakeCache> {
    let cache = this.caches.get(name)
    if (cache === undefined) {
      cache = new FakeCache()
      this.caches.set(name, cache)
    }
    return Promise.resolve(cache)
  }

  has(name: string): Promise<boolean> {
    return Promise.resolve(this.caches.has(name))
  }

  delete(name: string): Promise<boolean> {
    this.deleted.push(name)
    return Promise.resolve(this.caches.delete(name))
  }

  keys(): Promise<string[]> {
    return Promise.resolve([...this.caches.keys()])
  }

  /** Only the named form is supported: it never creates a cache, like the real one. */
  match(
    request: RequestInfo | URL,
    options: MultiCacheQueryOptions = {},
  ): Promise<Response | undefined> {
    const { cacheName } = options
    if (cacheName === undefined) {
      return Promise.reject(new Error('The worker never matches across all caches.'))
    }
    const cache = this.caches.get(cacheName)
    return cache === undefined ? Promise.resolve(undefined) : cache.match(request, options)
  }

  /** The shape the worker code expects. */
  asCacheStorage(): CacheStorage {
    return this as unknown as CacheStorage
  }
}
