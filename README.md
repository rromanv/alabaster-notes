<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/icon-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="public/icon-light.svg" />
    <img src="public/icon-light.svg" alt="Alabaster Notes" width="96" height="96" />
  </picture>
</p>

<h1 align="center">Alabaster Notes</h1>

<p align="center">
  <em>Every note, a fragrant offering.</em>
</p>

<p align="center">
  A private, offline-first digital songbook, ChordPro editor, and stage reader for worship musicians.<br />
  Write, arrange, and carry your chord charts across iPhone, iPad, and desktop—without subscriptions or needing a signal.
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/library-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/library-light.png" />
    <img src="docs/screenshots/library-light.png" alt="Alabaster Notes Library showing English and Spanish worship hymns with keys, tags, and favorites" />
  </picture>
</p>

---

## About

Alabaster Notes is an installable progressive web app (PWA) built around open **ChordPro** text. Instead of locking your songs inside a proprietary app or keeping photos of paper binders, it turns your charts into clean, searchable, portable text that lives on your device, works reliably in airplane mode, and syncs privately across your devices when you are online.

Built with worship musicians in mind, its musical model stays instrument-independent and open to any repertoire.

## What It Does

### Songbook & Library

- **Instant offline search:** Find songs by title, alternate title, artist, lyric line, tag, key, or language—accent-insensitive (so `F♯`/`F#` and `español` match cleanly)—and filter by favorites, drafts, archived songs, tags, or language.
- **Multiple arrangements & drafts:** Keep alternate versions of any song under one roof and work on unfinished ideas in Drafts until they are ready.
- **Fast organization:** Customize swipe actions independently for Library and Setlists, run atomic bulk actions (add to setlist, tag, favorite, archive, delete, or export), and use **Catalog quality** to spot missing keys or artists and unify inconsistent artist or tag spellings in one save.

### Write & Arrange Charts

- **Dual-mode ChordPro editor:** Switch freely between **Visual** mode (chords anchored above lyrics, color-coded section cards, tap-to-edit chords) and **Source** mode (syntax highlighting, chord autocomplete, inline line-by-line checks, mobile quick-insert bar, and a collapsible ChordPro quick guide), with live preview and undo/redo across both views.
- **Music-theory helpers & rich directives:** Explore key-aware diatonic chord suggestions without leaving the editor, reorder or duplicate sections, define custom guitar fingerings with `{define}`, expand `{chorus}` recalls without duplicating lyrics, and format vocal cues with `{soh}…{eoh}`.
- **Lossless autosave:** Lyrics, Unicode accents, line endings, and custom directives stay untouched. Quiet status indicators tell the truth about what is saved locally, what is pending sync, or when a save needs attention.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/editor-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/editor-light.png" />
    <img src="docs/screenshots/editor-light.png" alt="Alabaster Notes ChordPro Source editor with syntax highlighting, quick-insert toolbar, and live formatted preview alongside" />
  </picture>
</p>

### Transpose, Notation & Instrument Diagrams

- **Live transposition & capo:** Transpose any chart across all 12 keys (including mid-song key changes) without mutating your saved arrangement, or explicitly **Save as New Arrangement**. Guitar and Ukulele capo fret shapes stay separate from sounding harmony and Piano/Bass views.
- **Five chord notation systems:** View chords in **English** (`C D E`), **Solfège** (`Do Re Mi`), **German** (`H`), **Nashville** (`1 4 5`), or **Roman** (`I IV V`) locally on each device while keeping canonical charts untouched.
- **Tap-any-chord voicings:** Tap any chord on a chart or in the editor to view validated diagrams for **Guitar**, **Ukulele**, **Bass**, and **Piano**—complete with slash-bass markers and custom `{define}` shapes. Unsupported chords stay preserved with a clear notice rather than invented fingerings.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/song-view-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/song-view-light.png" />
    <img src="docs/screenshots/song-view-light.png" alt="Alabaster Notes Song View with Song Map ribbon, section cards, and a tapped Cadd9 guitar chord diagram popover" />
  </picture>
</p>

### Setlists & Performance Mode

- **Flexible setlists:** Assemble rehearsal or service orders with per-entry arrangement choices, key and guitar/ukulele capo overrides, rehearsal cues, and runtime estimates—leaving your original songs untouched.
- **Distraction-free stage view:** Full-screen **Performance Mode** with Light, Dark, and High Contrast themes; per-song or global text size; chords-and-lyrics or lyrics-only display; a clickable **Song Map** (`I · V1 · PC · C · B · O`) and **Sections** drawer; a quiet **Next up** strip; line-snapping page turns; **Timed** and manual auto-scroll; Screen Wake Lock; and keyboard or Bluetooth foot-pedal bindings (with presets and custom key mapping).
- **Zero stage interruptions:** Background sync checks, sign-in prompts, and app-update notices hold back automatically while you are performing.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/setlist-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/setlist-light.png" />
    <img src="docs/screenshots/setlist-light.png" alt="Alabaster Notes Setlist Detail showing song order, total runtime, arrangements, key and capo overrides, and rehearsal cues" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/performance-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/performance-light.png" />
    <img src="docs/screenshots/performance-light.png" alt="Alabaster Notes full-screen Performance Mode with visual BPM pulse strip, accented chords, Next up footer, and timed auto-scroll controls" />
  </picture>
</p>

### Stage Timing & Offline Tuner

- **Visual BPM pulse strip:** Performance Mode reads `{tempo}` and `{time}` directives (including compound `6/8`, `9/8`, and `12/8` feel) to run a drift-free beat pulse with a 1-bar count-in and an optional synthesized sine click that always starts off on stage.
- **Standalone Tools tab:** Practice or tune anytime offline with a dedicated **Metronome** and **Tuner** (**Chromatic**, **Guitar**, **Bass**, **Ukulele**, and **Violin** presets, auto-detected or tap-locked strings, and a live cents gauge). Microphone audio stays strictly in memory on your device and is released immediately when you stop.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/tools-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/tools-light.png" />
    <img src="docs/screenshots/tools-light.png" alt="Alabaster Notes standalone Tools screen with offline Metronome controls, time signature presets, and Tuner switch" />
  </picture>
</p>

### Import, Paper/PDF Scanning & Print

- **Chart & setlist import:** Bring in `.chordpro`, `.cho`, `.chopro`, `.crd`, `.txt`, OnSong files, multi-song `{new_song}` songbooks, `.zip` chart archives, and Alabaster `.zip` or **Setlist Helper** `.csv`/`.html` setlists—always with format detection, duplicate checks, and a preview before saving.
- **On-device camera, image & PDF digitization:** Photograph paper charts or open images and PDFs locally using opt-in, same-origin offline English and Spanish OCR packs. Review aligned chords side by side with the original page; temporary scans are discarded immediately after import or cancellation and are never stored or synced.
- **Offline Print & Save PDF:** Print clean single transposed charts (1- or 2-column, chords or lyrics only), large-print **Stage Floor Sheets**, or full **Setlist Chart Booklets** with a Table of Contents—always rendered in dark ink on white paper directly from your browser.

### Offline-First Sync, Backups & Privacy

- **Private by default:** No public song catalog or open sign-up. Online access is restricted to invited email addresses via **Cloudflare Access** (Google, passkeys, or email verification codes).
- **Non-destructive multi-device sync:** Incremental foreground sync with **two-version conflict recovery**—if two devices edit the same song offline, both versions are kept side by side so you can compare them, choose one, or save both as separate arrangements.
- **Portable backups & honest controls:** Export and restore full offline `.zip` backups (`backup.json` + readable UTF-8 `.chordpro` charts) with merge or replace previews. **Sign Out** ends only your online session, keeping your local songbook intact; **Remove Local Data** checks for unsynced edits and offers a backup first.
- **Bilingual & accessible:** Full **English** and **Español** interface, Light / Dark / System themes, keyboard navigation, and complete offline third-party license notices in **Settings → About**.

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend & UI | Vue 3, strict TypeScript, Vite, Vue Router, Pinia, Tailwind CSS, shadcn-vue, Lucide |
| Offline PWA & Storage | `vite-plugin-pwa`, Workbox (same-origin asset caching), Dexie.js (IndexedDB), MiniSearch |
| Music, Editors & Import | In-house ChordPro lexer/parser, Tonal.js, Tiptap, CodeMirror 6, JSZip (MIT), Tesseract.js & PDF.js (opt-in local OCR) |
| Backend, Auth & Cloud DB | Cloudflare Workers, Hono, Cloudflare D1, Drizzle ORM, Cloudflare Access JWT auth, Zod |
| Testing | Vitest (unit, component & Worker integration), Playwright (E2E & offline browser tests) |

## Running Locally

### Prerequisites

- **Node.js 26** (`>=26`; see `.node-version`)
- **pnpm 12.16.1** (pinned via `packageManager` in `package.json`; run `corepack enable` to use it automatically)

### 1. Run the web app

```sh
pnpm install
pnpm dev
```

`pnpm dev` runs without a service worker. To test offline launch and PWA readiness locally, build and preview the production bundle:

```sh
pnpm build
pnpm preview
```

### 2. Run with the local API and D1 database

The local Cloudflare Worker serves the built frontend from `dist/` alongside `/api/*` backed by a local D1 database. Build first, apply migrations, seed local test accounts, and start Wrangler:

```sh
pnpm build
pnpm db:migrate:local
pnpm db:seed:local
pnpm dev:api
```

To populate sample songs and setlists in the local database as well:

```sh
pnpm exec wrangler d1 execute DB --local --env= --file tests/fixtures/d1/seed-content.sql
```

`pnpm dev:api` enables local-only mock sign-in for loopback requests (`localhost`, `127.0.0.1`, `[::1]`) using seeded accounts such as `alice` and `bob`:

```sh
curl -H 'X-Test-Identity: alice' http://localhost:8787/api/me
```

Because a browser cannot attach `X-Test-Identity` automatically, opening `http://localhost:8787` directly displays the sign-in screen. The Playwright E2E suite runs a local Cloudflare Access stand-in in front of Wrangler to exercise authenticated browser flows end to end. Mock auth flags are never placed in `wrangler.json` (`pnpm check:deploy-config` rejects them).

### Verification & tests

Before running browser E2E tests for the first time, install the Playwright browsers:

```sh
pnpm exec playwright install chromium
pnpm exec playwright install webkit
```

| Command | Description |
| --- | --- |
| `pnpm typecheck` | Verifies generated Worker binding types and runs strict TypeScript checks across client, server, shared code, and tests |
| `pnpm lint` | Runs ESLint with zero warnings allowed |
| `pnpm format:check` | Verifies Prettier formatting |
| `pnpm test` | Runs unit, component, and local Worker/D1 migration integration tests (Vitest) |
| `pnpm build` | Builds the production bundle, verifies chunk/license integrity, and dry-runs the Worker bundle |
| `pnpm test:e2e` | Runs Playwright offline, API, editor, setlist, backup, sync, and visual tests |
| `pnpm verify` | Runs typecheck, lint, format check, unit/Worker tests, build, and E2E tests in sequence |

## Project Docs

- [`PRD.md`](PRD.md) — product requirements, acceptance criteria, and roadmap
- [`AGENTS.md`](AGENTS.md) — engineering, security, local-data integrity, and delivery rules
- [`COPY.md`](COPY.md) — brand voice and approved UI copy
- [`docs/cloudflare-access-setup.md`](docs/cloudflare-access-setup.md) — Cloudflare Access and deployment checklist
- [`docs/device-verification.md`](docs/device-verification.md) — physical iPhone, iPad, and Mac verification checklists
