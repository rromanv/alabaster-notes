# Alabaster Notes — Product Document

> Every note, a fragrant offering.

| Field | Value |
| --- | --- |
| Product | Alabaster Notes (`Alabaster`) |
| Version | 2.0 (Living Spec — Post-`v1.10.0`) |
| Date | December 22, 2026 |
| Status | `v1.10.0` shipped; open for v2 innovation |
| Delivery | Private, installable, local-first progressive web app (PWA) |
| Primary platforms | iPhone, iPad, Mac (Safari / installed PWA) and modern desktop/mobile browsers |
| Hard constraint | **$0 recurring infrastructure / deployment cost** |

---

## 1. Product Overview

Alabaster Notes is a private digital songbook, songwriting editor, arrangement tool, and stage companion. It lets musicians digitize charts, compose and arrange songs, organize setlists, and perform reliably without an internet connection or subscriptions.

Inspired by the biblical account of a precious offering to Jesus (Mark 14:3–9; John 12:3), the product is crafted with worship musicians in mind while remaining open to any musical style and instrument.

---

## 2. The Hard Constraint: `$0` Recurring Deploy Cost

The single non-negotiable deployment rule for this repository is:

> **Alabaster Notes must remain deployable and runnable at `$0`/month recurring infrastructure cost.**

- Baseline hosting, authentication, storage, and sync must stay within free-tier quotas (currently Cloudflare Workers + Static Assets, Cloudflare D1, and Cloudflare Access).
- Do not require paid cloud services, subscriptions, paid Apple/Google store memberships, or mandatory paid APIs to deploy or use the app.
- Treat free-tier quota limits as recoverable sync degradations—never automatically provision paid resources.
- Free-tier platform capabilities, on-device/client-side processing, and strictly **optional** user-supplied integrations (such as user-provided API keys or local hardware) are welcome as long as the baseline deployment stays `$0`.

---

## 3. Open Innovation Policy

Earlier MVP/P1 non-goals and scope freezes are lifted. There is no standing ban on new capabilities.

Areas previously deferred or marked out of scope—including audio/backing tracks, rehearsal memos, MIDI, staff notation, real-time multi-device stage sync, algorithmic guitar voicings, harmonic substitutions, shared libraries/collaboration, optional AI/LLM songwriting or digitization helpers, and native wrappers—are all open for exploration, prototyping, and v2 proposals.

When proposing or building new capabilities, aim to preserve:
1. **Local-first stage reliability:** Performing, reading, and editing offline should remain fast and free of disruptive prompts.
2. **Data ownership & portability:** Songs remain exportable in open ChordPro text and full offline backups.
3. **Private by default:** Explicit allowlist access; no forced telemetry or public catalog exposure.
4. **Instrument-independent harmony:** Canonical song chords stay separate from instrument-specific voicings and display preferences.

---

## 4. Shipped Baseline (`v1.0.0` – `v1.10.0`)

| Area | Shipped capabilities |
| --- | --- |
| **Access & Offline PWA** | Cloudflare Access (Google, native WebAuthn passkeys, email OTP) with exact-email allowlist, fail-closed JWT API auth, installable PWA with same-origin asset caching, offline cold launch, Dexie local store, incremental D1 sync, tombstones, and non-destructive conflict recovery. |
| **Library & Organization** | Songs, multiple arrangements, Draft/Finished/Archived lifecycle, tags, favorites, accent-insensitive local search (MiniSearch), compact responsive rows, customizable swipe actions, atomic bulk management, and Catalog Quality Audit / spelling unifier. |
| **Music Engine & Instruments** | In-house ChordPro lexer/parser, Tonal.js 12-key transposition, capo calculation, key-aware chord suggestions, display notation switcher (English, Solfège, German, Nashville, Roman), and Guitar, Piano, Ukulele, and Bass diagram adapters. |
| **Dual-Mode Editor** | Tiptap visual editor + CodeMirror 6 source editor with live preview, section cards & clickable Song Map ribbon, mobile quick-insert Source toolbar, local autosave, undo/redo, and ChordPro directives (`{define}`, `{chorus}`, `{comment}`, `{soh}`/`{eoh}`). |
| **Setlists & Performance** | Ordered setlists with per-entry key/capo/notes, full-screen performance mode, tap-any-chord diagram popover, next-up stage footer, section jump, overlap page-turns, auto-scroll, Wake Lock, configurable Bluetooth HID pedals, Web Audio BPM pulse/click, and offline chromatic microphone tuner. |
| **Import, OCR, Print & Backup** | Multi-file/paste import (`.chordpro`, `.cho`, `.onsong`, chords-over-lyrics, CSV/HTML), opt-in on-device camera/image/PDF OCR (Tesseract.js + PDF.js, temporary blobs never stored or synced), pure-CSS Print/PDF layouts, and full ZIP backup/restore. |
| **Theme & Localization** | Warm Alabaster/Terracotta Light & Dark themes (WCAG 2.2 AA), Appearance switcher, and full English + Spanish UI (`en.ts` / `es.ts`). |

---

## 5. Backlog & Open v2 Directions

Unshipped items from earlier roadmaps remain available as candidates, not rigid requirements:
- **Multi-set setlists, templates & synced stage annotations** (named sets, reusable templates, pinned revisions, synced notes)
- **Revision history & linked translations** (bounded snapshots with diff/restore, linked related songs)
- **Algorithmic voicings & harmonic substitutions** (playable guitar voicing generator/ranker, progression suggestions, alternate tunings, richer keyboard voicings)
- **Shared private libraries** (explicit owner-managed sharing and permissions)

Beyond that, v2 is intentionally open—any idea that makes writing, arranging, rehearsing, or performing music meaningfully better while honoring the **`$0` deploy constraint** is fair game.

---

## 6. Brand & Copy

- **Name:** Alabaster Notes (short icon label: `Alabaster`)
- **Tagline:** *Every note, a fragrant offering.*
- **Visual identity:** Warm alabaster & terracotta palette with integrated warm-gold/terracotta accents across Light and Dark modes (WCAG 2.2 AA).
- **Voice:** Calm, plainspoken, reassuring, and truthful—see [`COPY.md`](COPY.md).
