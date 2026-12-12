# Device verification — `[Human Gate]` checklists

This file holds the owner's checklists for the parts of Alabaster Notes that only real devices, real Cloudflare Access sign-ins, and live Cloudflare account settings can prove: installing the PWA on an iPhone, an iPad, and a Mac, downloading the protected app files through Cloudflare Access, opening the installed app from cold in airplane mode, and validating Milestone D MVP readiness. These are **Human Gates**: only you can do these steps, because they need your Cloudflare account, real sign-ins, and real devices. Nothing here has been done or checked by an automated tool.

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
   DEPLOY_CHANNEL=preview pnpm build && pnpm check:deploy-config && pnpm exec wrangler deploy -c wrangler.json --env=preview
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

## E. Slice B3: the chart editor (`[Human Gate] B3`)

Run on a deployed build that includes Slice B3, on a physical iPhone and iPad (iOS/iPadOS 27, the installed app) and in the Mac Safari web app, signed in to a songbook with songs. Record the device, OS and browser, and the result of each step in the table below. The automated tests cover the editor flows in Chromium and, in CI, the touch smoke tests and the light and dark accessibility checks in WebKit. They don’t cover real Apple keyboards, dictation, gestures or the installed app, and don’t replace this checklist.

1. **Typing.** Turn on airplane mode, open a song, tap **Edit Chart**. In Visual, type a lyric line with the software keyboard (autocorrect and predictive text on), dictate a line, type a Spanish line with accents (`corazón`, `ñandú`), and type two spaces in a row.
   *Expected:* the text matches what you typed, including both spaces.
2. **Chords from the palette.** Tap inside a word and insert a chord from **Chords**; tap a chord and replace it, then remove it.
   *Expected:* the words around it don't change, and each label sits above the point it was inserted.
3. **Copy and paste.** Select text with the selection handles, copy it, and paste it into another line, then into Source.
   *Expected:* both pastes match what you copied.
4. **Source.** On a song with a key or chords, switch to Source, type `[`, and choose a chord from the suggestions. Type a key line that can’t be read, such as `{key: Q}`.
   *Expected:* the chord is inserted with its `]`; the problem is listed under **Lines to check** without hovering.
5. **Undo and redo** with the toolbar, with shake to undo (iPhone) or the three-finger gesture (iPad), and with Cmd-Z / Shift-Cmd-Z on the Mac.
   *Expected:* each undoes and redoes the last change, across Visual and Source.
6. **Sections.** Open **Sections**; add, rename, move and delete a section with the buttons.
   *Expected:* each change shows at once in the chart and in Preview; Delete asks first.
7. **Saved offline.** Type, wait for **Saved on this device**, force-quit the app, and reopen it in airplane mode.
   *Expected:* the edit is there.
   *Record (observation only):* whether an edit made just before switching to another app survives.
8. **Look.** Check both editors in portrait and landscape, light and dark.
   *Expected:* both are fully styled (no unstyled Source editor; wavy underlines under problems), and nothing is hidden behind the keyboard.
9. **Mac.** With a wide window, check that **Show Preview Alongside** is on (it is by default), turn it off and on again, and try the keyboard shortcuts and Cmd-S.
   *Expected:* the preview follows typing; Cmd-S saves at once.

| Step | Device and OS | Browser or app | Result |
| --- | --- | --- | --- |
| E1 | <model>, iOS <version> | Installed app | <what happened> |

When every step has a recorded result, mark `[Human Gate] B3` complete in the B3 pull request.

## F. Slice C1: setlists & performance mode (`[Human Gate]` — Pending for Milestone D)

Run on a deployed build that includes Slice C1, on a physical iPhone and iPad (iOS/iPadOS 27, the installed app) and in the Mac Safari web app, signed in to a songbook with songs. Physical hardware verification for Slice C1 is gated under Milestone D (`PRD.md` §9, §10). Automated tests simulate Screen Wake Lock rejection/reacquisition, offline setlists, swipe, auto-scroll, and multi-tab update guards in Chromium, and do not replace these physical device checks.

1. **Offline setlist prep.** Turn on airplane mode, open **Setlists**, create a setlist with a date and notes, add songs (including the same song twice with different keys or capo frets), reorder with the buttons, export a setlist `.zip` bundle, and import it back.
   *Expected:* every change saves offline, original arrangements stay untouched, and re-importing the same bundle adds a separate copy without overwriting existing setlists or charts.
2. **Performance layout & safe areas.** Open **Start Performance** in portrait and landscape on iPhone and iPad, and check Light and Dark themes and High contrast (with **Display** and **Key & Capo** dialogs open).
   *Expected:* no sidebar or tab bar, clear safe-area margins around notches/home indicator, legible chords aligned above lyrics, and matching dialog themes.
3. **Screen Wake Lock & visibility.** Stay on a chart during performance, lock or background the app, and return.
   *Expected:* screen stays awake where supported; when Wake Lock is unavailable (e.g., Low Power Mode), the non-disruptive notice appears without blocking the chart.
4. **Auto-scroll & touch navigation.** Start auto-scroll, change speed, scroll manually with your thumb, use Page Up/Page Down, and swipe between songs.
   *Expected:* manual scrolling and page buttons pause auto-scroll right away; horizontal swipes change songs without hijacking vertical scroll or horizontal tab blocks.
5. **Non-disruptive updates.** Deploy a newer preview build while performing in one window so the browser stages the update in the background.
   *Expected:* no Update Ready banner, login dialog, or reload interrupts Performance Mode; exiting Performance Mode shows the update notice with **Refresh** and **Later**.

| Step | Device and OS | Browser or app | Result |
| --- | --- | --- | --- |
| F1 | <model>, iOS <version> | Installed app | <what happened> |

When every step has a recorded result, record the pass in the Milestone D release checklist.

## G. Slice C2: backup, restore & local device removal (`[Human Gate]` — Pending for Milestone D)

Run on a deployed build that includes Slice C2, on a physical iPhone and iPad (iOS/iPadOS 27, the installed app) and in the Mac Safari web app, signed in to a songbook with songs, arrangements, tags, and setlists. Physical hardware verification for Slice C2 is gated under Milestone D (`PRD.md` §9, §10).

1. **Export full backup to Files / iCloud Drive (offline).** Turn on airplane mode, open **Settings → Backup & Restore**, tap **Export Full Backup**, then tap **Share…** (or **Save File**) and save the `.zip` into iCloud Drive or Files.
   *Expected:* **Last backup:** updates only after the Share/Save handoff completes (cancelling Share leaves it unchanged), and unzipping the `.zip` in Files shows `backup.json` and readable `.chordpro` files under `charts/`.
2. **Restore backup on a clean browser or after Remove Local Data.** Sign in to an empty songbook so **Settings → Backup & Restore** is available, open **Restore From Backup…**, pick the saved `.zip`, inspect the preview counts, and restore (test both **Merge With Songbook** and **Replace Songbook**).
   *Expected:* every song, arrangement, setlist (with key/capo overrides), tag, and selected preference restores accurately offline; choosing an invalid file or setlist bundle rejects cleanly without altering existing songs.
3. **Sign Out (online session only).** While online, open **Settings → Account**, tap **Sign Out**, and confirm.
   *Expected:* Cloudflare Access ends the browser session, while your local songbook stays on the device and continues opening in airplane mode.
4. **Remove Local Data (destructive).** Make a local edit while offline so unsynced changes exist, open **Settings → Account → Remove Local Data**, verify the unsynced warning and **Export Backup First** flow, then confirm **Remove Local Data**.
   *Expected:* local songbook data and profile are cleared on this device; relaunching while online does not silently re-download the songbook until you explicitly tap **Sign In**.

| Step | Device and OS | Browser or app | Result |
| --- | --- | --- | --- |
| G1 | <model>, iOS <version> | Installed app | <what happened> |

When every step has a recorded result, record the pass in the Milestone D release checklist.

## H. Slice C3: incremental sync & conflict recovery (`[Human Gate]` — Pending for Milestone D)

Run on a deployed build that includes Slice C3 (`v0.3.0`), on a physical iPhone and iPad (iOS/iPadOS 27, installed PWA) and a Mac Safari web app signed into the same account.

> **First-sync upgrade tip:** If a device holds offline edits accumulated on `v0.2.0` or earlier, export a full backup from **Settings → Backup & Restore** before its first online sync on `v0.3.0`.

1. **Multi-device offline create, edit & delete propagation.** Put Device A and Device B in airplane mode. Create a song with an arrangement on Device A, edit another song on Device B, then reconnect both devices.
   *Expected:* both devices converge automatically via foreground sync (**Settings → Sync** shows **All changes are up to date.** and a localized **Last synced:** timestamp) with zero duplicate entries.
2. **True offline conflict & Keep Both as Arrangements.** Put Device A and Device B in airplane mode and edit the same arrangement differently on both devices. Reconnect Device A first, then Device B.
   *Expected:* Device B keeps both versions untouched, shows the calm conflict banner and inline song notice, and **Compare Versions** renders **This device** vs **Other device** side by side. Choosing **Keep Both as Arrangements** saves both versions cleanly and syncs the copy back to Device A.
3. **Expired Cloudflare Access session with pending edits.** Make offline edits while the Access session cookie is cleared or expired, then bring the app online.
   *Expected:* local edits remain untouched on the device; the app shows *Sign in again to sync your latest changes. You can keep reading and editing offline in the meantime.* After signing back in, pending changes push automatically.
4. **Performance Mode isolation (`PERF-08`).** Open Performance Mode on Tab/Window A while making edits or reconnecting on Tab/Window B (or on the same device).
   *Expected:* zero sync network activity or banner interruptions occur while Performance Mode is active; sync resumes automatically once Performance Mode exits.

| Step | Device and OS | Browser or app | Result |
| --- | --- | --- | --- |
| H1 | <model>, iOS <version> | Installed app | <what happened> |

When every step has a recorded result, record the pass in the Milestone D release checklist.

## I. Milestone D: Physical MVP Release Gate (`[Human Gate]` — Pending)

Milestone D gates private MVP release (`v1.0.0`). Automated pre-handoff check verifies only via unauthenticated `curl -i` that preview routes (`/`, `/sw.js`, `/manifest.webmanifest`, `/apple-touch-icon-180x180.png`, one built `/assets/<hash>.js` file, `/api/me`, `/api/devices`, `/api/sync/snapshot`) return Cloudflare Access redirects/blocks and never serve app HTML, assets, or JSON; all authenticated Access, passkey, OTP, and physical-device checks remain **Pending**.

### I.1 Rollup of outstanding prior Human Gates

Every prior gate below must have a recorded pass on the release candidate (`v0.5.1-preview.<sha>`) before approving `v1.0.0`:

| Gate | Checklist location | Status |
| --- | --- | --- |
| `[Human Gate] A2` (Cloudflare Access dashboard, IdPs, allowlist, revocation) | [`docs/cloudflare-access-setup.md`](cloudflare-access-setup.md) | Pending |
| `[Human Gate] A3` repeat (installed iPhone/iPad/Mac PWA enrollment & offline cold launch) | Sections B & C above | Pending |
| `[Human Gate] MR` (mid-review cleanup physical iPhone/iPad check) | `README.md` mid-review section + Sections E–H above | Pending |
| `[Human Gate] B3` (chart editor: Apple keyboards, dictation, Spanish accents, gestures) | Section E above | Pending |
| `[Human Gate] C1` (setlists, performance safe areas, Wake Lock, auto-scroll, updates) | Section F above | Pending |
| `[Human Gate] C2` (offline ZIP backup to Files/iCloud Drive, restore, Sign Out, Remove Local Data) | Section G above | Pending |
| `[Human Gate] C3` (multi-device offline sync, conflicts, expired Access session, Perf isolation) | Section H above | Pending |

*(Note: `[Human Gate] B2` on a build including B1.1 passed on December 5, 2026.)*

### I.2 Live Cloudflare Access & identity checks (`PRD §10` #3–#6, #8–#9)

Run on **preview** (`v0.5.1-preview.<sha>` in Settings → About) across physical iPhone, iPad (iOS/iPadOS 27 installed PWA), and Mac Safari web app:

1. **Allowlist & route protection (`§10` #3, #4):** Confirm an unauthorized email (including another personal Gmail account) is blocked from app assets and `/api/*` across every enabled login method, and no unprotected preview URL bypass exists.
2. **Identity mapping (`§10` #5):** Confirm your approved Gmail account signs in with Google, enrolls/uses a passkey, and recovers via One-time PIN, and an approved non-Google address uses OTP and passkey — all resolving to the exact same existing library without duplicating data.
3. **Installed-PWA passkeys, revocation & offline cold launch (`§10` #6, #8, #9):** Confirm biometric/device passkey sign-in and recovery work inside the installed iPhone/iPad PWA and Mac web app. Revoke an online session and confirm subsequent online operations require re-sign-in while already-downloaded offline copies stay readable in airplane mode after force-quitting the app. Confirm removing an allowlisted email blocks future online access without claiming remote deletion of offline copies.

### I.3 Representative library & physical performance check (`PRD §7`, `§10` #22)

Generate the local test packs from the repository root:

```sh
pnpm test-packs
```

This creates three gitignored archives under `.test-packs/`:
- `.test-packs/public-domain-charts.zip` — 12 verified pre-1929 public-domain English & Spanish charts across `.chordpro`, `.cho`, `.onsong` (with bracketed `Key: [G]`/`[D]`), chords-over-lyrics `.txt`, and lyrics-only `.txt`.
- `.test-packs/public-domain-arrangements.zip` — root-level `.chordpro` multi-arrangement pack with `charts.json`.
- `.test-packs/representative-5000-backup.zip` — valid C2 full backup containing 5,000 realistic ~3 KB charts, 8 tags, and 10 setlists (deterministic UUIDs).

> **CRITICAL SAFETY PROTOCOL for `representative-5000-backup.zip`:**
> - Run this **ONLY on preview** — confirm Settings → About shows `v0.5.1-preview.<sha>` and preview D1 is `alabaster-notes-preview` (`b8396471-…`), **never production**.
> - Use a **dedicated allowlisted test account** (never run **Replace Songbook** on your real personal songbook; export a backup first of any preview library you want to keep).
> - Turn on **airplane mode** before restoring `representative-5000-backup.zip` to measure local cold launch, search, and chart render without uploading ~15,000 outbox mutations to preview D1.
> - If you also test syncing the 5,000-song library across devices, restore it on **one device only** and let other devices pull it via sync (never restore identical deterministic IDs on multiple synced devices, which creates conflicts), and watch preview D1 daily write usage.
> - **Cleanup afterward:** When done measuring offline on the test account, run **Settings → Account → Remove Local Data** **while still in airplane mode** so those ~15,000 restored outbox operations never push to preview D1 when connectivity returns (and reset or remove the test account's rows in `alabaster-notes-preview` if you also tested online sync).

1. **Real-world chart import smoke:** Import `.test-packs/public-domain-charts.zip` and `.test-packs/public-domain-arrangements.zip` offline on preview. Verify OnSong `Key: [G]`/`[D]` headers convert cleanly, Spanish accents/BOM/CRLF render cleanly, `headerless-hymn.chordpro` renders cleanly in Song View and Performance Mode, and multi-arrangement linking works.
2. **Measured 5,000-song hardware targets (`PRD §7`):** After restoring `.test-packs/representative-5000-backup.zip` offline on the preview test account, force-quit and cold-launch in airplane mode on physical iPhone, iPad, and Mac, recording actual timings:
   - Cold launch to usable library: **target `< 3 s`**
   - Search first results (e.g., query `grace` or `santo` after index warmup): **target `< 300 ms`**
   - Open typical chart (`Worship Hymn 1`): **target `< 250 ms`**
3. **Physical usability & accessibility review (`§10` #22):** Check VoiceOver navigation, Dynamic Type scaling, safe-area insets in portrait & landscape, keyboard scrolling in Performance Mode, Screen Wake Lock behavior (including Low Power Mode notice), and auto-scroll smoothness on real hardware.
4. **Cloudflare free-tier consumption (`§10` #22):** Record Cloudflare Workers requests/CPU, D1 storage/reads/writes, and Cloudflare Access seat count in the Cloudflare dashboard **before** and **after** testing to verify comfort within `$0` free-tier limits.

| Check | Device / OS / Browser | Measured Value / Observation | Pass? |
| --- | --- | --- | --- |
| I.1 Prior gates (A2, A3, MR, E–H) | | | Pending |
| I.2 Live Access, IdPs, passkeys, revocation, cold launch | | | Pending |
| I.3 Public-domain ZIP & multi-arrangement import | | | Pending |
| I.3 5,000-song cold launch (`< 3 s`) | | | Pending |
| I.3 5,000-song search (`< 300 ms`) | | | Pending |
| I.3 Typical chart open (`< 250 ms`) | | | Pending |
| I.3 Physical usability, VoiceOver, Wake Lock, auto-scroll | | | Pending |
| I.3 Cloudflare free-tier usage (before / after) | | | Pending |

### I.4 Owner Private MVP Release Sign-Off (`PRD §10` #23)

- [ ] All prior `[Human Gate]` sections (`A2`, `A3`, `MR`, `E`, `F`, `G`, `H`) and Section `I.1`–`I.3` recorded as passed on physical hardware.
- [x] Owner approves private MVP release (`v1.0.0`), merging Milestone D to `main` and deploying `v1.0.0` to production (`--env=""`) (approved December 9, 2026).

---

## J. Slice E0 — Visual Revamp, Compact Lists, Swipe Actions, Bulk Management & Song View (`[Human Gate] E0`)

Run on **preview** (`v1.1.0-preview.<sha>` in **Settings → About**) on physical iPhone and iPad (iOS/iPadOS 27 installed Home Screen PWA + Safari) in both **Light** and **Dark** system appearance:

1. **Hybrid Integrated Accent Bridge Theme & Settings Appearance Switch (`E0-01`):**
   - **Settings Appearance:** Switch between **System**, **Light**, and **Dark** in the revamped **Settings → Preferences** card; verify the entire app, status bar (`theme-color`), and grouped Settings cards switch cleanly and persist across reload.
   - **Dark Mode:** Verify Obsidian-Alabaster surfaces (`#141210` / `#1C1916` / `#26221E`), Warm Gold primary buttons/chords (`#D9A441` / `#EAB354`), Terracotta bridge badges/surfaces (`#E08A5E`), and crisp readability on OLED without harsh pure black or white glare.
   - **Light Mode:** Verify Parchment surfaces (`#FCF8F3` / `#FFFFFF` / `#F4ECE4`), Terracotta primary/chords (`#B04A22` / `#9A4A18`), Warm Gold bridge accents/star fill (`#D9A441`) paired with legible `#85560B` text and star outline (no pink shift on tinted pills).
   - **Performance Mode:** Toggle all 3 chord colors (**Neutral**, **Warm**, **High contrast**), **Light** / **Dark** / **System**, and **High contrast** mode; confirm all 3 chord color options remain visually distinct and readable at 24–32 px font sizes on 390 px iPhone.
2. **Slim Header, Filters Popover & Compact Song Rows (`E0-02`, `E0-03`):**
   - Confirm Library fits noticeably more songs above the fold on iPhone (~60–66 px rows, slim 2-row header with inline Search, Favorites star toggle, and portaled **Filters** popover).
   - Confirm opening **Filters** on iPhone never clips or overflows horizontally, and dismissing via outside tap works cleanly.
3. **Edge-Safe Touch Swipe Gestures & Long-Swipe Commit (`E0-04`):**
   - **Songs:** Short swipe right (starting away from the left screen edge) reveals **Favorite** + **Setlist**; long swipe right expands **Setlist** and opens Add to Setlist on release. Short swipe left reveals **Archive** / **Restore** + **Delete**; long swipe left expands **Delete** and opens the Delete confirmation dialog on release. Confirm swiping from the far left/right 28 px edge still respects iOS system gestures cleanly and vertical momentum scrolling never accidentally opens a swipe drawer.
   - **Setlists:** Confirm swipe right reveals **Perform** only when the setlist has at least 1 song (long swipe opens Perform; ignored on empty setlists), and swipe left reveals **Archive** / **Restore** + **Delete** (long swipe opens Delete confirmation).
4. **Multi-Select Bulk Management (`E0-05`):**
   - Tap **Select**, check multiple songs, and confirm **Add to Setlist** (existing and inline new setlist — navigating directly into the setlist after adding), **Add Tag**, **Favorite/Unfavorite**, **Archive/Restore**, **Export**, and confirmed **Delete** work cleanly offline and sync afterward.
   - Scroll to the last song (and **Show more songs** on libraries with >100 songs) while the fixed mobile bulk bar is visible and confirm they remain clearly visible and tappable above the bulk bar + bottom tab bar.
5. **Song View Header, Back Navigation, Song Map & Unified Section Cards (`E0-06`, `E0-07`, `E0-08`):**
   - Filter Library (e.g., Favorites or search query), open a song, tap **Edit Chart → Done**, then tap **Back** inside the installed Home Screen PWA: confirm 1-tap return to the filtered Library list (and same from **Drafts**).
   - On a multi-section song (including charts mixing `{comment: Intro}` / `{comment: Verse 1}` with `{start_of_chorus}` and Spanish headings like `Estrofa 1`, `Coro`, `Puente`), verify every section renders inside a clean uniform full-border card (no thick left-border artifact), the horizontal **Song Map** ribbon scrolls smoothly without page overflow and jumps to each section card, and no bottom playback bar appears.
   - Spot-check with **VoiceOver** that row actions, Filters popover, revamped Settings controls, bulk bar announcements, and Song Map chips announce clean, natural labels.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| J.1 Hybrid Light/Dark & Performance 3 chord colors | | | Pending |
| J.2 Compact Library header, Filters popover & rows | | | Pending |
| J.3 Edge-safe touch swipe on Songs & Setlists | | | Pending |
| J.4 Bulk actions & bottom-row clearance above bulk bar | | | Pending |
| J.5 SongView Back (installed PWA), Song Map & VoiceOver | | | Pending |

---

## K. Brand Icon & Light/Dark Launch Splash (`[Human Gate] Brand`)

Run on **preview** and **production** on physical iPhone and iPad (iOS/iPadOS 27 Home Screen PWA) and Mac Safari:

1. **Home Screen & Dock Icon:** Remove any older Home Screen shortcut, re-add from Safari (**Share → Add to Home Screen** on iPhone/iPad; **File → Add to Dock** on Mac), and confirm the new **Obsidian & Warm Gold Alabaster Vessel** icon appears cleanly without corner clipping or legacy teal `"AN"`.
2. **Light & Dark Native Launch Splash:**
   - Set iOS/iPadOS Appearance to **Light**, force-quit the installed app, and relaunch (test both portrait and landscape on iPad): verify the warm Parchment (`#FCF8F3`) splash screen with the Terracotta Alabaster Vessel emblem, **"Alabaster Notes"**, and *"Every note, a fragrant offering."* transitions smoothly into the app.
   - Switch iOS/iPadOS Appearance to **Dark**, force-quit, and relaunch: verify the Obsidian (`#141210`) splash screen with the Gold/Terracotta Alabaster Vessel emblem transitions smoothly with no white flash.
3. **Browser Tab Favicon & In-App Mark:** In Safari and Chrome, confirm the tab favicon switches between Terracotta (Light) and Obsidian/Gold (Dark) with both OS appearance and **Settings → Appearance**, and confirm the Alabaster Vessel emblem appears cleanly in the sidebar and **Settings → About**.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| K.1 Home Screen & Dock icon | | | Pending |
| K.2 Light & Dark native splash (portrait & iPad landscape) | | | Pending |
| K.3 Adaptive favicon & in-app brand mark | | | Pending |

---

## L. Slice E1 — Stage Performance & Bluetooth Pedals (`[Human Gate] E1`)

Run on **preview** (`v1.2.0-preview.<sha>` in **Settings → About**) on physical iPhone, iPad (iOS/iPadOS 27 installed Home Screen PWA + Safari), and Mac Safari—including offline in airplane mode after setup:

1. **Bluetooth Page-Turner Pedal Pairing & Key Assignments (`PERF-10`):**
   - Pair a physical Bluetooth page-turner pedal (such as AirTurn, PageFlip, Donner, or iRig BlueTurn in keyboard mode) in OS Bluetooth settings.
   - Open **Settings → Preferences → Foot pedal & keys** (and **Performance Mode → Display → Foot pedal & keys**), test switching presets (**Standard**, **Up & Down Arrows**, **2-Button Arrows**) and assigning custom keys via **Change** (“Press a pedal or key…”).
   - Confirm pressing `Escape` cancels key assignment without closing the dialog, and verify saved assignments persist after closing and reopening the installed app offline.
2. **Stage Page Turns, Overlap & Foot-Switch Stability:**
   - Open a multi-page song in Performance Mode in both portrait and landscape and trigger **Page Down** / **Page Up** from the foot pedal and on-screen buttons.
   - Confirm ~15% visual overlap with zero sliced or skipped chord/lyric lines, confirm holding a foot switch down does not rapid-fire pages, and confirm quick switch taps do not double-turn.
3. **Tap-Any-Chord Diagram Popover (Song View & Performance Mode):**
   - On iPhone (portrait) and iPad (portrait & landscape, across Light, Dark, and High contrast stage themes), tap chords in both Song View and transposed + capo Performance Mode.
   - Confirm Guitar diagrams match the played fret shapes with a single `Sounds [chord] · Capo [fret]` header subtitle, switch to **Piano** preview on a multi-octave slash chord (such as `G/B` or `D/F#`) to verify it fits without clipping, confirm unsupported chords show the calm unavailable notice, and verify that pressing a foot pedal while a diagram is open dismisses the diagram and turns the page.
   - Spot-check VoiceOver and keyboard navigation across tappable chord buttons.
4. **Section-Jump Drawer & “Next up” Stage Footer (`PERF-09`):**
   - On a multi-section song, open **Sections** and jump to a Chorus or Bridge while auto-scroll is running; confirm smooth scrolling and that auto-scroll pauses automatically.
   - In a setlist, confirm the **Next up** strip cleanly shows the next song’s title, effective key and capo, tempo, and rehearsal cue (and **End of setlist** on the final song) without crowding or horizontal overflow on iPhone and iPad.
5. **Per-Song Text Size, Timed Auto-Scroll & Setlist Runtime:**
   - Set distinct text sizes (**This song** vs **All songs**) and scroll speeds on two songs in a setlist, reload offline, and confirm each song keeps its own settings on this device.
   - Open a song with a saved **Duration** (`{duration: M:SS}`, 30 seconds or longer), start **Timed** auto-scroll, and confirm it paces smoothly to the song’s length—including after rotating orientation or changing text size—and confirm **Setlist Detail** and **Setlist Order** show truthful full and partial runtime totals.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| L.1 Bluetooth pedal pairing, presets, custom capture & offline persistence | | | Pending |
| L.2 ~15% overlap page turns, line snapping & repeat/bounce protection | | | Pending |
| L.3 Chord diagram popover (Guitar capo, Piano slash chord, pedal dismiss, VoiceOver) | | | Pending |
| L.4 Section-jump drawer & “Next up” stage footer (iPhone & iPad) | | | Pending |
| L.5 Per-song text size/speed, timed auto-scroll & truthful setlist runtime | | | Pending |

---

## M. Slice E2 — Stage Timing & Offline Tuner (`[Human Gate] E2`)

Run on **preview** (`v1.3.0-preview.<sha>` in **Settings → About**) on physical iPhone, iPad (iOS/iPadOS 27 installed Home Screen PWA + Safari), and Mac Safari—including offline in airplane mode after setup:

1. **iOS Safari Audio Unlock, Audible Sine Click & Silent Switch:**
   - Open Performance Mode on songs with `{tempo}` and `{time}` directives (including `4/4` and compound `6/8`).
   - Confirm audible click defaults **OFF** when entering Performance Mode; tap the click sound toggle (**Turn click sound on**) and confirm crisp audible sine clicks on the 1-bar count-in and steady beats (and that `6/8` feels like natural dotted-quarter beats rather than slow eighth-notes).
   - Toggle the physical iPhone/iPad silent/ring switch to confirm `audioSession` playback behavior and check the calm silent-switch reminder inside the **Tempo & Meter** popover.
   - Lock the screen or switch apps while the pulse is running; confirm the pulse stops cleanly with zero background audio, then restarts cleanly on tap when returning.
2. **Stage Visual BPM Pulse & Drift Check:**
   - Run the visual BPM pulse and 1-bar count-in (e.g., `72 · 4/4` and `66 · 6/8`) for 1–2 minutes alongside a reference metronome on physical iPhone/iPad; confirm zero audible/visual drift and smooth mid-bar click toggling without skipped or doubled beats.
   - Check beat-pip hierarchy (downbeat, secondary accent, regular beat, and hollow inactive baseline) across Light, Dark, and High Contrast Performance themes, and with iOS **Reduce Motion** enabled.
3. **Physical Microphone Permission, Real-Instrument Tuning & Post-Mic Audio Routing:**
   - Open the offline **Tuner** from Performance Mode, **Song View → More song actions → Tuner**, and the standalone **Tools** tab (**Metronome | Tuner**) in airplane mode.
   - Tap **Start Tuner**, allow microphone access, and tune a real guitar, bass, ukulele, or violin (or reference tone) across **Chromatic** and instrument presets (both Auto string detection and tap-to-lock string).
   - Confirm steady cents-gauge tracking (including immediately on first permission grant), verify the orange iOS microphone indicator disappears immediately upon tapping **Stop Tuner**, closing the dialog, switching back to **Metronome** in **Tools**, or switching apps, and verify denying microphone permission displays calm recovery guidance.
   - Immediately after closing the Tuner (or switching **Tuner → Metronome** on **Tools**), turn click sound ON and confirm normal speaker volume (not stuck on low-volume earpiece routing).
4. **Responsive Stage & Tools Fit (iPhone Portrait/Landscape & iPad):**
   - Confirm bottom/sidebar tabs show `Library · Tools · Setlists · Settings` (with drafts accessible via **Library → Filter → Status → Drafts**).
   - Confirm Performance Mode header, timing strip (including during 1-bar count-in and `12/8`), **Tempo & Meter** popover, **Tuner** dialog (including scrolling cleanly on landscape iPhone), **Tools** view (**Metronome** and **Tuner** segments), chart, and footer fit with zero horizontal overflow and comfortable 44×44 touch targets.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| M.1 iOS Safari audio unlock, sine click, `6/8` feel, silent switch & background stop | | | Pending |
| M.2 Visual BPM pulse drift check, mid-bar click toggle & High-Contrast / Reduce Motion | | | Pending |
| M.3 Offline mic permission, real-instrument tuning, indicator teardown & post-mic speaker routing | | | Pending |
| M.4 Responsive 390 px / landscape / iPad fit & 44×44 targets | | | Pending |

---

## N. Slice E3 — Print & PDF Export (`[Human Gate] E3`)

Run on **preview** (`v1.4.0-preview.<sha>` in **Settings → About**) on macOS Safari and physical iPhone / iPad (iOS/iPadOS 27 installed Home Screen PWA + Safari)—including offline in airplane mode after setup:

1. **Single Transposed Chart & Dark-to-Light Ink Fidelity (`BAK-06`):**
   - Switch **Settings → Appearance** to **Dark** (and spot-check direct `Cmd+P` from Performance Mode **Dark + High contrast**).
   - Open **Song View → More song actions → Print / Save PDF**. Confirm the compact header shows the chart preview immediately (with **Options** collapsed by default), then open **Options**, confirm **Key** (`-`, selector, `+`) stays on one horizontal row, transpose the key, set a **Guitar** capo, toggle **1 column / 2 columns** (confirming 2 columns preview immediately even on iPhone) and **Compact / Standard / Large**, switch print instrument to **Piano** (confirm capo hides), and export via macOS **Print → Save as PDF** or iOS/iPadOS Safari **Print → Share → Save to Files** (from an iOS Home Screen PWA, tap **Open in Safari** — or use **Share Link** / **Copy Link** as fallback — to preserve all print options and print natively in Safari, since iOS standalone PWAs suppress `window.print()`).
   - Confirm the suggested PDF filename reflects the song title and key/capo, ink prints crisp dark ink on white paper (no dark background or pale gold text), chords remain anchored above words with zero clipped lines, and the original saved arrangement in Song View is untouched.
2. **Setlist Stage Floor Sheet (1 Page per Set):**
   - Open **Setlist Detail → More setlist actions → Print Stage Floor Sheet** on a 5–9 song setlist (with **Show cues** and **Show setlist notes** toggled on) and a 12–15 song setlist without cues or notes (or with **Show cues** toggled off).
   - Print / Save as PDF on US Letter or A4 and confirm each lands cleanly on **1 standing-distance page** with bold track numbers, titles, effective keys/capo, tempo, durations, and (when shown) cues and notes. Confirm a heavier or longer setlist (for example, 12+ cued songs with notes or 16+ songs) splits evenly (`Page 1 of 2`, `Page 2 of 2`) without clipping songs off the page.
3. **Setlist Chart Booklet (TOC, Pagination & Missing Entries):**
   - Open **Setlist Detail → More setlist actions → Print Chart Booklet** on a multi-song setlist containing key/capo overrides and at least one archived or missing entry.
   - Print / Save as PDF and confirm Page 1 **Table of Contents** lists accurate effective keys/capo, BPM/tempo, durations, and truthful runtime total; every chart starts cleanly on a fresh page with matching `Setlist · #N of Total` header; missing entries remain listed in the TOC without emitting blank chart pages; and **zero blank leading or trailing pages** appear with **Include table of contents** both ON and OFF.
4. **Offline Print & Responsive Preview Fit:**
   - Enable **Airplane Mode** on iPhone/iPad (installed Home Screen PWA), open Print Preview for Single Chart, Stage Floor Sheet, and Chart Booklet, confirm zero horizontal overflow at 390 px iPhone portrait and iPad viewports (including with **2 columns** selected), comfortable 44×44 touch targets on all toolbar controls, and working native print/PDF export offline.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| N.1 Single Transposed Chart, Dark-to-Light ink & Save-as-PDF filename | | | Pending |
| N.2 Stage Floor Sheet 1-page-per-set fit (normal, dense & overflow split) | | | Pending |
| N.3 Chart Booklet TOC accuracy, 1 chart per page & zero blank pages | | | Pending |
| N.4 Airplane-mode offline print & 390 px / iPad responsive preview fit | | | Pending |

---

## O. Slice E4 — Notation Systems & ChordPro Directives (`[Human Gate] E4`)

Run on **preview** (`v1.5.0-preview.<sha>` in **Settings → About**) across desktop and mobile/tablet browsers (including offline):

1. **Display Notation Switcher (`MUS-10`):**
   - Open a song with a key (both major and minor songs, plus slash chords like `D/F#` and `G/B`) and switch **Chord notation** across **English (`C D E`)**, **Solfège (`Do Re Mi`)**, **German (`H`)**, **Nashville (`1 4 5`)**, and **Roman (`I IV V`)** from **Settings → Preferences**, **Song View → More song actions**, **Performance Mode → Display**, and **Print Preview → Options** (confirming Print Preview overrides notation for that print session without changing your saved preference).
   - Confirm chords update live, canonical ChordPro source in the Editor stays English, setlist key overrides stay English, non-English chord diagram popovers show both the notation title and canonical English `Sounds …` subtitle (for both Guitar and Piano), and opening a keyless chart in **Nashville** or **Roman** mode displays English chords with a calm fallback notice.
2. **Solfège Key Import Normalization:**
   - Import an OnSong chart (`Key: Sol` or `Key: [Lam]`) and a ChordPro chart (`{key: Si bemol}` or `{key: Fa sostenido menor}`).
   - Confirm the Import Review card displays the key-normalization note and saves canonical English `{key: G}`, `{key: Am}`, `{key: Bb}`, or `{key: F#m}` so transposition and notation switching work immediately.
3. **`{define}` Custom Chord Shapes (`EDT-11`):**
   - Open a chart with `{define: Cadd9 base-fret 1 frets x 3 2 0 3 3}` (and a higher-position `base-fret 3` shape). Tap the chord in **Song View**, **Performance Mode**, and the **Editor Chord Palette** and confirm the custom fingering renders unclipped with the **Custom shape** caption.
   - Enter an invalid `{define}` in Source mode and confirm a calm inline warning appears without crashing rendering.
4. **`{chorus}` Recall, Pre-Lyric Setup Banner & `{soh}…{eoh}` Vocal Cues (`EDT-11`):**
   - Open a chart with pre-lyric `{comment}` lines, `{start_of_chorus}…{end_of_chorus}`, a standalone `{chorus}` recall, and both top-level and nested `{soh}…{eoh}` vocal cues.
   - Confirm pre-lyric comments render as a top **Notes** banner (omitted from the Song Map), `{chorus}` expands the previous chorus body (honoring live transposition, capo, and notation), and `{soh}…{eoh}` cues render cleanly both top-level and inside a section (and inline SongBook `{soh}(Louder){eoh}` pairs stay intact inside lyric lines).
5. **Visual ↔ Source Editor Round-Trip (`EDT-11`):**
   - Open a chart containing `{define}`, `{chorus}`, pre-lyric `{comment}`, and standalone `{soh}…{eoh}` in the Chart Editor.
   - Confirm it opens directly in **Visual** mode with zero spurious custom-formatting warning, edit lyrics in Visual mode, switch **Visual ↔ Source ↔ Preview**, and confirm all directives round-trip byte-for-byte.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| O.1 Five notation systems across Settings, Song View, Performance & Print + keyless fallback | | | Pending |
| O.2 Solfège key import normalization (OnSong & ChordPro) | | | Pending |
| O.3 `{define}` custom diagrams in Song View, Performance & Editor Palette + Source warning | | | Pending |
| O.4 `{chorus}` recall, pre-lyric setup banner & `{soh}…{eoh}` vocal cues | | | Pending |
| O.5 Visual ↔ Source round-trip safety with zero spurious custom-formatting warning | | | Pending |

---

## P. Slice E5 — Ukulele & Bass Chord Diagram Adapters (`[Human Gate] E5`)

Run on **preview** (`v1.6.0-preview.<sha>` in **Settings → About**) across desktop and mobile/tablet browsers (including offline):

1. **Instrument Preference & Capo Gating (`MUS-07`, `MUS-11`):**
   - Switch **Instrument** across **Guitar**, **Ukulele**, **Bass**, and **Piano** in **Settings → Preferences**.
   - Confirm **Guitar** and **Ukulele** show capo controls in Setlist Detail, Performance Mode Key & Capo Dialog, and Print Preview Options, while **Bass** and **Piano** hide capo controls and display sounding chords without deleting saved setlist capo overrides.
2. **Ukulele & Bass Diagrams in Chord Popover (`MUS-11`):**
   - In Song View and Performance Mode (including with transposition + capo active and non-English notation such as German or Solfège), tap common major, minor, 7th, and slash chords (`D/F#`, `G/B`, `Am/G`) and switch across all 4 popover tabs (**Guitar**, **Ukulele**, **Bass**, **Piano**).
   - Confirm `G C E A` / `E A D G` string labels, distinct Bass root/bass square marker, notation-consistent Bass slash captions, capo-aware titles on Guitar/Ukulele vs sounding titles on Bass/Piano, consistent popover sizing, and calm unavailable fallback on unsupported chords (`C13`, `E/C#`).
3. **Editor Chord Palette & Canonical Safety (`MUS-07`, `MUS-11`):**
   - Open a song in the Chart Editor, switch the Chord Palette instrument to **Ukulele** and **Bass**, preview current and candidate chords, insert/replace a chord, and confirm canonical ChordPro source stays instrument-independent English.
4. **Print Preview & Mobile Ergonomics:**
   - Open Single Chart and Setlist Print Preview, switch to **Ukulele** (capo shown) and **Bass** (capo hidden), and confirm zero horizontal overflow and comfortable touch targets on iPhone/iPad across Settings, Popover, Key Dialog, Palette, and Print Options.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| P.1 Four-instrument preference & capo gating (Ukulele shows capo; Bass hides capo & keeps saved overrides) | | | Pending |
| P.2 Ukulele (GCEA) & Bass (EADG) diagrams in Chord Popover with capo, notation & unavailable fallback | | | Pending |
| P.3 Editor Chord Palette Ukulele & Bass previews without mutating canonical ChordPro | | | Pending |
| P.4 Print Preview instrument selector & mobile 390px ergonomics | | | Pending |

---

## Q. Slice E6 — Spanish UI (`[Human Gate] E6`)

Run on **preview** (`v1.7.0-preview.<sha>` in **Settings → About**) across desktop and mobile/tablet browsers (including offline):

1. **Settings Language Switch & Offline Persistence (`PRD §5.2`):**
   - Open **Settings → Preferences** and confirm **Language** (`English` | `Español`) sits directly beneath **Appearance** (and is absent from main navigation and Performance Mode).
   - Switch to **Español**, verify live Spanish navigation, headings, document title (`Ajustes · Alabaster Notes`), and `<html lang="es">`, then reload both online and in **Airplane Mode** to confirm the mounted app opens directly in Spanish (static pre-mount boot splash / iOS splash PNGs / web manifest description remain English by design). Switch back to **English** and confirm everything reverts cleanly.
2. **Spanish Copy Tone, Tagline & Naturalness (`COPY.md`):**
   - Review the proposed Spanish tagline (*Cada nota, una ofrenda fragante.*), informal **`tú`** voice, and worship/music terminology (`cancionero`, `cifrado`, `arreglo`, `Listas`, `Fuente`, `Modo escenario`, `Tocar`) across Library, Song View, Chart Editor, Import, Setlists, Tools, Performance Mode, Print Preview, Backup/Restore, Sync, and Settings. Confirm phrasing feels calm, warm, natural, and free of developer jargon.
3. **Localized Dates, Numbers & Canonical Preservation:**
   - Verify Spanish date formatting on song last-edited lines, setlist dates, and backup/sync timestamps, Spanish decimal frequency in **Tools → Afinador** (`440,0 Hz`, or `440.0 Hz` on regional Spanish locales such as `es-MX` / `es-US`), and Spanish `ñ` title sorting. (Note: English-UI users on a non-English OS now see `en` date/number formatting rather than OS-locale dates.)
   - Confirm switching between English and Spanish leaves canonical ChordPro source, chord tokens, song lyrics, song language metadata (`en` / `es`), and your **Chord notation** preference completely untouched.
4. **Mobile, Tablet & Desktop Layout Fit (`PRD §5.2`):**
   - Inspect Spanish screens on iPhone (`390 px`), iPad, and desktop in both Light and Dark themes. Confirm zero horizontal overflow, unclipped bottom tab labels (`Biblioteca`, `Herramientas`, `Listas`, `Ajustes`), unclipped `SwipeRow` actions (`Favorita` / `Quitar`, `Lista`, `Archivar`, `Eliminar`, `Tocar`), clean Chord Diagram Popover and Editor controls, and comfortable `44×44 px` touch targets.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| Q.1 Settings Language switch, `<html lang>`, offline reload & no duplicate nav/stage switcher | | | Pending |
| Q.2 Owner sign-off on Spanish tagline, `tú` voice & natural phrasing across screens | | | Pending |
| Q.3 Spanish dates, decimal Hz, `ñ` sorting & canonical ChordPro/metadata preservation | | | Pending |
| Q.4 Mobile (390 px), iPad & desktop Spanish layout fit and `44×44 px` touch targets | | | Pending |

---

## R. Slice E7 — Catalog Quality Audit, Mobile Source Toolbar, Swipe Customization & Importer Polish (`[Human Gate] E7`)

Run on **preview** (`v1.8.0-preview.<sha>` in **Settings → About**) on physical iPhone/iPad (iOS Safari / installed PWA) and desktop (including offline):

1. **iOS Keyboard-Preserving Source Toolbar & Quick Guide:**
   - Open a long chart in **Source** mode on iPhone/iPad, scroll to the bottom line, and focus the editor to bring up the iOS software keyboard.
   - Confirm the sticky quick-insert row stays reachable in the viewport; tap `[ ]`, `/`, `#`, `Verse`, `Chorus`, `Note`, `Vocal`, and toggle **Guide** to tap an example snippet. Confirm the software keyboard stays open without flickering/dismissing, horizontal scrolling along the toolbar never misfires an insert, text inserts at the caret or wraps selected text cleanly, and **Undo** reverts cleanly.
2. **Settings Swipe Customization:**
   - Open **Settings → Preferences → Swipe actions**, customize **Library & Drafts** and **Setlists** swipe right, swipe left, and long-swipe (including assigning **Add tag** / **Duplicate** and turning **Long swipe** off).
   - Reload offline and confirm custom swipe actions persist on this device, Delete still opens a confirmation dialog, and **Reset to defaults** restores the E0 defaults cleanly.
3. **Catalog Quality Audit, Spelling Unifier & Backup Round-Trip:**
   - Open **Settings → Catalog quality** with songs containing inconsistent artist/tag spellings (e.g., `"Hillsong"` vs `"HILLSONG"`, `"Worship"` vs `"WORSHIP"`).
   - Unify both an artist group and a tag group (including typing a custom spelling), confirm updated songs and tags appear in Library search offline, sync cleanly to a second device without conflicts, and export → restore a full ZIP backup cleanly with zero duplicate-tag error.
   - Tap a song under **Songs missing a key** or **Songs missing an artist** and verify **Back** returns cleanly to **Catalog Quality**.
4. **Importer Upgrades & Bilingual Copy (`EN` / `ES`):**
   - In **Import Charts**, test a `{new_song}` multi-song file or paste, a UTF-16 `.txt`/`.cho` chart, and a chart containing web entities (`&amp;`, `&#39;`, `&oacute;`), verifying clean review cards and truthful review notes.
   - In **Setlists → Import Setlist**, import a Setlist Helper `.csv` and `.html` setlist export, verifying library song matching, key/capo/notes overrides, and atomic setlist creation.
   - Spot-check all new E7 screens in both **English** and **Español** at 390 px with zero horizontal overflow.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| R.1 iOS keyboard-preserving sticky Source toolbar, horizontal scroll & inline quick guide | | | Pending |
| R.2 Settings swipe customization across Library & Setlists, offline persistence & Reset to defaults | | | Pending |
| R.3 Catalog Quality Audit, atomic artist/tag unification, search, sync & backup export→restore round-trip | | | Pending |
| R.4 `{new_song}` split, UTF-16, entity cleanup, Setlist Helper CSV/HTML import & EN/ES 390 px layout | | | Pending |

---

## S. Slice G1 — Temporary Camera / Image / PDF OCR & Batch Conversion (`[Human Gate] G1`)

Run on **preview** (`v1.9.0-preview.<sha>` in **Settings → About**) on a physical iPhone/iPad (installed Home Screen PWA & Safari) and desktop (including airplane mode):

1. **Zero Initial Download & Opt-In Language Packs (`IMP-08`, `OFF-01`):**
   - Open **Import Charts** before downloading any scan language and confirm **English** and **Español** both show **Not downloaded** with realistic combined MB sizes.
   - Download **English** (and **Español** if testing Spanish charts), confirm download progress completes cleanly (and `*.traineddata.gz` passes SHA-384 without Cloudflare double-encoding `Content-Encoding: gzip`), confirm status updates to **Available offline**, then test **Remove** and re-download once to verify cleanup.
2. **Physical iOS Camera Capture & Paper-Chart OCR (`IMP-05`, `IMP-06`, `IMP-07`):**
   - Tap **Take photo** on iPhone/iPad, photograph a real printed paper chord chart (ideally including slash chords such as `D/F#`, accidentals such as `F#m`/`Bb`, and light handwritten notes), and confirm the camera returns cleanly without crashing or locking Safari.
   - Open **Review side by side**, verify temporary image preview, zoom, highlight boxes, and **Lines to check** flags, edit any misread chord or word, accept to the import list, and save to the library.
3. **Selectable & Scanned PDF Import + Batch Conversion (`IMP-05`, `IMP-08`):**
   - Before downloading a scan language (or after removing it), import a selectable-text PDF from Files / iCloud Drive and verify it converts as **Text from PDF** without prompting to download a scan language.
   - Queue a multi-file batch mixing a scanned PDF and a photo, verify **Previous / Next** review navigation, test **Discard scan** on one item and **Cancel conversion** on a running batch, and confirm discarded/canceled items never appear in the library.
4. **Offline Scanning & Zero Persistent Scans (`OFF-01`, `IMP-07`):**
   - With **English** (or **Español**) showing **Available offline**, enable **Airplane Mode**, capture/select a photo and a PDF, verify both convert completely offline, and confirm Settings → About lists all third-party notices (including `tesseract.js`, `tesseract.js-core`, `pdfjs-dist`, `@tesseract.js-data/eng`, `@tesseract.js-data/spa`, and the IJG attribution).
   - Spot-check **Scan paper chart or import PDF** and **Review side by side** in both **English** and **Español** at 390 px (iPhone) and iPad width with zero horizontal overflow.

| Check | Device / OS / Browser | Observation | Pass? |
| --- | --- | --- | --- |
| S.1 Opt-in English / Español pack download, truthful sizes, Available offline & Remove | | | Pending |
| S.2 Physical iPhone/iPad camera capture, real paper-chart alignment, Lines to check & side-by-side edit | | | Pending |
| S.3 Selectable PDF skips OCR download; scanned PDF + photo batch, Discard & Cancel cleanup | | | Pending |
| S.4 Airplane-mode offline scanning, EN/ES 390 px layout & Settings → About license notices | | | Pending |
