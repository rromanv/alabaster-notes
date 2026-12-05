# Alabaster Notes — Agent & Council Rules

This file governs all AI agents, subagents, and Council delegates working on **Alabaster Notes**.

## Document Authority

Read the current `PRD.md`, `AGENTS.md`, `COPY.md`, and applicable Council skill instructions before planning or implementing any slice.

- **`PRD.md`** governs product requirements, numbered acceptance criteria (`AUTH-*`, `LIB-*`, `MUS-*`, `SYN-*`, etc.), P0/P1/P2 boundaries, and PR slices (`A1–A3`, `B1`, `B1.1`, `B2`, `B3`, `C1–C3`, `D`).
- **`AGENTS.md`** governs project-specific engineering, security, data integrity, and delivery constraints.
- **`COPY.md`** governs user-facing terminology, brand voice, and approved UI strings.
- **The Council skill** governs orchestration, model selection, review thresholds, and escalation mechanics.
- **`PLAN.md`** governs the approved technical implementation of the active slice.

`PLAN.md` must not override authoritative requirements or engineering rules. If documents conflict, report the specific conflict and request owner resolution rather than silently choosing or changing requirements.

---

## Fixed Tech Stack (Do Not Reopen at Plan Gate)

- **Package Manager:** `pnpm` (single-package layout, pinned package manager version, committed `pnpm-lock.yaml`, `--frozen-lockfile` in CI)
- **Frontend:** Vue 3 (`<script setup lang="ts">`), strict TypeScript (no implicit or explicit `any`), Vite, Vue Router, Pinia
- **Styling & UI:** Tailwind CSS, shadcn-vue, Lucide icons
- **Offline PWA:** `vite-plugin-pwa` + Workbox (same-origin asset caching only; no CDN runtime dependencies)
- **Local Storage:** IndexedDB via `Dexie.js` (canonical client store, outbox, migrations)
- **Music & Editors:** in-house ChordPro lexer and parser (`src/client/music/`), `Tonal.js`, `Tiptap` (core + custom chord/section nodes), `CodeMirror 6`, `MiniSearch`, `JSZip` (used under its MIT option). Do not import `chordsheetjs` anywhere except B1's `src/client/music/parse/parse-chart.ts`: its GPL-2.0-only license can't be combined with the Apache-2.0 packages in the browser bundle (owner decision, December 5, 2026). Slice B1.1 replaces that use (see Dependency Licenses).
- **Backend & Cloud Data:** Cloudflare Workers, `Hono`, Cloudflare D1
- **ORM & Migrations:** `Drizzle ORM` + `drizzle-kit` (server-side only; forward-only committed SQL migrations applied via Wrangler)
- **Validation:** `Zod` (shared runtime schemas & inferred types across client forms, backup imports, and Hono API)
- **Testing:** `Vitest` (unit/integration), `Playwright` (E2E/offline browser tests)

Do not add R2, KV, Durable Objects, paid editor extensions, or external hosted services during MVP. Preserve the `$0` recurring infrastructure cost target.

### Dependency Licenses

- All third-party code and assets shipped to browsers must use licenses that can be combined: MIT, ISC, BSD-2-Clause, BSD-3-Clause, 0BSD, Zlib or Apache-2.0. This covers the app bundle, the service worker, bundled CSS and assets such as fonts, and code a package carries inside its own files. For a package offered under more than one license, the license used must be one of these (JSZip is used under MIT).
- Any other license, including GPL, LGPL, AGPL, MPL and other copyleft licenses, or a font or asset license such as OFL-1.1, needs owner approval at the Plan Gate, which must confirm it can be combined with the rest of the bundle.
- Check the licenses of a package and of everything it pulls in before adding it. Server-only Worker packages and development or test tools aren't shipped to browsers, apart from any code they add to the bundle; still avoid AGPL there without owner approval.
- Every deployed build that includes Slice B2 or later must carry complete in-app license notices (Settings → About) for all third-party code and assets shipped to browsers, including bundled CSS and code a package carries inside its own files.
- **Temporary exception (owner decision, December 5, 2026):** builds from Slice B2 until Slice B1.1 contain ChordSheetJS (GPL-2.0-only) through B1's `parseChart`, and their notices may have known gaps. They may be merged, run locally and tested in CI, but none may be deployed, to preview or production. Any deployed revision that includes Slice B2 must also include Slice B1.1, which removes ChordSheetJS and makes the notices complete. Deploying a revision without Slice B2 (for example, for the A2 and A3 device checks) is not affected.

---

## Repository Structure & Module Boundaries

Use a single pnpm-managed package (Vite + `@cloudflare/vite-plugin` or equivalent Worker static-assets setup). Create directories only as needed by the active slice:

- `src/client/` — Vue 3 PWA, Pinia stores, Dexie database, music engine, editors, service worker config, typed copy catalog (`src/client/copy/en.ts`)
- `src/server/` — Hono API (`/api/me`, `/api/devices`, `/api/sync/*`), Cloudflare Access JWT middleware, Drizzle schema & D1 queries
- `src/shared/` — Runtime-neutral TypeScript + Zod schemas, stable error codes, sync/domain types (zero server-only or browser-only imports)
- `drizzle/` — Generated, committed forward-only SQL migrations for D1
- `tests/` — Vitest unit/integration tests and Playwright E2E specs

**Hard Boundaries:**
- Never import Drizzle or server-only code into `src/client/`.
- Never import browser-only or server-only modules into `src/shared/`.
- Never store secrets, OAuth credentials, or tokens in `src/client/` or Git.
- Never log lyrics, chord charts, tokens, or raw scans.

---

## Local Data Integrity & Identity Isolation

- IndexedDB via Dexie is the durable client-side store; Pinia is transient UI state only.
- Persist an entity mutation and its outbox entry in the same atomic transaction. Report success only after local persistence succeeds.
- Use stable operation IDs and server receipts for idempotent sync. Remove outbox items only after an accepted/already-applied receipt or explicit conflict resolution; preserve rejected and conflicting work.
- Never silently overwrite concurrent edits or resurrect deleted records.
- Preserve local data during service-worker updates and schema migrations. Never reset IndexedDB or use destructive recovery as an automatic fix.
- Isolate cached libraries, identity records, preferences, and outbox data by internal user/library ID. Never upload one user's pending work under another account.
- Require explicit confirmation before switching accounts or clearing local data; warn about unsynced changes and offer backup first.
- Keep application asset caching separate from durable song storage.

---

## Authentication & HTTP Error Boundaries

1. **Production & Preview (Fail-Closed):** Every `/api/*` route must validate the Cloudflare Access JWT (signature, issuer, audience, expiry), resolve the verified identity to an active internal `users.id`, and enforce `library_id` ownership server-side. Never trust client-supplied user IDs or identity headers.
2. **Local Dev & E2E Mock Auth:** Accept a mock identity header (e.g., `X-Test-Identity`) **only** when both `ENVIRONMENT=local` and `ALLOW_MOCK_AUTH=true` are set in server configuration. Mock identities must be seeded in an isolated local D1 database and still enforce normal user/library ownership. Missing, false, or unexpected flags must fail closed to JWT validation. Do not deploy mock flags, test identities, or test database bindings remotely.
3. **HTTP Error Envelope:** Use `{"error":{"code":"...","message":"..."}}` with stable machine-readable codes. Map responses cleanly in the client using `COPY.md` (never raw backend exceptions):
   - `401` → Reauthentication required for online operations; keep offline access and pending work.
   - `403` → Permission denied; stop automatic retries and avoid repeated sign-in prompts.
   - `400` / `422` → Validation failure; preserve work and show a correction path; no automatic retry.
   - `409` or conflict receipt → Preserve both versions and require user resolution.
   - `429` / `503` → Bounded retry with exponential backoff, jitter, and `Retry-After`; retain outbox.
   - Access redirect / non-JSON auth response → Detect interception without caching the response; preserve local access and pending work.

---

## Music Engine Rules

- ChordPro is the canonical portable chart representation. Preserve lyrics, Unicode (English/Spanish), metadata, unknown directives, and chord anchors.
- Require round-trip tests between source and visual editing modes. If visual editing cannot preserve unsupported directives, warn and offer safe Source mode rather than discarding content.
- Transposition and capo display must not mutate the canonical arrangement unless the user explicitly saves a new arrangement.
- Distinguish sounding harmony, instrument-specific voicings, and harmonic substitutions. Use deterministic music-theory logic (no LLM dependency).
- Validate chord tones and slash-bass notes in instrument diagrams; display unsupported chords safely and never invent fingerings.
- Keep instrument-specific logic in adapters. Do not introduce P1/P2 music features during P0 slices.

---

## Verification Integrity & Required Commands

Never hide a defect by deleting or disabling a test, weakening assertions, disabling strict TypeScript, adding unjustified `@ts-ignore` / lint suppressions, or mocking away the behavior under test. Report commands actually executed and their real outcomes; never claim an unexecuted check passed.

Run all applicable checks before Council review and after any material code change:

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
```

For slices touching the API, D1, or browser/offline flows (including A1's offline smoke test), also run:

```sh
pnpm test:e2e
```

---

## Git, Delivery & `[Human Gate]` Safeguards

- **One Slice Per PR:** Build and review strictly one PRD slice per feature branch and PR (e.g., `feat/a1-pwa-foundation`, `feat/a2-api-auth`). Never combine adjacent slices.
- **No P1/P2 Scope Creep:** Do not implement OCR, Bluetooth pedals, Spanish UI, or shared libraries during P0 slices.
- **No Autonomous Merges or Deploys:** Never commit directly to `main`, never merge via CLI/API/UI/automation, never force-push or rewrite shared history, never revert unrelated owner changes, and never deploy to production without explicit owner approval.
- **`[Human Gate]` Protocol:** For steps requiring the Cloudflare dashboard, live OAuth/passkeys, or physical iOS/iPadOS 27 hardware, complete all code, automated tests, and exact verification instructions in the PR description, mark the gate **Pending**, and hand off cleanly. Never claim Playwright emulation or mock auth satisfies a physical-device or live-Access gate.
- **Voice & Copy Catalog:** Centralize UI strings in `src/client/copy/en.ts` aligned with `COPY.md`. **Gemini 4 Neon [1M]** owns UI copy, `README.md` updates, and PR summaries.

---

## Definition of Done — Ready for Human Review

- [ ] Approved slice scope and applicable PRD IDs are implemented; no P1/P2 creep.
- [ ] All required `pnpm` verification commands (and `pnpm test:e2e` where applicable) pass on the exact final revision.
- [ ] Security, offline, and local-data integrity boundaries are preserved.
- [ ] UI copy follows `COPY.md` and accurately reflects runtime state.
- [ ] Council approval (`>= 9/10`, zero blocking findings) binds to the exact final Git SHA.
- [ ] Pending `[Human Gate]` items include clear steps, expected results, and dependencies.
- [ ] No unauthorized merge or production deployment occurred.