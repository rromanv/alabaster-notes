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

Slice A2 builds the private API and database foundation that sign-in and sync will use. Nothing changes in the app interface yet.

- **Private API:** A Cloudflare Worker answers `/api/me` and `/api/libraries/:id` for signed-in, invited accounts only. Every request verifies the Cloudflare Access sign-in, confirms the account is invited and active, and returns only that person's own songbook.
- **Cloud database:** Cloudflare D1 stores accounts, sign-in links, and songbook records, defined in committed, forward-only migrations.
- **Local-only test sign-in:** A test sign-in works only on your own machine (loopback) when two local settings are both turned on. Deployed Workers always require a real Cloudflare Access sign-in.

Live sign-in is not active yet. The owner sets up Cloudflare Access and deploys by following [`docs/cloudflare-access-setup.md`](docs/cloudflare-access-setup.md), and the app connects to the API in Slice A3. Songs, chord charts, setlists, backups, and sync arrive in upcoming slices (A3–C3).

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

`pnpm db:seed:local` adds local test accounts (such as `alice` and `bob`). `pnpm dev:api` enables the local test sign-in so you can send requests as one of them with a header:

```sh
curl -H 'X-Test-Identity: alice' http://localhost:8787/api/me
```

The test sign-in works only when `ENVIRONMENT=local` and `ALLOW_MOCK_AUTH=true` are both set, and only for local loopback requests (`localhost`, `127.0.0.1`, or `[::1]`). Neither `ENVIRONMENT=local` nor `ALLOW_MOCK_AUTH` belongs in `wrangler.json`, and `pnpm check:deploy-config` fails if either is added.

## Checks

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Strict TypeScript across the app, server API, shared code, service worker, tests, and config |
| `pnpm lint` | ESLint with zero warnings allowed |
| `pnpm format` | Format code with Prettier (Markdown stays as written) |
| `pnpm format:check` | Verify Prettier formatting |
| `pnpm test` | Unit, component, and Worker integration tests (Vitest); Worker tests run the Wrangler-built API in the local Workers runtime against Wrangler-migrated databases |
| `pnpm build` | Production build, `scripts/verify-build.ts`, and a Wrangler dry-run bundle of the API |
| `pnpm test:e2e` | Builds three distinct production releases (A, B, and C) and runs the Playwright offline suite and the `wrangler dev` API suite in Chromium |
| `pnpm check:deploy-config` | Fails on any unsafe or unreviewed setting in `wrangler.json` or `bootstrap/wrangler.json`, and on any migration that could remove or change existing data without a reviewed marker (also part of `pnpm test`) |
| `pnpm check:migrations` | Fails if the database schema and the committed migrations disagree (also part of `pnpm test`) |
| `pnpm verify` | Runs typecheck, lint, format check, tests (unit, component, and Worker), build, and E2E tests in order |

Migrations may only add to the schema or rebuild a table by copying every column. A migration that removes data on purpose (dropping or renaming a column, renaming or dropping a table, or a rebuild that leaves a column out) must say so in the same file with one line per removal, for example `-- reviewed-removal: libraries.legacy_name` or `-- reviewed-removal: old_table`. Each marker must be a `--` comment on a line of its own; the same text inside a string, a quoted name or a `/* */` comment does not count. A rebuild that changes a copied column's type, or whether it is the `INTEGER PRIMARY KEY`, needs `-- reviewed-change: table.column` the same way; that lets its values change but not the column disappear. Generated columns are refused for now: the data check compares their values, but the static check cannot yet follow their expressions through a rebuild. Rebuilding an `AUTOINCREMENT` table is refused too, because it would reset the ID sequence. `pnpm check:deploy-config` refuses the migration otherwise, and also refuses a marker that matches nothing.

Passing that check does not prove a migration is safe to deploy, so `pnpm test` also applies each migration with Wrangler to a seeded database and fails if any existing table, row or value changed, apart from those the markers name, or if the migration does not apply to the seeded data. Every migration in `drizzle/` needs a seed for the schema it builds, at `tests/fixtures/d1/upgrade-seed/<migration file name>`, so the next migration can be checked against it. The seed must put at least one row in every table and a non-NULL value in every column, since an empty table or an all-NULL column cannot show a loss.

Before the first E2E run, install Chromium for Playwright:

```sh
pnpm exec playwright install chromium
```

## Project docs

- `PRD.md` — product requirements, acceptance criteria, and release roadmap
- `AGENTS.md` — engineering, security, local-data integrity, and delivery rules
- `COPY.md` — brand voice and approved UI strings
- `PLAN.md` — approved technical implementation plan for the current slice (A2)
- `docs/cloudflare-access-setup.md` — owner's checklist for setting up Cloudflare Access and deploying (`[Human Gate] A2`)
