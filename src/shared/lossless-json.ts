/** Wire JSON must be injective over accepted values. Reject before a schema can strip
 * evidence, coerce unsafe numbers or accept the last occurrence of a duplicate key. */
function invalid(): never {
  throw new TypeError('Invalid portable JSON')
}

const forbidden = new Set(['__proto__', 'prototype', 'constructor'])
// The shared TS project is ES-only. The caller supplies its own Web Crypto and UTF-8 decoder.
export function encodedSize(text: string): number {
  let bytes = 0
  for (const point of text) {
    const code = point.charCodeAt(0)
    bytes += code < 128 ? 1 : code < 2048 ? 2 : point.length === 1 ? 3 : 4
  }
  return bytes
}

export function portableText(text: string): boolean {
  // In Unicode mode a complete surrogate pair is a single scalar, not a surrogate.
  return !text.includes('\0') && !/[\ud800-\udfff]/u.test(text)
}

export function canonicalJson(value: unknown, depth = 0): string {
  if (depth > 64) return invalid()
  if (value === null || typeof value === 'boolean' || typeof value === 'string')
    return JSON.stringify(value)
  if (typeof value === 'number') {
    if (
      !Number.isFinite(value) ||
      Object.is(value, -0) ||
      (Number.isInteger(value) && !Number.isSafeInteger(value))
    )
      return invalid()
    return JSON.stringify(value)
  }
  if (typeof value !== 'object') return invalid()
  if (Object.getOwnPropertySymbols(value).length) return invalid()
  const keys = Object.keys(value)
  if (Array.isArray(value)) {
    if (value.length !== keys.length || keys.some((key, index) => key !== String(index)))
      return invalid()
    return `[${value.map((item: unknown) => canonicalJson(item, depth + 1)).join(',')}]`
  }
  const proto: unknown = Object.getPrototypeOf(value)
  if (
    proto !== null &&
    (Object.getPrototypeOf(proto) !== null ||
      Object.prototype.toString.call(value) !== '[object Object]')
  )
    return invalid()
  if (Object.getOwnPropertyNames(value).length !== keys.length) return invalid()
  const fields = keys.sort().map((key) => {
    const field = Object.getOwnPropertyDescriptor(value, key)
    if (!field || !('value' in field) || forbidden.has(key)) return invalid()
    return `${JSON.stringify(key)}:${canonicalJson(field.value, depth + 1)}`
  })
  return `{${fields.join(',')}}`
}

/** Decode only primitive tokens with the platform parser; object construction is explicit. */
export function parsePortableJson(text: string, maxBytes: number): unknown {
  if (text.length > maxBytes || encodedSize(text) > maxBytes || !portableText(text))
    return invalid()
  let offset = 0
  let remaining = Math.min(500_000, maxBytes)
  const whitespace = /[\t\n\r ]*/y
  const primitive = /true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/y
  function skip() {
    whitespace.lastIndex = offset
    whitespace.exec(text)
    offset = whitespace.lastIndex
  }
  function string(): string {
    const start = offset
    if (text[offset++] !== '"') return invalid()
    while (offset < text.length) {
      const unit = text[offset++]
      if (unit === '\\') offset++
      else if (unit === '"') return JSON.parse(text.slice(start, offset)) as string
    }
    return invalid()
  }
  function read(depth: number): unknown {
    if (--remaining < 0 || depth > 64) return invalid()
    skip()
    const first = text[offset]
    if (first === '"') return string()
    if (first !== '[' && first !== '{') {
      primitive.lastIndex = offset
      const token = primitive.exec(text)?.[0]
      if (!token) return invalid()
      offset += token.length
      const value: unknown = JSON.parse(token)
      // Require ECMAScript spelling for numbers: no rounding, -0 or exponent overflow.
      if (typeof value === 'number' && canonicalJson(value) !== token) return invalid()
      return value
    }
    const closing = first === '[' ? ']' : '}'
    const record: Record<string, unknown> = {}
    const items: unknown[] = []
    offset++
    skip()
    if (text[offset] !== closing) {
      for (;;) {
        if (first === '[') items.push(read(depth + 1))
        else {
          const key = string()
          if (forbidden.has(key) || Object.hasOwn(record, key)) return invalid()
          skip()
          if (text[offset++] !== ':') return invalid()
          record[key] = read(depth + 1)
        }
        skip()
        if (text[offset] === closing) break
        if (text[offset++] !== ',') return invalid()
        skip()
      }
    }
    offset++
    return first === '[' ? items : record
  }
  const result = read(0)
  skip()
  if (offset !== text.length) return invalid()
  return result
}

export async function fingerprint(
  value: unknown,
  digestBytes: (text: string) => Promise<ArrayBuffer>,
): Promise<string> {
  const digest = await digestBytes(canonicalJson(value))
  return Array.from(new Uint8Array(digest), (part) => part.toString(16).padStart(2, '0')).join('')
}
