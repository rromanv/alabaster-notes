import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'

import type { Plugin } from 'vite'

export type OcrPackId = 'pdf' | 'core' | 'eng' | 'spa'
export type OcrCoreVariant = 'common' | 'simd' | 'fallback'

export interface OcrAssetEntry {
  readonly url: string
  readonly file: string
  readonly integrity: string
  readonly bytes: number
  readonly pack: OcrPackId
  readonly variant?: OcrCoreVariant
}

export interface OcrAssetManifest {
  readonly pdfDir: string
  readonly coreDir: string
  readonly langDir: string
  readonly assets: readonly OcrAssetEntry[]
}

export interface OcrAssetSpec {
  readonly group: 'pdf' | 'core' | 'lang'
  readonly name: string
  readonly packageName: string
  readonly packagePath: string
  readonly pack: OcrPackId
  readonly variant?: OcrCoreVariant
  readonly contentType: string
}

export const OCR_ASSET_SPECS: readonly OcrAssetSpec[] = [
  // PDF.js worker and scanned-PDF WASM decoders (AM1: bundled in the 'pdf' pack).
  {
    group: 'pdf',
    name: 'pdf.worker.min.mjs',
    packageName: 'pdfjs-dist',
    packagePath: 'build/pdf.worker.min.mjs',
    pack: 'pdf',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    group: 'pdf',
    name: 'jbig2.wasm',
    packageName: 'pdfjs-dist',
    packagePath: 'wasm/jbig2.wasm',
    pack: 'pdf',
    contentType: 'application/wasm',
  },
  {
    group: 'pdf',
    name: 'jbig2_nowasm_fallback.js',
    packageName: 'pdfjs-dist',
    packagePath: 'wasm/jbig2_nowasm_fallback.js',
    pack: 'pdf',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    group: 'pdf',
    name: 'openjpeg.wasm',
    packageName: 'pdfjs-dist',
    packagePath: 'wasm/openjpeg.wasm',
    pack: 'pdf',
    contentType: 'application/wasm',
  },
  {
    group: 'pdf',
    name: 'openjpeg_nowasm_fallback.js',
    packageName: 'pdfjs-dist',
    packagePath: 'wasm/openjpeg_nowasm_fallback.js',
    pack: 'pdf',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    group: 'pdf',
    name: 'qcms_bg.wasm',
    packageName: 'pdfjs-dist',
    packagePath: 'wasm/qcms_bg.wasm',
    pack: 'pdf',
    contentType: 'application/wasm',
  },
  // Tesseract.js worker and LSTM WASM cores (SIMD + fallback).
  {
    group: 'core',
    name: 'worker.min.js',
    packageName: 'tesseract.js',
    packagePath: 'dist/worker.min.js',
    pack: 'core',
    variant: 'common',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    group: 'core',
    name: 'tesseract-core-simd-lstm.js',
    packageName: 'tesseract.js-core',
    packagePath: 'tesseract-core-simd-lstm.js',
    pack: 'core',
    variant: 'simd',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    group: 'core',
    name: 'tesseract-core-simd-lstm.wasm',
    packageName: 'tesseract.js-core',
    packagePath: 'tesseract-core-simd-lstm.wasm',
    pack: 'core',
    variant: 'simd',
    contentType: 'application/wasm',
  },
  {
    group: 'core',
    name: 'tesseract-core-lstm.js',
    packageName: 'tesseract.js-core',
    packagePath: 'tesseract-core-lstm.js',
    pack: 'core',
    variant: 'fallback',
    contentType: 'text/javascript; charset=utf-8',
  },
  {
    group: 'core',
    name: 'tesseract-core-lstm.wasm',
    packageName: 'tesseract.js-core',
    packagePath: 'tesseract-core-lstm.wasm',
    pack: 'core',
    variant: 'fallback',
    contentType: 'application/wasm',
  },
  // Optional Tesseract 4.0.0 LSTM int8 traineddata packs (served raw, no Content-Encoding).
  {
    group: 'lang',
    name: 'eng.traineddata.gz',
    packageName: '@tesseract.js-data/eng',
    packagePath: '4.0.0_best_int/eng.traineddata.gz',
    pack: 'eng',
    contentType: 'application/gzip',
  },
  {
    group: 'lang',
    name: 'spa.traineddata.gz',
    packageName: '@tesseract.js-data/spa',
    packagePath: '4.0.0_best_int/spa.traineddata.gz',
    pack: 'spa',
    contentType: 'application/gzip',
  },
]

export interface ResolvedOcrAsset {
  readonly spec: OcrAssetSpec
  readonly sourcePath: string
  readonly entry: OcrAssetEntry
  readonly sha384Hex: string
}

export interface ResolvedOcrBundle {
  readonly manifest: OcrAssetManifest
  readonly files: readonly ResolvedOcrAsset[]
}

function sha384(bytes: Buffer, encoding: 'base64' | 'hex'): string {
  return createHash('sha384').update(bytes).digest(encoding)
}

function groupHash(
  items: readonly { readonly name: string; readonly sha384Hex: string }[],
): string {
  const hash = createHash('sha256')
  for (const item of items) {
    hash.update(item.name)
    hash.update(':')
    hash.update(item.sha384Hex)
    hash.update('\n')
  }
  return hash.digest('hex').slice(0, 8)
}

/** Resolves every static OCR/PDF file from node_modules with deterministic content-hashed paths. */
export function resolveOcrBundle(root: string): ResolvedOcrBundle {
  const hashed = OCR_ASSET_SPECS.map((spec) => {
    const sourcePath = join(root, 'node_modules', spec.packageName, spec.packagePath)
    const bytes = readFileSync(sourcePath)
    return {
      spec,
      sourcePath,
      bytesLength: bytes.byteLength,
      sha384Base64: sha384(bytes, 'base64'),
      sha384Hex: sha384(bytes, 'hex'),
    }
  })

  const dirOf = (group: 'pdf' | 'core' | 'lang'): string => {
    const members = hashed
      .filter((item) => item.spec.group === group)
      .map((item) => ({ name: item.spec.name, sha384Hex: item.sha384Hex }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return `/ocr/${group}-${groupHash(members)}`
  }

  const pdfDir = dirOf('pdf')
  const coreDir = dirOf('core')
  const langDir = dirOf('lang')
  const dirs: Record<'pdf' | 'core' | 'lang', string> = {
    pdf: pdfDir,
    core: coreDir,
    lang: langDir,
  }

  const files: ResolvedOcrAsset[] = hashed.map((item) => {
    const url = `${dirs[item.spec.group]}/${item.spec.name}`
    const entry: OcrAssetEntry = {
      url,
      file: url.slice(1),
      integrity: `sha384-${item.sha384Base64}`,
      bytes: item.bytesLength,
      pack: item.spec.pack,
      ...(item.spec.variant === undefined ? {} : { variant: item.spec.variant }),
    }
    return {
      spec: item.spec,
      sourcePath: item.sourcePath,
      entry,
      sha384Hex: item.sha384Hex,
    }
  })

  return {
    manifest: {
      pdfDir,
      coreDir,
      langDir,
      assets: files.map((item) => item.entry),
    },
    files,
  }
}

/** Vite plugin that copies `/ocr/*` assets into `outDir` on build and serves them during `vite dev`. */
export function ocrAssetsPlugin(root: string, outDir: string, bundle: ResolvedOcrBundle): Plugin {
  const byUrl = new Map(bundle.files.map((item) => [item.entry.url, item]))
  return {
    name: 'alabaster:ocr-assets',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = (req.url ?? '').split('?')[0] ?? ''
        const asset = byUrl.get(pathname)
        if (asset === undefined) {
          next()
          return
        }
        const bytes = readFileSync(asset.sourcePath)
        res.statusCode = 200
        res.setHeader('Content-Type', asset.spec.contentType)
        res.setHeader('X-Content-Type-Options', 'nosniff')
        res.setHeader('Cache-Control', 'no-cache')
        res.end(bytes)
      })
    },
    async writeBundle() {
      const targetRoot = resolve(root, outDir)
      await Promise.all(
        bundle.files.map(async (item) => {
          const dest = join(targetRoot, item.entry.file)
          await mkdir(dirname(dest), { recursive: true })
          await writeFile(dest, readFileSync(item.sourcePath))
        }),
      )
    },
  }
}
