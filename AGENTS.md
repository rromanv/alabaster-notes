# Alabaster Notes — Agent & Engineering Guidelines

Engineering guardrails for AI agents and contributors working on **Alabaster Notes**. See [`PRD.md`](PRD.md) for product direction and [`COPY.md`](COPY.md) for UI voice and terminology.

---

## Non-Negotiable Product Constraint: `$0` Deploy Cost

- Keep deployed hosting and cloud infrastructure at **$0/month recurring cost** within free-tier quotas (currently Cloudflare Workers + Static Assets + D1 + Access).
- Never introduce mandatory paid cloud services, paid runtime APIs, or paid dependencies required for baseline deployment without explicit owner approval.
- Client-side features, free-tier platform primitives, and optional user-supplied/BYOK integrations are open to explore as long as baseline deployment stays `$0`.

---

## Repository Structure & Module Boundaries

Single `pnpm`-managed package (Vue 3, strict TypeScript, Vite, Tailwind CSS, Dexie.js, Cloudflare Workers, Hono, Drizzle ORM, Zod, Vitest, Playwright). Stack choices may evolve when justified—flag major new dependencies or cloud bindings to the owner before landing them.

- `src/client/` — Vue 3 PWA, Pinia stores, Dexie database, music engine (`src/client/music/`), editors, service worker, localized copy catalogs (`src/client/copy/en.ts`, `es.ts`)
- `src/server/` — Hono API (`/api/me`, `/api/devices`, `/api/sync/*`), Cloudflare Access JWT middleware, Drizzle schema & D1 queries
- `src/shared/` — Runtime-neutral TypeScript + Zod schemas, error codes, domain/sync types
- `drizzle/` — Committed, forward-only SQL migrations for D1
- `tests/` — Vitest unit/integration tests and Playwright E2E specs

**Hard Boundaries:**
- Never import Drizzle or server-only code into `src/client/`.
- Never import browser-only or server-only modules into `src/shared/`.
- Never store secrets, OAuth credentials, or tokens in `src/client/` or Git.
- Never log lyrics, chord charts, tokens, or raw scans.

---

## Dependency Licenses

- All third-party code and assets shipped to browsers (app bundle, service worker, bundled CSS/fonts, and vendored code inside packages) must use combinable permissive licenses: `MIT`, `ISC`, `BSD-2-Clause`, `BSD-3-Clause`, `0BSD`, `Zlib`, or `Apache-2.0` (e.g., JSZip under MIT).
- Any other license (including GPL, LGPL, AGPL, MPL, or asset/font licenses like OFL-1.1) requires explicit owner approval confirming bundle compatibility before adoption.
- Do not import `chordsheetjs` (GPL-2.0-only). Never deploy or roll back to revisions from `0418fb4` up to (but not including) `d54e096`.
- Keep in-app license notices complete for all browser-shipped code and assets (enforced by `scripts/notices.ts` and `pnpm build`).

---

## Local Data Integrity & Identity Isolation

- IndexedDB via Dexie is the durable client store; Pinia is transient UI state only.
- Persist entity mutations and their outbox entries in the same atomic transaction. Report success only after local persistence succeeds.
- Use stable operation IDs and server receipts for idempotent sync. Remove outbox items only after an accepted/already-applied receipt or explicit conflict resolution; preserve rejected and conflicting work.
- Never silently overwrite concurrent edits or resurrect deleted records.
- Preserve local data across service-worker updates and schema migrations; never reset IndexedDB as automatic recovery.
- Isolate cached libraries, identity records, preferences, and outbox data by internal user/library ID. Never upload one user's pending work under another account.
- Require explicit confirmation before switching accounts or clearing local data; warn about unsynced changes and offer backup first.

---

## Authentication & HTTP Error Envelope

1. **Production & Preview (Fail-Closed):** Validate the Cloudflare Access JWT (signature, issuer, audience, expiry) on every `/api/*` route, resolve the verified identity to an active internal `users.id`, and enforce `library_id` ownership server-side. Never trust client-supplied user IDs or identity headers.
2. **Local Dev & E2E Mock Auth:** Accept a mock identity header (`X-Test-Identity`) **only** when both `ENVIRONMENT=local` and `ALLOW_MOCK_AUTH=true` are set in server configuration, against an isolated local D1 database while still enforcing user/library ownership. Missing, false, or unexpected flags must fail closed to JWT validation. Never deploy mock flags or test bindings remotely.
3. **HTTP Error Envelope:** Return `{"error":{"code":"...","message":"..."}}` with stable machine-readable codes and map responses cleanly in the client using `COPY.md`:
   - `401` → Reauthentication required for online operations; keep offline access and pending work.
   - `403` → Permission denied; stop automatic retries.
   - `400` / `422` → Validation failure; preserve work and offer correction; no automatic retry.
   - `409` or conflict receipt → Preserve both versions and require user resolution.
   - `429` / `503` → Bounded retry with exponential backoff, jitter, and `Retry-After`; retain outbox.
   - Access redirect / non-JSON auth response → Detect without caching; preserve local access and pending work.

---

## Music, Editor & Copy Integrity

- Keep ChordPro as the canonical portable chart format; preserve lyrics, Unicode, metadata, unknown directives, and chord anchors.
- Maintain Visual/Source round-trip safety; warn and offer safe Source mode rather than silently discarding unsupported directives.
- Transposition and capo display must not mutate canonical arrangements unless explicitly saved.
- Validate chord tones and slash-bass notes in instrument diagrams; display unsupported chords safely instead of inventing fingerings.
- Centralize user-facing UI strings in `src/client/copy/en.ts` and `src/client/copy/es.ts` (parity-checked) aligned with `COPY.md`.

---

## Versioning & Releases (SemVer)

- Follow Semantic Versioning (`MAJOR.MINOR.PATCH`) in `package.json` (`__APP_VERSION__` in Settings → About and backup manifests).
- **Release-commit workflow:** Feature and bug-fix PRs must **not** bump `package.json` (this avoids merge conflicts across parallel PRs). Use Conventional Commit prefixes (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `feat!:` / `BREAKING CHANGE`) so release impact is clear.
- Cut releases via a dedicated release PR/commit that bumps `package.json` and tags `vX.Y.Z` on `main` before deploying:
  - `PATCH` (`x.y.Z`) — bug fixes, polish, and non-breaking maintenance
  - `MINOR` (`x.Y.0`) — backward-compatible new features or user-facing enhancements
  - `MAJOR` (`X.0.0`) — breaking changes or major milestones

---

## Innovation, Verification & Git Safeguards

- **Exploration & Innovation:** Prototypes, UX improvements, refactors, and new feature ideas are encouraged on feature or spike branches—no pre-approved PRD slice is required to explore. Ensure the invariants above (data integrity, auth, licenses, `$0` deploy) hold before merging to `main`.
- **Verification Integrity:** Never hide defects by deleting or weakening tests, disabling strict TypeScript, or adding unjustified suppressions. Report commands actually executed and their real results. Run applicable checks before handoff:
  ```sh
  pnpm typecheck
  pnpm lint
  pnpm test
  pnpm build
  ```
  Run `pnpm test:e2e` as well when touching the API, D1, service worker, or browser/offline flows.
- **Git & Release Safety:** Never commit directly to `main`, never force-push shared history, never revert unrelated owner changes, and never merge or deploy to production without explicit owner approval.
- **Honest Device / Live-Infra Reporting:** Never claim Playwright emulation or local mock auth satisfies physical iOS/iPadOS hardware testing or live Cloudflare Access verification; note manual checks clearly for the owner.
