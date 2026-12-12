# Slice G1 Implementation Plan — Temporary Camera / Image / PDF OCR & Batch Conversion

**Status:** Approved (Owner approved Amendments AM1–AM10 as binding on 2026-12-11 after Plan Gate Round 2 on frozen hash `4a0c73ab69af`: Gemini 4 Neon `9/10` APPROVE, Claude Opus 5.5 `8/10` REVISE on `M1` resolved by `AM1`)
**Slice ID:** `G1` — Temporary camera/image/PDF OCR & batch conversion (`PRD §9` Milestone G; `IMP-05`–`IMP-08`)
**Target Branch:** `feat/g1-ocr-pdf-digitization` (from `main` @ `58183c8` / `v1.8.0`)
**Target Version:** `1.9.0` (`MINOR` SemVer bump in `package.json`; preview builds display `v1.9.0-preview.<short-sha>`, production tag `v1.9.0` only after `[Human Gate] G1` and merge)
**Schema & Dependency Impact:** Zero D1 migrations, zero Dexie schema bumps (zero permanent scan/image/PDF/blob stores), zero sync or backup schema changes, zero new Cloudflare Worker bindings (`$0` cost target preserved). Adds 5 pinned npm packages (`tesseract.js@7.0.0`, `tesseract.js-core@7.0.0`, `pdfjs-dist@6.5.438`, `@tesseract.js-data/eng@1.0.0`, `@tesseract.js-data/spa@1.0.0`) with `allowBuilds` denying postinstall scripts in `pnpm-workspace.yaml`. Owner approved on **December 11, 2026** the four permissive non-allowlist licenses compiled into `tesseract.js-core@7.0.0` WASM (`libpng-2.0`, `libtiff`, `IJG`, `SunPro`) **scoped strictly to `tesseract.js-core@7.0.0`'s reviewed embeds** while keeping `AGENTS.md` and global `ALLOWED_LICENSES` unchanged. Minimal CSP update: `script-src 'self' 'wasm-unsafe-eval'` and `img-src 'self' blob:` (zero `'unsafe-eval'`, zero `'unsafe-inline'`, zero `data:`, zero external origins; `worker-src 'self'` and `connect-src 'self'` unchanged).

---

## 1. Scope, Requirements & Exclusions

### Applicable PRD Requirements (`IMP-05`–`IMP-08`, `OFF-01`, `PERF-08`, `PRD §5.2`, `PRD §6.6`, `COPY.md`, E6 Bilingual Parity)

1. **In-App Temporary Camera/Image Capture & PDF Import (`IMP-05`):**
   - Dedicated **Scan paper chart or import PDF** section (`ScanImportPanel.vue`) inside `/import` (`ImportView.vue`), preserving the existing text/ZIP picker (`#import-files`, including its `.pdf` rejection behavior) and paste box (`#import-paste`) unchanged.
   - **Camera capture:** native `<input type="file" accept="image/*" capture="environment">` (**Take photo**), giving iOS/iPadOS Safari native autofocus/HDR document capture without holding long-lived `MediaStream` camera sessions.
   - **Image & PDF multi-file picker:** `<input type="file" multiple accept="image/*,.pdf">` (**Choose images or PDFs**) supporting PNG, JPEG, WebP, BMP, GIF, and PDF (validated by extension and file header magic bytes, bounded at `MAX_SCAN_FILE_BYTES = 20 * 1024 * 1024` [20 MiB], `MAX_SCAN_BATCH_FILES = 15`, and `MAX_PDF_PAGES = 20`). PDFs exceeding `20` pages are rejected cleanly with a clear limit message (never silently truncated).
   - **Selectable PDF text first:** Lazy-loads `pdfjs-dist` (same-origin worker & decoder WASMs under `/ocr/pdf-<hash>/`, zero PDF JavaScript scripting) and inspects each PDF page's `getTextContent()`. Pages with meaningful selectable text (`>= 12` non-whitespace characters across `>= 2` distinct word tokens) convert immediately via positional bounding-box reconstruction **without** loading Tesseract or downloading any scan language pack.
   - **Local OCR Web Worker fallback:** Images and scanned (non-selectable) PDF pages (including office-copier CCITT G4 / JBIG2 and JPEG2000 scanned PDFs decoded via `jbig2.wasm` and `openjpeg.wasm`) are normalized/rasterized within a bounded pixel budget (`MAX_OCR_IMAGE_DIM = 2200` px) and processed locally in a same-origin `tesseract.js` Web Worker (`workerBlobURL: false`, `cacheMethod: 'none'`). Never uploads images or PDFs to any server.

2. **Same-Origin, Opt-In Scan/PDF Assets & Offline Readiness (`OFF-01`, `IMP-08`):**
   - Emit all worker, WASM core, PDF decoder, and traineddata assets same-origin under content-hashed subdirectories in `dist/ocr/` at build time from pinned `node_modules` (never committed as binary blobs in Git, zero external CDN downloads):
     - **Pack `'pdf'`** (`/ocr/pdf-<h>/`): `pdf.worker.min.mjs` (~1.3 MB), `jbig2.wasm` (~102 KB), `jbig2_nowasm_fallback.js` (~130 KB), `openjpeg.wasm` (~216 KB), `openjpeg_nowasm_fallback.js` (~331 KB), `qcms_bg.wasm` (~95 KB).
     - **Pack `'core'`** (`/ocr/core-<h>/`): `worker.min.js` (~111 KB), plus the device's selected LSTM core pair (`tesseract-core-simd-lstm.js` [~89 KB] + `tesseract-core-simd-lstm.wasm` [~2.86 MB] when SIMD is supported, or `tesseract-core-lstm.js` + `tesseract-core-lstm.wasm` fallback).
     - **Packs `'eng'` & `'spa'`** (`/ocr/lang-<h>/`): `eng.traineddata.gz` (~2.95 MB, `4.0.0_best_int`) and `spa.traineddata.gz` (~2.10 MB, `4.0.0_best_int`). Both live in the shared `/ocr/lang-<h>/` directory so `tesseract.js` single-`langPath` works seamlessly for `'eng'`, `'spa'`, and `'eng+spa'`.
   - Exclude `ocr/**` from initial Service Worker precaching (`globIgnores` + `verify-build.ts`), keeping initial PWA installation small and fast.
   - Keep `tesseract.js` and `pdfjs-dist` out of the entry chunk and out of every screen's static import closure (including `ImportView`), enforced by `scripts/bundle-checks.ts`.
   - **Explicit opt-in download & caching (`IMP-08`):** Manage opt-in caching in a dedicated Service Worker CacheStorage bucket (`alabaster-ocr-v1`) using build-injected SHA-384 integrity hashes (`__OCR_ASSET_MANIFEST__`) and strict response guards (`checkPrecacheResponse` extended for `.mjs`, `.wasm`, `.gz`).
   - **Truthful download size & offline status (`COPY.md`):**
     - Gate a language pack's **Available offline** state strictly on `core && <lang>` (if `<lang>` is cached but `core` was pruned by an app upgrade, show **Update needed** with the remaining core size rather than claiming offline availability). Reserve **Ready offline** strictly for library readiness per `COPY.md`.
     - Compute displayed download sizes dynamically from `OCR_ASSETS_STATUS.packBytes` (`(!core ? coreBytes : 0) + langBytes`) so the first language download truthfully shows the real combined download (~6 MB for English, ~5.2 MB for Spanish, ~8.2 MB for both) and a subsequent second language shows only its incremental size (~2.1–3 MB).
   - **Traceability (`IMP-08`):** Importing previously converted text from a desktop workflow is already satisfied by `IMP-01` (text & ZIP file import and paste on `/import`).

3. **Deterministic Bounding-Box Chord-to-Lyric Alignment & Uncertainty Flagging (`IMP-06`):**
   - Normalize both PDF.js text items (mapped from bottom-up PDF transform coordinates to top-down page coordinates) and Tesseract.js v7 word output (`recognize(bytes, {}, { text: true, blocks: true })` → `blocks → paragraphs → lines → words`) into one pure intermediate representation (`PositionedPage` / `PositionedToken`).
   - Cluster tokens into visual rows tolerant of mild camera skew, classify rows (`metadata`, `section`, `chord`, `lyric`), associate `(chordRow, lyricRow)` pairs by vertical gap, and anchor each chord token into the lyric string by proportional pixel `x0` interpolation (snapping near word starts, supporting mid-word anchors and trailing turnaround chords, emitting standalone chord rows cleanly).
   - Detect Spanish solfège chord rows (`Do`, `Re`, `Mi`, `Fa`, `Sol`, `La`, `Si` with minor/accidental suffixes) and flag them as `ambiguousChord` rather than silently burying them as lyrics.
   - Flag uncertain tokens explicitly with 1-based output line, page number, token text, normalized bounding box (`0..1`), and reason (`slashChord`, `accidental`, `handwrittenMark`, `lowConfidence`, `ambiguousChord`).

4. **Side-by-Side Review, Batch Conversion & Strict Temporary Cleanup (`IMP-07`, `IMP-08`):**
   - **Batch conversion queue (`IMP-08`):** Queue up to 15 photos/images/PDFs, process sequentially (one page/file at a time to stay within iOS Safari memory budgets), display calm per-file progress, and support **Previous / Next** navigation across reviewed items, **Accept all to import list**, **Cancel**, and **Clear all scans**.
   - **Side-by-side review (`IMP-07`):** Responsive `ScanReviewDialog.vue` (`DialogContent` with `sm:max-w-5xl p-4 sm:p-6`, explicit `DialogTitle` & `DialogDescription`; 2-column `md:grid-cols-2` on iPad/Mac; compact view switcher on `< md` iPhone portrait toggling pane visibility with CSS classes so edits and scroll position are never lost):
     - Left pane: temporary `blob:` preview image / rendered PDF page with multi-page navigation, **Zoom in** / **Fit to view** toggle, toggleable zero-inline-style SVG bounding-box highlights for flagged tokens, and a clear temporary-preview note.
     - Right pane: editable monospace ChordPro `<Textarea>`, live **Preview chart** toggle (`<ChartView>`), and scannable **Lines to check** list (`Line X · token · reason`).
     - **Accept to import list:** Passes reviewed text through `splitMultiSong` (matching `onPaste` so `{new_song}` inside a multi-song PDF splits cleanly), awaits `addTexts()` in `ImportView.vue`, and releases only items actually added to `candidates` (never dropping a reviewed chart if `addTexts()` fails or hits the 100-item queue cap). Deduplicates `ocrFlags` by line and carries them onto `ImportCard` only when the musician did not edit the chart text inside `ScanReviewDialog`.
     - **Discard scan / Cancel:** Aborts active conversion immediately (`worker.terminate()` / `loadingTask.destroy()` / `pdf.destroy()`), releases temporary assets, and leaves the library untouched.
   - **Guaranteed cleanup (`IMP-07`):** `TempAssetRegistry` (with injected `createObjectURL`/`revokeObjectURL` defaults for zero-DOM Node testability) owns every temporary `blob:` URL; canvases are zeroed (`width = 0; height = 0`) in `finally` blocks; `cancelAndReleaseAll()` runs on Discard, Cancel, `onBeforeUnmount`, `pagehide`, and `library.session` changes (`AGENTS.md` Identity Isolation); Tesseract runs with `cacheMethod: 'none'` (zero `keyval-store` IndexedDB database) and is terminated immediately after batch completion or cancellation (destroying Emscripten MEMFS `/input`).

5. **Bilingual Parity (`src/client/copy/en.ts` & `src/client/copy/es.ts`):**
   - Add every new G1 string 1:1 in `en.ts` and `es.ts` (`proposed`) using calm, plainspoken musician vocabulary (`COPY.md`: no `"OCR"` acronym, no `"150%"` HTTP-code regex collision, no developer jargon, curly apostrophes `’`, real ellipses `…`, Spanish `¿…?`, zero `!`/`¡`, zero unused keys).

### Explicit Exclusions
- **Zero D1 migrations, zero Dexie schema changes, zero sync/backup changes, zero R2/KV/DO/AI bindings.**
- **Zero permanent scan/PDF/image storage** in IndexedDB, backups, or cloud sync.
- **No P1/P2 scope creep:** no multi-set setlists (`F1`), no revision history or linked translations (`F2`), no cloud/LLM OCR APIs, no PDF JavaScript execution (`quickjs-eval.*` omitted), no automatic unreviewed saving directly into the library, no changes to existing `#import-files` text/ZIP rejection behavior for `.pdf` files.
- **Zero scan/download activity during Performance Mode (`PERF-08`).**

---

## 2. Architecture, Module Boundaries & Provenance

### Hard Boundaries
- **Import & bundle isolation (`eslint.config.ts`, `scripts/bundle-checks.ts`, `tests/unit/build/mvp-boundaries.test.ts`):**
  - ESLint `no-restricted-imports` restricts `tesseract.js`, `tesseract.js-core`, and `pdfjs-dist` exclusively to `src/client/import/ocr/**`.
  - `src/client/import/ocr/align.ts` and `src/client/import/ocr/temp-registry.ts` have zero DOM, zero Tesseract, and zero PDF.js dependencies.
  - `ScanImportPanel.vue` dynamically imports `@/import/ocr/pipeline` only on user action, keeping `tesseract.js` and `pdfjs-dist` out of the entry chunk and every screen's static closure (including `ImportView`), verified by `scripts/bundle-checks.ts`.
  - **Explicit replacement in `tests/unit/build/mvp-boundaries.test.ts`:** Remove only the P0-era blanket exclusion of `tesseract.js`, `pdfjs-dist`, and `/\bTesseract\b/` now that G1 ships, and replace it with explicit G1 assertions proving: (1) `tesseract.js`, `pdfjs-dist`, and `Tesseract` are referenced **only** inside `src/client/import/ocr/**`; (2) zero external CDN URLs (`jsdelivr`, `unpkg`, `cdnjs`, `tessdata.projectnaptha.com`) appear in `src/client/**`; (3) `chordsheetjs`, `@cloudflare/r2`, `webmidi`, `FORBIDDEN_PDF_GENERATION_PACKAGES`, `FORBIDDEN_WRANGLER_BINDINGS`, `navigator.bluetooth`, `requestMIDIAccess`, and zero binary/scan IndexedDB stores remain strictly enforced.
  - All opt-in `/ocr/*` download/cache fetches run inside `src/client/sw/` (preserving the page-side ESLint `fetch` ban).
  - **pnpm build-script gate (`pnpm-workspace.yaml`):** Deny `tesseract.js` (`opencollective-postinstall`) in `allowBuilds: { 'tesseract.js': false }`. Note `node-fetch` (Node-only dep of `tesseract.js`) and `@napi-rs/canvas` (optional Node dep of `pdfjs-dist`) are never bundled or shipped to browsers.

### Dependency, License & Owner-Approved Embeds Inventory

Global `AGENTS.md` / `ALLOWED_LICENSES` stays strictly `MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `Zlib`, `Apache-2.0`.

| Package | Pinned Version | License | How Shipped & Reviewed Embeds |
| --- | --- | --- | --- |
| `tesseract.js` | `7.0.0` | `Apache-2.0` | Lazy JS chunk + static `/ocr/core-<h>/worker.min.js`. Bundled/embedded deps audited in `scripts/provenance.ts`: `regenerator-runtime` (`MIT`), `is-url` (`MIT`), `bmp-js` (`MIT`), `idb-keyval` (`Apache-2.0`), `wasm-feature-detect` (`Apache-2.0`), `zlibjs` (`MIT`), plus `worker.min.js` embeds `buffer` (`MIT`) and `ieee754` (`BSD-3-Clause`) per `worker.min.js.LICENSE.txt`. |
| `tesseract.js-core` | `7.0.0` | `Apache-2.0` | Static opt-in `/ocr/core-<h>/tesseract-core-{simd-,}lstm.{js,wasm}`. Statically links 9 C libraries listed in the owner-approved table below; all 9 carry pinned license texts under `src/client/legal/texts/` and appear in **Settings → About**. |
| `pdfjs-dist` | `6.5.438` | `Apache-2.0` | Lazy JS chunk (`build/pdf.min.mjs`, or `legacy/build/pdf.min.mjs` + `legacy/build/pdf.worker.min.mjs` if WebKit E2E requires legacy) + static opt-in `/ocr/pdf-<h>/`: `pdf.worker.min.mjs` (`Apache-2.0`), `jbig2.wasm` & `jbig2_nowasm_fallback.js` (PDFium `BSD-3-Clause` + Mozilla `Apache-2.0`), `openjpeg.wasm` & `openjpeg_nowasm_fallback.js` (OpenJPEG `BSD-2-Clause` + Mozilla `BSD-2-Clause`), `qcms_bg.wasm` (qcms `MIT` + Mozilla `MIT`). Zero `quickjs-eval.*`, zero `cmaps`, zero `standard_fonts`. |
| `@tesseract.js-data/eng` | `1.0.0` | `MIT` (data `Apache-2.0` Tesseract `tessdata_best`) | Static opt-in `/ocr/lang-<h>/eng.traineddata.gz` (`4.0.0_best_int`). |
| `@tesseract.js-data/spa` | `1.0.0` | `MIT` (data `Apache-2.0` Tesseract `tessdata_best`) | Static opt-in `/ocr/lang-<h>/spa.traineddata.gz` (`4.0.0_best_int`). |

#### Owner-Approved Compiled-In Embeds of `tesseract.js-core@7.0.0` (Approved December 11, 2026)

On **December 11, 2026**, the owner explicitly approved the four permissive licenses outside `AGENTS.md`'s global allowlist (`libpng-2.0`, `libtiff`, `IJG`, `SunPro`) **scoped strictly to `tesseract.js-core@7.0.0`'s compiled WASM embeds**, confirming they are combinable with the rest of the browser bundle. `scripts/notices.ts` enforces this scope via an explicit `approvedNonStandardLicenses` allowlist on `tesseract.js-core@7.0.0`'s embed definitions without weakening global `ALLOWED_LICENSES`.

| Component | Exact Version (Submodule SHA) | SPDX / License | Pinned Repo Text & Notice Requirement |
| --- | --- | --- | --- |
| `tesseract` | `5.3.0` (`2a9c1c4`) | `Apache-2.0` (allowed) | `tesseract.js-core` root `LICENSE` |
| `leptonica` | `1.83.0` (`4af068b`) | `BSD-2-Clause` (allowed) | `src/client/legal/texts/leptonica-1.83.0.LICENSE` |
| `zlib` | `1.2.12` (`21767c6`) | `Zlib` (allowed) | `src/client/legal/texts/zlib-1.2.12.LICENSE` |
| `giflib` | `5.1.4` (`fa37672`) | `MIT` (allowed) | `src/client/legal/texts/giflib-5.1.4.LICENSE` |
| `libwebp` | `1.2.2` (`20ef03e`) | `BSD-3-Clause` (allowed) | `src/client/legal/texts/libwebp-1.2.2.LICENSE` |
| `libpng` | `1.6.38.git` (`a37d483`) | `libpng-2.0` (**owner-approved for `tesseract.js-core@7.0.0`**) | `src/client/legal/texts/libpng-1.6.38.LICENSE` |
| `libtiff` | `4.3.0` (`b51bb15`) | `libtiff` (**owner-approved for `tesseract.js-core@7.0.0`**) | `src/client/legal/texts/libtiff-4.3.0.LICENSE` |
| `libjpeg` (IJG) | `9a` (`6c0fcb8`) | `IJG` (**owner-approved for `tesseract.js-core@7.0.0`**) | `src/client/legal/texts/libjpeg-9a.LICENSE` — includes required credit *"this software is based in part on the work of the Independent JPEG Group"* in Settings → About |
| `openlibm` (runtime `libopenlibm.a` only; LGPL test files not linked) | `0.8.0` (`ae2d916`) | `MIT AND ISC AND BSD-2-Clause AND SunPro` (`SunPro` **owner-approved for `tesseract.js-core@7.0.0`**) | `src/client/legal/texts/openlibm-0.8.0.LICENSE` (excerpted to Julia MIT, Moshier ISC, FreeBSD msun BSD-2-Clause, and SunPro FDLIBM notices) |

### File Inventory

| Area | New Files | Modified Files |
| --- | --- | --- |
| Docs & Release | — | `PLAN.md`, `package.json` (`1.8.0` → `1.9.0`, 5 pinned deps), `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `README.md`, `docs/device-verification.md` |
| Build, CSP & Provenance | `scripts/ocr-assets.ts`, `src/client/legal/texts/{leptonica-1.83.0,zlib-1.2.12,giflib-5.1.4,libwebp-1.2.2,libpng-1.6.38,libtiff-4.3.0,libjpeg-9a,openlibm-0.8.0,tessdata-best-4.0.0}.LICENSE` | `vite.config.ts`, `vitest.config.ts`, `src/client/build-constants.d.ts`, `scripts/csp.ts`, `public/_headers`, `scripts/verify-build.ts`, `scripts/bundle-checks.ts`, `scripts/notices.ts`, `scripts/provenance.ts`, `src/client/legal/notices.generated.ts`, `eslint.config.ts` |
| SW Opt-In Asset Caching | `src/client/sw/ocr-cache.ts`, `src/client/pwa/ocr-assets.ts` | `src/client/pwa/protocol.ts`, `src/client/sw/cache-names.ts`, `src/client/sw/precache-guard.ts`, `src/client/sw/routing.ts`, `src/client/sw/messages.ts`, `src/client/sw/install.ts`, `src/client/sw/sw.ts` |
| OCR / PDF Engine & Alignment | `src/client/import/ocr/types.ts`, `src/client/import/ocr/temp-registry.ts`, `src/client/import/ocr/align.ts`, `src/client/import/ocr/pdf-extract.ts`, `src/client/import/ocr/ocr-worker.ts`, `src/client/import/ocr/pipeline.ts` | `src/client/import/convert.ts`, `src/client/import/review.ts` |
| Scan & Side-by-Side UI | `src/client/components/library/ScanImportPanel.vue`, `src/client/components/library/ScanReviewDialog.vue` | `src/client/views/ImportView.vue`, `src/client/components/library/ImportCard.vue` |
| Bilingual Copy | — | `src/client/copy/en.ts`, `src/client/copy/es.ts` |
| Lean Tests & E2E Support | `tests/unit/import/ocr-align.test.ts`, `tests/e2e/g1-ocr-pdf-import.spec.ts` | `tests/unit/build/mvp-boundaries.test.ts`, `tests/unit/build/html-checks.test.ts`, existing SW cache unit test in `tests/unit/sw/`, `tests/e2e/support/static-server.ts`, `tests/e2e/support/cache-audit.ts` |

---

## 3. Detailed Technical Design

### 3.1 Same-Origin `/ocr/` Assets, CSP & Build Verification

1. **`scripts/ocr-assets.ts` (Vite plugin + build-time content-hashed manifest):**
   - Resolves exact source files in `node_modules` for all 13 static assets across 3 content-hashed subdirectories:
     - `/ocr/pdf-<hash8>/`: `pdf.worker.min.mjs`, `jbig2.wasm`, `jbig2_nowasm_fallback.js`, `openjpeg.wasm`, `openjpeg_nowasm_fallback.js`, `qcms_bg.wasm` (pack `'pdf'`).
     - `/ocr/core-<hash8>/`: `worker.min.js`, `tesseract-core-simd-lstm.js`, `tesseract-core-simd-lstm.wasm`, `tesseract-core-lstm.js`, `tesseract-core-lstm.wasm` (pack `'core'`, tagged `variant: 'common' | 'simd' | 'fallback'`).
     - `/ocr/lang-<hash8>/`: `eng.traineddata.gz` (pack `'eng'`) and `spa.traineddata.gz` (pack `'spa'`).
   - Computes `{ url, integrity, bytes, pack, variant? }` for every file and injects `__OCR_ASSET_MANIFEST__` as a structured object (`{ pdfDir, coreDir, langDir, assets: [...] }` — never an array starting with `[{"integrity":"sha384-`, avoiding any collision with `verify-build.ts`'s `MANIFEST_START`).
   - Declare `declare const __OCR_ASSET_MANIFEST__: OcrAssetManifest` in `src/client/build-constants.d.ts` (picked up by both `tsconfig.app.json` and `tsconfig.sw.json`) and define a matching empty stub in `vitest.config.ts`.
   - During `vite build` (`writeBundle`), writes all 13 files verbatim into `<outDir>/ocr/...`. During `vite dev` (`configureServer`), serves `/ocr/*` with exact MIME types (`text/javascript; charset=utf-8`, `application/wasm`, `application/gzip` with **no** `Content-Encoding: gzip` header so SRI and Tesseract `gzip: true` always receive the raw `.gz` bytes).
   - If Playwright WebKit requires `pdfjs-dist/legacy/build/pdf.mjs`, ship `pdfjs-dist/legacy/build/pdf.worker.min.mjs` from the exact same `legacy/build/` directory so main and worker versions always match.
2. **Minimal CSP update (`scripts/csp.ts`, `public/_headers`):**
   - `script-src 'self' 'wasm-unsafe-eval'` (required for WebAssembly compilation of Tesseract and PDF.js WASM decoders; does **not** permit JS `eval()` or `new Function()`).
   - `img-src 'self' blob:` (required for temporary in-memory `URL.createObjectURL` scan/page previews during side-by-side review; revoked on close/accept/cancel).
   - All other directives remain unchanged (`worker-src 'self'`, `connect-src 'self'`, `style-src 'self'`, `font-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`).
   - Synchronize `public/_headers` via `renderHeadersFile()`, verified byte-for-byte by `scripts/verify-build.ts`.
3. **Build, Bundle & Provenance Guardrails (`scripts/verify-build.ts`, `scripts/bundle-checks.ts`, `scripts/notices.ts`, `scripts/provenance.ts`):**
   - `vite.config.ts`: add `'ocr/**'` to `VitePWA.injectManifest.globIgnores`.
   - `scripts/verify-build.ts`: extend `isNotPrecached(file)` with `file.startsWith('ocr/')`, and add `verifyOcrAssets(dist, files, sw)` checking every expected `/ocr/*` file exists, matches its `node_modules` SHA-384, and is absent from the initial SW precache manifest.
   - `scripts/bundle-checks.ts`: add `tesseract.js` and `pdfjs-dist` to lazy-isolation checks — neither may appear in `entry`'s static closure nor in any screen's static closure (`SCREENS`, including `ImportView`), while verifying their lazy chunks exist.
   - `scripts/notices.ts` & `scripts/provenance.ts`: add `STATIC_ASSET_PACKAGES` wired into `collectEntries`, `checkInventory`, `checkEmitted`, and `checkCredits` so every file under `dist/ocr/**` is hash-verified against `node_modules` and every bundled/static package & embed has complete notices in `src/client/legal/notices.generated.ts`.
   - `tests/e2e/support/static-server.ts`: add `.mjs` (`text/javascript; charset=utf-8`), `.wasm` (`application/wasm`), `.gz` (`application/gzip`, no `Content-Encoding`), and send `STATIC_HEADERS` (including `Content-Security-Policy`) on static file responses so E2E genuinely tests CSP inside both Web Workers!

### 3.2 Opt-In Service Worker Caching (`src/client/sw/ocr-cache.ts`, `src/client/pwa/ocr-assets.ts`)

1. **Dedicated Opt-In Cache (`alabaster-ocr-v1`):**
   - Constant `OCR_CACHE_NAME = 'alabaster-ocr-v1'` in `src/client/sw/cache-names.ts`.
   - Extend `MEDIA_TYPES` in `src/client/sw/precache-guard.ts` with `'.mjs': ['text/javascript', 'application/javascript']`, `'.wasm': ['application/wasm']`, and `'.gz': ['application/gzip', 'application/x-gzip', 'application/octet-stream']`.
   - **Strict write separation in `routeFetch` (`src/client/sw/routing.ts`):** For same-origin GET requests whose pathname matches an entry in `__OCR_ASSET_MANIFEST__`:
     - First check `alabaster-ocr-v1` (`cache.match(url, { ignoreVary: true })`); if status `200`, serve immediately offline.
     - On a cache miss, fetch with `{ credentials: 'same-origin', integrity, cache: 'no-store' }` validated by `checkPrecacheResponse` (rejecting redirects, HTML Access login pages, or non-200 errors).
     - For `pack === 'pdf'`, store the verified response in `alabaster-ocr-v1` on first verified use (swallowing `QuotaExceededError` while still returning the response).
     - For `pack === 'core' | 'eng' | 'spa'`, **`routeFetch` NEVER mutates `alabaster-ocr-v1`** (strictly read-from-cache-or-verified-passthrough). `DOWNLOAD_OCR_ASSETS` is the **sole writer** for engine core and language packs, ensuring explicit user opt-in, atomic rollback on failure, and typed error reporting!
   - **Typed SW Protocol Messages (`src/client/pwa/protocol.ts`, `src/client/sw/messages.ts`):**
     - Canonical pack IDs: `type OcrPackId = 'pdf' | 'core' | 'eng' | 'spa'`.
     - `OCR_ASSETS_STATUS` (`simd: boolean`): returns `{ pdf, core, eng, spa, cachedBytes, packBytes: { pdf, core, eng, spa } }` where `core` checks `worker.min.js` + the device's `simd` or `fallback` core pair.
     - `DOWNLOAD_OCR_ASSETS` (`packs: readonly OcrPackId[]`, `simd: boolean`):
       - Rejects cleanly with `'performing'` if the `alabaster-performing` Web Lock is held (`PERF-08`).
       - Uses a generous client timeout (`OCR_DOWNLOAD_TIMEOUT_MS = 120_000`, never the 3 s `apply-update.ts` timeout) and supports incremental `OCR_DOWNLOAD_PROGRESS` messages (`{ completed, total, bytesLoaded, bytesTotal }`) on the same `MessagePort` before the final `OCR_DOWNLOAD_DONE` reply.
       - Fetches missing entries for the requested packs with `{ credentials: 'same-origin', integrity, cache: 'no-store' }`, validates each via `checkPrecacheResponse`, and writes to `alabaster-ocr-v1`. On any error (offline, Access redirect/HTML, quota), deletes any newly written entries from this request so partial packs never appear cached, and classifies the failure truthfully as `'offline' | 'auth' | 'storage-full' | 'performing' | 'failed'`.
     - `REMOVE_OCR_ASSETS` (`packs: readonly OcrPackId[]`): deletes the requested pack entries (removing `core` automatically when both `eng` and `spa` are removed, and deleting `alabaster-ocr-v1` when empty).
   - **Fast URL-Based Upgrade Pruning (`src/client/sw/install.ts`):**
     - Because every `/ocr/*` directory is content-hashed (`pdf-<h>`, `core-<h>`, `lang-<h>`), pruning stale entries in `alabaster-ocr-v1` on `activate` compares cached URLs against the active build's `__OCR_ASSET_MANIFEST__` URL set (zero re-hashing of 12 MB!) and runs asynchronously **after** `clients.claim()` (wrapped in `.catch(() => null)` so it never delays activation or claim). Unchanged traineddata keeps its exact URL and survives upgrades; upgraded worker/core binaries are pruned cleanly!
   - **Fallback when `navigator.serviceWorker.controller === null` (`src/client/pwa/ocr-assets.ts`):**
     - Wait up to `1500 ms` for `navigator.serviceWorker.ready` / controller if a SW registration exists.
     - If no SW controls the page (e.g., `vite dev` where `devOptions: { enabled: false }` or an unsupported environment), return `{ swAvailable: false, ... }` cleanly without hanging: the UI hides offline-pack persistence claims while still allowing online local conversion in development.
   - **Cache Audit Compatibility (`tests/e2e/support/cache-audit.ts`):** Allow `/^alabaster-(?:shell-|ocr-)/` while keeping exact origin, status `200`, non-HTML, and SHA-384 verification against `buildDir` for every entry.

### 3.3 PDF Extraction & Scanned-Page Rasterization (`src/client/import/ocr/pdf-extract.ts`)

1. **Lazy Load & Safe Configuration:**
   - Dynamically `import('pdfjs-dist')` (or `pdfjs-dist/legacy/build/pdf.mjs` if WebKit requires it; verified during Phase 2), set `GlobalWorkerOptions.workerSrc = `${__OCR_ASSET_MANIFEST__.pdfDir}/pdf.worker.min.mjs``.
   - Call `getDocument({ data: bytesCopy, wasmUrl: `${__OCR_ASSET_MANIFEST__.pdfDir}/`, useSystemFonts: true })` (no `isEvalSupported` — removed in `pdfjs-dist@6.5.438`; zero PDF JS scripting because `quickjs-eval.*` is not shipped and scripting is never enabled; cancelled cleanly via `loadingTask.destroy()` on `AbortSignal`).
   - Enforce `MAX_PDF_PAGES = 20`: if `pdf.numPages > MAX_PDF_PAGES`, destroy `pdf` immediately and reject that file cleanly with `reason: 'tooManyPages'` (never silently truncating).
2. **Per-Page Selectable Text Extraction:**
   - Extract `page.getViewport({ scale: 1 })` and `page.getTextContent()`.
   - Map each `TextItem` (`item.transform = [a, b, c, d, tx, ty]`, `item.width`, `item.height`) from PDF bottom-up coordinates to top-down `{ x0: tx, y0: viewport.height - ty - h, x1: tx + w, y1: viewport.height - ty }`.
   - Split multi-word `TextItem.str` runs into individual word `PositionedToken`s by proportional character offset across `[x0, x1]`.
   - **Selectable-text heuristic (`hasSelectablePdfText`):** A page counts as selectable if extracted non-whitespace character count `>= 12` AND at least `2` distinct word tokens exist.
3. **Scanned-Page Rasterization & Preview Generation:**
   - For scanned pages needing OCR: render at `scale = Math.min(2.0, MAX_OCR_IMAGE_DIM / Math.max(v1.width, v1.height))` onto a temporary `<canvas>`, encode to temporary PNG `Uint8Array` (via `canvas.toBlob` → `blob.arrayBuffer()` → `new Uint8Array(...)`), immediately zero `canvas.width = 0; canvas.height = 0` in `finally`, pass the `Uint8Array` to OCR, and drop the reference right after recognition.
   - For side-by-side preview of any PDF page (selectable or scanned): render a lightweight preview `Blob` (`maxDim = 1200` px) registered in `TempAssetRegistry`, zeroing the canvas immediately in `finally`.
   - Always call `page.cleanup()` per page and `await pdf.destroy()` in `finally`.

### 3.4 Local OCR Web Worker (`src/client/import/ocr/ocr-worker.ts`)

1. **Same-Origin Worker Initialization & Inline SIMD Probe:**
   - Probe WebAssembly SIMD support using a standard 16-byte `WebAssembly.validate(...)` helper (zero extra direct npm dependency), choosing `corePath = `${__OCR_ASSET_MANIFEST__.coreDir}/${simd ? 'tesseract-core-simd-lstm.js' : 'tesseract-core-lstm.js'}``.
   - Dynamically `import('tesseract.js')` and call:
     ```ts
     createWorker(langs, OEM.LSTM_ONLY, {
       workerPath: `${__OCR_ASSET_MANIFEST__.coreDir}/worker.min.js`,
       workerBlobURL: false,
       corePath,
       langPath: __OCR_ASSET_MANIFEST__.langDir,
       gzip: true,
       cacheMethod: 'none',
       logger: (m) => onProgress(m),
     })
     ```
2. **Image Normalization & Strict `Uint8Array` Input:**
   - Decode image `File` via `createImageBitmap` (preserving EXIF orientation); if either dimension exceeds `MAX_OCR_IMAGE_DIM` (2200 px), downscale cleanly onto a temporary `<canvas>`, extract PNG `Uint8Array`, close the `ImageBitmap`, and zero the canvas in `finally`. Otherwise read the file bytes as `Uint8Array` (`new Uint8Array(await file.arrayBuffer())`).
   - Always pass `Uint8Array` directly to `worker.recognize(bytes, {}, { text: true, blocks: true })` so Tesseract never triggers `fetch('blob:...')` (`connect-src 'self'` stays untouched).
3. **Word Extraction, Cancellation & Immediate Teardown:**
   - Walk `result.data.blocks → paragraphs → lines → words` to construct `PositionedToken[]`.
   - On `AbortSignal` abort, immediately call `worker.terminate()` (killing the Web Worker, WASM heap, and Emscripten MEMFS `/input`) and reject cleanly with `AbortError`.
   - Always call `await worker.terminate()` in `finally` when the batch finishes, errors, cancels, or unmounts.

### 3.5 Deterministic Bounding-Box Chord-to-Lyric Alignment & Uncertainty Flags (`src/client/import/ocr/align.ts`)

Pure, deterministic, zero-DOM module tested directly in Node Vitest:

1. **Token Sanitization & Handwritten-Mark Detection:**
   - Trim whitespace; discard empty tokens and microscopic dust specks (`width <= 2 && height <= 2 && confidence < 25`).
   - Detect handwritten/stray marks (`handwrittenMark`): OCR tokens with `confidence < 45` OR isolated non-alphanumeric marks (`^[~^*=>|\\/_—–•·+]+$`) OR abnormal height (`> 2.2 * medianH` outside the top title band of page 1). Preserve textual low-confidence tokens with flags rather than deleting lyrics; drop pure isolated scribble punctuation while recording a `handwrittenMark` flag on the nearest line.
2. **Visual Row Clustering:**
   - Compute `medianH`; sort by vertical center `cy = (y0 + y1) / 2`, then `x0`; cluster into rows when vertical overlap `>= 0.45 * min(tokH, rowH)` OR `|cy - rowMeanCy| <= 0.55 * medianH`; sort within each row left-to-right by `x0`.
3. **Row Classification (`metadata` | `section` | `chord` | `lyric`):**
   - `section`: matches Alabaster's EN/ES section label grammar (`Verse`, `Verso`, `Chorus`, `Coro`, `Estribillo`, `Bridge`, `Puente`, `Pre-Chorus`, `Pre-Coro`, `Intro`, `Outro`, `Final`, `Tag`, `Interlude`, `Instrumental`, `Solo`, optional number/brackets/colon).
   - `metadata` (top 25% of page 1 only): `Key:`/`Tono:`, `Tempo:`/`BPM:`, `Capo:`, `Time:`/`Compás:`, `Artist:`/`Autor:` → normalized into validated ChordPro directives (`@/music/light`: `isWritableValue`, `isKeyValue`, `normalizeSolfegeKey`).
   - `chord`: uses `isChordToken` (`@/import/detect` → `analyzeChord`), conservative OCR chord-candidate detection, musical markers (`isMarker`), and Spanish solfège chord detection (`Do`, `Re`, `Mi`, `Fa`, `Sol`, `La`, `Si` with optional `#`/`b`/`m`/`7`/slash bass). A row is `chord` when `>= 60%` of non-marker tokens are chords/chord-candidates/solfège-chords, at least 1 is a valid chord or solfège chord, and no lowercase lyric word of length `>= 4` appears. Single-token `"A"` or `"I"` alone on a row is treated cautiously (flagged `ambiguousChord` if paired above a lyric, never misread inside lyric sentences).
   - `lyric`: all other non-empty rows.
4. **Proportional Bounding-Box Chord Anchoring (`IMP-06`):**
   - Pair consecutive `(chordRow, lyricRow)` when `-0.25 * medianH <= lyricRow.y0 - chordRow.y1 <= 2.4 * medianH`.
   - Build a character-level x-span table for `lyricRow`: each token of length `L` maps character `k` to `tok.x0 + (k / L) * (tok.x1 - tok.x0)`.
   - For each chord token anchored at `ch.bbox.x0`: snap to word index `0` when within the first 25% of a lyric word, insert mid-word otherwise, snap across gaps cleanly, and append trailing ` [Chord]` when past `lastTok.x1 + 0.3 * medianH`. Unpaired chord rows emit `[G] [C] [Em] [D]`. Wrap classified sections in `{start_of_<kind>: <label>}` … `{end_of_<kind>}`.
5. **Uncertainty Flag Generation (`IMP-06`):**
   - Record `UncertainToken` (`line`, `page`, `token`, `reason`, `confidence`, `normalizedBbox`) for OCR tokens when:
     - Chord-row token fails `isChordToken` (including solfège tokens needing review or malformed chords): `ambiguousChord`.
     - Chord-row token contains `/` or `|` with `confidence < 90` or invalid bass: `slashChord`.
     - Chord-row token contains `#`, `b`, `♯`, `♭` with `confidence < 85`: `accidental`.
     - Handwritten/stray mark detected: `handwrittenMark`.
     - Any remaining OCR token with `confidence < 65`: `lowConfidence`.
   - Add `'ocrUncertain'` to `FlagCode` in `src/client/import/convert.ts` and `Candidate.ocrFlags?: readonly Flag[]` in `src/client/import/review.ts` (deduplicated by line, carried onto `ImportCard` only when the musician accepted without editing text in `ScanReviewDialog`).

### 3.6 UI/UX Design (`ScanImportPanel.vue`, `ScanReviewDialog.vue`, `ImportView.vue`)

Operate-mode craft using Alabaster's OKLCH tokens, `min-h-11` (44×44 px) touch targets, zero horizontal overflow across 390 / 820 / 1280 px, WCAG 2.2 AA contrast in Light & Dark themes, verified with Impeccable's `craft-floor.md` and `impeccable detect`:

1. **`ScanImportPanel.vue` (inside `ImportView.vue`):**
   - Calm bordered card (`rounded-xl border bg-card p-5`) separated clearly from Text/ZIP files and Paste:
     - Heading: **Scan paper chart or import PDF** + truthful reassurance line (*"Converted locally on this device. Original images and PDFs are temporary and never saved or synced."*).
     - Action row (`flex flex-wrap gap-3`): **Take photo** (`Button`, `min-h-11`, `Camera` icon → hidden `capture="environment"` input) and **Choose images or PDFs** (`Button variant="outline"`, `min-h-11`, `FileImage` icon → hidden `multiple accept="image/*,.pdf"` input).
     - **Scan language & offline language packs** section:
       - `ToggleGroup` (`English` / `Español` / `English + Español`, defaulting to current app locale).
       - Truthful per-language status rows (`Available offline` only when `core && lang`, `Update needed` when `lang && !core`, `Not downloaded` otherwise) with dynamically computed MB sizes from `packBytes` (`(!core ? coreBytes : 0) + langBytes`) and quiet **Download** / **Remove** buttons (`min-h-11`). When `swAvailable === false` (dev/no controller), truthfully notes offline language packs aren't stored in this mode while allowing online conversion.
       - **Explicit opt-in gate before downloading:** Selecting images or a scanned PDF when required packs aren't cached pauses before downloading and displays a clear inline confirmation banner naming the exact language pack(s) and combined download size with **Download & convert** (which runs `DOWNLOAD_OCR_ASSETS` to completion before spawning the worker) and **Cancel**.
     - **Batch queue list (`IMP-08`):** Shows each queued item with filename, source badge (**Text from PDF** vs **Read from image**), live status (**Queued**, **Reading…**, **Ready to review**, **Lines to check**, **Couldn’t read**), and per-item **Review side by side**, **Accept**, and **Discard** buttons, plus batch **Accept all to import list**, **Cancel conversion**, and **Clear all scans** controls.
2. **`ScanReviewDialog.vue` (`IMP-07`):**
   - Built on shadcn-vue `Dialog` with `DialogContent class="flex max-h-[90dvh] w-[calc(100vw-2rem)] flex-col p-4 sm:max-w-5xl sm:p-6"`, explicit `DialogTitle` (filename) and `DialogDescription` (temporary preview explanation).
   - Batch header navigation (`Previous` / `1 of 3` / `Next`) when reviewing a multi-file batch.
   - Mobile (`< md`): segmented `ToggleGroup` (**Side by side** / **Original** / **Editable chart**) controlling pane visibility via responsive CSS classes (`hidden md:flex` etc.) rather than `v-if`, so typed edits and scroll position are never lost when switching views. On `md:`+ (iPad/Mac): clean 2-column grid (`md:grid-cols-2 gap-4 min-h-0 flex-1`).
   - **Left pane (Original preview):** Temporary `blob:` `<img>` + zero-inline-style `<svg viewBox="0 0 1000 1000" preserveAspectRatio="none">` overlay highlighting flagged `normalizedBbox` regions (with **Show highlights** toggle), multi-page controls (`Previous page` / `Page X of Y` / `Next page`), and **Zoom in** / **Fit to view** toggle.
   - **Right pane (Editable chart & Lines to check):** Toggle between **Edit text** (monospace `<Textarea>`) and **Preview chart** (`<ChartView>`), plus a scannable **Lines to check** list (`Line 4 · D/F# · Check slash chord`).
   - Footer actions (`min-h-11`): **Discard scan**, **Close**, and primary **Accept to import list**.

### 3.7 Guaranteed Temporary Cleanup & Zero-Stored-Scan Contract (`IMP-07`)

1. **`TempAssetRegistry` (`src/client/import/ocr/temp-registry.ts`):**
   - Pure TypeScript class accepting injectable `{ createObjectURL, revokeObjectURL }` (defaulting to global `URL.createObjectURL` / `URL.revokeObjectURL`) so Node unit tests verify every lifecycle path with zero DOM mocks.
   - Tracks every created `blob:` URL per `itemId`; `revokeItem(itemId)` and `revokeAll()` revoke idempotently and expose `activeCount()`.
2. **Lifecycle Cleanup Guarantees:**
   - **On Accept:** Await `ImportView`'s `addTexts()` (after `splitMultiSong`); release **only** items that were actually added to `candidates` (revoking their object URLs, nulling `file`/`previewBlobs`, and removing them from the scan queue). On `addTexts()` failure or queue overflow, keep the unaccepted item intact and surface the truthful error so work is never lost.
   - **On Discard / Cancel:** Abort `AbortController` → `worker.terminate()` / `loadingTask.destroy()` / `pdf.destroy()` → release temporary assets.
   - **On Unmount / Page Hide / Account Switch:** `onBeforeUnmount`, `useEventListener(window, 'pagehide', ...)`, and `watch(() => library.session, ...)` invoke `cancelAndReleaseAll()` so temporary scans can never leak across views or accounts (`AGENTS.md` Identity Isolation).
   - **Zero Persistent Scan Storage:** `cacheMethod: 'none'` (zero `keyval-store` IndexedDB database), zero scan/blob Dexie stores, text-only `importBatch` commits, zero `console.*` logging of lyrics/charts/scans.

### 3.8 Bilingual EN/ES Copy (`src/client/copy/en.ts` & `src/client/copy/es.ts`)

- Add all `import.scan.*` and `import.flag.ocrUncertain` keys 1:1 in `en.ts` and `es.ts` (`proposed`), aligned with `COPY.md` and `tests/unit/copy/catalog.test.ts`:
  - Plainspoken musician vocabulary (no `"OCR"`, no `"150%"`, no developer jargon).
  - Reserve **Ready offline** / **Lista sin conexión** for library readiness; use **Available offline** / **Disponible sin conexión** for downloaded scan language packs.
  - Reuse **Lines to check** / **Líneas para revisar** consistently with `ImportCard`.
  - Reassurance copy: EN *"Converted locally on this device. Original images and PDFs are temporary and never saved or synced."* / ES *"Convertido localmente en este dispositivo. Las imágenes y los PDF originales son temporales y nunca se guardan ni se sincronizan."*
  - Curly apostrophes (`’`), ellipses (`…`), Spanish `¿…?`, zero `!`/`¡`, zero unused keys.

---

## 4. Lean Automated Verification Plan

Run all required checks on the exact final revision:
```sh
pnpm typecheck && pnpm lint && pnpm format:check && pnpm test && pnpm build && pnpm test:e2e
```
Plus Impeccable's mechanical UI detector (`impeccable detect --json --changed`).

Focused, high-signal coverage (Lean Testing Rule):
1. **Build, License, CSP & Bundle-Isolation Checks (`pnpm build` + `tests/unit/build/mvp-boundaries.test.ts` + `tests/unit/build/html-checks.test.ts`):**
   - `tesseract.js` and `pdfjs-dist` never appear in entry or any screen's static closure (including `ImportView`), and can only be imported inside `src/client/import/ocr/**`.
   - Every `/ocr/*` file exists in `dist/ocr/`, matches its `node_modules` SHA-384, and is absent from the initial SW precache manifest.
   - `src/client/legal/notices.generated.ts` carries complete notices for all 5 packages, `worker.min.js` embeds, PDF.js decoder WASMs, and all 9 compiled-in `tesseract.js-core@7.0.0` C libraries (including the required IJG credit line), with non-standard licenses scoped strictly to `tesseract.js-core@7.0.0`.
   - Zero CDN URLs in `src/client/**`; zero scan/blob stores in IndexedDB schema.
2. **Unit Tests — Alignment, Uncertainty, PDF Heuristic & Temp Cleanup (`tests/unit/import/ocr-align.test.ts`):**
   - Bounding-box row clustering (with baseline skew), start-of-word snap, mid-word chord anchor, trailing chord, standalone chord row, EN/ES section labels, top metadata extraction, Spanish solfège chord flagging, multi-page stitching.
   - Uncertainty flags for slash chords, accidentals, handwritten/stray marks, low-confidence words, and unrecognized chord tokens.
   - Selectable-PDF vs scanned-PDF detection heuristic & PDF transform coordinate normalization.
   - `TempAssetRegistry` creation, per-item revocation, idempotent `revokeAll`, zero leaked URLs (using injected callbacks in Node).
3. **Unit Tests — SW Opt-In OCR Cache (consolidated in existing `tests/unit/sw/` suite):**
   - `/ocr/*` excluded from `installBuild`; `routeFetch` never mutates `alabaster-ocr-v1` for core/lang; `DOWNLOAD_OCR_ASSETS` verifies SHA-384, reports progress, rejects Access redirects / HTML login pages / bad hashes / performing-lock with atomic rollback; `REMOVE_OCR_ASSETS` cleans storage; URL-based upgrade pruning removes stale hashes while preserving unchanged traineddata without blocking `clients.claim()`.
4. **Focused Playwright E2E Spec (`tests/e2e/g1-ocr-pdf-import.spec.ts`, Chromium + WebKit, with `STATIC_HEADERS` CSP enforced on static & worker responses):**
   - Opening `/library` and `/import` fetches zero `/ocr/*` assets and leaves `alabaster-ocr-v1` absent/empty.
   - Uploading a real selectable-text PDF fixture extracts chords-over-lyrics locally via same-origin `/ocr/pdf-<h>/pdf.worker.min.mjs` without downloading Tesseract traineddata, opens side-by-side review, accepts into import list, commits text-only song, and proves zero foreign requests and zero CSP violations (page & workers).
   - Opting in to English scan language downloads same-origin assets into `alabaster-ocr-v1` (verified by `auditCaches`), runs local OCR in the Web Worker on a real PNG chord-chart fixture AND a real scanned (CCITT Group 4 / image-only) PDF fixture exercising `wasmUrl` / `jbig2.wasm` (batch of 2!), verifies uncertainty flags and side-by-side review, tests **Cancel/Discard** releases object URLs and leaves the library unchanged, tests **Accept** saves text-only song, verifies **offline OCR** still works with the server stopped, and proves **zero** scan blobs or `keyval-store` databases exist in IndexedDB!
5. **Copy Parity (`tests/unit/copy/catalog.test.ts`):** Validates 1:1 EN/ES keys, placeholders, typography, jargon ban, HTTP-code regex, and zero unused keys.

---

## 5. Risks & Mitigations

| Risk | Mitigation |
| --- | --- |
| iOS Safari memory limit during multi-page PDF or 12 MP camera photo OCR | Downscale input bitmaps to `<= 2200 px`, process strictly one page/item at a time, zero every `<canvas>` immediately in `finally`, reject PDFs `> 20` pages or `> 20 MiB` and batches `> 15` files, and `worker.terminate()` immediately after batch completion or cancellation. |
| `pdfjs-dist@6.5.438` ES2025+ syntax compatibility in Safari/WebKit | Verify `build/pdf.min.mjs` + `build/pdf.worker.min.mjs` on Playwright WebKit; if WebKit lacks any required built-in, switch both main and worker together to `legacy/build/` (same `Apache-2.0` package) and update provenance cleanly. |
| Tesseract.js silently hitting jsDelivr CDN or creating `idb-keyval` IndexedDB | Always pass explicit same-origin `workerPath`, `corePath`, `langPath`, `workerBlobURL: false`, `cacheMethod: 'none'`, and `Uint8Array` input; enforce CSP on page and worker responses and verify zero foreign requests + zero `keyval-store` DB in Playwright E2E. |
| Cloudflare Access session expiry intercepting opt-in `/ocr/*` downloads | Route downloads through SW `DOWNLOAD_OCR_ASSETS` with `checkPrecacheResponse` + SHA-384 integrity check and atomic rollback so HTML sign-in pages / redirects are never cached and surface a calm reauthentication message. |
| Misaligned or misread chords on handwritten/skewed paper charts | Deterministic bbox anchoring + explicit `UncertainToken` highlights for slash chords, accidentals, handwritten marks, and low-confidence tokens + mandatory human side-by-side review before accepting. |

---

## 6. Pending `[Human Gate] G1` (Physical Device Verification)

Automated Playwright tests (Chromium + WebKit) prove bundle isolation, same-origin asset integrity, selectable & scanned PDF extraction, local Worker OCR, side-by-side review, offline scanning, and zero persistent scan storage, but **cannot** substitute for physical iOS/iPadOS camera and real paper-chart testing:

- [ ] **iPhone / iPad camera capture (`IMP-05`):** Open `/import` on the installed iOS/iPadOS PWA (preview deploy), tap **Take photo**, capture a real paper chord chart (English and/or Spanish), and verify camera capture returns cleanly without crashing or locking up Safari.
- [ ] **Opt-in language pack download & offline scanning (`IMP-08`, `OFF-01`):** Confirm zero scan packs are downloaded initially; download **English** (and **Español** for a Spanish chart), verify accurate download sizes and **Available offline** state, enable airplane mode, and convert another photo offline.
- [ ] **Chord-to-lyric alignment & side-by-side review (`IMP-06`, `IMP-07`):** Inspect a real printed chart (and one with slash chords / accidentals / handwritten notes), confirm flagged tokens appear in **Lines to check**, edit in side-by-side review, accept into the import list, and save to the library.
- [ ] **Selectable & scanned PDF import (`IMP-05`, `IMP-08`):** Import a selectable-text PDF and a scanned PDF from iOS Files / iCloud Drive (including a multi-file batch), verify selectable PDF skips image scanning, and confirm **Cancel** / **Accept** cleanly clears previews with no residual scan storage.

---

## 7. Round 2 Amendments (Pending Owner Approval)

| ID | Resolves | Binding Amendment |
| --- | --- | --- |
| **AM1** | Opus R2 Major `M1` | Include the `'pdf'` pack (`pdf.worker.min.mjs`, `jbig2.wasm`, `jbig2_nowasm_fallback.js`, `openjpeg.wasm`, `openjpeg_nowasm_fallback.js`, `qcms_bg.wasm`) in every language pack download (`DOWNLOAD_OCR_ASSETS`), gate **Available offline** strictly on `pdf && core && <lang>` (showing **Update needed** with remaining bytes if any pack was pruned after an upgrade), compute shown sizes dynamically as `(!pdf ? pdfBytes : 0) + (!core ? coreBytes : 0) + langBytes` (~8.2 MB first English download, ~7.3 MB first Spanish download, ~2.1–3 MB second language), and assert `OCR_ASSETS_STATUS.pdf === true` in E2E immediately after Download before any PDF is imported. |
| **AM2** | Neon R2 Minor 1, Opus R2 Minor 1 | Store four separate pinned repo texts for `openlibm@0.8.0` (`src/client/legal/texts/openlibm-0.8.0-{mit,isc,bsd2,sunpro}.LICENSE`) so `checkEntries`’s `AND` license text-count check (`texts.length >= parts.length`) stays strictly enforced without weakening it. |
| **AM3** | Opus R2 Minor 2 | Carry `approvedLicenses` from `tesseract.js-core@7.0.0`’s embed definitions onto `Entry` in `scripts/notices.ts` so `checkEntries` accepts `libpng-2.0`, `libtiff`, `IJG`, and `SunPro` exclusively on those reviewed embeds; add a unit test confirming the same licenses fail on any other package. |
| **AM4** | Opus R2 Minor 3 | Exempt `src/client/legal/notices.generated.ts` from the `src/client/` OCR/PDF symbol and CDN-URL checks in `tests/unit/build/mvp-boundaries.test.ts`. |
| **AM5** | Opus R2 Minor 4 | Include a real scanned-PDF fixture using `JBIG2Decode` (or a CCITT G4 fixture verified to invoke `jbig2.wasm` in `pdfjs-dist@6.5.438`) in `tests/e2e/g1-ocr-pdf-import.spec.ts` and assert the same-origin `/ocr/pdf-<h>/jbig2.wasm` request succeeds with zero CSP violations. |
| **AM6** | Neon R2 Suggestion 1, Opus R2 Minor 5 | When `splitMultiSong` splits a reviewed scan into `segments.length > 1`, omit stale whole-document `ocrFlags` (or map flags to each segment’s local line range). On partial queue-cap (`MAX_IMPORT_FILES = 100`) overflow, release the scan item only when all segments are added; otherwise keep only the unadded segments on the item so retrying never duplicates songs. |
| **AM7** | Opus R2 Minor 6 | Pass an async `acceptScans` callback prop from `ImportView.vue` to `ScanImportPanel.vue` (rather than a fire-and-forget Vue emit) so `ScanImportPanel` awaits `{ added, overflow }` cleanly before releasing temporary scan assets. |
| **AM8** | Opus R2 Minor 7 | Explicit CSP escalation guardrail: if the CSP-enforced worker E2E observes any `eval` / `new Function` `securitypolicyviolation` from Emscripten or PDF.js, stop and escalate to the owner — never add `'unsafe-eval'`. |
| **AM9** | Opus R2 Minors 8–10, Neon R2 Suggestion 1 | Compute `__OCR_ASSET_MANIFEST__` at config load and inject it via top-level `define` in `vite.config.ts` (so the `injectManifest` SW build inherits it); place the inline 16-byte `WebAssembly.validate` SIMD probe in `src/client/pwa/ocr-assets.ts` so pack status/download knows `simd` before loading the lazy OCR pipeline; restrict `checkCredits` on static `/ocr/**` files to `.js`/`.mjs` only (never scanning `.wasm`/`.gz` binaries); reuse `anyWindowPerforming` (`src/client/sw/messages.ts:175`) for the `DOWNLOAD_OCR_ASSETS` `PERF-08` guard. |
| **AM10** | Opus R2 Suggestions | Add the lazy `tesseract.js` and `pdfjs-dist` chunks in `dist/assets/` to `LAZY` in `scripts/bundle-checks.ts` so offline scanning/PDF extraction has its JS glue precached while staying off entry and every screen’s static closure; surface a stale-hash `200 text/html` SPA fallback on `/ocr/*` during a deploy rollout (rejected by `checkPrecacheResponse` MIME guard) as a calm refresh/retry message. |
