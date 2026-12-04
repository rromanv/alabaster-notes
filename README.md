<img src="public/icon.svg" width="64" height="64" alt="">

# Alabaster Notes

*Every note, a fragrant offering.*

A private, offline-first songbook for worship musicians. Write, arrange, and carry your chord charts across phone, tablet, and desktop without subscriptions or needing a signal.

## What works today (Slice A1)

Slice A1 builds the offline-ready application foundation:

- **Responsive shell:** Move between **Library**, **Drafts**, **Setlists**, and **Settings** on phone, tablet, or desktop, with keyboard navigation, a skip link, and light/dark appearance.
- **Offline launch without disruption:** Once the app files are verified on your device, Alabaster Notes opens offline—even after closing the browser—and stages updates quietly until every window is closed.
- **Honest readiness status:** **Settings** and library screens show plainly what is and isn’t saved on the device, never claiming **Ready offline** before both the app and your songbook are verified.

## What Slice A2 adds

Slice A2 builds the private server foundation that sign-in and sync will use. There is still nothing new to see in the app itself.

- **A private API:** a small Cloudflare Worker answers `/api/me` and `/api/libraries/:id` for signed-in, invited people only. It checks the Cloudflare Access sign-in on every request, confirms the person was invited and is active, and only ever returns their own songbook.
- **A cloud database:** Cloudflare D1 holds people, their sign-in links, and their songbooks. Its structure lives in committed, forward-only migrations.
- **Safe local development:** a test sign-in exists only on your own machine, and only when two local settings are both turned on. Deployed copies always require a real Cloudflare Access sign-in.

Live sign-in is not switched on yet. The owner sets up Cloudflare Access by following [`docs/cloudflare-access-setup.md`](docs/cloudflare-access-setup.md), and the app connects to the API in Slice A3. Songs, chord charts, setlists, backups, and sync arrive in later slices (A3–C3).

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

## Running the API locally

The API runs in Wrangler's local Workers runtime with a local database. It serves the last `pnpm build`, so build first:

```sh
pnpm build
pnpm db:migrate:local
pnpm db:seed:local
pnpm dev:api
```

`pnpm db:seed:local` adds made-up test people (for example `alice` and `bob`). `pnpm dev:api` turns on the local test sign-in, so you can act as one of them by sending a header:

```sh
curl -H 'X-Test-Identity: alice' http://localhost:8787/api/me
```

The test sign-in works only when `ENVIRONMENT=local` and `ALLOW_MOCK_AUTH=true` are both set, and only for requests to `localhost`. Neither setting is ever in `wrangler.json`, and `pnpm check:deploy-config` fails if anyone adds them.

## Checks

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Strict TypeScript across the app, service worker, tests, and config |
| `pnpm lint` | ESLint with zero warnings allowed |
| `pnpm format` | Format code with Prettier (Markdown stays as written) |
| `pnpm format:check` | Verify Prettier formatting |
| `pnpm test` | Unit, component, and Worker integration tests (Vitest). The Worker tests run the Wrangler-built API in the local Workers runtime against databases migrated by Wrangler |
| `pnpm build` | Production build, `scripts/verify-build.ts`, and a Wrangler dry-run bundle of the API |
| `pnpm test:e2e` | Builds three distinct production releases (A, B, and C) and runs the Playwright offline suite and the `wrangler dev` API suite in Chromium |
| `pnpm check:deploy-config` | Fails on any unsafe or unreviewed setting in `wrangler.json` or `bootstrap/wrangler.json` (also part of `pnpm test`) |
| `pnpm check:migrations` | Fails if the database schema and the committed migrations disagree (also part of `pnpm test`) |
| `pnpm verify` | Runs typecheck, lint, format check, unit/component tests, build, and E2E tests in order |

Before the first E2E run, install Chromium for Playwright:

```sh
pnpm exec playwright install chromium
```

## Project docs

- `PRD.md` — product requirements, acceptance criteria, and release roadmap
- `AGENTS.md` — engineering, security, local-data integrity, and delivery rules
- `COPY.md` — brand voice and approved UI strings
- `PLAN.md` — approved technical implementation plan for the current slice (A2)
- `docs/cloudflare-access-setup.md` — the owner's checklist for setting up Cloudflare Access and deploying (`[Human Gate] A2`)
