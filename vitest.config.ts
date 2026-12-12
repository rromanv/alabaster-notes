import { fileURLToPath, URL } from 'node:url'

import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vitest/config'

const alias = { '@': fileURLToPath(new URL('./src/client', import.meta.url)) }
const define = {
  __BUILD_ID__: JSON.stringify('20260101000000-00007e57'),
  __APP_VERSION__: JSON.stringify('0.0.0-test'),
  __GIT_SHA__: JSON.stringify('0007e57'),
  __DEPLOY_CHANNEL__: JSON.stringify('production'),
  __OCR_ASSET_MANIFEST__: JSON.stringify({
    pdfDir: '/ocr/pdf-00000000',
    coreDir: '/ocr/core-00000000',
    langDir: '/ocr/lang-00000000',
    assets: [],
  }),
}

export default defineConfig({
  test: {
    projects: [
      {
        resolve: { alias },
        define,
        test: {
          name: 'node',
          environment: 'node',
          include: ['tests/unit/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'worker',
          environment: 'node',
          include: ['tests/worker/**/*.test.ts'],
          // Builds the Worker and prepares Wrangler-migrated D1 templates once (PLAN.md §10.2).
          globalSetup: ['tests/worker/support/global-setup.ts'],
          testTimeout: 60_000,
          hookTimeout: 120_000,
        },
      },
      {
        plugins: [vue()],
        resolve: { alias },
        define,
        test: {
          name: 'dom',
          environment: 'jsdom',
          include: ['tests/component/**/*.test.ts'],
        },
      },
    ],
  },
})
