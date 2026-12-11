# Alabaster Notes — Product Requirements Document

> Every note, a fragrant offering.

| Document field | Value |
| --- | --- |
| Product | Alabaster Notes |
| Short name | Alabaster |
| Version | 1.4 (Post-MVP P1 Roadmap) |
| Date | December 9, 2026 |
| Status | MVP v1.0.0 shipped; P1 active |
| Delivery | Private, installable, local-first progressive web app (PWA) |
| Primary platforms | iPhone and iPad (iOS/iPadOS 27); Mac (Safari and compatible browsers) |
| Cost target | $0 recurring infrastructure cost within free-tier quotas |
| Repository | `alabaster-notes` (proposed) |

## 1. Product overview

Alabaster Notes is a private digital songbook, songwriting editor, and arrangement tool. It enables musicians to convert paper chord charts into editable text, compose their own songs, organize arrangements and setlists, and perform without an internet connection.

The name is inspired by the biblical account of a precious offering to Jesus (Mark 14:3–9; John 12:3). The product is designed with worship musicians in mind, but its musical model must not be restricted to worship music or a single instrument.

### 1.1 Problem statement

Paper charts are difficult to search, transpose, update, and organize. Proprietary songbook applications may discontinue purchased versions, introduce subscriptions, or make it difficult to recover a user's music library. Musicians also need reliable access to charts in environments with poor connectivity.

### 1.2 Product goals

- Digitize existing paper charts into portable, editable text rather than permanently storing scans.
- Write and arrange original songs with an intuitive editor.
- Maintain a searchable library of songs, alternate arrangements, and setlists.
- Make the entire downloaded library available offline, including editing and music-theory tools.
- Support instrument-independent chord charts, with extensible instrument-specific voicings.
- Restrict online access to explicitly authorized email addresses, with Google sign-in, passkeys and email verification as passwordless options.
- Synchronize across personal devices without making cloud services a prerequisite for performance.
- Preserve ownership and portability through open formats and complete backups.
- Avoid required subscriptions, paid AI APIs, native app-store distribution, and unnecessary infrastructure.

### 1.3 Product principles

1. **Local first:** user actions commit locally before synchronization.
2. **Text first:** ChordPro is the canonical song content; original images are temporary import inputs only.
3. **Performance first:** reading charts must be reliable, legible, and free from disruptive prompts.
4. **Private by default:** no public library, public registration, or anonymous access to protected data.
5. **Portable by design:** songs and setlists remain usable outside the product.
6. **Instrument independent:** the song's harmony is separate from its instrument-specific realization.
7. **Deterministic music tools:** core chord suggestions use validated music theory rather than an LLM.

## 2. Users and scope

### 2.1 Primary users

| Persona | Needs |
| --- | --- |
| Personal musician / owner | Digitize charts, compose songs, synchronize personal devices, retain full control of the library. |
| Worship musician | Prepare setlists, transpose songs, and read reliable offline charts during rehearsals and services. |
| Songwriter / arranger | Create drafts, explore chord substitutions and voicings, and preserve alternate arrangements. |
| Invited musician (future) | Access a private library or selected shared arrangements with explicit permissions. |

### 2.2 Priority definitions

- **P0:** required for the first usable release (MVP).
- **P1:** next release after MVP validation.
- **P2:** later enhancement; not a commitment for the initial release.

### 2.3 Release boundaries

| Capability | Priority |
| --- | --- |
| PWA installation, private sign-in, offline library | P0 |
| Text import/export and manual chart creation | P0 |
| Visual and source editors, local autosave, preview | P0 |
| Library, search, tags, arrangements, setlists | P0 |
| Transposition, capo, chord/lyrics display, auto-scroll | P0 |
| Touch-based song navigation, adjustable display, wake-lock request | P0 |
| Backup/restore, incremental device sync, conflict recovery | P0 |
| Key-aware chord suggestions, guitar voicing and basic piano chord display | P0 |
| Visual refresh, compact lists, swipe actions, bulk management & Song/Chart view (`E0`) | P1 |
| Stage popover, next-up footer, section jump, HID pedals, BPM pulse & offline tuner (`E1`–`E2`) | P1 |
| Pure-CSS Print / PDF export (`E3`), multi-notation display & richer ChordPro directives (`E4`) | P1 |
| Ukulele & Bass chord diagram adapters (`E5`), Spanish UI (`E6`) | P1 |
| Catalog quality audit, mobile Source toolbar & importer polish (`E7`) | P1 |
| Multi-set setlists, templates, stage annotations, revision history & linked translations (`F1`–`F2`) | P1 |
| Camera/PDF-to-text OCR, batch conversion (`G1`, scheduled last in P1) | P1 |
| Optional offline app lock (`AUTH-07`) | Excluded (owner decision) |
| Algorithmic guitar voicings, harmonic substitutions, alternate tunings, richer keyboard voicings, shared libraries | P2 |

### 2.4 Non-goals

- Permanent storage or viewing of scanned charts as the primary library format.
- Native iOS/Android apps, App Store distribution, or required developer memberships.
- MIDI integration, backing tracks, background music, recording, DAW functionality, or full staff notation in the MVP.
- Public song catalog, lyric scraping, commercial music licensing marketplace, public collaboration, or payments.
- Mandatory generative AI, third-party proprietary chord-book content, or training a custom AI model.
- Bluetooth pedal integration in the initial release.

## 3. User journeys

### 3.1 First installation

1. An authorized user visits the private HTTPS application URL and signs in through Cloudflare Access using Google, a previously enrolled passkey, or a one-time email verification code. First-time passkey enrollment requires online identity verification.
2. The user installs the PWA on the device and opens the installed app. Authentication may need to be repeated if the installed app has a separate session.
3. The app registers the device, downloads the complete library, caches the application shell and required runtime assets, and checks local storage availability.
4. The app reports **Ready offline** only after the initial download and local integrity checks complete.
5. The user can close the app, disable connectivity, and reopen the installed PWA to access charts.

### 3.2 Digitize a paper chart

1. In the MVP, the user types or pastes a chart, or imports a text file produced by an external scanner/OCR tool.
2. The importer detects ChordPro, compatible OnSong text, chords-over-lyrics, or lyrics-only text.
3. The user confirms the title, key, sections, lyrics, and chord placement in the editor.
4. The app saves the verified text and metadata locally and queues the change for synchronization.
5. In P1, the user can capture an image or select a PDF; OCR and text extraction produce an editable candidate. The original scan stays temporary and is discarded after acceptance or cancellation.

### 3.3 Compose a new song

1. Select New Song; enter a title and optionally author, key, tempo, meter, and language.
2. Write lyrics and insert chords using the keyboard or key-aware chord palette.
3. Add and reorder verses, choruses, bridges, and other sections.
4. Preview the arrangement, explore suitable chord alternatives, and save the result as a draft or finished song.
5. Reopen the draft offline or on another synchronized device. Preserve alternate versions without overwriting the original.

### 3.4 Prepare and perform a setlist

1. Create a setlist for a rehearsal or service and add songs in order.
2. Set an independent sounding key, capo, or arrangement for each entry.
3. Confirm the entire setlist is available locally before leaving connectivity.
4. Open performance mode, adjust font and theme, and move between songs using touch controls.
5. Transpose, adjust display settings, or start/stop auto-scroll without modifying the canonical arrangement.

### 3.5 Recover or migrate the library

1. Export a complete ZIP backup from the installed application, online or offline.
2. Install or open an instance of the app on another device.
3. Import the backup, preview duplicate handling, and restore the selected data transactionally.
4. Verify songs, arrangements, setlist order, and preferences. Individual `.chordpro` files remain independently readable.

## 4. Functional requirements

### 4.1 Private access and device enrollment

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| AUTH-01 | P0 | Protect production and any enabled preview URLs with Cloudflare Access; unauthenticated requests cannot retrieve protected assets or API data. Disable or protect alternative deployment routes. |
| AUTH-02 | P0 | Use an explicit allowlist of individual verified email addresses, managed by the owner in Cloudflare Access. Default deny; no public registration, domain-wide Gmail allow rule, Everyone rule, or anonymous bypass. Google authentication alone never grants access. |
| AUTH-03 | P0 | Authorize every API operation server-side using a validated Access identity and library ownership. Production and preview must never trust client-supplied identity headers or IDs. Only the explicitly gated local development/test identity mechanism in Section 6.6 is permitted as an exception to Access JWT validation; it must still enforce user and library authorization. |
| AUTH-04 | P0 | After a successful online enrollment, permit offline use without a mandatory periodic login. Store a local enrollment record; this is a usability mechanism, not a tamper-proof license. |
| AUTH-05 | P0 | On session expiry, preserve local access and unsynced work. Request reauthentication only when online operations need it; do not interrupt performance mode. |
| AUTH-06 | P0 | Provide a local sign-out/remove-device option with explicit confirmation before deleting local data. Warn about pending changes and offer backup first. |
| AUTH-07 | Deferred (Excluded) | Optional offline app lock or local encryption for sensitive personal compositions; excluded from P1 per owner decision (December 9, 2026). Cloudflare passkeys are not an offline app lock. |
| AUTH-08 | P0 | Enable personal Google account sign-in using Cloudflare’s Google integration, native Cloudflare Access passkeys (WebAuthn), and one-time email PIN as a recovery or alternative login method. Non-Google addresses can be individually invited. No Google Workspace or Sign in with Apple dependency. |
| AUTH-09 | P0 | Support passkey enrollment after identity verification and subsequent sign-in using supported authenticators (e.g., Face ID, Touch ID or Windows Hello). Test actual installed PWA login and recovery on target devices; do not require biometrics where device PIN or another supported authenticator is used. |
| AUTH-10 | P0 | Map verified Access identities to a stable internal user ID across login methods. Do not silently merge distinct accounts or libraries; isolate local data and pending changes by user and require confirmation before switching accounts or clearing data. |
| AUTH-11 | P0 | Support owner-managed removal from the allowlist and revocation of active Access sessions and compromised passkeys. Deny future online access; preserve the documented offline-copy limitation. |

**Security boundary:** Access restricts downloads and online operations. It cannot revoke or erase an already downloaded offline library, prevent copying by an authorized user, or guarantee a secure local license. The owner accepts this trade-off in favor of indefinite offline use. Removing authorization and revoking active sessions blocks subsequent online access; validate propagation and session handling in the deployed environment. Browser storage is not application-level encrypted by default.

### 4.2 Song library

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| LIB-01 | P0 | Create, view, edit, duplicate, archive, restore, and delete songs; confirm destructive actions. |
| LIB-02 | P0 | Support title, alternate title, author/composer, language, key, tempo, time signature, tags, notes, copyright/attribution, and optional source reference. Only title is mandatory for a draft. |
| LIB-03 | P0 | Search locally by title, author, lyrics, tags, key, and language. Support case- and accent-insensitive matching while preserving original Spanish/English text. |
| LIB-04 | P0 | Sort and filter by title, recent edits, favorites, language, and tags. |
| LIB-05 | P0 | Support multiple arrangements of a song, each with its own canonical ChordPro content and metadata. Maintain stable IDs across devices. |
| LIB-06 | P0 | Preserve draft status and last-modified timestamp; allow draft songs to be excluded from performance lists by default. |
| LIB-07 | P1 | Link translated or related songs and detect likely duplicates without automatically merging different arrangements. |

### 4.3 Import and digitization

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| IMP-01 | P0 | Import UTF-8 `.chordpro`, `.cho`, `.chopro`, `.crd`, and `.txt` files, as well as compatible `.onsong` text. Provide multi-file import and a paste option. Unsupported legacy binary formats must be reported, not silently accepted. |
| IMP-02 | P0 | Parse chords-over-lyrics and lyrics-only text. Preserve lyric line breaks and flag ambiguous chord placement or unrecognized syntax for review. |
| IMP-03 | P0 | Preview imported content before committing; report parsing errors and duplicate candidates. The user chooses skip, import as new, or import as arrangement. |
| IMP-04 | P0 | Preserve original text where lossless conversion is not possible; avoid retaining a duplicate source unless needed for recovery or explicitly requested. |
| IMP-05 | P1 | Capture a photo or import an image/PDF. Extract selectable PDF text where available; otherwise run local OCR in a Web Worker. |
| IMP-06 | P1 | Use OCR bounding boxes and deterministic heuristics to associate chord positions with lyric lines. Flag uncertain tokens, including slash chords, accidentals, and handwritten marks. |
| IMP-07 | P1 | Provide side-by-side review and cancellation. Release temporary image/PDF blobs, object URLs, and OCR work files after processing; never synchronize or permanently store scans. |
| IMP-08 | P1 | Support batch OCR and import of previously converted text from a desktop workflow. Download and cache optional OCR language assets only when requested. |

OCR quality depends on the condition and layout of the paper chart. Human review is required before accepting a converted arrangement; there is no guarantee of perfect recognition.

### 4.4 Songwriting editor

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| EDT-01 | P0 | Create blank songs and drafts entirely offline. |
| EDT-02 | P0 | Provide a visual editor with lyric text, inline chord anchors displayed above the associated words, and a key-aware chord palette. |
| EDT-03 | P0 | Insert, replace, or remove a chord at the cursor without corrupting surrounding lyrics; support chords mid-word and multiple chords per line. |
| EDT-04 | P0 | Provide raw ChordPro editing with syntax highlighting, chord autocomplete, and inline validation. |
| EDT-05 | P0 | Provide a rendered preview with the same layout engine used in performance mode. Switching modes preserves supported content; unsupported directives remain intact or trigger a clear warning before visual editing. |
| EDT-06 | P0 | Add, rename, duplicate, reorder, and delete sections (intro, verse, chorus, bridge, instrumental, outro, custom). Use touch-accessible reorder controls as an alternative to drag and drop. |
| EDT-07 | P0 | Autosave drafts locally; visibly distinguish saved, pending, and failed writes. Flush pending changes when leaving the editor where possible. |
| EDT-08 | P0 | Undo/redo, preserve a recoverable previous version on sync conflicts, and allow explicit duplication into a new arrangement. |
| EDT-09 | P0 | Suggest chords from the selected major or minor key. Allow manual entry of valid non-diatonic, extended, suspended, diminished, augmented, and slash chords. Suggestions never overwrite the song without approval. |
| EDT-10 | P1 | User-visible revision history with bounded retention, comparison, and restoration of earlier versions. |
| EDT-11 | P1 | Reusable section references and optional custom chord definitions with safe round-trip behavior. |

### 4.5 Music engine and instruments

The engine must distinguish three concepts: **transposition** (change the sounding key), **voicing** (change note order or fingering without necessarily changing the chord identity), and **harmonic substitution** (change the chord itself). Never present a substitute as an equivalent voicing.

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| MUS-01 | P0 | Parse ChordPro into a structured representation with lyrics, chord anchors, section boundaries, and metadata. Preserve original source text and unknown directives. |
| MUS-02 | P0 | Transpose supported chords through all 12 pitch classes, including minor/major keys, accidentals, extended chords, and slash bass notes. Respect target-key spelling where supported; retain unsupported tokens with a visible warning. |
| MUS-03 | P0 | Distinguish sounding key from displayed guitar shapes. Capo calculation: displayed shape root = sounding root minus capo semitones (modulo 12); transpose slash bass notes consistently. |
| MUS-04 | P0 | Provide major/minor scale and key-aware chord suggestions using music-theory rules. Keep original chords visible while previewing changes. |
| MUS-05 | P0 | Provide guitar chord diagrams from a small, validated open-source or original voicing collection; standard tuning and common chord types. Show unavailable rather than inventing unsupported fingerings. |
| MUS-06 | P0 | Provide a basic piano chord view that displays chord tones on a keyboard. Chord labels and chart content are shared across instruments. |
| MUS-07 | P0 | Save instrument preferences independently from canonical song harmony. Capo controls appear only where applicable. |
| MUS-08 | P2 (moved from P1/E5 per owner decision, December 11, 2026) | Generate and rank playable guitar voicings by fret span, muted/open strings, bass note, finger feasibility, common tones, and transition movement. Allow saved favorites. |
| MUS-09 | P2 (moved from P1/E5 per owner decision, December 11, 2026) | Suggest optional substitutions, inversions, extensions, and progression variations with an explanation of changed tones or function. Include acoustic, contemporary worship, simplified, and general presets based on original rules. |
| MUS-10 | P1 | Nashville Number System and Roman numeral views with correct major/minor context; provide explicit handling of unsupported notation. |
| MUS-11 | P1 (Ukulele & Bass in `E5`) / P2 (other tunings & richer keyboard) | Extend instrument adapters to ukulele and bass in P1 (`E5`), and to alternate tunings and richer keyboard voicings in P2 without redesigning the song format. |

**Music validation:** suggested chord shapes must contain the intended essential chord tones and specified bass (when present); omitted optional tones must follow explicit rules. A chord substitution is a creative suggestion, not a guarantee of compatibility with an unrecorded melody. Unit tests cover all keys, enharmonic spelling, slash chords, and capo offsets.

### 4.6 Setlists

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| SET-01 | P0 | Create, rename, duplicate, archive, and delete setlists; optional date and notes. |
| SET-02 | P0 | Add, remove, and reorder entries; the same song may appear more than once. |
| SET-03 | P0 | Each entry references a specific arrangement and supports independent key, capo, and optional performance notes. |
| SET-04 | P0 | Show missing or archived arrangements and resolve them explicitly. Do not silently remove a setlist entry. |
| SET-05 | P0 | Export/import setlists with stable references and include required song files in a portable setlist bundle. |
| SET-06 | P1 | Optional per-entry pinned revision and rehearsal/service templates. |

### 4.7 Performance mode

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| PERF-01 | P0 | Full-screen-style, distraction-free layout within the installed PWA; adapt to safe areas, orientation, and device size. |
| PERF-02 | P0 | Render chords above corresponding lyric anchors; wrap lines without separating chords from their associated lyric segments. |
| PERF-03 | P0 | Adjust font size, line spacing, chord color, contrast, theme, and lyrics-only/chords display. Store local preferences. |
| PERF-04 | P0 | Navigate previous/next songs and scroll using large touch targets, with optional swipe gestures and on-screen page navigation. |
| PERF-05 | P0 | Auto-scroll with adjustable speed, start/pause, and reset; pause on deliberate manual scrolling and on leaving the chart. |
| PERF-06 | P0 | Request Screen Wake Lock where available while performing; reacquire after visibility changes when supported. Show a non-disruptive warning if unavailable. OS-level lock cannot be guaranteed. |
| PERF-07 | P0 | Change performance key/capo without overwriting the canonical source; explicitly save as a new arrangement if desired. |
| PERF-08 | P0 | No required online requests, login dialogs, OCR processing, or forced service-worker reloads during a performance. |
| PERF-09 | P1 | Text-based annotations and optional section-jump navigation. |
| PERF-10 | P1 | Configurable Bluetooth HID keyboard-style page turner support, subject to device testing. Not implemented or required in MVP. |

### 4.8 Offline operation and synchronization

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| OFF-01 | P0 | Install an application manifest, icons, and service worker. Cache all core runtime assets, including fonts and editor/music-engine bundles, from the same origin. No CDN runtime dependency. |
| OFF-02 | P0 | Store the full song library, arrangements, setlists, preferences, and pending operations in IndexedDB. Do not depend on opening each chart online first. |
| OFF-03 | P0 | After initial download, cold-launch the app in airplane mode and read, search, edit, create songs, transpose, manage setlists, and export backups. |
| OFF-04 | P0 | Request persistent storage where available, report storage errors, and provide recovery/backup guidance. Local storage is not guaranteed permanent. |
| OFF-05 | P0 | Use explicit states: initial download, ready offline, pending sync, syncing, conflict, authentication required, and sync error. Preserve local operation during network errors. |
| SYN-01 | P0 | Save local mutations and their outbox operation atomically. A failed write must not be reported as saved. |
| SYN-02 | P0 | Push pending changes when the app opens/resumes, on network recovery, on a bounded foreground retry schedule, or on manual Sync Now. No reliance on Background Sync. |
| SYN-03 | P0 | Pull paginated incremental changes using a server-issued cursor. Use a full snapshot for initialization or expired cursors. |
| SYN-04 | P0 | Use globally unique operation IDs, entity IDs, server revisions, and idempotent processing; retry after connectivity/quota failures without duplicate changes. |
| SYN-05 | P0 | Detect stale base revisions. Preserve conflicting content as a recoverable alternative and ask the user to resolve it; never silently overwrite concurrent edits. |
| SYN-06 | P0 | Propagate deletions through tombstones; prevent stale devices from resurrecting deleted songs. Define retention and full-resync behavior. |
| SYN-07 | P0 | Keep pending local edits when authentication expires or free-tier quotas are exhausted. Avoid polling while offline or during performance. |

### 4.9 Backup, export, and recovery

| ID | Priority | Requirement / acceptance criteria |
| --- | --- | --- |
| BAK-01 | P0 | Export any arrangement as UTF-8 ChordPro and plain text, using sanitized filenames. |
| BAK-02 | P0 | Export the entire local library as ZIP: versioned manifest, individual ChordPro files, structured metadata, arrangements, setlists, tags, preferences, and unresolved local edits. No credentials or session tokens. |
| BAK-03 | P0 | Restore a supported ZIP offline. Validate format, sizes, IDs, references, and schema before committing; preview merge/replace behavior. Reject corrupted or unsafe archives. |
| BAK-04 | P0 | Demonstrate export-to-fresh-install restoration with song counts, text, metadata, arrangement references, and setlist order intact. |
| BAK-05 | P0 | Display last backup date and remind the user to save backups outside browser storage, e.g., Files or iCloud Drive. |
| BAK-06 | P1 | Print-friendly layout and PDF export using browser print capabilities or a suitable library. |

## 5. Information architecture and UX

### 5.1 Main screens

| Screen | Content and actions |
| --- | --- |
| Library | Search, favorites, filters, song cards/list, new song, import. |
| Song details | Metadata, arrangements, key, tags, edit, perform, export. |
| Editor | Metadata, visual/source/preview modes, chord palette, section controls, local save status. |
| Import | Paste/files, format detection, review, duplicate handling; scan/OCR added in P1. |
| Setlists | Ordered entries, arrangement/key/capo overrides, start performance. |
| Performance | Legible chart, minimal controls, previous/next, auto-scroll, key, capo, display. |
| Settings | Account, device, offline readiness, sync status, preferences, import/export, local data management. |

### 5.2 Responsive behavior

- iPhone: single-column navigation and full-width editor/performance chart; no hover-dependent actions.
- iPad: adaptive split view for library and chart; landscape and portrait supported.
- Mac: sidebar, wider editor with optional side-by-side preview, standard keyboard shortcuts.
- Respect safe areas, dynamic viewport changes, software keyboard, and accessible text sizing. Touch targets should be at least 44 × 44 CSS pixels where practical.
- English UI initially; preserve Spanish characters, metadata, and lyrics from day one. A Spanish UI is a proposed P1 enhancement.

### 5.3 Brand direction

- Name: **Alabaster Notes**; short icon label: **Alabaster**.
- Tagline: **Every note, a fragrant offering.**
- Visual direction: calm, minimal, music-focused; warm alabaster & terracotta identity using an **Integrated Accent Bridge** across themes (Dark Mode: obsidian-alabaster `#141210` / `#1C1916` / `#26221E` with Warm Gold `#D9A441` primary, `#EAB354` chords, and Terracotta `#E08A5E` bridge accent; Light Mode: parchment `#FCF8F3` / `#FFFFFF` / `#F4ECE4` with Terracotta `#B04A22` primary, `#9A4A18` chords, and Warm Gold `#D9A441` decorative bridge accent paired with AA text and star outline `#85560B` across light surfaces). Song/Chart screens feature a compact musical header, clickable color-coded section map ribbon, and unified full-border tinted section cards without any bottom playback bar. Both themes meet WCAG 2.2 AA contrast.
- Do not copy OnSong branding or screen designs. Final visual identity and trademark clearance remain separate decisions before public distribution.

## 6. Proposed technical architecture

```mermaid
flowchart TB
    subgraph Device[Installed PWA on iPhone, iPad or Mac]
        UI[Vue UI: library, editor, setlists, performance]
        Music[ChordPro and music theory engine]
        DB[(IndexedDB via Dexie)]
        SW[Service worker and asset cache]
        Sync[Foreground sync and outbox]
        UI --> Music
        UI <--> DB
        SW --> UI
        DB <--> Sync
    end
    Sync <-->|HTTPS when online| Access[Cloudflare Access]
    Access <--> API[Cloudflare Worker and Hono API]
    API <--> D1[(Cloudflare D1)]
```

The client contains the full core application and local data. Cloudflare provides protected hosting, identity, and synchronization. A cloud failure must degrade synchronization, not chart viewing or local composition.

### 6.1 Technology stack

| Layer | Proposed technology | Responsibility |
| --- | --- | --- |
| Frontend | Vue 3, TypeScript, Vite | Responsive application and build |
| Package manager | pnpm | Commit `pnpm-lock.yaml`, pin the package manager version, and use frozen-lockfile installs in CI |
| Routing / UI state | Vue Router, Pinia | Navigation and transient UI state; not durable storage |
| Styling | Tailwind CSS, shadcn-vue, Lucide | Accessible, consistent interface |
| Offline shell | vite-plugin-pwa, Workbox | Versioned cache, offline navigation, controlled updates |
| Local data | IndexedDB, Dexie.js | Local entities, migrations, outbox, transactions |
| Song parsing/rendering | In-house ChordPro lexer and parser + custom adapters | ChordPro, chord anchors, transposition |
| Music theory | Tonal.js + custom instrument adapters | Keys, scales, chord tones and suggestions |
| Visual editor | Tiptap core + custom chord/section nodes | Structured composition editor |
| Source editor | CodeMirror 6 | ChordPro editing and syntax support |
| Search | MiniSearch | In-memory/rebuildable local search index |
| Archive | JSZip (MIT option of its dual license) or equivalent | Portable ZIP backup and import |
| Backend | Cloudflare Workers, Hono | Static deployment, authenticated sync APIs |
| Cloud data | Cloudflare D1 | SQLite-compatible central replica and change log |
| D1 ORM / migrations | Drizzle ORM + drizzle-kit | Typed D1 queries and versioned SQL migrations; generate and commit SQL, apply with Wrangler D1 migrations locally and in deployment |
| Schema validation | Zod | Shared runtime schemas and inferred TypeScript types for frontend forms, backup imports, and Hono API requests/responses |
| Authentication | Cloudflare Zero Trust Access + Google OAuth/OIDC + native WebAuthn passkeys + email OTP | Invitation-only, exact email allowlist, online sign-in and recovery; no custom password backend |
| OCR (P1) | Tesseract.js, PDF.js | Temporary local OCR/PDF extraction; no cloud image uploads |
| Tests | Vitest, Playwright, physical iOS/iPadOS testing | Unit, integration, browser and device verification |

Use maintained open-source core packages, review dependency licenses before adoption, pin versions, and bundle assets locally. Everything shipped to browsers must use the licenses listed under Dependency Licenses in `AGENTS.md`; any other license needs owner approval. ChordSheetJS is being replaced for this reason: its GPL-2.0-only license can't be combined with Apache-2.0 packages such as Dexie.js (owner decision, December 5, 2026; Slice B1.1). The package manager, D1 ORM/migration workflow, and schema validation choices above are fixed for MVP; do not reopen them at the Plan Gate without an evidenced blocker and owner approval. Keep Drizzle database schemas server-side and share Zod transport/domain schemas without importing server-only dependencies into the PWA. Use checked-in, forward-only migrations rather than automatic schema push against deployed databases. No paid editor extension is assumed. R2, KV, Durable Objects, external AI, and separate cloud servers are not required for the MVP.

### 6.2 Song format

Canonical content is UTF-8 ChordPro text. Database metadata is indexed for search but synchronized with the canonical directives through a documented mapping. Stable entity IDs live in the database/backup manifest; do not rely on filenames or titles as identifiers.

Illustrative original chart:

```chordpro
{title: A New Song}
{artist: My Name}
{key: G}
{tempo: 76}
{time: 4/4}
{meta: language en}

{start_of_verse: Verse 1}
[G]Write your [C]lyrics here
[Em]Let the [D]melody rise
{end_of_verse}

{start_of_chorus}
[C]Every note, a [G]fragrant offering
[Em]Every song, a [D]gift of praise
{end_of_chorus}
```

Preserve unrecognized directives in source mode. Use a custom structured representation only as an editing/processing projection, not a second independently editable song source. Plain-text export uses chords above lyrics; ChordPro export preserves semantic chord anchors.

### 6.3 Logical data model

| Entity | Key fields (illustrative) |
| --- | --- |
| `users` | `id` (stable internal ID), verified email, status |
| `user_identities` | user ID, trusted issuer/identity subject or stable Access identity, verified email; unique identity mapping across permitted methods |
| `libraries` | `id`, owner ID, name |
| `songs` | `id`, library ID, title, author, language, favorite, draft/archive flags, timestamps, revision |
| `arrangements` | `id`, song ID, label, ChordPro text, original key, tempo, meter, copyright, revision |
| `setlists` | `id`, library ID, title, date, notes, revision |
| `setlist_entries` | `id`, setlist ID, arrangement ID, position, sounding-key override, capo override, notes |
| `tags` / `song_tags` | Tag IDs, labels, song relationships |
| `preferences` | user/library ID, instrument, theme, typography, default display options |
| `devices` | `id`, user ID, label, last successful sync |
| `sync_changes` | monotonic cursor, library ID, entity type/ID, revision, change type, timestamp |
| `applied_operations` | operation ID, library ID, processing outcome, revision |
| `outbox` (local only) | operation ID, entity ID/type, base revision, mutation, retry status |
| `conflicts` (local and/or server) | entity ID, both versions, base revision, resolution status |

All cloud reads/writes must be scoped to an authorized library; indexes cover library IDs, revision cursors, and frequently queried metadata. Use soft deletion/tombstones until safe compaction. Device-specific settings remain local unless deliberately synchronized.

### 6.4 API outline

| Method and route | Purpose |
| --- | --- |
| `GET /api/me` | Return validated identity and permitted library metadata |
| `POST /api/devices` | Register or update an enrolled device |
| `GET /api/sync/snapshot` | Paginated, consistent initial library snapshot |
| `GET /api/sync/changes?cursor=...` | Pull changes after a server-issued cursor |
| `POST /api/sync/push` | Submit bounded batch of idempotent mutations and base revisions |

A snapshot includes a consistent high-water cursor; subsequent pulls cover changes committed after that snapshot. Use transactional server writes to update the entity, revision, operation receipt, and change log together. Return per-operation accepted/conflict/rejected outcomes. Use schema validation and bounded payloads/batches to stay within Worker/D1 limits. Implement detailed API contracts during technical design.

**HTTP status mapping:** Use a consistent JSON error envelope (e.g., `{"error":{"code":"AUTH_REQUIRED","message":"Sign-in required"}}`); map `401/403` to `authentication required` (distinguish expired/missing authentication from permission denial; do not repeatedly retry a denied user), `409` or a per-operation conflict receipt to `conflict`, and `429/503` to bounded retry without losing outbox data. Use stable machine-readable error codes, respect `Retry-After` when present, and use exponential backoff with jitter and a retry cap. For quota exhaustion, surface a recoverable sync error and retain the outbox until retry is possible; do not provision paid resources. Validation failures (`400/422`) are not automatically retried. Acknowledge and remove outbox operations only upon an accepted or already-applied receipt, or explicit conflict resolution; preserve rejected/conflicting work for recovery.

Cloudflare Access may intercept a request before Hono and return a redirect or non-JSON authentication response. The client must detect this and enter the authentication-required state without caching the response or discarding pending operations. Contract tests must cover these mappings, mixed batch receipts and the offline behavior in `OFF-05`, `SYN-05` and `SYN-07`.

### 6.5 Offline and service-worker policy

- Cache versioned same-origin static assets and navigation fallback; use network-only authenticated API requests and `no-store` for identity/sync responses.
- Do not cache Access login pages, error pages, redirects, or authenticated API responses in the application shell cache. Validate expected content types and responses during installation/update.
- Separate application asset cache from the local database. Do not delete the library when updating application assets.
- Check Access behavior in the installed iOS PWA, including new enrollment, protected service-worker fetches, expired sessions, and offline cold launch. This is a release-blocking integration test and a [Human Gate] for physical installed-PWA verification (Sections 9 and 10).
- Offer an update when ready, outside performance mode. Coordinate database migrations with supported client versions; failed updates retain or recover the prior working state.
- If origin storage is cleared, restore from a backup or re-enroll and synchronize online; never promise indefinite retention by the OS.

### 6.6 Security and privacy

- Protect the Worker and all reachable production/preview routes; validate Cloudflare Access JWT signature, issuer, audience, and expiry server-side as applicable to the deployment configuration. Resolve the verified identity to an active internal user and check library ownership on every API request. Never trust browser-supplied identity headers or IDs in production or preview.
- **Local development and E2E testing only:** For local `wrangler dev` and automated Playwright E2E tests, the Worker may accept a mock identity header (e.g., `X-Test-Identity`) only when `ENVIRONMENT=local` **and** an explicit local-only flag `ALLOW_MOCK_AUTH=true` are set in the Worker runtime. Production and preview deployments must always validate the Cloudflare Access JWT. The mock header may resolve only a seeded test identity in an isolated local D1 database; it must not grant arbitrary user IDs, roles or library ownership. The environment and flag are server configuration, never request-controlled or exposed as client-side switches. Default to JWT validation when either setting is missing, false or unexpected; do not deploy the local flag, mock identities or test database bindings to remote environments. CI must validate preview/production deployment configuration and prove that mock headers, missing/invalid JWTs and cross-library requests are rejected in both environments. A live Access tunnel or Google/passkey credentials are not required for local tests. The mock path is not evidence that real Access integration works.
- Configure only Google, Passkeys, and One-time PIN as allowed login methods. Use a single exact-email authorization policy compatible with all three methods; do not depend on Google group attributes for passkey/OTP access. Store OAuth client secrets in provider configuration, not in the PWA.
- Use the Access-hosted login and enrollment experience; do not implement a custom passkey server or store biometric data. Passkeys may sync via iCloud Keychain or another compatible credential manager, subject to device settings. Online sessions and credential management require connectivity.
- When removing access, disable the application user as applicable, remove the email from the policy, revoke Access sessions, and remove compromised passkeys when needed. Do not silently upload an offline outbox to a different account.
- Keep credentials and secrets in Worker configuration, not the frontend bundle. Use HTTPS, restrictive CSP, same-origin APIs, safe rendering of imported text, and input validation. Guard cookie-authenticated mutations against cross-site requests.
- Restrict archive size, expanded size, file count, and file paths to mitigate malicious imports and ZIP bombs. Never execute imported HTML, scripts, or directives.
- No analytics or public telemetry by default. Logs must exclude lyrics, composition contents, tokens, and raw scans.
- Support private user data and preserve copyright/source metadata; only digitize, store, or share material the user is entitled to use. Do not assume a purchased chart grants redistribution rights.
- Private source repository and least-privilege deployment credentials are recommended. Do not claim that frontend source secrecy can be enforced after download.

## 7. Non-functional requirements

The following are proposed engineering targets, not measured performance claims.

| Area | Target / verification |
| --- | --- |
| Offline reliability | All P0 local operations pass in airplane mode after initial enrollment and download. |
| Cold launch | Usable library within 3 seconds on a representative supported iPhone/iPad with 5,000 songs; measure on physical hardware. |
| Search | First results within 300 ms for a typical query against 5,000 locally stored songs after indexing. |
| Chart rendering | Open typical text chart within 250 ms after app initialization; no network dependency. |
| Editing | Local autosave within 1 second of typing pause, with explicit failure status and safe navigation handling. |
| Storage | Text-first library; 5,000 charts at 5 KB each ≈ 25 MB raw text. Reserve additional space for metadata, indexes, arrangements, backups, and history. |
| Accessibility | WCAG 2.2 AA as design/test target; keyboard navigation, labels, focus visibility, contrast, large touch targets. |
| Compatibility | Physical iOS/iPadOS 27 Home Screen PWA tests; Safari web app on macOS; Chrome/Edge desktop as secondary targets. |
| Recovery | Backup round-trip restores all supported entities and references; conflicts and failed sync never silently discard acknowledged local edits. |
| Maintainability | Strict TypeScript, modular music engine, schema migrations, documented API, automated tests and dependency checks. |
| Cost | Free-tier deployment without mandatory subscription or paid API; measure actual usage before expanding access. |

## 8. Cost and capacity

| Service | Plan / planning assumption |
| --- | --- |
| Cloudflare Workers + static assets | Free plan; monitor dynamic requests and CPU usage |
| Cloudflare Access | Free plan for a small allowlisted user base; confirm applicable seat limits and passkey availability in the deployment account before release |
| Google OAuth / WebAuthn / email OTP | No paid identity subscription or Google Workspace required for the proposed integration; validate deployment configuration |
| Cloudflare D1 | Free plan; current documented maximum 500 MB per database |
| `workers.dev` URL | No purchased domain required for proposed deployment; Access protection supported |
| R2 / object storage | Not needed; no permanent scans or backing tracks |
| Local OCR and music theory | No paid API dependency |
| Apple Developer membership | Not required; Sign in with Apple is excluded, use compatible passkeys for Apple biometric sign-in instead |

**Target recurring cost: $0.** Free plans have limits and may change. Treat quota exhaustion as a recoverable sync failure; do not automatically upgrade or provision paid resources. Retain a configurable revision/change-log policy, monitor D1 storage and query usage, and export backups outside the service. Verify account-specific terms at deployment.

## 9. Release roadmap

### Delivery rules — Plan Gate, PR review and Human Gates

- Each numbered slice below is an independently reviewable PR with bounded scope, explicit dependencies, acceptance criteria, automated evidence and a green CI baseline. The Council plans and reviews one slice at a time; do not combine adjacent slices solely to finish a milestone faster.
- Each PR includes applicable unit/integration/Playwright tests, lint, strict TypeScript checks, a production build, migration or setup instructions when applicable, and a summary of remaining risks. Use the local mock-auth path for unattended testing, not live identity-provider credentials.
- **[Human Gate]** marks a step requiring the owner's access to a live dashboard, real account, physical hardware, or manual acceptance. Agents must finish the code, tests, documentation and PR; record exact verification steps and expected results, mark the human check as pending, and hand off once rather than loop or fabricate evidence. Independent unblocked slices may continue; do not mark a dependent release gate as passed without human confirmation. Human gates block release where required, not completion of a code PR with an explicitly documented pending check.
- Do not create paid resources, request personal credentials, disable authentication on remote deployments, or substitute Playwright emulation for physical installed-PWA verification.

### Milestone A — Foundation (P0)

| Slice | PR scope | Automated exit criteria |
| --- | --- | --- |
| A1 — PWA shell + local schema | pnpm workspace/tooling, Vue responsive navigation, manifest, service worker, Dexie schema and migrations, local readiness state. | Build/typecheck/lint pass; local database migration and cache/navigation tests; browser offline launch smoke test. |
| A2 — API + D1 + auth | Hono API skeleton, Drizzle schema and committed D1 migrations, shared Zod schemas, JWT validation, library ownership checks, local-only mock auth, protected deployment configuration. | Local Wrangler integration tests, migration tests, invalid/missing JWT and spoofed header rejection in production/preview modes, mock auth allowed only with both local flags, cross-library access denied. |
| A3 — Enrollment + offline bootstrap | Device registration, identity mapping, paginated snapshot/bootstrap, protected asset/cache handling, auth-required UI, offline readiness and recovery. | Mock-auth Playwright enrollment and offline reload, snapshot integrity, expired-session and account-switch isolation tests; no login/error page cached. |

**[Human Gate] A2:** Owner configures Cloudflare Access dashboard and Google provider, native passkeys, email OTP, exact-email allowlist, protected preview/production routes, and free-plan account settings. Verify real login, denial, session revocation and recovery; confirm no unprotected routes. Agents supply a setup/verification checklist and stop short of asserting live configuration success.

**[Human Gate] A3:** Owner verifies actual installed iOS/iPadOS 27 PWA enrollment, protected asset downloads, account mapping, session expiry and airplane-mode cold launch on physical iPhone/iPad; verify Mac web app behavior as well. Record device/OS/browser and results. Run early as a feasibility gate; repeat at MVP stabilization.

### Milestone B — Library and editor (P0)

| Slice | PR scope | Automated exit criteria |
| --- | --- | --- |
| B1 — ChordPro + Tonal music engine | Canonical chart parsing/rendering, chord anchors, transposition, capo, key-aware suggestions, guitar diagram and basic piano chord-tone adapters. | Fixtures for all 12 transpositions, slash chords, capo, representative guitar/piano chord tones, invalid input and preservation of supported directives. |
| B2 — Library + search + text import/export | Song/arrangement persistence, drafts, tags, favorites, MiniSearch, text/ChordPro import and individual/batch text export. | CRUD/search/import/export tests; offline library workflows; malformed input and metadata/encoding preservation. |
| B1.1 — Replace ChordSheetJS parsing | Replace the ChordSheetJS parse step in `parseChart` with an in-house ChordPro parser built on the B1 lexer, giving the same parsed chart to every caller. Remove the `chordsheetjs` dependency, its GPL notice and source offer, and the lint rules and tests that exist only for it. Make the license notices complete (see Dependency Licenses in `AGENTS.md`). Keep B2's checks that the music engine loads lazily, stays off the Library screen and is precached for offline use, now matched on the in-house parser. Update the README. Lands after B2 is merged and before any build containing B2 is deployed (preview or production); B2's [Human Gate] device checks run on a build that includes B1.1. | B1's music tests, golden charts and the `@/music/light` parity tests pass unchanged, as do B2's import and export tests. The only exceptions are tests of the removed ChordSheetJS rules, GPL notice and source offer, the retargeted engine-placement checks, and cases B1.1's plan lists where a test pinned ChordSheetJS's own behavior or a malformed chart now reads differently, each with its reason. No `chordsheetjs` in the lockfile or the built bundles (build check). The license notices cover all third-party code and assets in the app and service-worker bundles, including bundled CSS and code a package carries inside its own files (such as JSZip's copies of pako, lie, immediate and setimmediate), and a build check fails if they don't. |
| B3 — Dual-mode song editor | Tiptap visual editor, CodeMirror 6 source editor, chord palette/diagrams, sections, live preview, local autosave and validation. | Visual/source round-trip tests, undo/redo and autosave recovery, mobile-browser editing smoke tests, unsupported-directive fallback. |

### Milestone C — Performance and portability (P0)

| Slice | PR scope | Automated exit criteria |
| --- | --- | --- |
| C1 — Setlists + performance | Ordered setlists, per-entry key/capo overrides, touch navigation, display preferences, auto-scroll, wake-lock handling and non-disruptive updates. | Offline setlist and performance E2E tests, original arrangement unchanged, simulated wake-lock failure and visibility handling. |
| C2 — Backup + restore | Portable ZIP/ChordPro/JSON export, schema-versioned restore, validation, safe limits and recovery from invalid imports. | Full backup round-trip into fresh database; malformed/oversized archive, path traversal, duplicate and rollback tests. |
| C3 — Incremental sync + conflict recovery | Foreground outbox processing, pull/push, operation receipts, revisions, retries, conflicts, tombstones, device status and HTTP error mapping. Extend A3 bootstrap rather than replace it. | Multi-client sync tests, idempotency, concurrent edits, stale deletes, auth/quota/outage simulations, bounded retries and no loss of pending local edits. |

### Milestone D — MVP stabilization (P0)

- Complete automated security, backup restoration, quota/network-failure, accessibility and regression tests; assemble test evidence for all P0 requirements.
- **[Human Gate]** Repeat physical iOS/iPadOS 27 installed-PWA checks, including airplane-mode cold launch, editing, performance, wake lock, login/recovery and synchronization; verify the Mac web app as well. Review physical-device usability, measured performance and actual free-tier usage in the deployment account.
- **[Human Gate]** Owner approves private MVP release only after all P0 checks and pending human gates pass. No OCR or pedal integration required for MVP launch; text import is the initial digitization workflow.

### Post-MVP Release Roadmap (P1 — Owner-Approved Sequence)

Each slice below is an independently reviewable PR built on top of the `v1.0.0` MVP baseline. Milestones **E** and **G** require zero D1 migrations; schema-changing features are isolated in Milestone **F**. Song lifecycle remains the shipped **Draft / Finished / Archived** model (no 4-state migration), per-song stage zoom/scroll overrides stay device-local, song duration lives in ChordPro `{duration: M:SS}`, `AUTH-07` (Offline App Lock) is excluded, and OCR (`G1`) runs last.

#### Milestone E — Client-First Visuals, Stage, Music, Print, Bilingual & Hygiene (Zero D1 Migrations)

| Slice | PR scope | Automated exit criteria |
| --- | --- | --- |
| E0 — Visual revamp, compact lists, swipe actions, bulk management, Song/Chart view & Settings (`E0-01`–`E0-08`) | Hybrid Warm Gold (Dark) / Terracotta (Light) Integrated Accent Bridge OKLCH tokens across app (with Settings **Appearance** `System` / `Light` / `Dark` switch) + all 7 Performance Mode theme/chord-color/high-contrast contexts (`E0-01`), slim 2-row Library/Drafts header with portaled Filter & Sort popover + Favorites control (`E0-02`), compact ~62 px `@container` rows with `min-h-11` stretched links (`E0-03`), edge-safe touch `SwipeRow` actions with long-swipe auto-commit to the trailing action on Library, Drafts & Setlists with non-swipe parity (`E0-04`), atomic Dexie + outbox bulk management (`deleteSongs` with `SET-04` entry snapshots, `setSongsFlag`, `addTagToSongs`, `addSongsToSetlist` capped at 249 entries and opening the target setlist) + sticky `BulkActionBar` preserving `ExportPanel` (`E0-05`), unified full-border tinted `ChartView` and Visual Editor section cards (including EN/ES `{comment}` section headers, common worship metadata directives as locked `Chart details`, and comment-section management in the Sections panel) + clickable `<nav>` `SongMapRibbon` + reliable 1-click `Back` in `SongView` with no bottom playback bar (`E0-06`–`E0-08`), and grouped Operate-mode Settings revamp. | OKLCH + OKLab tint-blended contrast unit tests across Light, Dark (`@media` & `[data-theme="dark"]`), and all 7 Performance Mode contexts (`>= 4.5:1` text including chorus/bridge surfaces, Neutral chord chroma `<= 0.02`, `>= 3:1` light star outline), atomic bulk Dexie/outbox unit tests (incl. `SET-04` snapshots, stale/foreign IDs, no-op skip, open conflicts, ≥250-song scale), swipe + long-swipe, Settings Appearance, `Back` navigation, & bulk component tests, Song Map & comment-headed section-card tests, zero-overflow & 44×44 touch-target Playwright sweeps across 390/820/1280 in light & dark modes, Chromium + WebKit CI green. **`[Human Gate] E0`:** physical iPhone/iPad swipe feel & long-swipe commit, edge-back/forward non-conflict, dark/light switch & section cards check, revamped Settings & VoiceOver parity. |
| E0.5 — CI acceleration & pragmatic test-suite pruning | Split the sequential single-job CI workflow into parallel jobs (static checks, Vitest, sharded Chromium E2E, WebKit E2E), cache Playwright browsers / avoid slow uncached `apt-get` downloads, parallelize safe Playwright workers, replace real-clock waits, and audit/prune redundant or low-probability edge-case tests while preserving all core security, offline, sync, data-integrity, and music-engine invariants. | Measurably faster end-to-end GitHub Actions CI runtime with green Chromium + WebKit checks and zero regression in core P0/P1 invariants. |
| E1 — Stage performance & pedals (`PERF-09` jump, `PERF-10`) | Tap-any-chord diagram popover in Song View & Performance Mode (honoring transpose/capo), "Next up" stage footer (title, effective key/capo, tempo, cue), section-jump drawer, smart 15%-overlap page-turn scrolling with `e.repeat` debounce, configurable Bluetooth HID pedal bindings, device-local per-song zoom & auto-scroll speed, and `{duration}`-derived scroll + total setlist runtime. | Popover, footer, overlap-scroll, debounce, HID key-binding, and duration-rollup unit/component/E2E tests. **`[Human Gate] E1`:** physical Bluetooth HID pedal & iPad stage test. |
| E2 — Stage timing & offline tuner | Drift-free Web Audio visual BPM pulse strip, optional audible sine click & 1-bar count-in driven by `{tempo}`/`{time}`, plus built-in offline chromatic/instrument microphone tuner (autocorrelation + cents gauge; guitar/bass/ukulele/violin presets; zero dependencies; microphone audio processed strictly in-memory on device and never recorded, stored, or transmitted). | Scheduler timing, silent fallback, and synthetic-waveform pitch-detection unit/component/E2E tests. **`[Human Gate] E2`:** physical iOS Safari audio unlock & microphone permission test. |
| E3 — Print & PDF export (`BAK-06`) | Pure CSS `@media print` layouts (zero PDF library): Single Transposed Chart, Setlist Stage Floor Sheet (large-print 1 page per set), and Setlist Chart Booklet (TOC with effective keys/BPM/durations + one chart per page). | Print-layout calculation unit tests, `@media print` Playwright rendering tests, zero runtime dependency check. |
| E4 — Notation systems & ChordPro directives (`MUS-10`, `EDT-11`) | Device-local display notation switcher (English, Latin/Solfège `Do Re Mi`, German `H`, Nashville `1 4 5`, Roman `I IV V`) keeping canonical English storage + Solfège key import normalization; `{define}` custom chord shapes, `{chorus}` recall expansion, pre-lyric `{comment}` setup banner, and `{soh}…{eoh}` vocal cues with Visual/Source round-trip safety. | 12-key notation conversion, `{define}`, `{chorus}` recall, Visual/Source round-trip, and E2E tests. |
| E5 — Ukulele & Bass chord diagram adapters (`MUS-11`) | Standard-tuning Ukulele (GCEA) and Bass (EADG) chord diagram adapters integrated with the instrument selector, Song View / Performance Mode chord popovers, Editor chord palette, and Print options; instrument preferences kept independent from canonical song harmony with capo controls gated per instrument (`MUS-07`), and clean unavailable handling without inventing fingerings. | Ukulele and Bass chord-tone / slash-bass validation unit tests (all 12 roots), capo gating & preference persistence tests, and focused UI/E2E tests. **`[Human Gate] E5`:** manual verification of Ukulele & Bass diagrams, capo visibility, and instrument switching across Settings, Song View, Performance Mode, Print, and Editor. |
| E6 — Spanish UI (`PRD §5.2`) | Complete `src/client/copy/es.ts` (type-checked 1:1 against `en.ts`), in-app English/Spanish language switcher, localized dates/numbers, and Spanish Playwright smoke coverage. | Catalog parity & typography tests for `es.ts`, language-switch component & E2E tests. |
| E7 — Catalog quality audit, mobile Source toolbar, swipe customization & importer polish | Catalog Quality Audit & Artist/Tag Spelling Unifier (`"Hillsong"` vs `"HILLSONG"`), configurable Library/Setlists swipe actions option in Settings (choose which actions appear on swipe left/right and long-swipe), iOS keyboard-preserving pointer-down quick-insert bar + inline ChordPro cheat-sheet in Source Editor, and importer upgrades (`{new_song}` multi-song split, UTF-16/HTML entity cleanup, Setlist Helper CSV/HTML import). | Audit/unifier unit tests, atomic unification tests, swipe-preference tests, importer corpus tests, and Source toolbar E2E tests. |

#### Milestone F — Synced Data Extensions (Forward-Only D1 + Dexie + Backup/Sync Migrations)

| Slice | PR scope | Automated exit criteria |
| --- | --- | --- |
| F1 — Multi-set setlists, templates & stage annotations (`SET-06`, `PERF-09`) | Named sets inside setlists with per-set notes & stage interstitial banners, reusable rehearsal/service templates, optional per-entry pinned revision, and synced text-based performance annotations. | Forward-only D1 & Dexie migration tests, backup/restore round-trip, multi-client sync & conflict tests, and E2E tests. |
| F2 — Revision history & linked translations (`EDT-10`, `LIB-07`) | Bounded per-arrangement revision snapshots with diff comparison and restore (within D1 500 MB free tier), plus linked translated/related songs and non-destructive duplicate hints. | Retention-bound, diff/restore, linked-song sync/backup, and E2E tests. |

#### Milestone G — Local OCR & Digitization (Zero D1 Migrations; Final P1 Slice)

| Slice | PR scope | Automated exit criteria |
| --- | --- | --- |
| G1 — Temporary camera/image/PDF OCR & batch conversion (`IMP-05`–`08`) | Selectable PDF text extraction + opt-in lazy-loaded local OCR Web Worker (same-origin hosted `eng`/`spa` traineddata per `OFF-01`, cached only when requested; zero external CDN downloads), bounding-box chord-to-lyric matching with uncertainty flags, side-by-side review, batch conversion, and strict temporary blob/URL cleanup (never stored or synced). | License compliance & bundle-isolation checks, same-origin asset verification, PDF/OCR alignment unit tests, zero-stored-scan verification, and E2E tests. **`[Human Gate] G1`:** physical iOS camera capture & real paper-chart OCR test. |

### Future expansion (P2)

- Algorithmic playable guitar voicing generator/ranker & saved favorites (`MUS-08`) and deterministic harmonic substitutions, inversions & presets (`MUS-09`), moved from P1/E5 per owner decision (December 11, 2026).
- Additional instrument adapters (alternate tunings, richer keyboard voicings), shared private libraries and role-based permissions.
- Optional user-controlled collaboration or other integrations only if they do not compromise local-first operation or affordability.

## 10. MVP release acceptance checklist

Unchecked [Human Gate] items require owner verification and must remain pending until evidence is provided. Automated browser offline tests complement, but do not replace, physical installed-PWA checks.

- [ ] Local Wrangler and Playwright tests use seeded test identities only with `ENVIRONMENT=local` and `ALLOW_MOCK_AUTH=true`; production and preview configuration and tests reject mock identity headers and missing/invalid JWTs, and enforce library ownership.
- [ ] CI uses pnpm frozen-lockfile installs, committed Drizzle/D1 migrations and shared Zod contracts; HTTP error mapping, bounded retries, per-operation receipts and outbox retention are covered by automated tests.
- [ ] [Human Gate] Owner configures and verifies the live Cloudflare Access dashboard, identity providers, exact-email allowlist, protected deployment routes and applicable free-tier settings.
- [ ] [Human Gate] An unauthorized email (including another Gmail address) cannot retrieve protected assets or API data through any login method; no unprotected preview URL bypass exists.
- [ ] [Human Gate] An approved personal Gmail account can sign in with Google, enroll/use a passkey, and recover access with email OTP. An approved non-Google address can use OTP and passkeys. All permitted methods resolve to the correct existing library without duplication.
- [ ] [Human Gate] Passkey sign-in and recovery are tested on installed iPhone/iPad and Mac web apps, including compatible biometric/device verification. Revoking an online session and removing an allowlisted user blocks subsequent online access without claiming remote deletion of offline copies.
- [ ] Switching accounts cannot reveal or synchronize another user’s local library or pending edits.
- [ ] [Human Gate] An approved user can install, enroll, and synchronize on iPhone, iPad, and Mac.
- [ ] [Human Gate] Each enrolled device cold-launches after app closure with airplane mode enabled and no valid online session required.
- [ ] All downloaded charts can be searched and rendered offline, including charts never previously opened.
- [ ] A user can compose, edit, import text, transpose, change capo, create setlists, and export backups offline.
- [ ] Visual/source/preview editing round-trips supported ChordPro content without losing chords, lyrics, section order, or metadata.
- [ ] Music tests validate all 12 transpositions, slash bass notes, capo mapping, and representative guitar/piano chord tones.
- [ ] Setlist key and capo overrides do not modify the source arrangement.
- [ ] Foreground reconnect sync propagates offline changes between devices without duplication.
- [ ] Concurrent edits preserve both versions; deletions do not silently resurrect from stale devices.
- [ ] Failed login, offline network, quota exhaustion, or service outage do not block local performance or erase pending edits.
- [ ] Updates do not force a reload during performance; data survives a successful upgrade.
- [ ] A full backup restores into a fresh local database; malformed or oversized imports fail safely.
- [ ] No permanent scan storage, required paid API, object storage, or Bluetooth pedal dependency exists in the MVP.
- [ ] Automated accessibility, responsive layout and representative-library performance tests pass.
- [ ] [Human Gate] Owner reviews physical-device usability, accessibility, wake-lock/auto-scroll behavior, measured cold-launch performance, and deployed free-tier consumption with a representative library.
- [ ] [Human Gate] Owner confirms all release-blocking human checks and approves private MVP release. No human check may be marked complete based solely on simulated or mock-auth testing.

## 11. Risks and mitigations

| Risk | Mitigation |
| --- | --- |
| iOS storage eviction or user-cleared data | Request persistence, maintain independent backups, display offline readiness, test restoration. |
| Local mock authentication accidentally reaches a remote deployment | Dual server-side local-only flags, isolated test data, fail-closed JWT validation, deployment configuration checks and negative production/preview tests. |
| Access session expiry or authentication redirect interferes with PWA installation | Validate all three login methods early on installed app; exclude login responses from caches; maintain offline shell and local data independent of session. |
| Passkey enrollment, recovery or identity mapping fails on target devices | Keep Google and email OTP available; test enrollment, recovery, account mapping and policy enforcement. Verify native passkey availability and free-tier terms before release. |
| Visual editor loses uncommon ChordPro directives | Preserve raw source, round-trip tests, source-only fallback for unsupported structures. |
| Offline edits conflict across devices | Revision checks, idempotent operations, recoverable conflict copies, no silent last-write-wins for song content. |
| Chord suggestions sound inappropriate | Separate exact voicings from substitutions; validate pitches and bass; require user approval. |
| OCR misreads chords or lyrics | P1 human review, positional analysis, confidence flags, temporary scan review. |
| Free-tier limits or pricing change | Usage monitoring, bounded retries, text-only storage, no automatic paid upgrade, portable backups. |
| Bluetooth page-turner compatibility | Deferred; test actual keyboard-emulating hardware in P1 before support claims. |
| A dependency's license can't be combined with the rest of the browser bundle | License policy in `AGENTS.md` (Dependency Licenses); review licenses, including those of bundled dependencies, before adoption; in-app license notices generated from the build from Slice B2 on. ChordSheetJS (GPL-2.0-only) is replaced in Slice B1.1, and no build containing it is deployed. |
| Source material or brand rights | Use only authorized material, retain attribution, avoid distributing third-party content, check name clearance before public launch. |

## 12. Open decisions and assumptions

These are implementation proposals and should be confirmed during development. pnpm, Drizzle ORM + drizzle-kit, and Zod are fixed MVP tooling decisions (Section 6.1), not open choices:

- Initial deployment is for one owner with multiple devices; additional users have isolated libraries until explicit sharing is designed.
- Indefinite offline access is intentional; immediate offline revocation is not a requirement. Google, native Access passkeys and email OTP are the selected online methods. Confirm the exact Cloudflare account configuration and installed-app behavior during Milestone A.
- Guitar and basic piano chord display are the proposed initial instrument adapters; other instruments are future extensions. All instruments can use the text chord chart from the first release.
- Visual editor, text import, and synchronization are MVP requirements. Integrated scanning/OCR is proposed for P1 so the first release can be validated without OCR complexity.
- English interface first, English/Spanish song content supported immediately; Spanish interface follows if needed.
- Choose and validate the guitar voicing dataset/license, exact conflict UX, revision retention, and server-side snapshot implementation during technical design.
- Name availability has not received formal trademark clearance. Private use is the current scope.

## 13. Technical references

Official documentation and upstream projects for implementation validation (reviewed December 2, 2026 where applicable):

- [ChordPro specification](https://www.chordpro.org/chordpro/chordpro-cheat_sheet/)
- [Tonal.js documentation](https://tonaljs.github.io/tonal/docs/)
- [Tiptap](https://tiptap.dev/)
- [CodeMirror](https://codemirror.net/)
- [Dexie.js](https://dexie.org/)
- [pnpm](https://pnpm.io/)
- [Drizzle ORM](https://orm.drizzle.team/)
- [Zod](https://zod.dev/)
- [Vite PWA](https://vite-pwa-org.netlify.app/)
- [Cloudflare Workers Access configuration](https://developers.cloudflare.com/workers/configuration/cloudflare-access/)
- [Cloudflare Access Google authentication](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/google/)
- [Cloudflare Access passkeys](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/passkeys/)
- [Cloudflare Access one-time PIN](https://developers.cloudflare.com/cloudflare-one/integrations/identity-providers/one-time-pin/)
- [Cloudflare Access policies](https://developers.cloudflare.com/cloudflare-one/access-controls/policies/)
- [Apple web sign-in prerequisites](https://developer.apple.com/help/account/capabilities/configure-sign-in-with-apple-for-the-web)
- [Cloudflare Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/)
- [Cloudflare D1 limits](https://developers.cloudflare.com/d1/platform/limits/)
- [Cloudflare D1 pricing](https://developers.cloudflare.com/d1/platform/pricing/)
- [WebKit storage policy](https://webkit.org/blog/14403/updates-to-storage-policy/)
- [Tesseract.js](https://github.com/naptha/tesseract.js)
- [PDF.js](https://mozilla.github.io/pdf.js/)

---

**Definition of success:** The owner can replace paper charts and compose music in a private, portable songbook that remains useful without an internet connection, a subscription, or dependence on a single instrument or proprietary file format.
