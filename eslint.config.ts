import { globalIgnores } from 'eslint/config'
import {
  configureVueProject,
  defineConfigWithVueTs,
  vueTsConfigs,
} from '@vue/eslint-config-typescript'
import pluginVue from 'eslint-plugin-vue'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

import {
  musicBoundary,
  musicConsumerRules,
  restrictImports,
  SERVER_DATA_FILES,
  serverBoundary,
  serverOutsideDataBoundary,
  sharedBoundary,
} from './lint/boundaries.ts'
import { ban, restrictedSyntax } from './lint/restrictions.ts'
import { appLocalPlugin } from './lint/shared-imports.ts'

configureVueProject({ tsSyntaxInTemplates: true, scriptLangs: ['ts'] })

const forbiddenEverywhereInClient = {
  paths: [
    { name: 'drizzle-orm', message: 'Server-only dependency.' },
    { name: 'drizzle-kit', message: 'Server-only dependency.' },
    { name: 'hono', message: 'Server-only dependency.' },
    { name: 'wrangler', message: 'Server-only dependency.' },
    { name: 'jose', message: 'Server-only dependency.' },
    { name: 'miniflare', message: 'Server-only dependency.' },
    {
      name: 'workbox-window',
      message: 'The client uses the native Service Worker API (PLAN.md §8).',
    },
    { name: 'workbox-routing', message: 'The worker routes requests itself (PLAN.md §17 A3).' },
    { name: 'workbox-strategies', message: 'The worker routes requests itself (PLAN.md §17 A3).' },
    ...musicConsumerRules.paths,
  ],
  patterns: [
    { group: ['cloudflare:*'], message: 'Server-only module.' },
    { group: ['**/server/**', '@/server/**'], message: 'src/client must not import server code.' },
    { group: ['drizzle-orm/*', 'hono/*'], message: 'Server-only dependency.' },
    ...musicConsumerRules.patterns.map((rule) => ({
      ...rule,
      ...(rule.group === undefined ? {} : { group: [...rule.group] }),
    })),
  ],
}

const noDexieOutsideDb = { name: 'dexie', message: 'Only src/client/db/** talks to Dexie.' }

const FETCH_ONLY_IN_HTTP = 'Network calls go through src/client/api/http.ts only (A3 PLAN.md §4.1).'

/** Page code (everything in src/client outside sw/) never imports worker modules. */
const pageImportBoundaries = {
  paths: [
    ...forbiddenEverywhereInClient.paths,
    { name: 'workbox-precaching', message: 'Only the worker uses Workbox (PLAN.md §8).' },
  ],
  patterns: [
    ...forbiddenEverywhereInClient.patterns,
    { group: ['workbox-*/*'], message: 'Import Workbox packages only from their roots.' },
    { regex: '^@/sw/(?!reserved$)', message: 'Page code must not import worker modules.' },
    {
      regex: '^\\.{1,2}/(?:\\.\\./)*sw/(?!reserved$)',
      message: 'Page code must not import worker modules.',
    },
  ],
}

export default defineConfigWithVueTs(
  { name: 'app/files-to-lint', files: ['**/*.{ts,mts,vue}'] },
  globalIgnores([
    '**/dist/**',
    '**/.e2e/**',
    '**/.wrangler/**',
    'coverage/**',
    'playwright-report/**',
    'test-results/**',
  ]),
  pluginVue.configs['flat/recommended'],
  vueTsConfigs.strictTypeChecked,
  {
    name: 'app/typescript',
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
          'ts-nocheck': true,
          minimumDescriptionLength: 10,
        },
      ],
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    name: 'app/client',
    files: ['src/client/**/*.{ts,vue}'],
    plugins: { 'app-local': appLocalPlugin },
    rules: {
      'app-local/music-entry-only': 'error',
      'no-console': 'error',
      'vue/no-v-html': 'error',
      'vue/no-bare-strings-in-template': 'error',
      'no-restricted-syntax': restrictedSyntax(),
      'no-restricted-globals': ['error', { name: 'fetch', message: FETCH_ONLY_IN_HTTP }],
      'no-restricted-imports': [
        'error',
        {
          paths: [...pageImportBoundaries.paths, noDexieOutsideDb],
          patterns: pageImportBoundaries.patterns,
        },
      ],
    },
  },
  {
    // Library logic and storage use the light engine entry only (B2 PLAN.md §2, §17 AM9).
    name: 'app/client-light-engine',
    files: ['src/client/library/**/*.ts', 'src/client/db/**/*.ts'],
    plugins: { 'app-local': appLocalPlugin },
    rules: { 'app-local/light-engine-only': 'error' },
  },
  {
    // The music engine (B1 PLAN.md §9): only ChordSheetJS, Tonal and its own modules.
    name: 'app/client-music',
    files: ['src/client/music/**/*.ts'],
    plugins: { 'app-local': appLocalPlugin },
    rules: {
      'no-restricted-imports': restrictImports(musicBoundary),
      'app-local/music-relative-imports': 'error',
      'app-local/no-dynamic-import': 'error',
    },
  },
  {
    name: 'app/client-db',
    files: ['src/client/db/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', pageImportBoundaries],
    },
  },
  {
    name: 'app/client-db-factory',
    files: ['src/client/db/factory.ts'],
    rules: {
      'no-restricted-syntax': restrictedSyntax(
        'newDexie',
        'createMode',
        'testCreationCapability',
        'bootstrapCreationCapability',
      ),
    },
  },
  {
    name: 'app/client-db-create-mode',
    files: ['src/client/db/open.ts', 'src/client/db/device-db.ts'],
    rules: { 'no-restricted-syntax': restrictedSyntax('createMode') },
  },
  {
    // The enrollment commit: the only runtime code that creates a library (A3 PLAN.md §4.2).
    name: 'app/client-db-bootstrap-commit',
    files: ['src/client/db/bootstrap-commit.ts'],
    rules: {
      'no-restricted-syntax': restrictedSyntax('createMode', 'bootstrapCreationCapability'),
    },
  },
  {
    name: 'app/client-http',
    files: ['src/client/api/http.ts'],
    rules: {
      'no-restricted-syntax': restrictedSyntax('fetchCall'),
      'no-restricted-globals': 'off',
    },
  },
  {
    name: 'app/client-register',
    files: ['src/client/pwa/register.ts'],
    rules: { 'no-restricted-syntax': restrictedSyntax('swRegister') },
  },
  {
    name: 'app/client-reload',
    files: ['src/client/lib/reload.ts'],
    rules: { 'no-restricted-syntax': restrictedSyntax('reload') },
  },
  {
    name: 'app/service-worker',
    files: ['src/client/sw/**/*.ts'],
    rules: {
      // The worker fetches app files itself; it never calls the API (A1 RESERVED).
      'no-restricted-syntax': restrictedSyntax('fetchCall'),
      'no-restricted-globals': 'off',
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...forbiddenEverywhereInClient.paths,
            noDexieOutsideDb,
            { name: 'vue', message: 'The worker bundle must stay framework-free.' },
            { name: 'vue-router', message: 'The worker bundle must stay framework-free.' },
            { name: 'pinia', message: 'The worker bundle must stay framework-free.' },
            {
              name: 'workbox-precaching',
              allowImportNames: ['PrecacheController'],
              message: 'The worker uses PrecacheController for bookkeeping only (PLAN.md §17 A3).',
            },
          ],
          patterns: [
            ...forbiddenEverywhereInClient.patterns,
            { group: ['workbox-*/*'], message: 'Import Workbox packages only from their roots.' },
            {
              regex: '^@/(?!pwa/protocol$)',
              message: 'The worker may import only sw/* and pwa/protocol.',
            },
            {
              regex: '^\\.\\./(?!pwa/protocol$)',
              message: 'The worker may import only sw/* and pwa/protocol.',
            },
          ],
        },
      ],
    },
  },
  {
    name: 'app/shared',
    files: ['src/shared/**/*.ts'],
    plugins: { 'app-local': appLocalPlugin },
    rules: {
      'no-restricted-imports': restrictImports(sharedBoundary),
      'no-restricted-syntax': ['error', ban.identityHeader],
      'app-local/shared-relative-imports': 'error',
      'app-local/no-dynamic-import': 'error',
    },
  },
  {
    name: 'app/server',
    files: ['src/server/**/*.ts'],
    plugins: { 'app-local': appLocalPlugin },
    rules: {
      'no-console': 'error',
      'app-local/no-dynamic-import': 'error',
      'no-restricted-imports': restrictImports(serverOutsideDataBoundary),
    },
  },
  {
    name: 'app/server-data',
    files: SERVER_DATA_FILES,
    rules: { 'no-restricted-imports': restrictImports(serverBoundary) },
  },
  {
    name: 'app/server-log',
    files: ['src/server/log.ts'],
    rules: { 'no-console': 'off' },
  },
  {
    name: 'app/shadcn-ui',
    files: ['src/client/components/ui/**/*.vue'],
    rules: { 'vue/multi-word-component-names': 'off' },
  },
  skipFormatting,
)
