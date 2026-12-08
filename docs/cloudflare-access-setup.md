# Cloudflare Access setup — `[Human Gate] A2`

This is the owner's checklist for putting Alabaster Notes behind Cloudflare Access and deploying it. It is a **Human Gate**: only you can do these steps, because they need your Cloudflare account and real sign-ins. Nothing here has been done or checked by an automated tool.

Sections A–D set up both environments; section E deploys and checks **preview**, and section F repeats those checks for **production**. Record what actually happened at each step (and any dashboard label that differs) in the A2 pull request.

**Since Slice A3**, opening `/api/me` in a browser takes you back to the app (`303` to `/library`) instead of showing JSON. The steps below therefore read your account from the app: Settings → Account shows "This device’s songbook:" with your email, and **For support** → **Account ID**, which is the same value as `user.id`. A refused account sees "This account hasn’t been invited to Alabaster Notes. Contact the person who invited you." `curl` still receives JSON, but only with a valid Access session. Device checks for A3 are in [`device-verification.md`](device-verification.md).

## Before you start

- Run every command from the repository root.
- Clear any stray environment selection first. If `CLOUDFLARE_ENV` is set, Wrangler uses it whenever `--env` is missing, which could send a "production" step to preview:

  ```sh
  unset CLOUDFLARE_ENV
  ```

- Every Wrangler command below names its config file (`-c`) and its environment (`--env=preview` or `--env=""` for production). Keep both on every command.
- Keep generated SQL files in `/tmp`, never inside the repository, and delete them once applied.
- Cloudflare's dashboard labels change from time to time. If a label below differs, follow the closest match and note it.

## A. Account and sign-in methods

1. **Zero Trust team and plan.** In the Cloudflare dashboard, open Zero Trust. Confirm your team name, the Free plan's seat limit, and that native Passkeys are offered on your plan.
   *Expected:* Your team domain looks like `https://<team>.cloudflareaccess.com`.
2. **Sign-in methods.** Under Zero Trust → Integrations → Identity providers, add:
   - **Google**, using your own Google OAuth client (its secret stays in Cloudflare);
   - **One-time PIN**;
   - **Passkeys**.

   If any other method is listed (for example, a default Cloudflare one), remove it, or make sure no application allows it.
   *Expected:* Only these three can be used.

## B. Create each Worker with nothing in it

3. **Bootstrap deploy.** This first deploy uploads only a tiny placeholder Worker that answers every request with `403 Not available.` It has no app files and no database.

   ```sh
   pnpm exec wrangler deploy -c bootstrap/wrangler.json --env=preview
   pnpm exec wrangler deploy -c bootstrap/wrangler.json --env=""
   ```

   *Expected:* Wrangler prints the Worker names `alabaster-notes-preview` and `alabaster-notes`. `curl -i` on each `https://<worker>.<subdomain>.workers.dev/` returns `403` with the body `Not available.` (only until Access is attached in step 4). Each Worker's settings show Observability disabled.

## C. Put Access in front

4. **Protect each Worker.** For each Worker: Workers & Pages → the Worker → Access → **Protect this Worker** → **All traffic**. The quick-setup dialog only offers broad policies; pick one for now. Then open Zero Trust → Access → Applications, open the new application, and:
   - **delete** the quick-setup policy;
   - add one **Allow** policy whose only Include rule is **Emails**, listing the exact addresses you invite. Don't add Everyone, an email domain, a bypass, or a service token;
   - under sign-in methods, turn off "accept all available identity providers" and select only Google, One-time PIN, and Passkeys.

   *Expected:* Each Worker has one application covering its `workers.dev` hostname and previews, with exactly one exact-email Allow policy.
5. **Check that the placeholder is protected.** Signed out, from a fresh terminal, `curl -i` `/` and `/api/me` on both hostnames.
   *Expected:* An Access sign-in redirect or block page, **not** `Not available.`. If you still see `Not available.`, stop here: Access is not in front yet.
6. **Copy values.** From each application, copy its **AUD tag**. Note your team domain.

## D. Databases

7. **Create the databases.** Run `unset CLOUDFLARE_ENV` first if you have not already.

   ```sh
   pnpm exec wrangler d1 create alabaster-notes-preview -c wrangler.json --env=preview
   pnpm exec wrangler d1 create alabaster-notes -c wrangler.json --env=""
   ```

   When Wrangler asks *"Would you like Wrangler to add it on your behalf?"*, answer **No**. The IDs go in through the reviewed pull request in step 8, not by Wrangler editing the file.

   *Expected:* Each command prints its new database's name and ID. Write both down, labelled **preview** and **production**; every later database step checks against them.
8. **Config pull request.** After the A2 pull request merges, open a separate small pull request (reviewed like any other) that updates `wrangler.json` with:
   - both `database_id`s;
   - `ACCESS_TEAM_DOMAIN` for both environments;
   - each environment's own `ACCESS_AUD`;
   - `"workers_dev": true` for both environments.

   `pnpm check:deploy-config` must pass. It refuses `workers_dev: true` without both Access values or while a placeholder database ID remains, and refuses the same AUD or database in both environments. Merge it before step 9.

   **Check the target before every remote write** (steps 9, 10, 20, 23, and 24). The write commands ask for confirmation *before* they show which database they will use, then start straight away, so check first with a read-only command that uses the same `-c` and `--env` as the write you are about to run:

   ```sh
   pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT 1"
   ```

   It changes nothing, and it prints the database it used:

   ```text
   🌀 Executing on remote database DB (<database ID>):
   ```

   The ID must be the one you wrote down in step 7 for that environment. If it is not, stop and fix your command before running anything else. Wrangler prints the same line again during the write itself; check that it matches too.
9. **Apply the migrations.** Check the target first, as above:

   ```sh
   pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT 1"
   pnpm exec wrangler d1 migrations apply DB -c wrangler.json --remote --env=preview
   ```

   *Expected:* The first command prints the **preview** ID from step 7. The second lists `0000_init.sql` and asks *"About to apply 1 migration(s)"*; answer yes. Then do the same with `--env=""` and check for the **production** ID.
10. **Invite people, one environment at a time.** For each address you invite (yours, plus one non-Google address for section E):

    ```sh
    node scripts/user-admin.ts provision --email you@example.com --library-name "My songbook" > /tmp/user.sql
    # read /tmp/user.sql, then check the target and run it:
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT 1"
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --file /tmp/user.sql
    ```

    *Expected:* Both commands print the **preview** ID from step 7. Answer yes to *"Ok to proceed?"* only after the first one has.

    For production, generate a **fresh** file (new IDs; never copy preview rows) and run it with `--env=""`. Delete `/tmp/user.sql` each time. Then check each environment (repeat with `--env=""` for production):

    ```sh
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT email, status FROM users"
    ```

    *Expected:* The ID for the environment you asked for, and exactly the addresses you invited, all `active`.

## E. Deploy and check

Preview first. Before each sign-in check, close **every** private window (or use a clean browser profile) so an earlier sign-in can't carry over. Note that the intended Access challenge (Google, PIN, or passkey) actually appeared.

11. **Deploy.** From the merged config pull request:

    ```sh
    DEPLOY_CHANNEL=preview pnpm build && pnpm check:deploy-config && pnpm exec wrangler deploy -c wrangler.json --env=preview
    ```

    *Expected:* The printed bindings show `ENVIRONMENT ("preview")`, the preview database, and no `ALLOW_MOCK_AUTH`.
12. **Signed out.** From a fresh terminal, `curl -i` each of `/`, `/library`, `/sw.js`, `/manifest.webmanifest`, one file under `/assets/`, and `/api/me`.
    *Expected:* Every response is an Access sign-in redirect or block page, never app HTML, JavaScript, or JSON data.
13. **You, with Google:** open `<url>/library` and sign in.
    *Expected:* After signing in, the app downloads your songbook, and Settings → Account shows your email. This first visit links your sign-in to your account. Note your **Account ID** (your `user.id`).
14. **You, with a PIN and a passkey:** sign in with One-time PIN → the same Account ID. Enroll a passkey, then sign in with it → the same Account ID.
15. **The non-Google address:** do its first sign-in (One-time PIN) **in Safari on macOS** and note the result. Then enroll and use a passkey.
    *Expected:* Its own Account ID and songbook, the same for both methods. If that first sign-in shows the "hasn’t been invited" line, or Safari shows a `403`, open `<url>/api/me` again by typing it in the address bar (it returns you to the app), note that it happened, and report it in the pull request.
16. **An address you did not invite** (for example, another Gmail account): try Google, PIN, and passkey.
    *Expected:* Access refuses it every time.
17. **Forged requests:** `curl` `/api/me` with a made-up `Cf-Access-Jwt-Assertion` header, or with `X-Test-Identity: alice`.
    *Expected:* Never any data.
18. **Signed in:** open `/api` and `/api/unknown`, and check `/library`'s response headers.
    *Expected:* `/api` and `/api/unknown` return a JSON `404` with `Cache-Control: no-store`, never the app page. `/library`'s response headers include the Content-Security-Policy with `frame-ancestors 'none'`.
19. **Ending a session and getting back in** (the non-Google address, still invited):
    - Zero Trust → Users → revoke that person's sessions → reload their open window: their saved songbook stays, and Settings → Account shows "You’re signed out for now." with **Sign In** (nothing redirects by itself);
    - sign in again with a PIN → the same Account ID;
    - delete that person's passkey → it can no longer sign in; a PIN still gives the same Account ID.
20. **Disabling an account in the database** (same person, still invited):

    ```sh
    node scripts/user-admin.ts disable --email them@example.com > /tmp/disable.sql
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT 1"
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --file /tmp/disable.sql
    ```

    *Expected:* Both commands print the **preview** ID from step 7. Access still lets them in, but reloading the app shows "This account hasn’t been invited to Alabaster Notes. Contact the person who invited you." (the server answers `403`): on Library in a fresh window, or in Settings → Account if their songbook is already saved on that browser. Run `enable` the same way, then tap **Try Again** in the app → the notice clears (or, in a fresh window, their songbook downloads). Delete both SQL files.
21. **Removing someone permanently**, in this order:
    1. `disable` them in the database (as in step 20);
    2. remove their address from the Allow policy;
    3. revoke their sessions.

    *Expected:* Their open window and a fresh sign-in are both refused. Removing an address from the policy does not end an existing session—that session lasts until its token expires (24 hours by default), which is why step 3 is required. Removing someone also does not erase copies already saved on their devices.
22. **No other way in:** each Worker's settings show Preview URLs off, Observability off, and no custom domains or routes.
23. **If someone is refused after being removed and re-added** in Zero Trust (they are invited and `active`, but the app shows the "hasn’t been invited" line): revoke their sessions, then:

    ```sh
    node scripts/user-admin.ts unlink --email them@example.com > /tmp/unlink.sql
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT 1"
    pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --file /tmp/unlink.sql
    ```

    *Expected:* Both commands print the **preview** ID from step 7. Delete the file and have them sign in again.

## F. Production

24. Repeat steps 11–23 for production, starting with a fresh production build (never reuse a `DEPLOY_CHANNEL=preview` build so **Settings → About** shows the production version string):

    ```sh
    unset CLOUDFLARE_ENV && DEPLOY_CHANNEL=production pnpm build && pnpm check:deploy-config && pnpm exec wrangler deploy -c wrangler.json --env=""
    ```

    Use `--env=""` on every database command.
    *Expected:* The printed bindings show `ENVIRONMENT ("production")` and the `alabaster-notes` database, and every database command, including each `SELECT 1` check before a write, prints the **production** ID from step 7.

    For steps 15 and 19–21, use a temporary non-Google address that you invited for production in step 10. Finish with step 21 so it is removed at the end, then confirm `SELECT email, status FROM users` shows it `disabled`.

When every step has a recorded result, mark `[Human Gate] A2` as complete in the pull request. Until then it stays **Pending**; the code pull request does not wait for it, but the release does.
