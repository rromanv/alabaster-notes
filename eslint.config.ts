import { globalIgnores } from 'eslint/config'
import {
  configureVueProject,
  defineConfigWithVueTs,
  vueTsConfigs,
} from '@vue/eslint-config-typescript'
import pluginVue from 'eslint-plugin-vue'
import skipFormatting from '@vue/eslint-config-prettier/skip-formatting'

configureVueProject({ tsSyntaxInTemplates: true, scriptLangs: ['ts'] })

type Restriction = { selector: string; message: string }

// Calls and constructs that only one module may use (PLAN.md §3 ESLint, §17 A5/A8).
const ban = {
  newDexie: {
    selector: "NewExpression[callee.name='Dexie']",
    message: 'Create Dexie instances only through src/client/db/factory.ts.',
  },
  dexieDelete: {
    selector: "CallExpression[callee.property.name='delete'][arguments.length=0]",
    message: 'Deleting a database is forbidden (PLAN.md §5.3).',
  },
  dexieStaticDelete: {
    selector: "CallExpression[callee.object.name='Dexie'][callee.property.name='delete']",
    message: 'Deleting a database is forbidden (PLAN.md §5.3).',
  },
  deleteDatabase: {
    selector: "CallExpression[callee.property.name='deleteDatabase']",
    message: 'Deleting a database is forbidden (PLAN.md §5.3).',
  },
  swRegister: {
    selector:
      "CallExpression[callee.property.name='register'][callee.object.property.name='serviceWorker'], CallExpression[callee.property.name='register'][arguments.0.value=/sw\\.js$/]",
    message: 'Register the service worker only through src/client/pwa/register.ts.',
  },
  reload: {
    selector:
      "CallExpression[callee.property.name='reload'][callee.object.name='location'], CallExpression[callee.property.name='reload'][callee.object.property.name='location']",
    message: 'Reload only through src/client/lib/reload.ts, from an explicit user action.',
  },
  skipWaiting: {
    selector: "Identifier[name='skipWaiting']",
    message: 'A1 never calls skipWaiting(); activation is browser-default (C1 lifts this).',
  },
  workboxLifecycle: {
    selector:
      'Identifier[name=/^(precache|precacheAndRoute|cleanupOutdatedCaches|registerRoute|addRoute|addPlugins|createHandlerBoundToURL|matchPrecache|PrecacheRoute|PrecacheStrategy|PrecacheFallbackPlugin|NavigationRoute)$/]',
    message:
      'Workbox lifecycle and routing APIs are banned; the worker owns install, activate and routing.',
  },
  controllerLifecycle: {
    selector: 'CallExpression[callee.property.name=/^(install|activate)$/]',
    message: 'PrecacheController#install/#activate are banned; use sw/install.ts.',
  },
  createMode: {
    selector: "Literal[value='create-or-open']",
    message:
      'Create mode is reserved for the device registry; library databases are created only in tests (A3 owns creation).',
  },
} satisfies Record<string, Restriction>

type BanName = keyof typeof ban
const allBans = Object.keys(ban) as BanName[]
const restrictedSyntax = (...allowed: BanName[]): ['error', ...Restriction[]] => [
  'error',
  ...allBans.filter((name) => !allowed.includes(name)).map((name) => ban[name]),
]

const forbiddenEverywhereInClient = {
  paths: [
    { name: 'drizzle-orm', message: 'Server-only dependency.' },
    { name: 'drizzle-kit', message: 'Server-only dependency.' },
    { name: 'hono', message: 'Server-only dependency.' },
    { name: 'wrangler', message: 'Server-only dependency.' },
    {
      name: 'workbox-window',
      message: 'The client uses the native Service Worker API (PLAN.md §8).',
    },
    { name: 'workbox-routing', message: 'The worker routes requests itself (PLAN.md §17 A3).' },
    { name: 'workbox-strategies', message: 'The worker routes requests itself (PLAN.md §17 A3).' },
  ],
  patterns: [
    { group: ['cloudflare:*'], message: 'Server-only module.' },
    { group: ['**/server/**', '@/server/**'], message: 'src/client must not import server code.' },
    { group: ['drizzle-orm/*', 'hono/*'], message: 'Server-only dependency.' },
  ],
}

const noDexieOutsideDb = { name: 'dexie', message: 'Only src/client/db/** talks to Dexie.' }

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
    rules: {
      'no-console': 'error',
      'vue/no-v-html': 'error',
      'vue/no-bare-strings-in-template': 'error',
      'no-restricted-syntax': restrictedSyntax(),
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
    name: 'app/client-db',
    files: ['src/client/db/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', pageImportBoundaries],
    },
  },
  {
    name: 'app/client-db-factory',
    files: ['src/client/db/factory.ts'],
    rules: { 'no-restricted-syntax': restrictedSyntax('newDexie', 'createMode') },
  },
  {
    name: 'app/client-db-create-mode',
    files: ['src/client/db/open.ts', 'src/client/db/device-db.ts'],
    rules: { 'no-restricted-syntax': restrictedSyntax('createMode') },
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
    name: 'app/shadcn-ui',
    files: ['src/client/components/ui/**/*.vue'],
    rules: { 'vue/multi-word-component-names': 'off' },
  },
  skipFormatting,
)
