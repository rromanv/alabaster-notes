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
   * Owner-approved non-standard permissive licenses scoped strictly to this embed
   * (G1 Plan Gate owner decision, 2026-12-11 — global ALLOWED_LICENSES stays unchanged).
   */
  readonly approvedLicenses?: readonly string[]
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
  '@codemirror/autocomplete@6.20.4': MIT,
  '@codemirror/commands@6.11.2': MIT,
  '@codemirror/language@6.13.1': MIT,
  '@codemirror/lint@6.9.8': MIT,
  '@codemirror/state@6.7.6': MIT,
  '@codemirror/view@6.44.2': MIT,
  '@floating-ui/core@1.8.0': MIT,
  '@floating-ui/dom@1.8.0': MIT,
  '@floating-ui/utils@0.2.12': MIT,
  '@floating-ui/vue@2.0.1': MIT,
  '@lezer/common@1.5.7': MIT,
  '@lezer/highlight@1.2.5': MIT,
  // Its LICENSE also carries the MIT text for the icons derived from Feather.
  '@lucide/vue@1.85.0': { license: 'ISC', embeds: [] },
  '@marijn/find-cluster-break@1.0.4': MIT,
  '@tiptap/core@3.35.1': MIT,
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
  'crelt@1.0.7': MIT,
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
      {
        name: 'promise-light',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/promise-light.LICENSE' }],
        note: 'src/helpers/promise.js "started out ... by copying promise-light"; fragments ship in dist/dexie.js. Text from taylorhakes/promise-light (now promise-polyfill).',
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
      {
        name: 'browser-pack',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/browser-pack.LICENSE' }],
        note: 'The browserify module loader (its prelude, "Cannot find module ... MODULE_NOT_FOUND") that wraps dist/jszip.min.js; text from browser-pack 6.0.1, whose LICENSE has no copyright line.',
      },
      {
        name: 'umd',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/umd.LICENSE' }],
        note: 'The UMD wrapper around dist/jszip.min.js (module.exports, define.amd or a global JSZip); text from umd 3.0.3.',
      },
    ],
  },
  'minisearch@7.2.0': MIT,
  // Reka's toggle-group value comparison; no dependencies or embedded code (MR, 2026-12-05).
  'ohash@2.0.12': MIT,
  'orderedmap@2.1.1': MIT,
  'pdfjs-dist@6.5.438': { license: 'Apache-2.0', embeds: [] },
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
  'prosemirror-commands@1.7.2': MIT,
  'prosemirror-history@1.5.3': MIT,
  'prosemirror-keymap@1.2.3': MIT,
  'prosemirror-model@1.25.13': MIT,
  'prosemirror-schema-list@1.6.1': MIT,
  'prosemirror-state@1.4.4': MIT,
  'prosemirror-transform@1.12.8': MIT,
  'prosemirror-view@1.44.1': MIT,
  'regenerator-runtime@0.13.11': MIT,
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
  'rope-sequence@1.3.4': MIT,
  'style-mod@4.1.5': MIT,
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
  'tesseract.js@7.0.0': { license: 'Apache-2.0', embeds: [] },
  'vue-router@5.6.0': MIT,
  'w3c-keyname@2.2.8': MIT,
  'workbox-core@7.4.1': MIT,
  'workbox-precaching@7.4.1': MIT,
  'workbox-routing@7.4.1': MIT,
  'workbox-strategies@7.4.1': MIT,
  'zod@4.6.7': MIT,
}

/** Packages a `src/**\/*.css` module imports with a bare `@import`, resolved from root `node_modules`. */
export const CSS_PACKAGES: Readonly<Record<string, Review>> = {
  'tailwindcss@4.3.5': {
    license: 'MIT',
    embeds: [
      {
        name: 'modern-normalize',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/modern-normalize.license' }],
        note: 'Preflight (preflight.css) is built on modern-normalize, per Tailwind’s docs; its rules ship in the app CSS.',
      },
    ],
  },
  'tw-animate-css@1.4.0': MIT,
}

/**
 * Packages copied verbatim from `node_modules` into same-origin static `/ocr/**` assets
 * (G1 PLAN.md §2, §3.1; AM1–AM3). Every emitted file is SHA-384 verified against its package
 * source, and every compiled-in or bundled embed is listed here.
 */
export const STATIC_ASSET_PACKAGES: Readonly<Record<string, Review>> = {
  '@tesseract.js-data/eng@1.0.0': {
    license: 'MIT',
    texts: [{ repo: 'src/client/legal/texts/tesseract-js-data-1.0.0.LICENSE' }],
    embeds: [
      {
        name: 'tesseract-ocr/tessdata_best (eng 4.0.0 int8)',
        version: '4.0.0',
        license: 'Apache-2.0',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/tessdata-best-4.0.0.LICENSE' }],
        note: 'Quantized int8 LSTM English traineddata (4.0.0_best_int/eng.traineddata.gz) derived from tesseract-ocr/tessdata_best (Apache-2.0).',
      },
    ],
  },
  '@tesseract.js-data/spa@1.0.0': {
    license: 'MIT',
    texts: [{ repo: 'src/client/legal/texts/tesseract-js-data-1.0.0.LICENSE' }],
    embeds: [
      {
        name: 'tesseract-ocr/tessdata_best (spa 4.0.0 int8)',
        version: '4.0.0',
        license: 'Apache-2.0',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/tessdata-best-4.0.0.LICENSE' }],
        note: 'Quantized int8 LSTM Spanish traineddata (4.0.0_best_int/spa.traineddata.gz) derived from tesseract-ocr/tessdata_best (Apache-2.0).',
      },
    ],
  },
  'pdfjs-dist@6.5.438': {
    license: 'Apache-2.0',
    embeds: [
      {
        name: 'PDFium JBIG2 decoder (pdfjs-dist wasm)',
        version: null,
        license: 'BSD-3-Clause AND Apache-2.0',
        path: null,
        texts: [{ file: 'wasm/LICENSE_JBIG2' }, { file: 'wasm/LICENSE_PDFJS_JBIG2' }],
        note: 'jbig2.wasm and jbig2_nowasm_fallback.js shipped under /ocr/pdf-*/ for scanned PDF decoding.',
      },
      {
        name: 'OpenJPEG decoder (pdfjs-dist wasm)',
        version: null,
        license: 'BSD-2-Clause',
        path: null,
        texts: [{ file: 'wasm/LICENSE_OPENJPEG' }, { file: 'wasm/LICENSE_PDFJS_OPENJPEG' }],
        note: 'openjpeg.wasm and openjpeg_nowasm_fallback.js shipped under /ocr/pdf-*/ for JPEG2000 PDF decoding.',
      },
      {
        name: 'qcms color management (pdfjs-dist wasm)',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ file: 'wasm/LICENSE_QCMS' }, { file: 'wasm/LICENSE_PDFJS_QCMS' }],
        note: 'qcms_bg.wasm shipped under /ocr/pdf-*/ for ICC color conversion.',
      },
    ],
  },
  'tesseract.js@7.0.0': {
    license: 'Apache-2.0',
    embeds: [
      {
        name: 'buffer',
        version: '6.0.3',
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/buffer-6.0.3.LICENSE' }],
        note: 'Bundled into dist/worker.min.js per worker.min.js.LICENSE.txt and worker.min.js.map.',
      },
      {
        name: 'ieee754',
        version: '1.2.1',
        license: 'BSD-3-Clause',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/ieee754-1.2.1.LICENSE' }],
        note: 'Bundled into dist/worker.min.js per worker.min.js.LICENSE.txt and worker.min.js.map.',
      },
      {
        name: 'base64-js',
        version: '1.5.1',
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/base64-js-1.5.1.LICENSE' }],
        note: 'Bundled into dist/worker.min.js (used by buffer) per worker.min.js.map.',
      },
      {
        name: 'bmp-js',
        version: '0.1.0',
        license: 'MIT',
        path: ['bmp-js'],
        texts: [{ file: 'LICENSE' }],
        note: 'Bundled into dist/worker.min.js per worker.min.js.map.',
      },
      {
        name: 'idb-keyval',
        version: '6.3.0',
        license: 'Apache-2.0',
        path: ['idb-keyval'],
        texts: [{ file: 'LICENCE' }],
        note: 'Bundled into dist/worker.min.js (unused at runtime because cacheMethod: none is always set).',
      },
      {
        name: 'is-url',
        version: '1.2.4',
        license: 'MIT',
        path: ['is-url'],
        texts: [{ file: 'LICENSE-MIT' }],
        note: 'Bundled into dist/worker.min.js per worker.min.js.map.',
      },
      {
        name: 'regenerator-runtime',
        version: '0.13.11',
        license: 'MIT',
        path: ['regenerator-runtime'],
        texts: [{ file: 'LICENSE' }],
        note: 'Bundled into dist/worker.min.js and dist/tesseract.esm.min.js.',
      },
      {
        name: 'wasm-feature-detect',
        version: '1.10.1',
        license: 'Apache-2.0',
        path: ['wasm-feature-detect'],
        texts: [{ file: 'LICENSE' }],
        note: 'Bundled into dist/worker.min.js per worker.min.js.map.',
      },
      {
        name: 'zlibjs',
        version: '0.3.1',
        license: 'MIT',
        path: ['zlibjs'],
        texts: [{ file: 'LICENSE' }],
        note: 'Bundled into dist/worker.min.js per worker.min.js.LICENSE.txt.',
      },
      {
        name: 'arrayBufferToBase64 (Jon Leighton)',
        version: null,
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/jonleighton-base64.LICENSE' }],
        note: 'src/worker-script/utils/arrayBufferToBase64.js copied from gist.github.com/jonleighton/958841 (Copyright 2011 Jon Leighton, MIT License).',
      },
    ],
  },
  'tesseract.js-core@7.0.0': {
    license: 'Apache-2.0',
    embeds: [
      {
        name: 'leptonica',
        version: '1.83.0',
        license: 'BSD-2-Clause',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/leptonica-1.83.0.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule 4af068b).',
      },
      {
        name: 'zlib',
        version: '1.2.12',
        license: 'Zlib',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/zlib-1.2.12.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule 21767c6).',
      },
      {
        name: 'giflib',
        version: '5.1.4',
        license: 'MIT',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/giflib-5.1.4.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule fa37672).',
      },
      {
        name: 'libwebp',
        version: '1.2.2',
        license: 'BSD-3-Clause',
        path: null,
        texts: [{ repo: 'src/client/legal/texts/libwebp-1.2.2.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule 20ef03e).',
      },
      {
        name: 'libpng',
        version: '1.6.38.git',
        license: 'libpng-2.0',
        approvedLicenses: ['libpng-2.0'],
        path: null,
        texts: [{ repo: 'src/client/legal/texts/libpng-1.6.38.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule a37d483). Owner-approved at G1 Plan Gate (2026-12-11) scoped to tesseract.js-core@7.0.0.',
      },
      {
        name: 'libtiff',
        version: '4.3.0',
        license: 'libtiff',
        approvedLicenses: ['libtiff'],
        path: null,
        texts: [{ repo: 'src/client/legal/texts/libtiff-4.3.0.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule b51bb15). Owner-approved at G1 Plan Gate (2026-12-11) scoped to tesseract.js-core@7.0.0.',
      },
      {
        name: 'libjpeg (Independent JPEG Group)',
        version: '9a',
        license: 'IJG',
        approvedLicenses: ['IJG'],
        path: null,
        texts: [{ repo: 'src/client/legal/texts/libjpeg-9a.LICENSE' }],
        note: 'Statically linked in tesseract.js-core v7.0.0 WASM (submodule 6c0fcb8); carries required credit "this software is based in part on the work of the Independent JPEG Group". Owner-approved at G1 Plan Gate (2026-12-11) scoped to tesseract.js-core@7.0.0.',
      },
      {
        name: 'openlibm',
        version: '0.8.0',
        license: 'MIT AND ISC AND BSD-2-Clause AND SunPro',
        approvedLicenses: ['SunPro'],
        path: null,
        texts: [
          { repo: 'src/client/legal/texts/openlibm-0.8.0-mit.LICENSE' },
          { repo: 'src/client/legal/texts/openlibm-0.8.0-isc.LICENSE' },
          { repo: 'src/client/legal/texts/openlibm-0.8.0-bsd2.LICENSE' },
          { repo: 'src/client/legal/texts/openlibm-0.8.0-sunpro.LICENSE' },
        ],
        note: 'Runtime libopenlibm.a statically linked in tesseract.js-core v7.0.0 WASM (submodule ae2d916; LGPL test files are not compiled or linked). SunPro owner-approved at G1 Plan Gate (2026-12-11) scoped to tesseract.js-core@7.0.0.',
      },
    ],
  },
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
    note: 'Components, the cn() helper and the stone color tokens, added with the shadcn-vue 2.9.0 CLI from the new-york registry: Button on 2026-12-03, the rest on 2026-12-05 (MR). NativeSelect is written in the shape of the new-york-v4 item, which new-york lacks.',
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

/**
 * Credit and copyright comments in the shipped packages' files and source maps, each reviewed
 * (PR Round 2). The build fails on a new one, so an upgrade that copies in someone else's code is
 * seen; and on one that's gone, so the list stays true. Keyed by `name@version`, then by the
 * comment's start; the value says where its notice is, or why none is needed.
 */
export const REVIEWED_CREDITS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  '@tiptap/core@3.35.1': {
    'Copying over the attributes from the current node if the selection is pointing to a node of the same':
      'a comment in toggleNode() about node attributes, not a credit',
    'source: https://stackoverflow.com/a/6969486':
      'escapeForRegEx(), a one-line regular-expression escape; nothing in Tiptap calls it and the app doesn’t, so it is tree-shaken out and doesn’t ship (B3 PLAN.md §2.3)',
  },
  '@tonaljs/key@4.14.1': {
    '"chromatic" or borrowed from a mode': 'music term ("borrowed chords"), not a credit',
    '(secondary dominants, borrowed from the parallel': 'music term, not a credit',
    'A chord borrowed from a parallel scale': 'music term, not a credit',
    'Parallel scales a chord can be borrowed from': 'music term, not a credit',
  },
  'class-variance-authority@0.7.1': {
    'Copyright 2022 Joe Bell.': 'the package’s own notice; its Apache-2.0 text is listed',
  },
  'dexie@4.4.7': {
    'Copyright (c) 2014-2017 David Fahlander':
      'the package’s own notice; its Apache-2.0 text is listed',
    'I started out writing this Promise class by copying promise-light':
      'listed: embed promise-light',
  },
  'minisearch@7.2.0': {
    'The result is a list of suggested modified search queries, derived from':
      'describes the algorithm, not a credit',
  },
  'pdfjs-dist@6.5.438': {
    'Copyright 2012 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2014 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2015 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2017 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2018 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2020 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2021 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2022 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2023 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2024 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2025 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2026 Mozilla Foundation': 'PDF.js’s own notice; Apache-2.0 text is listed',
    'Copyright 2014 Opera Software ASA':
      'src/shared/murmurhash3.js contributed to PDF.js under Apache-2.0; Apache-2.0 text is listed',
    'Based on https://code.google.com/p/smhasher/wiki/MurmurHash3.':
      'MurmurHash3 algorithm (public domain); Opera Software ASA’s JS implementation is Apache-2.0',
    'This getFilenameFromContentDispositionHeader function is adapted from':
      'adapted by PDF.js maintainer Rob Wu from his open-in-browser utility and contributed to PDF.js under Apache-2.0',
    "Don't add the id when copying because the pasted editor mustn't be":
      'comment about copying PDF annotations, not a credit',
  },
  'regenerator-runtime@0.13.11': {
    'Copyright (c) 2014-present, Facebook, Inc.': 'the package’s own notice; MIT text is listed',
  },
  'reka-ui@2.12.0': {
    'Credit: https://github.com/discord/focus-layers': 'listed: embed focus-layers',
  },
  'tailwind-merge@3.7.3': {
    'Inspired by `splitAtTopLevelOnly` used in Tailwind CSS':
      'idea only, written anew; Tailwind CSS (MIT) is listed in any case',
    'Original code has MIT license: Copyright (c) Luke Edwards': 'listed: embed clsx@1.2.1',
    'The code in this file is copied from https://github.com/lukeed/clsx':
      'listed: embed clsx@1.2.1',
  },
  'tesseract.js@7.0.0': {
    'Copyright (c) 2014-present, Facebook, Inc.': 'regenerator-runtime (MIT), listed',
    'Copied from https://gist.github.com/jonleighton/958841':
      'listed: embed arrayBufferToBase64 (Jon Leighton, MIT)',
    'Copyright 2011 Jon Leighton, MIT LICENSE':
      'listed: embed arrayBufferToBase64 (Jon Leighton, MIT)',
    'Based on http://stackoverflow.com/a/22747272/680742, the browser with':
      'comment inside buffer@6.0.3 citing Chrome’s Function.apply argument limit, not copied code; buffer MIT text is listed',
  },
  'vue-router@5.6.0': {
    '- https://stackoverflow.com/questions/1634271':
      'a "Resources" link beside the URL spec for how spaces are encoded; the code is vue-router’s own',
    'you should avoid doing this because it changes the original url and breaks copying urls':
      'about copying URLs, not a credit',
  },
  'zod@4.6.7': {
    'Adapted from https://stackoverflow.com/a/3143231':
      'datetime(): shares only the ISO 8601 date-T-time-(offset|Z) shape with the answer; the ranges and precision handling are zod’s own. Owner accepted as reviewed on 2026-12-05.',
    'Luhn checksum on a digit-only string. Adapted from valibot (MIT).':
      'isValidCreditCard() is tree-shaken out; it doesn’t ship',
    'https://stackoverflow.com/questions/7860392':
      'base64: the regex is Stack Overflow answer 7874175 (CC BY-SA 3.0) with non-capturing groups and an empty-string branch, and it ships. Owner accepted as reviewed (de minimis) on 2026-12-05.',
    'based on https://stackoverflow.com/questions/106179':
      'links a question; the hostname regex is zod’s own',
  },
}
