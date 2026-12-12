/** Injected by Vite `define` into both the page and the service worker. */
declare const __BUILD_ID__: string
declare const __APP_VERSION__: string
declare const __GIT_SHA__: string
declare const __DEPLOY_CHANNEL__: 'production' | 'preview'

interface OcrAssetManifestEntry {
  readonly url: string
  readonly file: string
  readonly integrity: string
  readonly bytes: number
  readonly pack: 'pdf' | 'core' | 'eng' | 'spa'
  readonly variant?: 'common' | 'simd' | 'fallback'
}

interface OcrAssetManifestGlobal {
  readonly pdfDir: string
  readonly coreDir: string
  readonly langDir: string
  readonly assets: readonly OcrAssetManifestEntry[]
}

declare const __OCR_ASSET_MANIFEST__: OcrAssetManifestGlobal
