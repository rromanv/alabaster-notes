<img src="public/icon.svg" width="64" height="64" alt="">

# Alabaster Notes

*Every note, a fragrant offering.*

A private, offline-first songbook for worship musicians. Write, arrange, and carry your chord charts across phone, tablet, and desktop without subscriptions or needing a signal.

## What works today (Slice A1)

Slice A1 builds the offline-ready application foundation:

- **Responsive shell:** Move between **Library**, **Drafts**, **Setlists**, and **Settings** on phone, tablet, or desktop, with keyboard navigation, a skip link, and light/dark appearance.
- **Offline launch without disruption:** Once the app files are verified on your device, Alabaster Notes opens offline—even after closing the browser—and stages updates quietly until every window is closed.
- **Honest readiness status:** **Settings** and library screens show plainly what is and isn’t saved on the device, never claiming **Ready offline** before both the app and your songbook are verified.

Sign-in, cloud storage, songs, chord charts, setlists, backups, and sync arrive in upcoming slices (A2–C3).

## Requirements

- **Node.js 26** (`>=26` in `package.json`; see `.node-version`)
- **pnpm 12.16.1** (pinned via `packageManager` in `package.json`; `corepack enable` picks it up automatically)

## Getting started

```sh
pnpm install
pnpm dev
```

`pnpm dev` runs without a service worker. To test offline launch and readiness locally, run a production build and preview it:

```sh
pnpm build
pnpm preview
```

## Checks

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Strict TypeScript across the app, service worker, tests, and config |
| `pnpm lint` | ESLint with zero warnings allowed |
| `pnpm format` | Format code with Prettier (Markdown stays as written) |
| `pnpm format:check` | Verify Prettier formatting |
| `pnpm test` | Unit and component tests (Vitest) |
| `pnpm build` | Production build followed by `scripts/verify-build.ts` |
| `pnpm test:e2e` | Builds three distinct production releases (A, B, and C) and runs the Playwright offline suite in Chromium |
| `pnpm verify` | Runs typecheck, lint, format check, unit/component tests, build, and E2E tests in order |

Before the first E2E run, install Chromium for Playwright:

```sh
pnpm exec playwright install chromium
```

## Project docs

- `PRD.md` — product requirements, acceptance criteria, and release roadmap
- `AGENTS.md` — engineering, security, local-data integrity, and delivery rules
- `COPY.md` — brand voice and approved UI strings
- `PLAN.md` — approved technical implementation plan for Slice A1
