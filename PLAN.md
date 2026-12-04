# PLAN.md — Slice A2: API + D1 + auth

| Field | Value |
| --- | --- |
| Slice | A2 — API + D1 + auth (Milestone A, P0). One slice, one Draft PR. |
| Branch | `feat/a2-api-auth`, from `main` at `00886cf` (A1 and PR #2 merged) |
| Authority | `PRD.md` v1.2, `AGENTS.md`, `COPY.md`, Council skill. This plan edits none of them and deviates from none of them (§15 records how Round 1 conflicts were resolved by conforming). |
| Revision | 3. Round 1 reviewed rev 1 `498b227e…` (Sol 6, Neon 7, Opus 7); Round 2 reviewed rev 2 `1437ccf9…` (Sol 7, Neon 8, Opus 8); all REVISE. On 2026-12-03 the owner approved a third plan round and chose option (b) for first-link (§16). Dispositions are in §15 and §16. |
| Human Gate | **`[Human Gate] A2` — Pending.** Live Cloudflare Access, identity providers, allowlist and route protection are owner steps (§12). They do not block the code PR. |

## 1. Requirements covered

"Partial" means A2 builds the server side listed here and the named slice finishes it.

| ID | A2 delivers | Finished by |
| --- | --- | --- |
| AUTH-01 (partial) | Worker config that routes `/api*` and `/cdn-cgi*` to the Worker before static assets; ships with **no public endpoint** (`workers_dev: false`, `preview_urls: false`, no routes); a separate preview Worker; a config check that fails CI on any unsafe or inconsistent deploy config; a deny-all bootstrap Worker so the first upload of each name contains no app files or data; an owner checklist that attaches Access and checks it before the app is deployed | `[Human Gate] A2` (live protection) |
| AUTH-02 (partial) | A login alone never grants data: a verified email must match an owner-provisioned, active user | `[Human Gate] A2` (exact-email Access policy) |
| AUTH-03 | Every `/api/*` request: Access JWT validation (signature, `iss`, `aud`, `exp`, `nbf`, algorithm, token type), resolution to an active internal user, server-side library ownership. Client identity headers and IDs are never trusted. Mock auth only with `ENVIRONMENT=local` **and** `ALLOW_MOCK_AUTH=true`; every other flag state uses JWT validation | Full |
| AUTH-10 (partial) | `users` + `user_identities` with unique `(issuer, subject)` and at most one identity per user per issuer; a first verified login links only to a pre-provisioned active user with the same verified email, only on `GET /api/me` reached by the app itself, a typed URL or a top-level navigation (including the redirect back from Access sign-in); distinct accounts are never merged | A3 (device enrollment, client-side account isolation) |
| AUTH-11 (partial) | `users.status = 'disabled'` denies online access on the next request, including for already-linked users; owner scripts for disable, re-enable and unlink; owner revocation checks in the checklist | `[Human Gate] A2` |
| PRD §6.3 | Drizzle schema and the first committed D1 migration for `users`, `user_identities`, `libraries` | A3 (`devices`, the first content and change-log tables the snapshot needs), C3 (sync tables) |
| PRD §6.4 | Hono skeleton: `GET /api/me`, `GET /api/libraries/:libraryId`, JSON error envelope, stable codes, `no-store` | A3 (`/api/devices`, `/api/sync/snapshot`), C3 (`/api/sync/changes`, `/api/sync/push`) |
| PRD §6.6 | Access JWT checks, local-only mock auth rules, cross-site guard, no secrets in Git or the client, logs without tokens, emails or content | Full for A2's surface |
| PRD §8 | D1 failures (outage, quota) surface as retryable `503`, not `500` | C3 (client retry) |
| PRD §10 row 1 (partial) | Automated proof that production and preview reject mock headers and missing or invalid JWTs and enforce library ownership; mock auth works only with both local flags | Full for A2 |

PRD A2 exit criteria → tests (§10):

| Exit criterion | Covered by |
| --- | --- |
| Local Wrangler integration tests | §10.2 (Wrangler-built bundle in workerd via Miniflare, on a D1 that the Wrangler CLI migrated and seeded) and §10.3 (real `wrangler dev`, both environments) |
| Migration tests | §10.4 (Wrangler CLI apply/re-apply, constraint rejections) and §10.1 (immutability, drift) |
| Invalid/missing JWT and spoofed-header rejection in production and preview modes | §10.2 matrix, run with production bindings and with preview bindings read from `wrangler.json`, each with its own audience |
| Mock auth allowed only with both local flags | §10.1 truth table, §10.2 local suite, §10.3 |
| Cross-library access denied | §10.2, §10.3 |

**Not in A2:** device registration, `/api/devices`, snapshot or any sync route (A3, C3); client sign-in UI, auth-required UI, client error mapping (A3); outbox processing (C3); content tables (A3/C3). No UI strings change. Nothing from P1 or P2. No R2, KV, Durable Objects or paid services.

## 2. Architecture and files

One pnpm package. The Vite build (A1) is unchanged; Wrangler serves `dist/` as Workers Static Assets and runs the Hono Worker for the reserved paths.

**Why not `@cloudflare/vite-plugin`:** it rewrites the build pipeline that A1's integrity-hashed precache and `verify-build.ts` depend on. AGENTS.md allows "or equivalent Worker static-assets setup"; Wrangler `assets.directory` is that equivalent and leaves A1's bytes untouched (A1 handoff: no byte rewriting).

**Why not `ctx.access`:** Cloudflare documents that Workers with Static Assets run behind an internal router that does not pass `ctx.access` to the user Worker. AGENTS.md also requires explicit validation. The Worker validates `Cf-Access-Jwt-Assertion` itself, following Cloudflare's reference (`jose`). The `CF_Authorization` cookie is never read.

```
wrangler.json                      # plain JSON so tests and the config check parse it without a JSONC parser
drizzle.config.ts                  # drizzle-kit: dialect sqlite, schema src/server/db/schema.ts, out ./drizzle
drizzle/0000_<name>.sql            # generated, committed, forward-only
drizzle/meta/_journal.json, drizzle/meta/0000_snapshot.json   # generated; in .prettierignore
public/_headers                    # static-asset security headers (§7)
src/shared/                        # runtime-neutral: Zod + types only
  ids.ts                           # IdSchema (lowercase UUID)
  errors.ts                        # ERROR_CODES, status per code, ErrorEnvelopeSchema
  api/me.ts                        # MeResponseSchema
  api/library.ts                   # LibraryResponseSchema
src/server/
  index.ts                         # Worker entry: export default app
  app.ts                           # root Hono app: headers on every response, /api sub-app, /cdn-cgi and fallback 404, onError
  env.ts                           # Env binding types + parseServerConfig (Zod)
  http/errors.ts                   # ApiError, errorResponse(code) — always sets §7 API headers
  http/headers.ts                  # API response headers
  http/same-origin.ts              # cross-site guard (safe-method allowlist) + mayLink (§5.4)
  auth/access-jwt.ts               # verifyAccessJwt(token, keyGetter, config) → VerifiedIdentity
  auth/jwks.ts                     # Access key source: own fetch, Zod + importJWK validation, cache, cooldown, injectable clock
  auth/mock.ts                     # mockAuthActive(config, url); MOCK_ISSUER
  auth/resolve-user.ts             # identity → active user (lookup; first link)
  auth/middleware.ts               # requireUser: exactly one identity source
  authz/library.ts                 # requireOwnedLibrary(db, userId, libraryId)
  db/schema.ts                     # Drizzle tables (server-only)
  db/client.ts                     # drizzle(env.DB); D1 errors → ApiError(SERVICE_UNAVAILABLE)
  routes/me.ts, routes/libraries.ts
  log.ts                           # logEvent({ code, status, method, route }) — nothing else
scripts/
  user-admin.ts                    # prints reviewed SQL: provision | disable | enable | unlink (§12)
  check-deploy-config.ts           # exported checks over wrangler.json; also a CLI
  check-migrations.ts              # drift check (§10.1); also a CLI
tests/
  unit/server/*.test.ts            # Node: config truth table, schemas, JWT verifier, guards, user-admin SQL, deploy config, migrations
  worker/*.test.ts                 # new Vitest project "worker": Miniflare + Wrangler-built bundle + Wrangler-migrated D1
  worker/support/global-setup.ts   # one Wrangler dry-run build with an empty assets dir
  worker/support/harness.ts        # per-suite D1 (Wrangler CLI), Miniflare per env, JWKS stub, token factory
  fixtures/d1/seed-local.sql       # mock identities (local only; never a migration)
  fixtures/d1/migration-hashes.json
  fixtures/drizzle/                # drift-check fixtures (renamed column, added column, broken snapshot)
  e2e/api-local.spec.ts            # real `wrangler dev`
  e2e/support/wrangler-dev.ts
docs/cloudflare-access-setup.md    # [Human Gate] A2 owner checklist (§12)
bootstrap/index.ts, bootstrap/wrangler.json   # deny-all Worker for each name's first deploy (§4, §12 B)
```

**tsconfig projects (all strict, `noUncheckedIndexedAccess`, no `any`):**
- `tsconfig.shared.json` — `src/shared/**`, `lib: ["ES2023"]`, `types: []`. No DOM, Node or Workers globals, so a browser-only or server-only import fails to compile.
- `tsconfig.server.json` — `src/server/**`, `src/shared/**`, `lib: ["ES2023"]`, `types: ["@cloudflare/workers-types"]`.
- `tsconfig.server-test.json` — `tests/unit/server/**`, `tests/worker/**`, `src/server/**`, `src/shared/**`; `lib: ["ES2023"]`, `types: ["@cloudflare/workers-types", "node"]`, no DOM. `tsconfig.test.json` excludes `tests/unit/server/**` so Workers and DOM types never share a project.
- `tsconfig.node.json` gains `drizzle.config.ts` and the three new scripts.
- Root `tsconfig.json` references the new projects, so `pnpm typecheck` (`vue-tsc --build`) covers them.

**ESLint boundaries (`no-restricted-imports`; selectors live in `lint/restrictions.ts`):**
- `src/client/**`: existing bans stay (`drizzle-orm`, `drizzle-kit`, `hono`, `wrangler`, `cloudflare:*`, `src/server/**`); add `jose`, `miniflare`.
- `src/shared/**`: only `zod` and relative `src/shared` imports. Bans `vue*`, `pinia`, `dexie`, `workbox-*`, `hono`, `jose`, `drizzle-*`, `cloudflare:*`, `node:*`, `src/client/**`, `src/server/**`.
- `src/server/**`: bans `vue*`, `pinia`, `dexie`, `workbox-*`, `src/client/**`, `node:*`. `drizzle-orm` only in `src/server/db/**`, `src/server/auth/resolve-user.ts`, `src/server/authz/**`, `src/server/routes/**`.
- `src/server/**`: `no-console` except `src/server/log.ts`.
- `globalIgnores` gains `**/.wrangler/**`.
- `tests/unit/build/lint-restrictions.test.ts` gains fixture snippets proving each new boundary fires.

## 3. Tooling and dependencies

**Pin rule (A1):** each dependency pinned to the newest version published at least 24 hours before install; exact versions; `pnpm-lock.yaml` committed; `--frozen-lockfile` in CI. The PR lists the resolved set. Expected on 2026-12-03:

| Group | Package | Expected |
| --- | --- | --- |
| Runtime (Worker bundle) | hono | 4.13.23 |
| | jose | 6.2.19 |
| | drizzle-orm | 0.45.4 |
| Dev | wrangler | 4.170.0 (4.171.0 is under 24 h old) |
| | miniflare | the exact version wrangler 4.170.0 depends on (5.20261129.0-beta), so tests and `wrangler dev` share one workerd and one storage format |
| | drizzle-kit | 0.31.11 |
| | @cloudflare/workers-types | newest ≥ 24 h old |

- **No `@cloudflare/vitest-pool-workers`.** Its latest release (0.23.0) peers on `vitest ^4.1`; the repo pins Vitest 5.1.2 (A1). Downgrading Vitest would reopen A1 tooling.
- **Verified on 2026-12-03 in `/tmp` with the pinned versions** (Builder spike, and independently by Sol and Opus in Round 1):
  - `wrangler deploy --dry-run --assets <empty dir> --outdir <dir>` exits 0 without `dist/` and keeps `run_worker_first`.
  - The bundle runs in workerd through `new Miniflare({ ...convertV4MiniflareOptions({ workers: [{ modules, scriptPath, bindings, d1Databases, outboundService }] }), resourcePersistencePath: '<persist-to>/v3' })`, with the JWKS fetch intercepted and no network.
  - With `resourcePersistencePath` and the same `database_id` Wrangler used, Miniflare reads the D1 that `wrangler d1 migrations apply --local --persist-to` created (`d1_migrations` lists the file). `d1Persist`/`defaultPersistRoot` are silently ignored by this Miniflare, so the harness asserts the ledger after start-up (§10.2).
  - `wrangler dev` sends `/api` and `/api/*` to the Worker (JSON, never `index.html`) and applies `_headers` to assets.
- **`allowBuilds`:** only packages whose install scripts are needed (expected: `esbuild`, `workerd`), each with a reason comment in `pnpm-workspace.yaml`.
- **`compatibility_date`:** the newest date the pinned workerd supports, no later. No `nodejs_compat`.
- **Scripts:**
  - `build`: `vite build && node scripts/verify-build.ts dist && wrangler deploy --dry-run --outdir .wrangler/build` — proves the Worker bundles with the real assets; no Cloudflare login needed.
  - `dev:api`: `wrangler dev --local --var ENVIRONMENT:local --var ALLOW_MOCK_AUTH:true --var ACCESS_TEAM_DOMAIN:https://alabaster-local.cloudflareaccess.com --var ACCESS_AUD:<64 zeros>`. Local only; needs `pnpm build` first so `dist/` exists (README says so). The Access values are syntactically valid placeholders, so requests without a mock header get 401.
  - `db:migrate:local`, `db:seed:local`: `wrangler d1 migrations apply DB --local`, `wrangler d1 execute DB --local --file tests/fixtures/d1/seed-local.sql`.
  - `db:generate`: `drizzle-kit generate`.
  - `check:deploy-config`, `check:migrations`: the two scripts as CLIs (also run inside `pnpm test`).
  - `typecheck`, `lint`, `format:check`, `test`, `test:e2e`, `verify` keep their A1 meaning; `test` now also runs the `worker` project and does not need `dist/`.
- **CI** (`.github/workflows/ci.yml`) keeps its order; no deploy step, no Cloudflare credentials.
- `.gitignore` gains `.wrangler` and `.dev.vars.*`. `.prettierignore` gains `.wrangler` and `drizzle/meta` (generated with `JSON.stringify(…, null, 2)`).

## 4. Configuration (`wrangler.json`)

```json
{
  "name": "alabaster-notes",
  "main": "src/server/index.ts",
  "compatibility_date": "<pinned>",
  "workers_dev": false,
  "preview_urls": false,
  "observability": { "enabled": false },
  "assets": {
    "directory": "./dist",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api", "/api/*", "/cdn-cgi", "/cdn-cgi/*"]
  },
  "vars": { "ENVIRONMENT": "production", "ACCESS_TEAM_DOMAIN": "", "ACCESS_AUD": "" },
  "d1_databases": [{ "binding": "DB", "database_name": "alabaster-notes", "database_id": "00000000-0000-0000-0000-000000000000", "migrations_dir": "drizzle" }],
  "env": {
    "preview": {
      "name": "alabaster-notes-preview",
      "workers_dev": false,
      "preview_urls": false,
      "vars": { "ENVIRONMENT": "preview", "ACCESS_TEAM_DOMAIN": "", "ACCESS_AUD": "" },
      "d1_databases": [{ "binding": "DB", "database_name": "alabaster-notes-preview", "database_id": "00000000-0000-0000-0000-000000000001", "migrations_dir": "drizzle" }]
    }
  }
}
```

- **No public endpoint as committed.** `workers_dev: false`, `preview_urls: false` and no routes mean a deploy of this config creates the Worker but no reachable hostname. The owner turns `workers_dev` on only after Access protects the Worker (§12), in a separate reviewed PR after this one merges. Because Wrangler uploads a Worker before it applies hostname settings, the very first deploy of each name uses the deny-all bootstrap Worker below, never the app (Round 2, Sol).
- `"observability": { "enabled": false }` is explicit (Cloudflare enables Workers Logs by default for new Workers; logs would record URLs and headers). `env.preview` inherits it; the check requires it in both environments.
- `ACCESS_TEAM_DOMAIN` and `ACCESS_AUD` are not secrets. They ship empty; empty fails closed (§5.1).
- The two placeholder `database_id`s are distinct so local storage for the two environments never collides, and tests bind each environment to its own ID (§10.2).
- `ALLOW_MOCK_AUTH` appears nowhere. `ENVIRONMENT` is `production` at the top level and `preview` in `env.preview`; there is no other env.
- `run_worker_first` matches A1's `RESERVED` (`/^\/(?:api|cdn-cgi)(?:\/|$)/`), so none of these paths can ever receive the SPA `index.html`. On Cloudflare the edge answers `/cdn-cgi/access/*` before the Worker.

**Bootstrap Worker (`bootstrap/index.ts`, `bootstrap/wrangler.json`).** Used only for the first deploy of each Worker name (§12 B). It has the same two names, `workers_dev: true`, `preview_urls: false`, observability off, **no assets and no bindings**, and answers every request with `403`, `Cache-Control: no-store` and the body `Not available.`. It holds nothing worth protecting, so its brief public window before Access is attached exposes nothing. Its own unit test proves it returns that response for every method and path. `tsconfig.server.json` and the lint rules cover it.

**`scripts/check-deploy-config.ts`** (pure functions, unit-tested, also a CLI) checks `wrangler.json` **and** `bootstrap/wrangler.json` in two layers.

*Layer 1 — exact keys in the raw file* (anything not listed fails, so `previews`, `access`, `routes`, `route`, `keep_vars`, `logpush`, `logfwdr`, `tail_consumers`, `streaming_tail_consumers`, `triggers`, other bindings and other envs cannot appear unreviewed):
- `wrangler.json` top level: exactly `name`, `main`, `compatibility_date`, `workers_dev`, `preview_urls`, `assets`, `observability`, `vars`, `d1_databases`, `env`. `env`: exactly `preview`. `env.preview`: exactly `name`, `workers_dev`, `preview_urls`, `vars`, `d1_databases`.
- `assets`: exactly `directory`, `not_found_handling`, `run_worker_first`. `observability`: exactly `{ "enabled": false }`. Each `vars`: exactly `ENVIRONMENT`, `ACCESS_TEAM_DOMAIN`, `ACCESS_AUD`. Each `d1_databases`: one entry with exactly `binding`, `database_name`, `database_id`, `migrations_dir`.
- `bootstrap/wrangler.json` (§12 B): exactly `name`, `main`, `compatibility_date`, `workers_dev`, `preview_urls`, `observability`, `env`, with `env.preview` exactly `name`. No `assets`, `vars` or bindings of any kind.

*Layer 2 — values in each environment's effective config*, read with Wrangler's own `unstable_readConfig({ config, env })` so inheritance is Wrangler's, not re-implemented (a Wrangler upgrade that changes this export fails the test loudly):
- **Identity:** names are exactly `alabaster-notes` (top level) and `alabaster-notes-preview` (preview), in both files; `main` resolves (Wrangler returns an absolute path) to `<repo>/src/server/index.ts` (`<repo>/bootstrap/index.ts` for the bootstrap file) in both environments.
- **Vars:** `ENVIRONMENT` is `production` / `preview`; a non-empty `ACCESS_TEAM_DOMAIN` matches `^https://[a-z0-9-]+\.cloudflareaccess\.com$`; a non-empty `ACCESS_AUD` matches `^[0-9a-f]{64}$`; the two environments' non-empty AUDs differ.
- **Exposure:** `preview_urls` is `false`; in `wrangler.json`, `workers_dev` is `false` whenever that environment's `ACCESS_TEAM_DOMAIN` or `ACCESS_AUD` is empty (the bootstrap Worker is exempt because it has no assets and no bindings, which Layer 1 enforces); no routes; observability disabled.
- **Routing:** `run_worker_first` is exactly `["/api", "/api/*", "/cdn-cgi", "/cdn-cgi/*"]` (so `!` rules fail) and `not_found_handling` is `single-page-application`, in both environments.
- **D1:** binding `DB`, `migrations_dir: "drizzle"`; the environments share neither `database_name` nor `database_id`.
- **Migrations:** no `drizzle/*.sql` contains the mock issuer; `UPDATE` and `DELETE FROM` statements fail; an `INSERT` fails unless it is drizzle-kit's table-rebuild form ``INSERT INTO `__new_<t>`(<cols>) SELECT <cols> FROM `<t>`;`` (so literal rows never ship). `ON DELETE RESTRICT` is not a statement and passes.

## 5. Authentication

### 5.1 Server config (`env.ts`)

`parseServerConfig(env)` runs per request and returns either `{ ok: true, access: { teamDomain, aud }, mockAuth }` or `{ ok: false }`.

- **Misconfigured (`ok: false`) only when real JWT validation cannot run:** `ACCESS_TEAM_DOMAIN` fails `^https://[a-z0-9-]+\.cloudflareaccess\.com$` or `ACCESS_AUD` fails `^[0-9a-f]{64}$` (including the committed empty defaults). Then every `/api/*` response is `500 SERVER_MISCONFIGURED`; nothing is ever allowed.
- **`mockAuth` is `true` only when `ENVIRONMENT === 'local'` and `ALLOW_MOCK_AUTH === 'true'`** (exact strings). Every other state — either value missing, empty, `false`, `TRUE`, `1`, `Local`, `production`, `preview`, or anything unexpected — gives `mockAuth: false`, and the request uses JWT validation (PRD §6.6, AGENTS.md Auth 2). A remote config carrying the flag is caught by `check-deploy-config` in CI, not by a runtime outage.
- `ENVIRONMENT` has no other runtime effect.

### 5.2 Choosing the identity source (`auth/middleware.ts`)

Exactly one source per request:
1. **Mock**, only if `mockAuth` **and** the request URL hostname is exactly `localhost`, `127.0.0.1` or `[::1]` **and** an `X-Test-Identity` header is present. The hostname check only narrows: requests at Cloudflare's edge carry the routed hostname, so a mis-deployed flag still cannot reach the mock path. It never enables anything by itself.
2. **Otherwise, Access JWT.** `X-Test-Identity`, `Cf-Access-Authenticated-User-Email` and every other identity-looking header are ignored. Tests prove these headers alone get `401`, and a valid JWT for user A plus a header naming user B acts as A.

### 5.3 Access JWT (`auth/access-jwt.ts`, `auth/jwks.ts`)

- Token from `Cf-Access-Jwt-Assertion` only. Missing, empty, or longer than 8 KiB → `401 AUTH_REQUIRED`.
- `jwtVerify(token, keyGetter, { issuer: teamDomain, audience: aud, algorithms: ['RS256'], requiredClaims: ['exp', 'iat', 'nbf', 'sub', 'email'], clockTolerance: 30 })`.
- Then a Zod check of the payload, matching the documented Access identity token exactly:
  - `aud` is an **array** containing the AUD tag (a scalar `aud` is rejected even if it matches);
  - `type === 'app'` (`org` rejected);
  - `sub` a non-empty string ≤ 255 chars (service tokens carry `sub: ""` → rejected);
  - `email` a valid address ≤ 254 chars, normalized with `trim().toLowerCase()`.
- **Keys (`auth/jwks.ts`, own fetch and cache; jose only verifies).** `createKeySource({ teamDomain, fetch, now })`:
  - fetches `new URL('/cdn-cgi/access/certs', teamDomain)` with a 5 s timeout, requires status 200 and a JSON body;
  - validates it with Zod: `keys` is a non-empty array, and every entry used is `kty: 'RSA'`, a non-empty `kid`, base64url `n` and `e`, `alg` absent or `RS256`, `use` absent or `sig`. Each usable entry is imported with `importJWK(…, 'RS256')`. A set with no usable key, or an import failure, is **malformed key material**;
  - builds a jose `createLocalJWKSet` from the usable keys and caches it per isolate, keyed by team domain, for 10 minutes;
  - on an unknown `kid` with a cached set: refetches at most once per 30 s cooldown (measured with the injected `now`), so a burst of bad tokens cannot hammer Access. Within the cooldown, an unknown `kid` is `401` with no fetch.
  `kid` matching handles rotation: Access publishes the current and previous key, and previous keys stay valid 7 days.
- **Classification** (the key source reports which stage failed, so nothing is guessed from error class names):
  - fetch failure, timeout, non-200, non-JSON, a body that is not a key set, or malformed key material, whenever no usable cached set can answer → `503 AUTH_UNAVAILABLE` with `Retry-After: 30`;
  - an unknown `kid` in a healthy set (after any allowed refetch), and every signature or claim failure → `401 AUTH_REQUIRED`.
- Nothing about the token, its claims or the email is logged.

### 5.4 Resolving the user (`auth/resolve-user.ts`)

Input: `{ issuer, subject, email }` (JWT) or `{ issuer: MOCK_ISSUER, subject }` (mock). `MOCK_ISSUER = 'urn:alabaster:local-mock'` can never equal a validated `https://…cloudflareaccess.com` issuer, so neither path can reach the other's identities.

1. **Linked identity.** Look up `user_identities` by `(issuer, subject)` joined to `users`. If found:
   - `users.status` must be `active`, else `403 ACCESS_DENIED`;
   - on the JWT path, `users.email` must equal the verified email, else `403 ACCESS_DENIED` (log `IDENTITY_CONFLICT`). A mismatched or stale row never overrides the verified email.
   - Otherwise authenticated.
2. **Mock path stops here.** Unknown mock subject → `401 AUTH_REQUIRED`. The mock path never creates, links or updates rows.
3. **JWT path, not linked.** Linking is allowed **only** for `GET` (not `HEAD`) `/api/me` where `mayLink(request)` holds (`http/same-origin.ts`):
   - if an `Origin` header is present, it must equal the request URL's origin; and
   - `Sec-Fetch-Site` is `same-origin` (the app's own `fetch`, A3) or `none` (typed URL, bookmark), **or** the request is a top-level navigation: `Sec-Fetch-Mode: navigate` **and** `Sec-Fetch-Dest: document`, from any site. This covers the redirect back from Access sign-in, which arrives as `cross-site` (Round 2, reproduced in Chromium by Opus);
   - with no `Sec-Fetch-*` headers at all (non-browser clients such as `curl`), linking is allowed when `Origin` is absent.
   Cross-site or same-site subresource and `fetch` requests (`Sec-Fetch-Dest` `image`, `script`, `empty`, `iframe`, …) are refused. Every refused request with an unlinked identity gets `403 ACCESS_DENIED` and writes nothing. A3's bootstrap calls `/api/me` first.
   **Why navigations may write (owner decision, §16):** the link binds only the caller's own Access-verified `(issuer, subject)` to the active user the owner provisioned for that same verified email. A cross-site trigger therefore cannot choose, change or merge an identity; it can only do what the user's own first visit does. Embedded and scripted cross-site requests stay refused as defense in depth.
4. **Link (one statement, race-safe):**
   ```sql
   INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at)
   SELECT ?, u.id, ?, ?, ?, ? FROM users u
   WHERE u.email = ? AND u.status = 'active'
     AND NOT EXISTS (SELECT 1 FROM user_identities i WHERE i.user_id = u.id AND i.issuer = ?)
   ON CONFLICT DO NOTHING
   ```
   Untargeted `ON CONFLICT DO NOTHING` absorbs a lost race on either unique index. Then re-read by `(issuer, subject)` and apply step 1. If no row exists, decide the reason with one read, for logs only: no active user with that email → not provisioned; a different identity already exists for the user and issuer → `IDENTITY_CONFLICT`. Both answer `403 ACCESS_DENIED`.
5. Not-provisioned, disabled and conflicting users get the same code and message, so the response does not reveal which emails exist.

Access issues one `sub` per email per account, so Google, passkey and OTP logins for the same email resolve to the same identity and the same user. A `sub` that changes (user removed and re-added in Zero Trust) is a conflict the owner clears with `user-admin unlink` (§12); it is never merged silently.

### 5.5 Library ownership (`authz/library.ts`)

`requireOwnedLibrary(db, userId, libraryId)`:
- `libraryId` parsed with the shared `IdSchema`; malformed → `400 VALIDATION_FAILED`.
- `SELECT … FROM libraries WHERE id = ? AND owner_user_id = ? AND deleted_at IS NULL`. No row → `404 LIBRARY_NOT_FOUND`, identical for "does not exist", "deleted" and "belongs to someone else".
- The user ID always comes from §5.4, never from the request.

## 6. API

**Root app (`app.ts`):**
1. Root `app.use('*')`: §7 API headers on every Worker response, whatever the path. `errorResponse` also sets them, so errors thrown before or outside middleware still carry them.
2. `/api` sub-app (below).
3. `/cdn-cgi`, `/cdn-cgi/*` and any other path that reaches the Worker → `404 NOT_FOUND` JSON with the API headers, never `index.html`. (On Cloudflare the edge answers `/cdn-cgi/access/*` first; this is what the Worker returns if anything else arrives.)
4. `onError` → `500 INTERNAL_ERROR`, logged as a code only; no stack or message in the response.

**`/api` sub-app, in order:**
1. Config parse → `500 SERVER_MISCONFIGURED` if not ok.
2. Cross-site guard (`http/same-origin.ts`): methods other than `GET`, `HEAD` and `OPTIONS` require `Sec-Fetch-Site: same-origin`, and when an `Origin` header is present it must equal the request URL's origin; with `Sec-Fetch-Site` absent, `Origin` must be present and equal. Otherwise `403 CROSS_SITE_REQUEST`. A2 has no mutation routes; the guard is in place for A3/C3 and tested now (PRD §6.6).
3. `requireUser` (§5.2–5.4) → `c.var.user = { id, email }`.
4. Routes; unknown `/api/*` → `404 NOT_FOUND`.

Unauthenticated requests to unknown `/api/*` paths get `401`, not `404`, so the route map is not exposed.

**Routes**

| Route | Response (validated against shared Zod in tests) |
| --- | --- |
| `GET /api/me` | `200 { user: { id, email }, libraries: [{ id, name }] }` — only the user's own libraries, not deleted, ordered by `created_at`, at most 100. The only route that may link an identity (§5.4). |
| `GET /api/libraries/:libraryId` | `200 { library: { id, name, createdAt } }` after `requireOwnedLibrary` |

`/api/libraries/:libraryId` is not in PRD §6.4's outline. It is the smallest real route that exercises server-side ownership end to end, and A3's snapshot reuses `requireOwnedLibrary` (Round 1: all three reviewers accepted it).

**D1 failures (`db/client.ts`):** every D1 call goes through one wrapper. A thrown D1 error (outage, quota, timeout) becomes `503 SERVICE_UNAVAILABLE` with `Retry-After: 30`, logged as `D1_ERROR`. The link statement cannot raise a constraint error (§5.4), so constraint errors never masquerade as outages in A2.

**Error envelope and codes** (`src/shared/errors.ts`): `{"error":{"code":"…","message":"…"}}`. Messages are short, plain English and for logs and developers; the client will map codes to `COPY.md` strings in A3 and never show raw messages.

| Code | Status | Meaning |
| --- | --- | --- |
| `AUTH_REQUIRED` | 401 | Missing, invalid or expired Access token; unknown mock identity |
| `ACCESS_DENIED` | 403 | Verified identity but no active provisioned user, not yet linked outside `/api/me`, or an identity conflict |
| `CROSS_SITE_REQUEST` | 403 | Unsafe method from another site |
| `VALIDATION_FAILED` | 400 | Malformed path or query parameter |
| `NOT_FOUND` | 404 | Unknown route (after authentication), or a non-API path that reached the Worker |
| `LIBRARY_NOT_FOUND` | 404 | Library missing, deleted or not owned |
| `AUTH_UNAVAILABLE` | 503 | Access signing keys unreachable or unreadable; `Retry-After` set |
| `SERVICE_UNAVAILABLE` | 503 | Database unavailable or over quota; `Retry-After` set |
| `SERVER_MISCONFIGURED` | 500 | Access settings missing or invalid; fails closed |
| `INTERNAL_ERROR` | 500 | Unexpected error |

`IDENTITY_CONFLICT` and `D1_ERROR` are log codes only.

## 7. Response headers

- **Every Worker response:** `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Cross-Origin-Resource-Policy: same-origin`. No `Set-Cookie`.
- **Static assets (`public/_headers`, A1 handoff):** `/*` gets `Content-Security-Policy` = A1's `CONTENT_SECURITY_POLICY` plus `; frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`. The meta CSP from A1 stays (defense in depth; meta cannot express `frame-ancestors`). `_headers` sets no `Cache-Control`, so A1's caching is unchanged.
- `verify-build.ts` adds `_headers` to `NOT_PRECACHED` and fails unless the file has exactly one `/*` block with exactly those three headers and values, and no `Cache-Control`. The service worker never precaches `_headers`.

## 8. Data model and migrations

`src/server/db/schema.ts` (Drizzle, SQLite dialect). IDs are lowercase UUIDs from `crypto.randomUUID()`. Timestamps are integer milliseconds. Every column is `NOT NULL` unless stated.

| Table | Columns | Constraints and indexes |
| --- | --- | --- |
| `users` | `id` PK, `email`, `status` default `'active'`, `created_at`, `updated_at` | unique `email`; `CHECK (status IN ('active','disabled'))`; `CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 254)` |
| `user_identities` | `id` PK, `user_id` FK → `users.id` `ON DELETE RESTRICT`, `issuer`, `subject`, `email` (as verified when linked), `created_at` | unique `(issuer, subject)`; unique `(user_id, issuer)`; `CHECK (length(issuer) > 0 AND length(subject) BETWEEN 1 AND 255)` |
| `libraries` | `id` PK, `owner_user_id` FK → `users.id` `ON DELETE RESTRICT`, `name`, `created_at`, `updated_at`, `deleted_at` **nullable** | index `(owner_user_id, deleted_at)`; `CHECK (length(name) BETWEEN 1 AND 120)` |

- No per-request writes (no `last_seen_at`), to stay inside D1 free-tier write limits. The only A2 write is the one-time identity link.
- `drizzle-kit generate` writes `drizzle/0000_*.sql` plus `drizzle/meta/*`. Wrangler applies only the `.sql` files in `migrations_dir` and records them in `d1_migrations`. Committed migrations are never edited; changes are new numbered files. No `drizzle-kit push`.
- `tests/fixtures/d1/migration-hashes.json` records the SHA-256 of every committed migration (§10.1).
- `tests/fixtures/d1/seed-local.sql` (never in `drizzle/`) seeds, all with `MOCK_ISSUER` identities: `alice` and `bob`, each with one library; `carol`, `status = 'disabled'`, with a library. It also seeds active users with a library and **no** identity, one per stateful JWT case so no case depends on another's leftovers: `dave` (first link, reuse, cross-site cases), `erin` (identical concurrent first logins), `frank` (competing subjects), `grace` (no-link refusals), `heidi` (disabled after linking), `ivan` (email mismatch). Finally `judy`, active with a library, is **pre-linked** to the test Access issuer (`https://alabaster-test.cloudflareaccess.com`, subject `judy-sub`) for cases that need an already-linked JWT user (header spoofing, ownership). The test issuer appears only in this fixture, never in `drizzle/`. All seed emails use `@example.test`.

## 9. Logging and privacy

- `log.ts` writes one JSON line per handled error: `{ code, status, method, route }`, where `route` is the matched pattern (`/api/libraries/:libraryId`) or `unmatched`, never the raw URL. No tokens, claims, emails, IDs, headers or bodies.
- `console` is banned elsewhere in `src/server`.
- No analytics or telemetry: `wrangler.json` sets `observability.enabled: false` explicitly, and `check-deploy-config` requires it and bans `logpush`, `logfwdr`, `tail_consumers` and `streaming_tail_consumers` (§4). The owner confirms Observability shows disabled in the dashboard (§12).

## 10. Tests

### 10.1 Unit (Vitest `node` project; server tests typed by `tsconfig.server-test.json`)

- **Config truth table** (`parseServerConfig`): `ENVIRONMENT` ∈ {`local`, `production`, `preview`, `LOCAL`, `dev`, empty, absent} × `ALLOW_MOCK_AUTH` ∈ {`true`, `TRUE`, `1`, `false`, empty, absent} × Access vars {valid, empty, malformed}. Expected: `ok: false` exactly when Access vars are empty or malformed; `mockAuth: true` exactly for `local` + `true` with valid Access vars; every other cell `mockAuth: false` with JWT validation.
- **Mock hostname gate:** `localhost`, `127.0.0.1`, `[::1]` pass; `alabaster-notes.example.workers.dev`, `localhost.evil.test`, `127.0.0.1.nip.io`, `LOCALHOST.` do not.
- **JWT verifier** (jose local keys): valid token; wrong signature; wrong `iss`; wrong `aud`; scalar `aud` equal to the tag (rejected); missing `nbf` (rejected); `nbf` in the future; expired beyond tolerance; missing `exp`/`sub`/`email`; `alg: none`; HS256 signed with the public key bytes; `type: 'org'`; service-token payload; oversize token; uppercase email normalized.
- **Key source** (`createKeySource` with a stub `fetch` and an injected clock; no real waiting):
  - unavailable (→ 503): timeout, network error, non-200, non-JSON, `{"keys":"x"}`, `{"keys":[]}`, `{"keys":[{}]}`, an RSA entry missing `n`, a `kty: "EC"`-only set, an `alg: "HS256"`-only set, and an entry whose `n` fails `importJWK`;
  - a set mixing one unusable and one usable entry still verifies tokens for the usable `kid`;
  - healthy set, unknown `kid`, within the 30 s cooldown → `AUTH_REQUIRED` with **zero** extra fetches; after advancing the clock past the cooldown → exactly one refetch; if the stub now publishes that `kid`, the token verifies (rotation); a burst of 50 unknown-`kid` tokens inside one cooldown causes at most one fetch;
  - cache expiry after 10 minutes refetches; a refetch failure while no usable cached key can answer → unavailable.
- **Shared schemas:** good and bad shapes for every schema; every `ERROR_CODES` entry has a status.
- **Cross-site guard:** each method × `Sec-Fetch-Site` {same-origin, same-site, cross-site, none, absent} × `Origin` {match, mismatch, `null`, absent}. `mayLink` (§5.4): passes for `Sec-Fetch-Site` same-origin or none; for cross-site or same-site **with** `Sec-Fetch-Mode: navigate` + `Sec-Fetch-Dest: document`; and with no `Sec-Fetch-*` and no `Origin`. Fails for cross-site or same-site with `Sec-Fetch-Dest` `image`, `script`, `iframe` or `empty`, for `Sec-Fetch-Mode: cors` or `no-cors`, for any mismatched `Origin` (including with navigate/document), and for `HEAD`.
- **Deploy config:** the committed `wrangler.json` and `bootstrap/wrangler.json` pass; one mutated copy per rule in §4 fails with that rule's message, including: `env.preview.name` set to `alabaster-notes`; `env.preview.main` overridden; a `previews` block with `vars.ALLOW_MOCK_AUTH`; `access` at top level and in `env.preview`; `logfwdr`, `tail_consumers`, `streaming_tail_consumers`, `logpush`, `keep_vars`, `routes`; `observability` missing or enabled; a negated `run_worker_first` rule; `remote: true`; shared AUDs; `workers_dev: true` with empty Access values; any key, var or binding added to the bootstrap config. Migration rule fixtures: a literal `INSERT INTO users VALUES …`, an `UPDATE`, a `DELETE FROM` and the mock issuer fail; drizzle-kit's `INSERT INTO \`__new_users\`(…) SELECT … FROM \`users\`;` rebuild and `ON DELETE RESTRICT` pass.
- **Bootstrap Worker:** every method on `/`, `/api/me`, `/assets/x.js` and `/cdn-cgi/x` returns `403`, `no-store`, body `Not available.`.
- **Migrations:**
  - Hash manifest: fails if a recorded file changes or disappears, a migration lacks a recorded hash, or `_journal.json` and the `.sql` files disagree.
  - Drift (`scripts/check-migrations.ts`): copies `drizzle/` and the schema into a fresh gitignored scratch directory **inside the repo** (`.wrangler/drift/<run>/`, so `drizzle-kit` and `drizzle-orm` resolve from the project's `node_modules`), runs the pinned `drizzle-kit generate` there with a relative `out`, non-interactively, and passes only when the exit code is 0, the output contains drizzle-kit's explicit no-change message (`No schema changes, nothing to migrate`), and no file was added or changed. Any other output fails. A positive control (the committed schema, unchanged) must pass; fixture schemas must fail for an added column, a renamed column (drizzle-kit prints a stack trace and still exits 0 without a TTY) and a corrupted snapshot.
- **`user-admin.ts`:** each subcommand's SQL for valid input (fresh UUIDs, lowercase email, doubled single quotes, one transaction-safe statement group); rejects invalid emails, control characters, names over 120 chars, and unknown subcommands.

### 10.2 Worker integration (Vitest project `worker`, workerd)

**Harness:**
- `global-setup.ts` creates an empty `.wrangler/test-assets/` and runs `wrangler deploy --dry-run --assets .wrangler/test-assets --outdir .wrangler/test-build` once (no `dist/` needed; CI runs `pnpm test` before `pnpm build`).
- Per suite, a fresh temporary `persist-to` directory; the Wrangler CLI runs `wrangler d1 migrations apply DB --local --persist-to <dir>` and then `wrangler d1 execute DB --local --persist-to <dir> --file tests/fixtures/d1/seed-local.sql`, with `--env preview` for preview suites and no `--env` for production and local suites.
- Miniflare (Wrangler's version) loads the bundle with `resourcePersistencePath: <dir>/v3`, `d1Databases: { DB: <that environment's database_id from wrangler.json> }`, and `compatibility_date` and `vars` from the chosen environment in `wrangler.json`. Tests override only `ACCESS_TEAM_DOMAIN` (`https://alabaster-test.cloudflareaccess.com`), `ACCESS_AUD` (one 64-hex value for production, a different one for preview), and, in local suites, `ENVIRONMENT`/`ALLOW_MOCK_AUTH`.
- **Before any test**, the harness asserts through the D1 binding that `d1_migrations` lists every committed migration and that the seed users exist. A silently ignored persistence option fails the suite instead of testing an empty database.
- **Stateful cases** each use their own seed user (§8) and first assert that user's expected identity-row count (zero for every first-link case), then assert status, `user.id` and the row count afterwards. No case relies on another case having run.
- `outboundService` answers only `https://alabaster-test.cloudflareaccess.com/cdn-cgi/access/certs` with the test key set (current and previous key) and counts fetches. Any other outbound request fails the test. Switches simulate an outage and malformed key material. Each key-behavior case starts a fresh Miniflare instance, so the per-isolate cache starts cold. (Timed cooldown and rotation run in §10.1 with an injected clock; workerd uses a real clock.)
- A token factory signs Access-shaped tokens with the test keys, an unrelated key for forgery, and each environment's audience.

**Matrix, run with production bindings and again with preview bindings:**
1. No token, malformed token, forged signature, wrong `iss`, wrong `aud`, the **other environment's** audience, scalar `aud`, expired, `nbf` future, missing `nbf`, `alg: none`, `type: 'org'`, service token → 401.
2. `X-Test-Identity: alice` alone → 401. `Cf-Access-Authenticated-User-Email: alice@…` alone → 401. Valid JWT for judy + `X-Test-Identity: alice` → `/api/me` returns judy.
3. Mock never active with the environment's own `wrangler.json` vars. Adding `ALLOW_MOCK_AUTH=true` to the production or preview bindings, or `ENVIRONMENT=local` without the flag, still leaves mock off: `X-Test-Identity` → 401, and a valid JWT for judy → 200.
4. **First link (dave):** zero rows → valid JWT on `GET /api/me` with `Sec-Fetch-Site: cross-site`, `Sec-Fetch-Mode: navigate`, `Sec-Fetch-Dest: document` (the shape of the Access sign-in redirect) → 200, one row; the next request (any `Sec-Fetch-*`, including a cross-site `fetch`) reuses it without writing.
   **Identical concurrent first logins (erin):** zero rows → two concurrent `GET /api/me` with the same `sub` → both 200 with the same `user.id`, one row.
5. **Refused links (grace):** zero rows → each of: a first request to `/api/libraries/:id`; `HEAD /api/me`; `GET /api/me` cross-site with `Sec-Fetch-Mode: cors` / `Sec-Fetch-Dest: empty`; cross-site with `Sec-Fetch-Dest: image`; a navigate/document request with a mismatched `Origin` → 403, still zero rows after all of them. Then a same-origin `GET /api/me` → 200 and one row (the refusals did not poison later linking).
6. **Competing subjects (frank):** zero rows → two concurrent first requests with different `sub`s → exactly one 200 and one 403, one row, no 500.
7. Unprovisioned email → 403; disabled `carol` (by email) → 403; identical bodies.
8. **Disabled after linking (heidi):** link heidi, set `status = 'disabled'` through the binding → next request 403; set `active` → 200.
9. **Email mismatch (ivan):** link ivan, change his `users.email` through the binding → the same token → 403, no new row.
10. **Ownership (judy):** her library 200; alice's library 404 `LIBRARY_NOT_FOUND`; a deleted library of hers 404; random UUID 404; malformed ID 400; `/api/me` lists only her libraries.
11. **Keys (fresh instance each):** cold-cache outage → 503 `AUTH_UNAVAILABLE` with `Retry-After`, then recovery → 200; `{"keys":[{}]}` and an RSA entry with broken `n` → 503; a set holding the current and previous keys verifies tokens signed by either with exactly one fetch; a token with an unknown `kid` right after warm-up (inside the cooldown) → 401 and no second fetch.
12. **D1 failure:** covered in §10.1 (Miniflare cannot substitute a failing D1 binding without faking its type): the `db/client.ts` wrapper, given a fake `D1Database` whose `prepare(…).all/first/run` reject, makes `/api/me` (app built with that fake through `createApp`) answer 503 `SERVICE_UNAVAILABLE` with `Retry-After`; a non-D1 `TypeError` thrown by route code still answers 500 `INTERNAL_ERROR`.
13. Empty `ACCESS_AUD` (the committed default) → 500 `SERVER_MISCONFIGURED` on every `/api` route, with or without any auth header, including `X-Test-Identity` in a local-flag configuration.
14. Unknown route: unauthenticated → 401; authenticated → 404 `NOT_FOUND`. `/cdn-cgi/x` → 404 JSON. `POST /api/me` cross-site → 403 `CROSS_SITE_REQUEST`; same-origin → 404.
15. Every response: body validates against the shared schemas; headers from §7; no `Set-Cookie`.

**Local-mode suite** (`ENVIRONMENT=local`, `ALLOW_MOCK_AUTH=true`, valid test Access vars):
- `X-Test-Identity: alice` on `http://localhost` → 200 as alice; bob's library → 404; `carol` → 403; unknown subject → 401; no header → JWT path → 401.
- Same flags, request URL `http://alabaster-notes.example.workers.dev` → mock ignored → 401.
- The mock path writes nothing: identity and user tables unchanged after the suite.

### 10.3 E2E (`tests/e2e/api-local.spec.ts`, Playwright request context + one page)

`support/wrangler-dev.ts` starts real `wrangler dev --local` on a free loopback port with `--assets <A1 E2E build dir>`, `--persist-to .e2e/wrangler/<instance>`, test Access vars via `--var`, after the Wrangler CLI applies migrations and the seed to that directory with the same `--env`. Three instances:
- **Local mock** (`--var ENVIRONMENT:local --var ALLOW_MOCK_AUTH:true`): alice `/api/me` 200; alice → bob's library 404; no header → 401 JSON; `GET /api`, `/api/unknown`, `/cdn-cgi` and `/cdn-cgi/x` return JSON with `no-store`, never `index.html` (also as a browser navigation); `/library` serves the app with the `_headers` CSP including `frame-ancestors 'none'`.
- **Production config** (no mock vars): `X-Test-Identity: alice` → 401; the reserved paths behave as above; `/library` still loads.
- **Preview config** (`--env preview`, no mock vars): same checks as production.

A1's offline specs are unchanged; they keep the static server, which tests the service worker independently of the Worker.

### 10.4 Migration tests (in the `worker` project)

- From an empty directory, the Wrangler CLI applies all migrations; `wrangler d1 execute --json` and the Miniflare binding show exactly the tables, columns (`NOT NULL` where §8 says), unique indexes and foreign keys in §8.
- Applying again prints Wrangler's no-migrations message and leaves `d1_migrations` unchanged.
- D1 rejects: duplicate email; uppercase email; unknown `status`; empty or null `issuer`/`subject`; null `user_id`; null `owner_user_id`; duplicate `(issuer, subject)`; a second identity for the same `(user_id, issuer)`; an identity or library pointing at a missing user; deleting a user who owns a library or an identity.

### 10.5 Commands before Council review

`pnpm typecheck`, `pnpm lint`, `pnpm format:check`, `pnpm test`, `pnpm build`, `pnpm test:e2e` — on the exact final revision, from a clean `dist/` and `.wrangler/`, with real output quoted in the PR.

## 11. Risks

| Risk | Mitigation |
| --- | --- |
| Mock auth reaches a remote deploy | Two exact-string flags; loopback-hostname gate; mock path never writes; mock issuer is a URN unreachable from JWT; vars allowlist in `check-deploy-config`; negative tests in both remote modes |
| App shell public before Access | First deploy of each name is the deny-all bootstrap Worker (no assets, no bindings); committed app config has no public endpoint; `check-deploy-config` refuses `workers_dev: true` until both Access values are set; checklist attaches Access and checks signed-out denial on the stub before the real deploy |
| `unstable_readConfig` changes in a Wrangler upgrade | The config test calls it directly and fails loudly; Layer 1's raw-key allowlist does not depend on it |
| First link refused on a real sign-in | Top-level navigations may link (§5.4, owner decision); test 4 uses the Access redirect's header shape; checklist step expects 200 straight after sign-in |
| Empty Access vars deployed | Fails closed with `500 SERVER_MISCONFIGURED`, never open |
| JWKS or D1 failure locks users out of sync | `503` with `Retry-After`; A3/C3 client keeps local work (AGENTS.md 429/503 rule) |
| Miniflare 5 is a beta API | Only `convertV4MiniflareOptions` plus `resourcePersistencePath`; pinned to Wrangler's own Miniflare; the harness asserts the migration ledger before tests; `wrangler dev` E2E covers the same paths through the CLI |
| drizzle-kit reports drift as success | Drift check requires the explicit no-change message; failing fixtures prove it |
| Access `sub` changes after the owner removes and re-adds a user | Conflict → 403; `user-admin unlink`; never auto-merged |
| `run_worker_first` behaves differently at the edge | E2E covers it under `wrangler dev` in all three configs; the checklist repeats it on the deployed Workers |
| D1 free-tier limits | No per-request writes; single indexed reads |

## 12. `[Human Gate] A2` — owner checklist (Pending)

Delivered as `docs/cloudflare-access-setup.md` and summarized at the bottom of the PR. Agents do not perform or claim any step. Each step lists the expected result; the owner records actual results in the PR. Preview goes first; production repeats the same steps. Cloudflare's dashboard labels change; where a label below differs, follow the closest match and note it. Every D1 command below names its target explicitly: `--remote`, plus `--env preview` for preview and no `--env` for production. Keep generated SQL files in `/tmp`, never inside the repository, and delete them after use.

**A. Account and identity**
1. **Zero Trust team and plan.** Confirm the team name, the Free plan seat limit, and that native Passkeys are offered on this plan. Expected: team domain `https://<team>.cloudflareaccess.com`.
2. **Login methods.** Add Google (a personal Google OAuth client; its secret stays in Cloudflare), One-time PIN, and Passkeys. If any other login method is listed (for example a default Cloudflare one), remove it or make sure no application allows it. Expected: only these three are usable.

**B. Create each Worker with nothing in it**
3. **Bootstrap deploy.** `wrangler deploy -c bootstrap/wrangler.json --env preview` and `wrangler deploy -c bootstrap/wrangler.json`. This uploads only the deny-all Worker (§4): no app files, no database. Expected: `curl -i https://alabaster-notes-preview.<subdomain>.workers.dev/` returns `403` with the body `Not available.` (for a moment, before Access is attached). Settings show Observability disabled.

**C. Put Access in front**
4. **Protect each Worker.** Workers & Pages → Worker → Access → Protect this Worker → **All traffic**. The quick-setup dialog offers only broad policies; choose one, then in Zero Trust → Access → Applications open the new application and:
   - **delete** that quick-setup policy;
   - add one **Allow** policy whose only Include rule is **Emails** with the exact addresses you invite (no Everyone, no email domain, no bypass, no service token);
   - in the login methods, turn off "accept all available identity providers" and select only Google, One-time PIN and Passkeys.
5. **Check the stub is protected.** Signed out, from a fresh client, `curl -i` `/` and `/api/me` on both hostnames. Expected: an Access login redirect or block page, **not** `Not available.`. If you still see `Not available.`, stop: Access is not in front.
6. **Copy values.** From each application copy the AUD tag; note the team domain.

**D. Databases**
7. **Create.** `wrangler d1 create alabaster-notes-preview` and `wrangler d1 create alabaster-notes`. Keep both IDs.
8. **Config PR.** After this A2 PR merges, open a separate small PR, reviewed like any other, that sets both `database_id`s, `ACCESS_TEAM_DOMAIN`, both `ACCESS_AUD`s and `workers_dev: true` for both environments in `wrangler.json`. `pnpm check:deploy-config` must pass (it refuses `workers_dev: true` without both Access values, and identical AUDs). Merge it before step 9.
9. **Migrate.** `wrangler d1 migrations apply DB --remote --env preview`; `wrangler d1 migrations apply DB --remote`. Expected: `0000_*` applied once each.
10. **Provision users, per environment.** For each address you invite (yours, plus one non-Google address used in section E):
    - `node scripts/user-admin.ts provision --email <address> --library-name "<name>" > /tmp/user.sql`, read it, then `wrangler d1 execute DB --remote --env preview --file /tmp/user.sql`;
    - generate a **fresh** file for production (new IDs; never copy preview rows) and run `wrangler d1 execute DB --remote --file /tmp/user.sql`;
    - delete `/tmp/user.sql`;
    - check each environment: `wrangler d1 execute DB --remote [--env preview] --command "SELECT email, status FROM users"`. Expected: exactly the invited addresses, `active`.

**E. Deploy and verify** (preview first; use a fresh private window for each sign-in; record each result)
11. **Deploy.** From the merged config PR: `pnpm build && pnpm check:deploy-config && wrangler deploy --env preview`. The printed bindings show `ENVIRONMENT: preview` and no `ALLOW_MOCK_AUTH`.
12. **Signed out**, from a fresh client: `curl -i` `/`, `/library`, `/sw.js`, `/manifest.webmanifest`, one file under `/assets/`, and `/api/me`. Expected: every one is an Access login redirect or block page — never app HTML, JavaScript or JSON data.
13. **Owner, Google:** open `<url>/api/me` in a fresh window and sign in. Expected: after sign-in you land on `/api/me` and see your email and library (this first visit links your sign-in to your account). Note `user.id`.
14. **Owner, OTP** in a fresh window → same `user.id`. Enroll a passkey; sign in with it in a fresh window → same `user.id`.
15. **Non-Google invited address:** OTP sign-in → its own `user.id` and library; enroll and use a passkey → same `user.id`.
16. **Uninvited address** (for example another Gmail account) with Google, OTP and passkey → denied by Access every time.
17. **Forged requests:** `curl` with a made-up `Cf-Access-Jwt-Assertion`, or with `X-Test-Identity: alice` → never data.
18. **Signed-in checks:** `/api` and `/api/unknown` → JSON `404` with `Cache-Control: no-store`, never the app page; `/library` response headers include the CSP with `frame-ancestors 'none'`.
19. **Session revocation and recovery** (non-Google user, still invited):
    - Zero Trust → Users → revoke that user's sessions → their open window must sign in again on its next request.
    - Sign in again with OTP → same `user.id` (recovery).
    - Delete that user's passkey → it can no longer sign in; OTP still returns the same `user.id`.
20. **Disable in the database** (same user, still invited): `node scripts/user-admin.ts disable --email <address> > /tmp/disable.sql`, `wrangler d1 execute DB --remote --env preview --file /tmp/disable.sql` → that user's `/api/me` returns `403` even though Access lets them in. Then `enable` the same way → `200`. Delete the files.
21. **Permanent removal**, in this order:
    1. `disable` the user in D1 (as in step 20);
    2. remove the address from the Allow policy;
    3. revoke the user's sessions.
    Expected: the existing window and a fresh sign-in are both denied. Note: removing an address from the policy alone does not end a session already issued — it lasts until its token expires (24 h by default) — which is why step 3 is required. Removing access does not erase copies already on that person's devices (PRD §4.1 security boundary).
22. **No other way in:** each Worker's settings show Preview URLs off, Observability off, and no custom domains or routes.
23. **If a conflict appears** after a user is removed and re-added in Zero Trust (their `/api/me` returns 403 though they are invited and `active`): revoke their sessions, then `node scripts/user-admin.ts unlink --email <address> > /tmp/unlink.sql`, `wrangler d1 execute DB --remote [--env preview] --file /tmp/unlink.sql`, delete the file, and sign in again.

**F. Production**
24. Repeat steps 11–23 against production: `wrangler deploy` and every D1 command without `--env`. For steps 15 and 19–21, use a temporary non-Google address provisioned for production in step 10; finish with step 21 so it ends removed, and confirm `SELECT email, status FROM users` shows it `disabled`.

A2's code PR is complete with this gate Pending. A3's release checks depend on it.

## 13. Delivery

- Branch `feat/a2-api-auth` from `main` `00886cf`. Commits follow the A1 style (`feat(a2): …`, `fix(a2): …`). No `Co-authored-by` trailers or tool attribution in commits or the PR.
- Voice & Copy pass (Gemini 4 Neon): README, `docs/cloudflare-access-setup.md`, API error messages in `src/shared/errors.ts`, and the PR summary. The README leads truthfully with what works after A2 — the private API and database foundation and local API development — and says live sign-in arrives with the Access setup and A3; it does not claim live protection. No UI strings change, so `src/client/copy/en.ts` is untouched.
- Draft PR, then the PR Council loop. No merge and no deploy by agents.

## 14. Assumptions for owner confirmation

- The owner provisions users by email with `scripts/user-admin.ts` and `wrangler d1 execute`; A2 adds no self-registration.
- Two Workers (production and preview) on `workers.dev`, each with its own Access application and D1; no custom domain in A2.
- Real `database_id`s, Access values and `workers_dev: true` land in a separate reviewed PR after this one merges (§12 step 8).

## 15. Round 1 dispositions

| # | Finding (reviewers) | Disposition |
| --- | --- | --- |
| 1 | First deploy publishes assets before Access (Neon Blocker, Sol Blocker, Opus Major) | **Accepted.** `workers_dev: false` committed; config check refuses `workers_dev: true` without Access values; §12 bootstraps with no hostname, attaches Access, then enables `workers.dev` in a separate PR, and checks assets signed out (§4, §12 B–E) |
| 2 | Worker harness needs `dist/` and opens the wrong D1 (Sol Blocker, Neon Major, Opus Major) | **Accepted.** Empty assets dir for the dry run; `resourcePersistencePath` + per-environment `database_id`; `--env` on Wrangler CLI steps; ledger assertion before tests (§10.2). Verified in `/tmp` |
| 3 | Mock-flag misconfiguration returns 500 instead of falling back to JWT (Sol Major, Opus Major) | **Accepted (conform).** Only invalid Access values give 500; every flag state other than `local`+`true` means JWT validation; deploy check catches stray flags (§5.1, §10.1, §10.2 item 3) |
| 4 | Linking races on `(user_id, issuer)`; linked row not checked against email (Sol Major, Neon Minor) | **Accepted.** One guarded `INSERT … SELECT … ON CONFLICT DO NOTHING`, re-read, email and status checked on every request; concurrency tests (§5.4, §10.2 items 4, 6, 9) |
| 5 | `GET`/`HEAD` can write identity state outside the cross-site guard (Sol Major) | **Accepted.** Linking only on `GET /api/me` with a same-origin or direct navigation; elsewhere read-only 403; tests prove no rows are written (§5.4 step 3, §10.2 item 5) |
| 6 | Preview config not proven; negative rules; remote D1; shared audience (Sol Major, Neon Minor) | **Accepted.** Effective-config checks per environment, exact `run_worker_first`, vars allowlist, `remote`, `access`, `keep_vars`, distinct AUDs; cross-audience test; E2E for preview too; mock dev uses `--local` (§4, §10.2, §10.3) |
| 7 | Drizzle drift check passes on drift (Sol Major) | **Accepted.** Explicit no-change message required; failing fixtures (§10.1) |
| 8 | Missing `NOT NULL` on keys (Sol Major) | **Accepted** (§8, §10.4) |
| 9 | Malformed JWKS classified as 401; weak rotation test (Sol Major, Neon Minor) | **Accepted.** Key-getter wrapper classifies by source; cold-cache and new-`kid` tests (§5.3, §10.1, §10.2 item 11) |
| 10 | Checklist gaps: login-method traps, quick-setup policy, AUTH-11, edge checks, `owner.sql` in the repo, invites (Neon Major, Sol Major, Opus Minor) | **Accepted** (§12 A, C, D, E). Labels that may differ in the dashboard are worded as "closest match", not asserted |
| 11 | `/cdn-cgi` and non-API paths skip headers under `basePath` (Neon Major, Opus Minor) | **Accepted.** Root-level headers and fallback 404 JSON; `/cdn-cgi` in `run_worker_first`; tests (§6, §10.2 item 14, §10.3) |
| 12 | Lint and format break on `.wrangler` and `drizzle/meta`; `.dev.vars.*` (Neon Minor, Opus Minor) | **Accepted** (§2, §3) |
| 13 | Server unit tests typed in the DOM project (Opus Minor, Neon note) | **Accepted.** `tsconfig.server-test.json` (§2) |
| 14 | Linked-then-disabled, mock carol, `/cdn-cgi` untested (Opus Minor) | **Accepted** (§8 seed, §10.2 items 8, 14) |
| 15 | Scalar `aud` / missing `nbf` ambiguous (Sol Minor) | **Accepted.** Both rejected, matching the documented Access token (§5.3) |
| 16 | Cross-site guard should allowlist safe methods; `_headers` fully verified; truthful README (Neon Minor) | **Accepted** (§6, §7, §13) |
| 17 | D1 failures should be retryable (Opus Suggestion) | **Accepted.** `503 SERVICE_UNAVAILABLE` (§6) |
| 18 | Telemetry and `keep_vars` in the config check (Opus Suggestion) | **Accepted** (§4) |
| 19 | §1 named the wrong slices for server tables (Opus Suggestion) | **Accepted** (§1) |

## 16. Round 2 outcome, owner decision, and dispositions

Round 2 reviewed rev 2 `1437ccf9…`: Sol 7/10, Neon 8/10, Opus 8/10, all REVISE with blocking findings, which reached the two-round cap. The Builder stopped before writing code and escalated. (An earlier Round 2 dispatch quoted a stale hash and produced no scores.)

**Owner decision (2026-12-03):** for R2-1, option (b) — `GET /api/me` may also link on top-level navigations — and approval of a third plan round on rev 3. Options not chosen: (a) strict same-origin/none only, with the owner typing `/api/me` after sign-in; (c) first-link only through a same-origin `POST`.

| # | Finding (reviewers) | Disposition in rev 3 |
| --- | --- | --- |
| R2-1 | Real Access sign-in lands on `/api/me` as `cross-site`, so first link never happens; Sol preferred moving the link off `GET` (Neon M, Opus M, Sol M) | **Owner chose (b).** `mayLink` admits same-origin, none, and top-level navigations (`navigate` + `document`), refuses embedded/scripted cross-site requests and mismatched `Origin`; rationale recorded in §5.4; tests use the redirect's header shape (§10.1, §10.2 items 4–5); §12 step 13 expects 200 right after sign-in. Sol's `POST` alternative recorded as option (c), not chosen |
| R2-2 | No production provisioning; D1 writes missing `--remote`/`--env` (Neon M, Sol M, Opus m) | **Accepted.** §12 step 10 provisions each environment with fresh IDs and a row check; every D1 command names its target |
| R2-3 | Removal order wrong; fresh session never revoked; false expected result (Neon M, Sol M, Opus M) | **Accepted.** §12 steps 19–21 separate revocation/recovery, D1 disable while invited, and permanent removal (disable → remove from policy → revoke → verify); token lifetime note; revoke before `unlink` (step 23) |
| R2-4 | First upload carries the real assets before Access is confirmed (Sol M) | **Accepted.** Deny-all bootstrap Worker with no assets or bindings for each name's first deploy; signed-out check on the stub before any app deploy (§4, §12 B–C) |
| R2-5 | workerd rotation test cannot pass inside the cooldown (Neon M, Opus m) | **Accepted.** Own key source with an injected clock; cooldown and rotation tested in §10.1; workerd tests two-key sets and an unknown `kid` within cooldown → 401 with no refetch (§10.2 item 11) |
| R2-6 | Malformed key material maps to 401 or unclassified (Sol M) | **Accepted.** Zod + `importJWK` validation of usable RS256 keys; malformed material → 503; fixtures for `{"keys":[{}]}`, broken `n`, EC-only, HS256-only (§5.3, §10.1, §10.2) |
| R2-7 | Link tests share one user (Sol M, Opus m) | **Accepted.** One seed user per stateful case, pre-linked `judy` for read cases, zero-row preconditions (§8, §10.2) |
| R2-8 | Config check misses preview `name`/`main`, `previews`, per-env `access`, other telemetry keys (Sol M, Neon m, Opus m) | **Accepted.** Exact raw-key allowlists plus Wrangler-resolved effective config via `unstable_readConfig` (verified against the pinned Wrangler in `/tmp`); names and `main` pinned (§4, §10.1) |
| R2-9 | Observability claimed off but not pinned (Opus m) | **Accepted.** Explicit `observability.enabled: false`, required by the check, confirmed in §12 |
| R2-10 | Drift check outside the package cannot resolve deps; needs a positive control (Sol m, Opus s) | **Accepted.** Scratch dir under `.wrangler/drift/`, positive control (§10.1) |
| R2-11 | Migration rule would reject drizzle-kit table rebuilds (Opus s) | **Accepted.** Only the generated `__new_<t>` rebuild `INSERT … SELECT` is allowed (§4) |

## 17. Round 3 outcome and owner-approved binding amendments (build)

Round 3 reviewed rev 3 `3ab2dd4b…`: Sol 7/10 (REVISE, 5 Majors), Neon 9/10 (APPROVE), Opus 9/10 (APPROVE). On 2026-12-03 the owner approved recording every Round 3 finding as a binding amendment and proceeding to build (A1 precedent: its §17). These amendments override the sections they name. The PR Council verifies them in code.

| # | Amendment (source) | Overrides |
| --- | --- | --- |
| B1 | **Pin what is uploaded.** Layer 2 requires the effective `assets.directory` to resolve to `<repo>/dist` in both environments; a wrong-directory mutation test fails. Every owner Wrangler command in §12 names `-c wrangler.json` (or `-c bootstrap/wrangler.json`) and `--env preview` or `--env=""`; §12 starts with `unset CLOUDFLARE_ENV` and each deploy/D1 step states the database ID or `ENVIRONMENT` Wrangler must print. The §10.2 harness and §10.3 E2E pass `--env=""` for production and local runs and clear `CLOUDFLARE_ENV` in child processes. (Sol M1, Opus m2, Neon m2) | §4, §10.2, §10.3, §12 |
| B2 | **No redirects on key fetch.** The key source fetches with `redirect: 'manual'`; any 3xx is unavailable (503); a test proves no second host is contacted. (Sol M2) | §5.3 |
| B3 | **Validate key material before caching.** Before import, base64url-decode `n` and `e`: modulus ≥ 2048 bits with no leading zero byte; `e` an odd integer ≥ 3. Usable `kid`s must be unique (duplicates → the whole set is malformed). Import with `importJWK`; cache the imported public keys. Any error attributable to the key rather than the token (import error, jose key-length `TypeError`, `JOSENotSupported`) → 503. Node fixtures run through the explicit validator (short/zero `n`, 1024-bit modulus, even or tiny `e`, duplicate `kid`); the broken-import fixture runs in workerd. (Sol M3, Opus m1, Neon m1) | §5.3, §10.1, §10.2 item 11 |
| B4 | **Refresh state.** The key source records the outcome of its last fetch. While a failed fetch is within the cooldown, requests the cached keys cannot answer get 503 without refetching; known keys in a cached set stay usable. Unknown `kid` + failed allowed refetch → 503. A cached set past its 10-minute TTL may still answer known `kid`s for up to 1 hour when refetch fails (bounded stale use; Access keeps previous keys valid 7 days); beyond that → 503. The cooldown timestamp is set synchronously when a fetch starts, and an in-flight fetch promise is **never shared across requests** (workerd restriction; jose does the same). Tests: failure, immediate retry, recovery, stale-within-bound, stale-beyond-bound (injected clock); workerd: about 10 concurrent requests on a cold instance all complete with 200 or 503. (Sol M4, Opus m1, m4) | §5.3, §10.1, §10.2 |
| B5 | **`mayLink` passes the app's own fetch.** `same-origin` + `cors` + `empty` (no `Origin`, or a matching one) passes; the `cors`/`no-cors` refusals apply only to cross-site and same-site requests. §10.2 item 5's final request uses exactly that shape. (Sol M5, Opus s1) | §5.4, §10.1, §10.2 item 5 |
| B6 | **Finite timestamps.** The payload Zod requires finite numeric `exp`, `nbf`, `iat`; a signed `exp: 1e309` fixture → 401. (Sol m) | §5.3, §10.1 |
| B7 | **D1 outage test reaches the real path.** The fake D1 stubs the prepared-statement chain Drizzle actually uses (`prepare().bind().raw()/all()/run()/first()`), and the test asserts the injected rejection was reached. (Sol m) | §10.2 item 12 |
| B8 | **Bootstrap location.** The bootstrap Worker lives at `src/server/bootstrap/index.ts` (inside the server tsconfig and lint scopes); `bootstrap/wrangler.json` `main` points there and Layer 2 expects that path; a lint fixture covers it. (Opus m3, Neon m2) | §2, §4 |
| B9 | **Seed.** `judy` has one active library and one with `deleted_at` set; `/api/me` returns exactly the active one. (Opus m5, Neon s) | §8, §10.2 item 10 |
| B10 | **Checklist sessions and browsers.** Between sign-in-method checks, close every private window (or use a clean browser profile) and record that the intended Access challenge actually ran. Step 3 curls both stub URLs. Step 15's first OTP sign-in is done in Safari on macOS and its result recorded; if it returns 403, note the fallback (type `/api/me` in the address bar) and report it. (Sol m, Opus s2, Neon s) | §12 |
| B11 | **Scope of the GET write.** Option (b) is the owner's documented resolution of how PRD §6.6 applies to this one bookkeeping write; no other `GET` may write, and later slices must not cite it as precedent. (Opus s3) | §5.4, §16 |
