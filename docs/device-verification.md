# Device verification — `[Human Gate] A3`

This is the owner's checklist for the parts of Slice A3 that only real devices can prove: installing Alabaster Notes on an iPhone, an iPad and a Mac, downloading the protected app files through Cloudflare Access, and opening the installed app from cold in airplane mode. It is a **Human Gate**: only you can do these steps, because they need your Cloudflare account, real sign-ins and real devices. Nothing here has been done or checked by an automated tool.

The A3 code pull request does not wait for this gate. It stays **Pending** until every step below has a recorded result. Milestone D repeats it.

## Before you start

- Do this after the A3 pull request has merged, from the repository root, on the merged `main`.
- Clear any stray environment selection. If `CLOUDFLARE_ENV` is set, Wrangler uses it whenever `--env` is missing:

  ```sh
  unset CLOUDFLARE_ENV
  ```

- Every Wrangler command names its config file (`-c wrangler.json`) and its environment (`--env=preview`, or `--env=""` for production). Keep both on every command, and run Wrangler as `pnpm exec wrangler`.
- Before any command that writes to a database, run the read-only target check and compare the database it names with the one you expect:

  | Environment | Database name | Database ID |
  | --- | --- | --- |
  | preview | `alabaster-notes-preview` | `b8396471-f35b-4466-8463-488780dff714` |
  | production | `alabaster-notes` | `c7ceeb69-6041-4d3e-951f-aab070995c87` |

  If Wrangler names a different database or ID, stop and fix the command before running anything else.
- For each step, record: device model, OS version, browser, which Access challenge actually ran (Google, One-time PIN or passkey), and what happened. Cloudflare's and Apple's labels change from time to time; if one differs, follow the closest match and note it.
- **Account ID** below means the ID in Settings → Account → **For support** → **Account ID**. It is the same as `user.id` in the A2 checklist.

## A. Deploy A3 to preview

1. **Apply the migration.**

   ```sh
   pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT 1"
   pnpm exec wrangler d1 migrations apply DB -c wrangler.json --remote --env=preview
   ```

   *Expected:* The first command names `alabaster-notes-preview` (`b8396471-…`). The second lists only `0001_a3_enrollment.sql` and asks to apply 1 migration; answer yes only after the first check matched.
2. **Deploy.**

   ```sh
   pnpm build && pnpm check:deploy-config && pnpm exec wrangler deploy -c wrangler.json --env=preview
   ```

   *Expected:* The printed bindings show `ENVIRONMENT ("preview")`, the preview database ID, and no `ALLOW_MOCK_AUTH`.
3. **Signed out.** From a fresh terminal, `curl -i` each of `/`, `/sw.js`, `/manifest.webmanifest`, `/apple-touch-icon-180x180.png`, one file under `/assets/`, `/api/devices` and `/api/sync/snapshot`.
   *Expected:* An Access sign-in redirect or block page every time; never app HTML, JavaScript, an icon, or JSON data.

## B. iPhone, then iPad (Safari)

Do every step on the iPhone first, then repeat the whole section on the iPad. Start from a device that has never opened the preview URL, or first remove its Home Screen icon and clear the site's data in Settings → Apps → Safari → Advanced → Website Data.

1. **First visit.** Open the preview URL in Safari and sign in with Google.
   *Expected:* "Bringing your songs to this device…", then your songbook. Settings → Account shows "This device’s songbook:" with your email; write down the **Account ID**. Offline readiness shows **Ready offline**.
2. **Add to Home Screen.** Share → Add to Home Screen.
   *Record:* whether the Alabaster icon and name appear. The icon and manifest are protected downloads, so a generic icon means Access refused them.
3. **Open the installed app.**
   *Record:* whether it asked you to sign in. *Expected:* it reaches **Ready offline**, and Settings shows the **same Account ID** as step 1.
4. **Count devices.**

   ```sh
   pnpm exec wrangler d1 execute DB -c wrangler.json --remote --env=preview --command "SELECT label, created_at FROM devices"
   ```

   *Record:* how many rows exist and which step created each. Don't assume Safari and the installed app share one.
5. **Cold launch in airplane mode.** Force-quit the installed app, turn on airplane mode, and reopen it.
   *Expected:* Your songbook and **Ready offline**, with no sign-in. Open Library, Drafts, Setlists and Settings; each opens.
6. **Session ended.** Turn airplane mode off. In Zero Trust → Users, revoke your sessions. Reopen the app.
   *Expected:* Your songbook still shows; Settings → Account shows "Your songbook stays saved on this device." and "You’re signed out for now."; nothing redirects by itself. Force-quit, turn airplane mode on, reopen → it still opens offline. Turn airplane mode off, open Settings → Account, and tap **Sign In**.
   *Record:* where the sign-in page opens (inside the app or in Safari) and whether you come back to the app. *Expected:* Library, signed in, the same Account ID.
7. **Other sign-in methods.** Revoke your sessions, sign in with One-time PIN → the same Account ID. Revoke again, sign in with your passkey → the same Account ID. No "You’re signed in as …" line appears.
8. **A second account.** Invite and provision a second address (A2 checklist steps 4 and 10). Revoke your sessions, reopen the installed app, open Settings → Account, tap **Sign In**, choose **One-time PIN** and enter the second address (record that a PIN ran, not Google).
   *Expected:* "You’re signed in as {second}. The songbook saved on this device belongs to {you}." and your songbook stays. Tap **Switch to {second}** → **Switch Account** → the second songbook downloads, with its own Account ID. Revoke, sign in as yourself, and switch back → your songbook returns without "Bringing your songs to this device…". Then disable the second address (A2 checklist step 20 or 21).

## C. Mac (Safari web app)

Repeat B1, then B3 using File → Add to Dock, then B5 with Wi-Fi off instead of airplane mode, then B6. Record the same details.

## D. Production

After preview passes, repeat section A and B1–B7 against production. Every A- and B-step Wrangler command uses `--env=""` instead of `--env=preview`.

*Expected:* Each `SELECT 1` check names `alabaster-notes` (`c7ceeb69-…`); the deploy prints `ENVIRONMENT ("production")`.

## Results

Record one line per step, for example:

| Step | Device and OS | Browser or app | Challenge | Result |
| --- | --- | --- | --- | --- |
| B1 | <model>, iOS <version> | Safari | Google | <what happened> |

When every step has a recorded result, mark `[Human Gate] A3` complete in the A3 pull request.
