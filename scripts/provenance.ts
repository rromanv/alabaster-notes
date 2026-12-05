/**
 * The provenance inventory (B1.1 PLAN.md §4.2, §12 AM1, AM11), reviewed by hand. Every bundled
 * `name@version`, every package a stylesheet imports, every helper the build tools inject, every
 * piece of code a package carries inside its own files and all code copied into `src/` has an
 * entry here. `scripts/notices.ts` turns it into the in-app notices, and `verify-build` fails when
 * the build ships anything this file doesn't account for, or this file lists something the build
 * no longer ships. A version change therefore fails the build until it is reviewed again.
 */

/** Licenses allowed in the browser bundle (AGENTS.md, Dependency Licenses). */
export const ALLOWED_LICENSES: ReadonlySet<string> = new Set([
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  '0BSD',
  'Zlib',
  'Apache-2.0',
])

/** Where a license text comes from. */
export type TextSource =
  /** A file in the package's own directory. */
  | { readonly file: string }
  /** A reviewed excerpt of a package file: from `start` up to (not including) `end`. */
  | { readonly file: string; readonly start: string; readonly end: string; readonly label: string }
  /** A version-pinned text kept in the repository, for code with no installed package. */
  | { readonly repo: string }

export interface Embedded {
  readonly name: string
  readonly version: string | null
  readonly license: string
  /**
   * For an installed package: the dependency path from the parent's real `.pnpm` directory
   * (`['lie', 'immediate']`), never root `node_modules`. `null` when the code has no installed
   * package; its texts are then repository texts.
   */
  readonly path: readonly string[] | null
  readonly texts: readonly TextSource[]
  /** What was reviewed. */
  readonly note: string
}

export interface Review {
  /** The license shown. For an `OR` license, the reviewed choice. */
  readonly license: string
  /** The license the package declares, when it differs from `license` (an `OR` choice). */
  readonly declared?: string
  /** Replaces the default texts (the package's root `LICENSE*`, `NOTICE*` and `COPYING*`). */
  readonly texts?: readonly TextSource[]
  /** Adds to the default texts. */
  readonly extraTexts?: readonly TextSource[]
  /** Code carried inside the package's files; `[]` after review. */
  readonly embeds: readonly Embedded[]
  /** Package paths that must not be bundled without a new review (their provenance differs). */
  readonly unreviewed?: readonly { readonly path: string; readonly reason: string }[]
}

const MIT: Review = { license: 'MIT', embeds: [] }

/** Every package whose modules ship in the client or service-worker chunks, by `name@version`. */
export const PACKAGES: Readonly<Record<string, Review>> = {
  // Its LICENSE also carries the MIT text for the icons derived from Feather.
  '@lucide/vue@1.85.0': { license: 'ISC', embeds: [] },
  '@tonaljs/chord@6.8.1': MIT,
  '@tonaljs/chord-type@5.4.3': MIT,
  '@tonaljs/interval@5.2.1': MIT,
  '@tonaljs/key@4.14.1': MIT,
  '@tonaljs/note@4.14.1': MIT,
  '@tonaljs/pcset@4.10.9': MIT,
  '@tonaljs/pitch@5.0.5': MIT,
  '@tonaljs/pitch-distance@5.1.4': MIT,
  '@tonaljs/pitch-interval@6.4.2': MIT,
  '@tonaljs/pitch-note@6.2.2': MIT,
  '@tonaljs/roman-numeral@4.10.4': MIT,
  '@vue/reactivity@3.5.46': MIT,
  '@vue/runtime-core@3.5.46': MIT,
  '@vue/runtime-dom@3.5.46': MIT,
  '@vue/shared@3.5.46': MIT,
  '@vueuse/core@14.4.0': MIT,
  '@vueuse/shared@14.4.0': MIT,
  'aria-hidden@1.2.6': MIT,
  'class-variance-authority@0.7.1': { license: 'Apache-2.0', embeds: [] },
  'clsx@2.1.1': MIT,
  'dexie@4.4.7': {
    license: 'Apache-2.0',
    embeds: [
      {
        name: 'tslib',
        version: '2.8.1',
        license: '0BSD',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/tslib-2.8.1.LICENSE.txt' }],
        note: 'TypeScript helpers (__extends, __assign, __spreadArray) inlined in dist/dexie.js; version from its source map.',
      },
      {
        name: 'safari-14-idb-fix',
        version: '3.0.0',
        license: 'Apache-2.0',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/safari-14-idb-fix-3.0.0.LICENSE' }],
        note: 'idbReady(), bundled into dist/dexie.js per its source map; text from the published 3.0.0 package.',
      },
    ],
  },
  'jszip@3.10.2': {
    license: 'MIT',
    declared: '(MIT OR GPL-3.0-or-later)',
    embeds: [
      {
        name: 'pako',
        version: '1.0.11',
        license: 'MIT AND Zlib',
        path: ['pako'],
        texts: [{ file: 'LICENSE' }, { file: 'lib/zlib/README' }],
        note: 'Deflate and inflate, bundled in dist/jszip.min.js. lib/zlib/README carries the Zlib part.',
      },
      {
        name: 'lie',
        version: '3.3.0',
        license: 'MIT',
        path: ['lie'],
        texts: [{ file: 'license.md' }],
        note: 'Promise implementation, bundled in dist/jszip.min.js.',
      },
      {
        name: 'immediate',
        version: '3.0.6',
        license: 'MIT',
        path: ['lie', 'immediate'],
        texts: [{ file: 'LICENSE.txt' }],
        note: 'Used by lie, bundled in dist/jszip.min.js.',
      },
      {
        name: 'setimmediate',
        version: '1.0.5',
        license: 'MIT',
        path: ['setimmediate'],
        texts: [{ file: 'LICENSE.txt' }],
        note: 'Bundled in dist/jszip.min.js. Its readable-stream dependency is replaced there by a stub, so it ships no code.',
      },
    ],
  },
  'minisearch@7.2.0': MIT,
  'pinia@4.1.0': {
    license: 'MIT',
    embeds: [
      {
        name: 'FileSaver.js',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/FileSaver.js.LICENSE.md' }],
        note: 'saveAs() in dist/pinia.js (src/devtools/file-saver.ts), "originally by Eli Grey"; text from file-saver 2.0.5.',
      },
    ],
  },
  'reka-ui@2.12.0': {
    license: 'MIT',
    embeds: [
      {
        name: 'Radix Primitives',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/radix-ui-primitives.LICENSE' }],
        note: 'reka-ui ports Radix UI’s primitives (its README credits Radix UI), such as the FocusScope stack.',
      },
      {
        name: 'focus-layers',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/focus-layers.LICENSE' }],
        note: 'getTabbableCandidates() in dist/FocusScope/utils.js credits discord/focus-layers.',
      },
    ],
    unreviewed: [
      {
        path: 'dist/agent',
        reason: 'its NOTICE names Apache-2.0 material from vercel-labs/ui there',
      },
    ],
  },
  'tailwind-merge@3.7.3': {
    license: 'MIT',
    embeds: [
      {
        name: 'clsx',
        version: '1.2.1',
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/clsx-1.2.1.license' }],
        note: 'twJoin in dist/bundle-mjs.mjs is copied from clsx v1.2.1, as its comment states.',
      },
    ],
  },
  'vue-router@5.6.0': MIT,
  'workbox-core@7.4.1': MIT,
  'workbox-precaching@7.4.1': MIT,
  'workbox-routing@7.4.1': MIT,
  'workbox-strategies@7.4.1': MIT,
  'zod@4.6.7': MIT,
}

/** Packages a `src/**\/*.css` module imports with a bare `@import`, resolved from root `node_modules`. */
export const CSS_PACKAGES: Readonly<Record<string, Review>> = {
  'tailwindcss@4.3.5': MIT,
  'tw-animate-css@1.4.0': MIT,
}

/** Modules the build tools inject, by the id the chunk map records, with the package that owns them. */
export const HELPERS: Readonly<Record<string, string>> = {
  'vite/preload-helper.js': 'vite',
  'vite/modulepreload-polyfill.js': 'vite',
  'rolldown/runtime.js': 'rolldown',
}

/**
 * The helpers' packages. Only the helper's own package is listed; the tools' other dependencies
 * don't ship. `vite` is resolved from root `node_modules`, `rolldown` inside `vite`'s `.pnpm`
 * directory.
 */
export const HELPER_PACKAGES: Readonly<
  Record<string, Review & { readonly path: readonly string[] }>
> = {
  'vite@8.4.0': {
    path: ['vite'],
    license: 'MIT',
    // Its own MIT block only: the rest of LICENSE.md covers server-side dependencies.
    texts: [
      {
        file: 'LICENSE.md',
        start: '# Vite core license',
        end: '# Licenses of bundled dependencies',
        label: 'LICENSE.md (Vite core license)',
      },
    ],
    embeds: [],
  },
  'rolldown@1.3.4': {
    path: ['vite', 'rolldown'],
    license: 'MIT',
    texts: [{ file: 'LICENSE' }],
    embeds: [
      {
        name: 'esbuild',
        version: null,
        license: 'MIT',
        path: null,
        texts: [
          {
            file: 'THIRD-PARTY-LICENSE',
            start: 'MIT License\n\nCopyright (c) 2020 Evan Wallace',
            end: '\n---',
            label: 'THIRD-PARTY-LICENSE (esbuild)',
          },
        ],
        note: 'The runtime helpers (__commonJS, __toESM, __copyProps) follow esbuild’s; rolldown ships esbuild’s license for them.',
      },
    ],
  },
}

/** Code copied into `src/` from a project that isn't installed. */
export const COPIED: readonly (Embedded & { readonly paths: readonly string[] })[] = [
  {
    name: 'shadcn-vue',
    version: '2.9.0',
    license: 'MIT',
    path: null,
    texts: [{ repo: 'src/client/legal/texts/shadcn-vue-2.9.0.LICENSE' }],
    paths: ['src/client/components/ui/**', 'src/client/lib/utils.ts', 'src/client/styles/main.css'],
    note: 'Components, the cn() helper and the stone color tokens, added on 2026-12-03 with the shadcn-vue CLI; v2.9.0 was the current release.',
  },
]

/**
 * Emitted files outside the chunk maps and `public/` (AM1): first-party build outputs. Any other
 * file, including a font, image or WASM file under `assets/`, fails the build unless listed here
 * with its source.
 */
export const BUILD_OUTPUTS: Readonly<Record<string, string>> = {
  'index.html': 'first-party: the app shell',
  'manifest.webmanifest': 'first-party: written by vite-plugin-pwa from vite.config.ts',
}
