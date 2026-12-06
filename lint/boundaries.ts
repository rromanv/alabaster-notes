/**
 * Import boundaries for src/shared and src/server (PLAN.md §2). Shared by eslint.config.ts and
 * tests/unit/build/lint-boundaries.test.ts, which lints fixture snippets with exactly these rules.
 */

interface PathRule {
  readonly name: string
  readonly message: string
}

interface PatternRule {
  readonly group?: readonly string[]
  readonly regex?: string
  readonly message: string
}

export interface ImportBoundary {
  readonly paths: readonly PathRule[]
  readonly patterns: readonly PatternRule[]
}

const BROWSER_ONLY = 'Browser-only dependency.'
const CLIENT_CODE = {
  group: ['**/client/**', '@/**'],
  message: 'Server and shared code must not import src/client.',
}

/** src/shared: zod and other src/shared modules only. */
export const sharedBoundary: ImportBoundary = {
  paths: [
    { name: 'hono', message: 'src/shared must stay runtime-neutral (no server dependencies).' },
    { name: 'jose', message: 'src/shared must stay runtime-neutral (no server dependencies).' },
    {
      name: 'drizzle-orm',
      message: 'src/shared must stay runtime-neutral (no server dependencies).',
    },
    {
      name: 'drizzle-kit',
      message: 'src/shared must stay runtime-neutral (no server dependencies).',
    },
    { name: 'wrangler', message: 'src/shared must stay runtime-neutral (no server dependencies).' },
    { name: 'vue', message: BROWSER_ONLY },
    { name: 'vue-router', message: BROWSER_ONLY },
    { name: 'pinia', message: BROWSER_ONLY },
    { name: 'dexie', message: BROWSER_ONLY },
  ],
  patterns: [
    // Allowlist: zod and relative src/shared modules only (PLAN.md §2).
    {
      regex: '^(?!zod(?:/|$))(?!\\.{1,2}/)',
      message: 'src/shared may import only zod and other src/shared modules.',
    },
    CLIENT_CODE,
    { group: ['**/server/**'], message: 'src/shared must not import src/server.' },
    { group: ['node:*', 'cloudflare:*'], message: 'src/shared must stay runtime-neutral.' },
    {
      group: ['drizzle-orm/*', 'hono/*', 'workbox-*', '@vue/*'],
      message: 'src/shared must stay runtime-neutral.',
    },
  ],
}

const MUSIC_ONLY = 'ChordSheetJS and Tonal are used only inside src/client/music (B1 PLAN.md §9).'

/**
 * Bans for src/client outside src/client/music: the libraries, and deep `@/music/*` imports other
 * than the light entry (B2 PLAN.md §2).
 * Relative deep imports are checked on the resolved path by `app-local/music-entry-only`.
 */
export const musicConsumerRules: ImportBoundary = {
  paths: [{ name: 'chordsheetjs', message: MUSIC_ONLY }],
  patterns: [
    { group: ['chordsheetjs/*', '@tonaljs/*'], message: MUSIC_ONLY },
    {
      regex: '^@/music/(?!light$).+',
      message: 'Import the music engine from @/music or @/music/light only.',
    },
  ],
}

/**
 * src/client/music: its own packages and relative modules only (B1 PLAN.md §9). The relative
 * imports are kept inside the folder by `app-local/music-relative-imports`.
 */
export const musicBoundary: ImportBoundary = {
  paths: [
    { name: 'vue', message: 'The music engine is framework-free.' },
    { name: 'pinia', message: 'The music engine is framework-free.' },
    { name: 'vue-router', message: 'The music engine is framework-free.' },
    { name: 'dexie', message: 'The music engine never touches storage.' },
  ],
  patterns: [
    {
      regex: '^(?!chordsheetjs$)(?!@tonaljs/(?:chord|interval|key|note)$)(?!\\.{1,2}/)',
      message: 'src/client/music may import only ChordSheetJS, Tonal and its own modules.',
    },
    { group: ['chordsheetjs/*'], message: 'Import ChordSheetJS from its root only.' },
  ],
}

const DRIZZLE_ONLY_IN_DATA_LAYER =
  'Use drizzle-orm only in db/, authz/, routes/ and auth/resolve-user.ts.'

/** src/server: no browser code, no Node built-ins (the Worker has no nodejs_compat). */
export const serverBoundary: ImportBoundary = {
  paths: [
    { name: 'vue', message: BROWSER_ONLY },
    { name: 'vue-router', message: BROWSER_ONLY },
    { name: 'pinia', message: BROWSER_ONLY },
    { name: 'dexie', message: BROWSER_ONLY },
    { name: 'drizzle-kit', message: 'drizzle-kit is a build tool; the Worker never imports it.' },
    { name: 'wrangler', message: 'wrangler is a build tool; the Worker never imports it.' },
    { name: 'miniflare', message: 'miniflare is a test tool; the Worker never imports it.' },
  ],
  patterns: [
    CLIENT_CODE,
    {
      group: ['node:*'],
      message: 'The Worker runs without nodejs_compat; do not import Node built-ins.',
    },
    { group: ['workbox-*', '@vue/*'], message: BROWSER_ONLY },
    { group: ['chordsheetjs', 'chordsheetjs/*', '@tonaljs/*'], message: MUSIC_ONLY },
  ],
}

/** src/server outside the data layer: the same, plus no drizzle-orm. */
export const serverOutsideDataBoundary: ImportBoundary = {
  paths: [...serverBoundary.paths, { name: 'drizzle-orm', message: DRIZZLE_ONLY_IN_DATA_LAYER }],
  patterns: [
    ...serverBoundary.patterns,
    { group: ['drizzle-orm/*'], message: DRIZZLE_ONLY_IN_DATA_LAYER },
  ],
}

/** Files in src/server allowed to import drizzle-orm. */
export const SERVER_DATA_FILES = [
  'src/server/db/**/*.ts',
  'src/server/authz/**/*.ts',
  'src/server/routes/**/*.ts',
  'src/server/auth/resolve-user.ts',
]

/** The ESLint rule entry for a boundary (arrays copied so ESLint may not mutate shared state). */
export function restrictImports(
  boundary: ImportBoundary,
): ['error', { paths: PathRule[]; patterns: PatternRule[] }] {
  return [
    'error',
    {
      paths: boundary.paths.map((rule) => ({ ...rule })),
      patterns: boundary.patterns.map((rule) => ({
        ...rule,
        ...(rule.group === undefined ? {} : { group: [...rule.group] }),
      })),
    },
  ]
}
