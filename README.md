<img src="public/icon.svg" width="64" height="64" alt="">

# Alabaster Notes

*Every note, a fragrant offering.*

A private songbook for worship musicians: write, arrange and carry your charts, and keep playing even without a signal.

## Status

This is the first foundation slice (A1). The app opens offline, keeps itself saved on your device, and shows honestly what is and isn’t ready yet. Songs, setlists and sign-in arrive in later slices.

## Requirements

- Node.js 26 (see `.node-version`)
- pnpm 12.16.1 (pinned in `package.json`; `corepack enable` picks it up)

## Getting started

```sh
pnpm install
pnpm dev
```

`pnpm dev` runs without a service worker, so offline behavior needs a production build:

```sh
pnpm build
pnpm preview
```

## Checks

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | TypeScript across the app, worker, tests and config |
| `pnpm lint` | ESLint, with no warnings allowed |
| `pnpm format:check` | Prettier (Markdown is left as written) |
| `pnpm test` | Unit and component tests (Vitest) |
| `pnpm build` | Production build, then `scripts/verify-build.ts` |
| `pnpm test:e2e` | Builds A and B, then the Playwright offline suite (Chromium) |
| `pnpm verify` | Everything above, in order |

Before the first E2E run, install the browser with `pnpm exec playwright install chromium`.

## Project docs

- `PRD.md` — product requirements
- `AGENTS.md` — how work is planned, built and reviewed
- `COPY.md` — voice and every approved string
- `PLAN.md` — the approved plan for slice A1
