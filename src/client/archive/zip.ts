/**
 * Reusable hardened ZIP archive reader & writer (C1 PLAN.md §3.1, AM3; reused by C2 BAK-03).
 *
 * Performs a raw binary EOCD + Central Directory + Local File Header preflight before JSZip ever
 * loads the archive, enforcing member counts, path/symlink/encryption bans, Local↔Central header
 * byte parity, Info-ZIP 0x7075 parity, canonical empty-file encoding, and zero prepended bytes.
 * Extraction streams through JSZip's `internalStream('uint8array')` with incremental byte caps
 * and IEEE CRC-32 verification so forged headers or ZIP bombs abort before allocating buffers.
 */
import { MAX_ZIP_ENTRIES } from '../../shared/limits'

export { MAX_ZIP_ENTRIES }
export const MAX_ZIP_BYTES = 10 * 1024 * 1024
export const MAX_EXPANDED_BYTES = 20 * 1024 * 1024

export type ZipErrorCode =
  | 'notZip'
  | 'tooLarge'
  | 'tooManyEntries'
  | 'unsafePath'
  | 'duplicatePath'
  | 'encrypted'
  | 'symlink'
  | 'invalidText'
  | 'corrupted'

export class ZipError extends Error {
  override readonly name = 'ZipError'
  readonly code: ZipErrorCode
  constructor(code: ZipErrorCode, detail: string) {
    super(detail)
    this.code = code
  }
}

export class ZipChunkLoadError extends Error {
  override readonly name = 'ZipChunkLoadError'
  constructor(cause?: unknown) {
    super('Could not load ZIP support.', { cause })
  }
}

export interface ZipReadLimits {
  readonly maxArchiveBytes?: number
  readonly maxEntries?: number
  readonly maxExpandedBytes?: number
  /** Per-entry uncompressed byte cap, keyed by validated raw entry name. */
  readonly maxEntryBytes?: (name: string) => number
}

export interface ZipOpenLimits {
  readonly maxArchiveBytes?: number
  readonly maxEntries?: number
}

export interface ZipPreflightEntry {
  readonly name: string
  readonly isDir: boolean
  readonly uncompressedSize: number
}

export interface ZipExtractLimits {
  readonly maxEntryBytes: number
  readonly maxExpandedBytes: number
}

export interface HardenedZipHandle {
  readonly entries: readonly ZipPreflightEntry[]
  extractSelected(
    selectedNames: ReadonlySet<string>,
    limits: ZipExtractLimits,
  ): Promise<Map<string, Uint8Array>>
}

export interface ZipMember {
  readonly name: string
  readonly bytes: Uint8Array
}

// IEEE 802.3 CRC-32 (standard ZIP CRC) ---------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

export function updateCrc32(crc: number, bytes: Uint8Array): number {
  let c = crc >>> 0
  for (let i = 0; i < bytes.length; i++) {
    c = (CRC_TABLE[(c ^ (bytes[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8)
  }
  return c >>> 0
}

export function crc32Of(bytes: Uint8Array): number {
  return (updateCrc32(0xffffffff, bytes) ^ 0xffffffff) >>> 0
}

// Raw ZIP preflight ----------------------------------------------------------------------------

const SIG_EOCD = 0x06054b50
const SIG_CD = 0x02014b50
const SIG_LH = 0x04034b50
const SIG_DD = 0x08074b50
const GPB_ENCRYPTED = 0x0001
const GPB_DATA_DESCRIPTOR = 0x0008
const EXTRA_ZIP64 = 0x0001
const EXTRA_UNICODE_PATH = 0x7075
const MODE_SYMLINK = 0o120000
const MODE_MASK = 0o170000
const CONTROL_RE = /[\u0000-\u001f\u007f]/
const DRIVE_RE = /^[A-Za-z]:/

const utf8Strict = new TextDecoder('utf-8', { fatal: true })

function decodeStrictUtf8(bytes: Uint8Array): string {
  try {
    return utf8Strict.decode(bytes)
  } catch {
    throw new ZipError('unsafePath', 'Entry name is not valid UTF-8.')
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

function validateRawPath(raw: string): { readonly isDir: boolean; readonly canonicalKey: string } {
  if (raw === '' || raw.startsWith('/') || raw.includes('\\') || DRIVE_RE.test(raw)) {
    throw new ZipError('unsafePath', `Unsafe archive path: ${raw}`)
  }
  if (CONTROL_RE.test(raw)) {
    throw new ZipError('unsafePath', 'Control characters in archive path.')
  }
  const isDir = raw.endsWith('/')
  const trimmed = isDir ? raw.slice(0, -1) : raw
  if (trimmed === '') {
    throw new ZipError('unsafePath', 'Empty archive path.')
  }
  const segments = trimmed.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new ZipError('unsafePath', `Invalid path segment in ${raw}`)
    }
  }
  return { isDir, canonicalKey: trimmed.toLowerCase() }
}

function checkExtraFields(extra: Uint8Array, rawNameBytes: Uint8Array, rawName: string): void {
  const view = new DataView(extra.buffer, extra.byteOffset, extra.byteLength)
  let pos = 0
  while (pos + 4 <= extra.length) {
    const id = view.getUint16(pos, true)
    const size = view.getUint16(pos + 2, true)
    pos += 4
    if (pos + size > extra.length) {
      throw new ZipError('corrupted', 'Truncated extra field in ZIP header.')
    }
    if (id === EXTRA_ZIP64) {
      throw new ZipError('tooLarge', 'ZIP64 archives are not supported.')
    }
    if (id === EXTRA_UNICODE_PATH) {
      if (size < 5) throw new ZipError('corrupted', 'Malformed Unicode Path extra field.')
      const version = extra[pos]
      const expectedNameCrc = view.getUint32(pos + 1, true)
      const unicodeBytes = extra.subarray(pos + 5, pos + size)
      if (version !== 1 || expectedNameCrc !== crc32Of(rawNameBytes)) {
        throw new ZipError('unsafePath', 'Unicode Path extra field does not match raw name.')
      }
      const decoded = decodeStrictUtf8(unicodeBytes)
      if (decoded !== rawName) {
        throw new ZipError('unsafePath', 'Unicode Path extra field diverges from raw name.')
      }
    }
    pos += size
  }
  if (pos !== extra.length) {
    throw new ZipError('corrupted', 'Trailing bytes in ZIP extra field.')
  }
}

interface PreflightEntry {
  readonly name: string
  readonly isDir: boolean
  readonly method: number
  readonly crc32: number
  readonly compressedSize: number
  readonly uncompressedSize: number
  readonly maxBytes: number
  readonly localHeaderOffset: number
  readonly recordEnd: number
}

interface PreflightMode {
  readonly strictPerEntryLimits: boolean
  readonly allowDeflateEmptyDir: boolean
}

function findLastEocd(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.length - 22 - 65_535)
  for (let offset = bytes.length - 22; offset >= minOffset; offset--) {
    if (view.getUint32(offset, true) === SIG_EOCD) {
      const commentLen = view.getUint16(offset + 20, true)
      if (offset + 22 + commentLen !== bytes.length) continue
      // Reject any later EOCD signature anywhere after offset so preflight and JSZip cannot diverge.
      for (let scan = offset + 1; scan + 4 <= bytes.length; scan++) {
        if (view.getUint32(scan, true) === SIG_EOCD) {
          throw new ZipError(
            'corrupted',
            'Ambiguous End of Central Directory signature in archive.',
          )
        }
      }
      return offset
    }
  }
  throw new ZipError('corrupted', 'End of Central Directory record not found.')
}

function preflightArchive(
  bytes: Uint8Array,
  limits: Required<ZipReadLimits>,
  mode: PreflightMode = { strictPerEntryLimits: true, allowDeflateEmptyDir: false },
): PreflightEntry[] {
  if (bytes.length < 22) throw new ZipError('corrupted', 'Archive is too small to be a valid ZIP.')
  if (bytes.length > limits.maxArchiveBytes) {
    throw new ZipError('tooLarge', 'Archive exceeds maximum size.')
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const eocdOffset = findLastEocd(bytes, view)

  const diskNum = view.getUint16(eocdOffset + 4, true)
  const cdStartDisk = view.getUint16(eocdOffset + 6, true)
  const entriesOnDisk = view.getUint16(eocdOffset + 8, true)
  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdSize = view.getUint32(eocdOffset + 12, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)

  if (diskNum !== 0 || cdStartDisk !== 0 || entriesOnDisk !== totalEntries) {
    throw new ZipError('corrupted', 'Multi-disk ZIP archives are not supported.')
  }
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipError('tooLarge', 'ZIP64 archives are not supported.')
  }
  // Exact offset equality guarantees JSZip reads from the exact same byte offsets (AM3 / extraBytes === 0).
  if (cdOffset + cdSize !== eocdOffset) {
    throw new ZipError('corrupted', 'Unexpected offset gap or prepended bytes in ZIP archive.')
  }
  if (totalEntries > limits.maxEntries) {
    throw new ZipError('tooManyEntries', 'Archive contains too many entries.')
  }

  const entries: PreflightEntry[] = []
  const seenRaw = new Set<string>()
  const seenCanonical = new Set<string>()
  let declaredTotal = 0
  let pos = cdOffset

  for (let index = 0; index < totalEntries; index++) {
    if (pos + 46 > eocdOffset || view.getUint32(pos, true) !== SIG_CD) {
      throw new ZipError('corrupted', 'Invalid Central Directory entry header.')
    }
    const bitFlag = view.getUint16(pos + 8, true)
    const method = view.getUint16(pos + 10, true)
    const crc32 = view.getUint32(pos + 16, true)
    const compressedSize = view.getUint32(pos + 20, true)
    const uncompressedSize = view.getUint32(pos + 24, true)
    const nameLen = view.getUint16(pos + 28, true)
    const extraLen = view.getUint16(pos + 30, true)
    const commentLen = view.getUint16(pos + 32, true)
    const diskStart = view.getUint16(pos + 34, true)
    const extAttr = view.getUint32(pos + 38, true)
    const localHeaderOffset = view.getUint32(pos + 42, true)

    if (diskStart !== 0) {
      throw new ZipError('corrupted', 'Multi-disk ZIP entries are not supported.')
    }

    if ((bitFlag & GPB_ENCRYPTED) !== 0) {
      throw new ZipError('encrypted', 'Encrypted ZIP entries are not supported.')
    }
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      throw new ZipError('tooLarge', 'ZIP64 entry sizes are not supported.')
    }
    if (method !== 0 && method !== 8) {
      throw new ZipError('corrupted', `Unsupported compression method ${method}.`)
    }
    if (((extAttr >>> 16) & MODE_MASK) === MODE_SYMLINK) {
      throw new ZipError('symlink', 'Symbolic links inside ZIP archives are not allowed.')
    }

    const headerEnd = pos + 46 + nameLen + extraLen + commentLen
    if (headerEnd > eocdOffset) {
      throw new ZipError('corrupted', 'Truncated Central Directory entry.')
    }
    const cdNameBytes = bytes.subarray(pos + 46, pos + 46 + nameLen)
    const cdExtra = bytes.subarray(pos + 46 + nameLen, pos + 46 + nameLen + extraLen)
    const rawName = decodeStrictUtf8(cdNameBytes)
    const { isDir, canonicalKey } = validateRawPath(rawName)
    checkExtraFields(cdExtra, cdNameBytes, rawName)

    if (seenRaw.has(rawName) || seenCanonical.has(canonicalKey)) {
      throw new ZipError('duplicatePath', `Duplicate archive entry: ${rawName}`)
    }
    seenRaw.add(rawName)
    seenCanonical.add(canonicalKey)

    // Verify Local File Header parity, GPB bit-3 agreement, and complete local record bounds.
    if (localHeaderOffset + 30 > cdOffset || view.getUint32(localHeaderOffset, true) !== SIG_LH) {
      throw new ZipError('corrupted', `Invalid Local File Header for ${rawName}.`)
    }
    const lhBitFlag = view.getUint16(localHeaderOffset + 6, true)
    const lhMethod = view.getUint16(localHeaderOffset + 8, true)
    const lhCrc32 = view.getUint32(localHeaderOffset + 14, true)
    const lhCompressedSize = view.getUint32(localHeaderOffset + 18, true)
    const lhUncompressedSize = view.getUint32(localHeaderOffset + 22, true)
    const lhNameLen = view.getUint16(localHeaderOffset + 26, true)
    const lhExtraLen = view.getUint16(localHeaderOffset + 28, true)
    if ((lhBitFlag & GPB_ENCRYPTED) !== 0) {
      throw new ZipError('encrypted', 'Encrypted Local File Header.')
    }
    if ((bitFlag & GPB_DATA_DESCRIPTOR) !== (lhBitFlag & GPB_DATA_DESCRIPTOR)) {
      throw new ZipError('corrupted', `Data descriptor flag mismatch for ${rawName}.`)
    }
    if (lhMethod !== method) {
      throw new ZipError('corrupted', `Compression method mismatch for ${rawName}.`)
    }
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen
    if (dataStart + compressedSize > cdOffset) {
      throw new ZipError('corrupted', `Truncated local entry data for ${rawName}.`)
    }
    const lhNameBytes = bytes.subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lhNameLen)
    const lhExtra = bytes.subarray(localHeaderOffset + 30 + lhNameLen, dataStart)
    if (!bytesEqual(cdNameBytes, lhNameBytes)) {
      throw new ZipError('unsafePath', `Local and Central header names differ for ${rawName}.`)
    }
    checkExtraFields(lhExtra, lhNameBytes, rawName)

    let recordEnd = dataStart + compressedSize
    if ((bitFlag & GPB_DATA_DESCRIPTOR) === 0) {
      if (
        lhCrc32 !== crc32 ||
        lhCompressedSize !== compressedSize ||
        lhUncompressedSize !== uncompressedSize
      ) {
        throw new ZipError('corrupted', `Local and Central sizes/CRC mismatch for ${rawName}.`)
      }
    } else {
      if (lhCrc32 !== 0 || lhCompressedSize !== 0 || lhUncompressedSize !== 0) {
        throw new ZipError('corrupted', `Non-zero local sizes/CRC with bit-3 set for ${rawName}.`)
      }
      const ddStart = dataStart + compressedSize
      const hasSigDescriptor =
        ddStart + 16 <= cdOffset &&
        view.getUint32(ddStart, true) === SIG_DD &&
        view.getUint32(ddStart + 4, true) === crc32 &&
        view.getUint32(ddStart + 8, true) === compressedSize &&
        view.getUint32(ddStart + 12, true) === uncompressedSize
      const hasRawDescriptor =
        !hasSigDescriptor &&
        ddStart + 12 <= cdOffset &&
        view.getUint32(ddStart, true) === crc32 &&
        view.getUint32(ddStart + 4, true) === compressedSize &&
        view.getUint32(ddStart + 8, true) === uncompressedSize
      if (!hasSigDescriptor && !hasRawDescriptor) {
        throw new ZipError('corrupted', `Invalid or missing data descriptor for ${rawName}.`)
      }
      recordEnd = ddStart + (hasSigDescriptor ? 16 : 12)
    }

    const validEmptyStore = method === 0 && compressedSize === 0 && crc32 === 0
    const validEmptyDeflate =
      method === 8 &&
      compressedSize === 2 &&
      crc32 === 0 &&
      bytes[dataStart] === 0x03 &&
      bytes[dataStart + 1] === 0x00

    const maxBytes = isDir ? 0 : limits.maxEntryBytes(rawName)
    if (!isDir) {
      if (mode.strictPerEntryLimits) {
        if (uncompressedSize > maxBytes) {
          throw new ZipError('tooLarge', `Entry ${rawName} exceeds size limit.`)
        }
        declaredTotal += uncompressedSize
        if (declaredTotal > limits.maxExpandedBytes) {
          throw new ZipError('tooLarge', 'Archive uncompressed size exceeds limit.')
        }
      }
      // Canonical empty-file verification so JSZip's 0-byte substitution cannot mask bad payloads.
      if (uncompressedSize === 0 && !validEmptyStore && !validEmptyDeflate) {
        throw new ZipError('corrupted', `Malformed zero-byte entry ${rawName}.`)
      }
    } else {
      const validDir =
        uncompressedSize === 0 &&
        ((compressedSize === 0 && crc32 === 0) || (mode.allowDeflateEmptyDir && validEmptyDeflate))
      if (!validDir) {
        throw new ZipError('corrupted', `Directory entry ${rawName} carries unexpected data.`)
      }
    }

    entries.push({
      name: rawName,
      isDir,
      method,
      crc32,
      compressedSize,
      uncompressedSize,
      maxBytes,
      localHeaderOffset,
      recordEnd,
    })
    pos = headerEnd
  }

  if (pos !== eocdOffset) {
    throw new ZipError('corrupted', 'Trailing data inside Central Directory.')
  }
  if (entries.length > 0) {
    const byOffset = [...entries].sort((a, b) => a.localHeaderOffset - b.localHeaderOffset)
    if (byOffset[0]?.localHeaderOffset !== 0) {
      throw new ZipError('corrupted', 'Unexpected prepended bytes before first ZIP member.')
    }
    for (let i = 0; i < byOffset.length - 1; i++) {
      const curr = byOffset[i]
      const next = byOffset[i + 1]
      if (curr !== undefined && next !== undefined && curr.recordEnd > next.localHeaderOffset) {
        throw new ZipError('corrupted', 'Overlapping local ZIP member ranges.')
      }
    }
    const last = byOffset.at(-1)
    if (last !== undefined && last.recordEnd > cdOffset) {
      throw new ZipError('corrupted', 'Local ZIP member extends into Central Directory.')
    }
  }
  return entries
}

interface StreamLike {
  on(event: 'data', listener: (chunk: Uint8Array) => void): StreamLike
  on(event: 'error', listener: (error: unknown) => void): StreamLike
  on(event: 'end', listener: () => void): StreamLike
  pause(): StreamLike
  resume(): StreamLike
}

interface JsZipEntryLike {
  readonly name: string
  readonly dir: boolean
  readonly unsafeOriginalName?: string
  internalStream(type: 'uint8array'): StreamLike
}

function extractBounded(
  entry: JsZipEntryLike,
  meta: PreflightEntry,
  remainingArchiveBytes: number,
): Promise<Uint8Array> {
  if (meta.uncompressedSize === 0) return Promise.resolve(new Uint8Array(0))
  const entryCap = Math.min(meta.maxBytes, remainingArchiveBytes)
  return new Promise<Uint8Array>((resolve, reject) => {
    const chunks: Uint8Array[] = []
    let received = 0
    let crc = 0xffffffff
    let settled = false
    const stream = entry.internalStream('uint8array')

    const fail = (error: ZipError): void => {
      if (settled) return
      settled = true
      try {
        stream.pause()
      } catch {
        // Ignore pause errors on an already closed stream.
      }
      chunks.length = 0
      reject(error)
    }

    stream
      .on('data', (chunk) => {
        if (settled) return
        received += chunk.byteLength
        if (received > entryCap) {
          fail(new ZipError('tooLarge', `Expanded entry ${meta.name} exceeds limit.`))
          return
        }
        crc = updateCrc32(crc, chunk)
        chunks.push(chunk)
      })
      .on('error', () => {
        fail(new ZipError('corrupted', `Failed to decompress ${meta.name}.`))
      })
      .on('end', () => {
        if (settled) return
        settled = true
        const computed = (crc ^ 0xffffffff) >>> 0
        if (received !== meta.uncompressedSize || computed !== meta.crc32) {
          chunks.length = 0
          reject(new ZipError('corrupted', `CRC or length mismatch for ${meta.name}.`))
          return
        }
        const merged = new Uint8Array(received)
        let offset = 0
        for (const chunk of chunks) {
          merged.set(chunk, offset)
          offset += chunk.byteLength
        }
        resolve(merged)
      })
      .resume()
  })
}

async function loadJsZip() {
  try {
    const { default: JSZip } = await import('jszip')
    return JSZip
  } catch (error: unknown) {
    throw new ZipChunkLoadError(error)
  }
}

async function loadAndVerifyJsZip(
  bytes: Uint8Array,
  preflight: readonly PreflightEntry[],
): Promise<Record<string, JsZipEntryLike>> {
  const expectedByName = new Map(preflight.map((item) => [item.name, item]))
  const JSZip = await loadJsZip()
  let zip
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false })
  } catch {
    throw new ZipError('corrupted', 'Archive could not be opened.')
  }

  const loadedEntries = Object.values(zip.files) as unknown as JsZipEntryLike[]
  if (loadedEntries.length !== preflight.length) {
    throw new ZipError('corrupted', 'Loaded archive entry count disagrees with Central Directory.')
  }
  for (const loaded of loadedEntries) {
    const meta = expectedByName.get(loaded.name)
    if (
      meta === undefined ||
      loaded.dir !== meta.isDir ||
      (loaded.unsafeOriginalName !== undefined && loaded.unsafeOriginalName !== meta.name)
    ) {
      throw new ZipError('unsafePath', `Archive entry name mismatch: ${loaded.name}`)
    }
  }
  return zip.files as unknown as Record<string, JsZipEntryLike>
}

export async function readHardenedZip(
  bytes: Uint8Array,
  limits: ZipReadLimits = {},
): Promise<Map<string, Uint8Array>> {
  const resolved: Required<ZipReadLimits> = {
    maxArchiveBytes: limits.maxArchiveBytes ?? MAX_ZIP_BYTES,
    maxEntries: limits.maxEntries ?? MAX_ZIP_ENTRIES,
    maxExpandedBytes: limits.maxExpandedBytes ?? MAX_EXPANDED_BYTES,
    maxEntryBytes: limits.maxEntryBytes ?? (() => limits.maxExpandedBytes ?? MAX_EXPANDED_BYTES),
  }
  const preflight = preflightArchive(bytes, resolved, {
    strictPerEntryLimits: true,
    allowDeflateEmptyDir: false,
  })
  const zipFiles = await loadAndVerifyJsZip(bytes, preflight)

  const out = new Map<string, Uint8Array>()
  let totalRead = 0
  for (const meta of preflight) {
    if (meta.isDir) continue
    const loaded = zipFiles[meta.name]
    if (loaded === undefined) {
      throw new ZipError('corrupted', `Missing archive entry ${meta.name}.`)
    }
    const remaining = resolved.maxExpandedBytes - totalRead
    const data = await extractBounded(loaded, meta, remaining)
    totalRead += data.byteLength
    out.set(meta.name, data)
  }
  return out
}

/**
 * Two-phase selective hardened ZIP inspector for chart import.
 *
 * Phase 1 runs the full binary structural preflight (EOCD, Central Directory, Local File Header
 * parity, bit-3 data descriptors, non-overlapping record bounds, UTF-8 path safety, symlink and
 * encryption bans) with ZERO decompression and without failing the whole archive on oversized or
 * non-chart entries. Phase 2 (`extractSelected`) loads JSZip lazily, cross-checks all entries, and
 * streams ONLY the caller-selected names through bounded CRC-32-verified extraction.
 */
export function openHardenedZip(bytes: Uint8Array, limits: ZipOpenLimits = {}): HardenedZipHandle {
  const resolved: Required<ZipReadLimits> = {
    maxArchiveBytes: limits.maxArchiveBytes ?? MAX_ZIP_BYTES,
    maxEntries: limits.maxEntries ?? MAX_ZIP_ENTRIES,
    maxExpandedBytes: Number.MAX_SAFE_INTEGER,
    maxEntryBytes: () => Number.MAX_SAFE_INTEGER,
  }
  const preflight = preflightArchive(bytes, resolved, {
    strictPerEntryLimits: false,
    allowDeflateEmptyDir: true,
  })
  const entries: readonly ZipPreflightEntry[] = preflight.map((item) => ({
    name: item.name,
    isDir: item.isDir,
    uncompressedSize: item.uncompressedSize,
  }))

  let cachedZipFiles: Promise<Record<string, JsZipEntryLike>> | null = null
  let cumulativeRead = 0

  return {
    entries,
    async extractSelected(
      selectedNames: ReadonlySet<string>,
      extractLimits: ZipExtractLimits,
    ): Promise<Map<string, Uint8Array>> {
      if (selectedNames.size === 0) return new Map()
      cachedZipFiles ??= loadAndVerifyJsZip(bytes, preflight).catch((error: unknown) => {
        cachedZipFiles = null
        throw error
      })
      const zipFiles = await cachedZipFiles
      const out = new Map<string, Uint8Array>()
      for (const meta of preflight) {
        if (meta.isDir || !selectedNames.has(meta.name)) continue
        const loaded = zipFiles[meta.name]
        if (loaded === undefined) {
          throw new ZipError('corrupted', `Missing archive entry ${meta.name}.`)
        }
        const remaining = extractLimits.maxExpandedBytes - cumulativeRead
        if (remaining < 0) {
          throw new ZipError('tooLarge', 'Archive uncompressed size exceeds limit.')
        }
        const data = await extractBounded(
          loaded,
          { ...meta, maxBytes: extractLimits.maxEntryBytes },
          remaining,
        )
        cumulativeRead += data.byteLength
        out.set(meta.name, data)
      }
      return out
    },
  }
}

export interface FileLikeForZip {
  readonly name: string
  readonly size: number
  arrayBuffer(): Promise<ArrayBuffer>
}

async function readZipFileBytes(
  file: FileLikeForZip,
  maxArchiveBytes: number,
): Promise<Uint8Array> {
  if (!file.name.toLowerCase().endsWith('.zip')) {
    throw new ZipError('notZip', 'File does not have a .zip extension.')
  }
  if (file.size > maxArchiveBytes) {
    throw new ZipError('tooLarge', 'Archive exceeds maximum size.')
  }
  let buffer: ArrayBuffer
  try {
    buffer = await file.arrayBuffer()
  } catch {
    throw new ZipError('corrupted', 'Could not read archive file.')
  }
  return new Uint8Array(buffer)
}

export async function readHardenedZipFile(
  file: FileLikeForZip,
  limits: ZipReadLimits = {},
): Promise<Map<string, Uint8Array>> {
  const bytes = await readZipFileBytes(file, limits.maxArchiveBytes ?? MAX_ZIP_BYTES)
  return readHardenedZip(bytes, limits)
}

export async function openHardenedZipFile(
  file: FileLikeForZip,
  limits: ZipOpenLimits = {},
): Promise<HardenedZipHandle> {
  const bytes = await readZipFileBytes(file, limits.maxArchiveBytes ?? MAX_ZIP_BYTES)
  return openHardenedZip(bytes, limits)
}

export interface ZipWriteLimits {
  readonly maxArchiveBytes?: number
  readonly maxEntries?: number
  readonly maxExpandedBytes?: number
}

const utf8Encoder = new TextEncoder()

/** Creates a ZIP archive with `createFolders: false` so member count equals file count exactly. */
export async function buildHardenedZipBlob(
  files: readonly { readonly name: string; readonly text: string }[],
  limits: number | ZipWriteLimits = MAX_ZIP_BYTES,
): Promise<Blob> {
  const maxArchiveBytes =
    typeof limits === 'number' ? limits : (limits.maxArchiveBytes ?? MAX_ZIP_BYTES)
  const maxEntries =
    typeof limits === 'number' ? MAX_ZIP_ENTRIES : (limits.maxEntries ?? MAX_ZIP_ENTRIES)
  const maxExpandedBytes =
    typeof limits === 'number'
      ? MAX_EXPANDED_BYTES
      : (limits.maxExpandedBytes ?? MAX_EXPANDED_BYTES)

  if (files.length > maxEntries) {
    throw new ZipError('tooManyEntries', 'Export exceeds maximum archive entry count.')
  }
  let expandedBytes = 0
  const members = files.map(({ name, text }) => {
    // The strict text reader also rejects NUL, even in otherwise valid UTF-8.
    if (text.includes('\0') || /\p{Cs}/u.test(text)) {
      throw new ZipError('invalidText', 'Unreadable text member.')
    }
    // JSZip splits string inputs at UTF-16 chunk boundaries, even inside a surrogate pair.
    const data = utf8Encoder.encode(text)
    expandedBytes += data.byteLength
    if (expandedBytes > maxExpandedBytes) {
      throw new ZipError('tooLarge', 'Export exceeds maximum expanded archive size.')
    }
    return { name, data }
  })
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  for (const file of members) {
    zip.file(file.name, file.data, { createFolders: false })
  }
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' })
  if (bytes.byteLength > maxArchiveBytes) {
    throw new ZipError('tooLarge', 'Generated archive exceeds maximum size.')
  }
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)
  return new Blob([copy.buffer], { type: 'application/zip' })
}
