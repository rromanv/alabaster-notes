import { execFileSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, URL } from 'node:url'

import tailwindcss from '@tailwindcss/vite'
import vue from '@vitejs/plugin-vue'
import { defineConfig, type Plugin } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'
import type { ManifestTransform } from 'workbox-build'

import pkg from './package.json' with { type: 'json' }
import { chunkMap } from './scripts/chunk-map.ts'
import { CONTENT_SECURITY_POLICY } from './scripts/csp.ts'
import { ocrAssetsPlugin, resolveOcrBundle } from './scripts/ocr-assets.ts'
import { approved } from './src/client/copy/en.ts'

const root = fileURLToPath(new URL('.', import.meta.url))
const outDir = process.env.OUT_DIR ?? 'dist'
const ocrBundle = resolveOcrBundle(root)

/**
 * BUILD_ID (PLAN.md §17 A1): `<UTC yyyymmddHHMMss>-<8 hex>`, generated once per build
 * and injected through `define` into both the page and the worker. E2E builds pass
 * distinct, ordered values through the environment.
 */
const BUILD_ID_PATTERN = /^\d{14}-[0-9a-f]{8}$/

function resolveBuildId(): string {
  const fromEnv = process.env.BUILD_ID
  if (fromEnv !== undefined && fromEnv !== '') {
    if (!BUILD_ID_PATTERN.test(fromEnv)) {
      throw new Error(`BUILD_ID "${fromEnv}" must match yyyymmddHHMMss-<8 hex>.`)
    }
    return fromEnv
  }
  const stamp = new Date().toISOString().replace(/\D/g, '').slice(0, 14)
  return `${stamp}-${randomUUID().replaceAll('-', '').slice(0, 8)}`
}

const buildId = resolveBuildId()
const HEX_SHA_PATTERN = /^[0-9a-f]{7,40}$/i

function resolveGitSha(): string {
  for (const key of ['GIT_SHA', 'WORKERS_CI_COMMIT_SHA', 'GITHUB_SHA'] as const) {
    const raw = process.env[key]?.trim()
    if (raw !== undefined && raw !== '') {
      if (!HEX_SHA_PATTERN.test(raw)) {
        throw new Error(`${key} "${raw}" must be a 7–40 character hex commit SHA.`)
      }
      return raw.slice(0, 7).toLowerCase()
    }
  }
  try {
    const out = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], {
      cwd: root,
      encoding: 'utf8',
    }).trim()
    return HEX_SHA_PATTERN.test(out) ? out.slice(0, 7).toLowerCase() : 'unknown'
  } catch {
    return 'unknown'
  }
}

function resolveDeployChannel(): 'production' | 'preview' {
  const raw = process.env.DEPLOY_CHANNEL
  if (raw === undefined || raw === '' || raw === 'production') return 'production'
  if (raw === 'preview') return 'preview'
  throw new Error(`DEPLOY_CHANNEL "${raw}" must be "production" or "preview".`)
}

const gitSha = resolveGitSha()
const deployChannel = resolveDeployChannel()

/** Injects the CSP meta tag as the first child of <head> in production builds. */
function contentSecurityPolicy(): Plugin {
  return {
    name: 'alabaster:csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: () => [
        {
          tag: 'meta',
          attrs: { 'http-equiv': 'Content-Security-Policy', content: CONTENT_SECURITY_POLICY },
          injectTo: 'head-prepend',
        },
      ],
    },
  }
}

/**
 * Rewrites `index.html` to `/` (Cloudflare answers `/index.html` with a 307) and
 * binds every entry to its emitted bytes with a sha384 integrity hash.
 */
function integrityTransform(directory: string): ManifestTransform {
  return async (entries) => {
    const manifest = await Promise.all(
      entries.map(async (entry) => {
        const bytes = await readFile(resolve(directory, entry.url))
        const integrity = `sha384-${createHash('sha384').update(bytes).digest('base64')}`
        const url = entry.url === 'index.html' ? '/' : `/${entry.url}`
        return { ...entry, url, integrity }
      }),
    )
    return { manifest, warnings: [] }
  }
}

export default defineConfig({
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
    __APP_VERSION__: JSON.stringify(pkg.version),
    __GIT_SHA__: JSON.stringify(gitSha),
    __DEPLOY_CHANNEL__: JSON.stringify(deployChannel),
    __OCR_ASSET_MANIFEST__: JSON.stringify(ocrBundle.manifest),
  },
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src/client', import.meta.url)) },
  },
  build: {
    outDir,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
  },
  worker: { format: 'es', plugins: () => [chunkMap(root, outDir, 'pixels')] },
  plugins: [
    vue(),
    tailwindcss(),
    contentSecurityPolicy(),
    ocrAssetsPlugin(root, outDir, ocrBundle),
    chunkMap(root, outDir, 'main'),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/client/sw',
      filename: 'sw.ts',
      registerType: 'prompt',
      injectRegister: false,
      devOptions: { enabled: false },
      useCredentials: true,
      includeManifestIcons: false,
      manifest: {
        id: '/',
        name: approved['app.name'],
        short_name: approved['app.shortName'],
        description: approved['app.tagline'],
        start_url: '/library',
        scope: '/',
        display: 'standalone',
        lang: 'en',
        dir: 'ltr',
        theme_color: '#141210',
        background_color: '#141210',
        icons: [
          { src: '/pwa-64x64.png', sizes: '64x64', type: 'image/png' },
          { src: '/pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: '/pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          {
            src: '/maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        rollupFormat: 'iife',
        globPatterns: ['**/*.{js,css,html,svg,png,ico,webmanifest,woff2}'],
        globIgnores: ['sw.js', 'splash/**', 'ocr/**'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        manifestTransforms: [integrityTransform(resolve(root, outDir))],
        // The worker's packages need notices too (B2 PLAN.md §17 AM18).
        buildPlugins: { vite: [chunkMap(root, outDir, 'sw')] },
      },
      integration: {
        // The glob is the only source of entries, so every entry carries integrity.
        beforeBuildServiceWorker(options) {
          options.injectManifest.additionalManifestEntries = []
        },
      },
    }),
  ],
})
