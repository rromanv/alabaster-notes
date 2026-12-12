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

The owner sets up Cloudflare Access and deploys by following [`docs/cloudflare-access-setup.md`](docs/cloudflare-access-setup.md).

## What Slice A3 adds

Slice A3 connects the app to your account and brings your songbook onto the device, so it opens offline from then on.

- **First download:** After you sign in, the app registers the device and downloads your whole songbook ("Bringing your songs to this device…"). It is checked in full and saved in one step, so a failed or interrupted download leaves nothing half-saved. An interrupted download starts over by itself when the connection or the page comes back; a failed one offers **Try Again**.
- **Ready offline means both:** **Ready offline** appears only when the app files are verified *and* your songbook is fully saved. After that, Library, Drafts, Setlists, and Settings open in airplane mode with no request to the server.
- **Signed out is not an emergency:** If your Cloudflare Access session ends, your saved songbook stays on the device and keeps opening offline. Settings says you're signed out and offers **Sign In**; nothing redirects you by itself. A sign-in page is never saved in place of app files.
- **One songbook per account:** Each account's songbook is kept separately on the device. Signing in as someone else shows who owns the saved songbook and changes nothing until you confirm **Switch Account**; switching back reopens the first songbook without downloading it again.
- **Settings → Account** shows whose songbook is on the device and, under **For support**, the Account ID.

What A3 did not do: songs and setlists couldn't be browsed, searched, created, or edited (Library, Drafts, and Setlists showed saved counts only; Slice B2 added songs), nothing syncs after the first download, and there is no in-app sign-out or device removal (those move to Slice C2, with backup export). Testing on real iPhones, iPads, and Macs is the owner's checklist in [`docs/device-verification.md`](docs/device-verification.md) (`[Human Gate] A3`, pending).

## What Slice B1 adds

Slice B1 builds the ChordPro and music-theory engine that later slices will use to render, transpose, and edit charts. Nothing new appeared in the app with B1 itself: Slice B2's song view is the first screen that uses the engine, and Slices B3 (editor) and C1 (performance mode) use more of it.

- **Chart reading without losing your text:** Parses ChordPro sections, lyrics, chord anchors, comments, chorus recalls, literal blocks (such as tabs and chord grids), and metadata while keeping the original chart text untouched. Unknown directives, Spanish accents, and formatting are never rewritten or discarded, and unreadable lines are shown as written instead of blocking the rest of the chart.
- **Transposition and key spelling:** Transposes supported chords—including accidentals, extensions, and slash bass—across all 12 pitch classes without changing the saved arrangement. Mid-song key changes move together in source order, with each section spelled for its target key (using conventional spellings such as `F#` major and `Eb` minor, and a neutral sharp/flat table when a chart has no key or is in `C` major / `A` minor). Bracketed markings that aren’t recognized chords (such as `[Chorus]`, `[x2]`, or solfège names) stay as written and raise a quiet notice when transposing or using a capo; `[*annotations]` render as cues and never transpose. A separate source-rewrite path is ready for a future “save as new arrangement” action and refuses any chart that could be partly transposed.
- **Capo (shapes vs. sounding key):** Tracks the sounding key and capo shape key separately. Guitar shapes shift down by the capo fret (including slash bass) while the sounding key, original chart, and piano view stay unchanged. A chart’s own `{capo}` directive is shown as a hint only; Alabaster Notes never adjusts chords automatically from it.
- **Guitar diagrams:** Uses a small, original, built-in collection of standard-tuning shapes (open shapes, movable E- and A-shape templates, a `dim7` shape, and common explicit slash chords), each checked automatically against chord-tone rules and lowest-note bass rules. When a chord isn’t covered, the chord stays preserved and the view says a diagram isn’t available yet instead of inventing a fingering.
- **Piano view and key suggestions:** Highlights sounding chord tones and slash bass on a 2–4 octave keyboard (within `C2–B5`) with a distinct marker for the bass note and accessible note-name labels, ignoring capo. Also supplies major and minor scale notes and diatonic chord suggestions (including harmonic-minor `V` and `V7`) for the future editor palette.

B1 read chart structure with `ChordSheetJS`; Slice B1.1 replaces it with an in-house parser (see [What Slice B1.1 changes](#what-slice-b11-changes)).

### Chart metadata for developers

`parseChart(source)` maps ChordPro directives into `ChartMetadata` for Slice B2’s indexed library fields:

| Field | Source directive(s) | Notes |
| --- | --- | --- |
| `title`, `subtitle` | `title`/`t`, `subtitle`/`st` | All values kept in order (arrays); first is primary |
| `artist`, `composer`, `lyricist` | Same names | Arrays (all values kept in order) |
| `album`, `year`, `duration`, `copyright` | Same names | Arrays, text as written |
| `key` | First `{key}` / `{meta: key}` (no selector) | Sounding key (`{ tonic, mode }`), or `null` with `invalidKey` |
| `tempo`, `tempoBpm`, `time` | `tempo`, `time` | Text as written; `tempoBpm` populated when `tempo` is a plain number |
| `capo` | `capo` | Chart’s own capo hint (`0–11`, else `invalidCapo`); never applied automatically |
| `language` | `meta: language` | Text as written (e.g. `es`, `en`) |
| `custom` | Other `meta: name value` and `x_*` | Map of directive name to array of values |

### Guitar chord-tone rules for developers

Every built-in guitar voicing is validated automatically against these essential and optional tones (plus the written bass note for slash chords); other recognized qualities receive a piano view and show “unavailable” on guitar:

| Quality | Essential tones | Optional tones |
| --- | --- | --- |
| `maj`, `m` | root, 3rd | 5th |
| `5` | root, 5th | — |
| `sus2`, `sus4` | root, 2nd / 4th, 5th | — |
| `7`, `maj7`, `m7` | root, 3rd, 7th | 5th |
| `7sus4` | root, 4th, 7th | 5th |
| `6`, `m6` | root, 3rd, 6th | 5th |
| `add9` | root, 3rd, 9th | 5th |
| `9` | root, 3rd, 7th, 9th | 5th |
| `m7b5` | root, ♭3, ♭5, ♭7 | — |
| `dim` | root, ♭3, ♭5 | — |
| `dim7` | root, ♭3, ♭5, 𝄫7 | — |
| `aug` | root, 3rd, ♯5 | — |

## What Slice B2 adds

Slice B2 turns your downloaded songbook into a working library you can browse, search, add to, and export offline. Every change is saved on this device and queued for sync (which arrives in Slice C3); nothing syncs yet.

- **Library and Drafts:** Browse your songs and drafts, search by title, alternate title, author, lyrics, tag, key, or language (with or without accents, including `F♯`/`F#` and `español`), sort by title or recent edits, and filter by favorites, language, tags, or status (active songs, drafts, or archived). While the search index warms up, typing searches titles right away; long libraries load 100 songs at a time.
- **Song pages:** Read a song’s details and chart as written, switch between arrangements, add, rename, or delete arrangements (keeping at least one), mark a song as a draft or finished, favorite, duplicate, archive, restore, or delete it. Archiving and deleting always ask for confirmation first.
- **New songs and Edit Details:** Create songs or drafts with only a title required. Song details (title, alternate title, language, tags, notes, source reference) live on the song; chart details (artist, composer, key, tempo, time, copyright) update only the lines you edit in the chosen arrangement’s ChordPro. If the song changes in another window while you edit, your input stays on screen and **Load Latest** brings in the other window’s updates while keeping your edits. If a save fails, **Try Again** and **Export a Copy** keep your work from being lost.
- **Import Charts:** Pick `.chordpro`, `.cho`, `.chopro`, `.crd`, `.txt`, text `.onsong`, or `.zip` chart archives (including `charts.json` multi-arrangement exports, up to 100 loose files at once), or paste a chart. You review every chart before anything is saved: detected format (with manual override), title and key, optional title or artist suggestions, lines worth checking, a chart preview, a plain text box for fixes, and duplicate detection. Choose to import each chart as a new song, add it as an arrangement of an existing song, or skip it. Untouched ChordPro files are stored byte for byte; chords-over-lyrics and OnSong text convert without dropping a character. Every chosen chart is saved together in one step, or nothing changes.
- **Export:** Export any arrangement as ChordPro or plain text (chords above lyrics), or select songs (including **Select all** across your current filter) to export a ZIP of chart files. Files are handed to your browser to save or share; Alabaster Notes never claims a file was saved. Batch export produces chart files, not a full backup (full backup and restore arrive in Slice C2).

What B2 does not do yet: full visual and source chart editing arrives in Slice B3; transposition, capo controls, setlists, and performance mode arrive in Slice C1; full backup/restore and device removal arrive in Slice C2; cloud sync arrives in Slice C3. The 5,000-song search speed target is benchmarked in automated tests and will be measured on real devices in Milestone D once C2 restore can load a 5,000-song library. Testing B2 on real iPhones, iPads, and Macs (`[Human Gate] B2`, on a build that includes Slice B1.1) passed on December 5, 2026.

## What Slice B1.1 changes

Slice B1.1 replaces `ChordSheetJS` with an in-house ChordPro parser built on B1's lexer, and makes the license notices complete. Nothing else in the app changes. The owner chose this on December 5, 2026, because the `ChordSheetJS` license (GPL-2.0-only) can't be combined with the Apache-2.0 packages in the same bundle.

- **Charts read as before, with a few listed edge-case differences:** The new parser was checked against the old one on 84,813 charts (the fixtures and goldens, the test charts, the seed library, a bank of directive and formatting forms alone and in chart context, and one-character and one-line edits of every fixture) and on 120,000 random multi-edit charts. Every difference matches one of the cases listed in `PLAN.md` (§3.6, §12 and §13):
  - **Lines that now read:** a stray backslash (such as `It\'s`, with the backslash kept), a closing literal-block line followed only by spaces or tabs, `%{…}` text, and directive text that only partly looks like attributes (such as `{t label="A" B}`, kept as its value).
  - **Charts that now read normally instead of all-as-written:** directives with names like `constructor` or `toString`, and empty literal blocks (such as `{start_of_tab}` followed immediately by `{end_of_tab}`).
  - **Empty or invalid `{meta}` lines:** an empty `{meta}` is now one unreadable line instead of affecting the whole chart, while a `{meta}` with an invalid inner name (such as `{meta:] x}`) is now marked unreadable instead of creating a blank key.
  - **Section warnings:** nested sections and mismatched section ends are reported once instead of twice, and differently capitalized pairs (such as `{START_OF_VERSE}` with `{eov}`) no longer warn.
  - **Three rare cases:** an empty `%{}` inside a directive no longer makes the whole chart unreadable; an unclosed `{` after a `{` inside a directive changes the order of the reported issues and counts one fewer line as a repair; and a literal block that ends after other text on its line (or is empty), with a `{` left open onto the next line before or after it, no longer reads the lines nearby one out of step (the chart is shown as written instead, or reads normally).
  - The saved chart text itself never changes.
- **`ChordSheetJS` is gone** from the app, the lockfile and every bundle, along with its GPL notice and source offer.

### Licenses

**Settings → About** lists every piece of open-source code in the app and its service worker, with its license (and version, when it has one), and opens each full license text offline. That covers bundled packages, packages the stylesheet imports, helpers the build tools add, code a package carries inside its own files (such as `pako` and the browserify loader inside `JSZip`, the Radix and focus-layers code inside `reka-ui`, or modern-normalize inside Tailwind CSS), and code copied into the app (from `shadcn-vue`). Every license is one `AGENTS.md` allows; `JSZip` is used under its MIT option.

The hand-reviewed inventory is `scripts/provenance.ts`. `pnpm notices` writes `src/client/legal/notices.generated.ts` from the build, and `pnpm build` fails when:

- a bundled package, a package any stylesheet reaches through `@import` (the build records every stylesheet it reads, and the check also follows nested, `url()`, subpath and wildcard imports and paths into `node_modules`; a test builds fixtures with the pinned toolchain to check this; an absolute or URL import, or a stylesheet that can't be found, fails the build), or an injected build helper isn't in the inventory, or an inventory entry no longer matches the build (including any version change);
- a license isn't allowed, lacks a reviewed choice for an `OR` license, or is missing its text;
- an emitted file isn't accounted for;
- `pnpm-lock.yaml`, a chunk map, or any file in `dist/` mentions `ChordSheetJS`;
- `src/client/legal/notices.generated.ts` is out of date with the build;
- a shipped package has a comment line that credits other code or carries a copyright (in the JS files the build ships, their source maps' sources, or the stylesheets it reads) that `scripts/provenance.ts` hasn't reviewed, or a reviewed one is gone. The scan matches the usual wording ("copied from", "adapted from", "Credit:", "Copyright", a Stack Overflow link and similar); code copied without a comment still needs a person to find it.

## What the mid-review cleanup changes

A cleanup between Slices B2 and B3 (`PLAN-MIDREVIEW.md`). It adds no new features; it fixes what a review of the code found and makes the screens easier to use.

- **Saves, imports and account switches tell the truth:** Edit Details never says a song was saved when its first chart couldn't be written, and artist, composer and copyright limits apply only to what you change, so an imported chart with a long credit still saves. Switching accounts confirms exactly what the dialog showed, and if the songbook you're leaving can't be read, it waits and offers **Try Again** instead of switching. Import reads each file on its own and keeps your pasted text and review cards when the songbook can't be read.
- **Selections follow your search:** changing the search or filters keeps only matching songs selected, so an export never includes songs that are no longer listed. A missing app file offers **Reload** without touching your songbook, and search falls back to titles instead of failing.
- **One set of controls:** forms, filters, import cards and dialogs use the same shadcn-vue components, with 44×44 targets, clearer spacing, **Delete Song** set apart, and a destructive confirm button that's readable in light and dark.
- **Keyboard, screen reader and Reduce Motion:** focus moves to the song or form heading even when the song is read after the screen opens; form errors appear once you leave a changed field or try to save, and Save moves to the first one; busy **Prepare**, **Save** and **Import** buttons keep focus and ignore a second press; status lines are announced reliably; tag filters are one tab stop; Reduce Motion stops dialog zoom and the spinner.
- **Clearer place:** the browser tab names the song you're on and stays steady when you change filters or arrangements, and **Library** stays highlighted on a song and on Import.
- **Under the hood:** one source for field limits, shared account-notice wiring, unused code and tests removed, and the Worker gets generated binding types, an injected clock, error-level logs for server faults and clean handling of refused key responses.

Testing on real iPhones and iPads (`[Human Gate] MR`) is pending.

## What Slice B3 adds

Slice B3 adds the chart editor. Open a song and tap **Edit Chart** to edit its chart offline, in either of two views of the same ChordPro text; each view saves the text on this device as you type.

- **Visual:** Type lyrics as plain text and see chords above the words. Add a chord at the cursor from **Chords**, or tap a chord to replace or remove it. Lines the visual editor can't change (song details, notes, tabs, custom directives) are shown exactly as written, each with a short label saying what it is, and say where to change them. Typing `[` opens the chord field in **Chords**. A chart with formatting the visual editor doesn't support yet opens in Source, with a notice, and Visual asks before opening it.
- **Source:** Edit the ChordPro text directly, with highlighting, chord suggestions after `[`, and every problem the chart reader finds listed under **Lines to check**, each with its line (or marked as applying to the whole chart). Line endings (CRLF, LF or CR) and a leading BOM are kept exactly; typing never rewrites them.
- **Preview:** See the chart as the song screen shows it, alongside the editor on a wide screen.
- **Chords:** Suggestions come from the key at the cursor (or a key you choose for this session), and the chart's own chords are listed too. Pick or type a chord to see its guitar or piano diagram (when one is available); nothing changes until you press Insert, Replace, or Remove. The instrument choice is a device preference and never changes the chart.
- **Sections:** Add, rename, duplicate, move (with buttons or by dragging) and delete sections. Each change is one exact edit of the chart's lines.
- **Undo, saving and other windows:** Undo and redo work across both views. Autosave writes about a second after you stop typing (and every few seconds while you keep typing), and says **Saved**, or **Saved on this device** while offline, only once the chart is stored. If a save fails, your text stays on screen, with a way to try again and **Export a Copy**. If another window changes the same chart, a window with no unsaved changes shows the new version; one that has them keeps them and offers **Save as New Arrangement** or **Load Latest**. Leaving the editor saves first. Switching accounts, from Settings or from the notice the editor shows when you're signed in as someone else, saves open charts first and names any that couldn't be saved, with **Export a Copy**; the editor takes no changes while the switch runs.

What B3 does not do yet: transposition and capo controls arrive in Slice C1; resolving sync conflicts between devices arrives in Slice C3. The editors load only when a chart is opened for editing, and are kept on this device for offline use. Testing on real iPhones, iPads and Macs (`[Human Gate] B3`) is the owner's checklist in section E of [`docs/device-verification.md`](docs/device-verification.md), pending.

## What Slice C1 adds (`v0.1.0`)

Slice C1 brings setlists, distraction-free performance mode, and non-disruptive updates offline.

- **Setlists:** Create, rename, add optional calendar dates and notes to, duplicate, archive/restore, and delete setlists offline. Add songs (including the same song more than once, excluding drafts by default unless toggled), reorder entries with touch-friendly Up/Down buttons or drag-and-drop, and set per-entry arrangements, setlist keys, guitar capo frets (shown when Guitar is selected), and performance notes without changing the original arrangement.
- **Missing & archived resolution:** Deleting a song or arrangement, or archiving a song, never silently drops setlist entries; entries show a clear notice with explicit **Pick Another Arrangement**, **Restore Song**, or **Remove from Setlist** controls.
- **Portable setlist bundles:** Export and import `.zip` setlist bundles offline with versioned `setlist.json` references and individual UTF-8 `.chordpro` files, checked before anything is saved, with a preview that never overwrites existing charts or brings back deleted songs (portable setlist bundles aren’t a full library backup).
- **Performance mode:** Open any song or setlist in a distraction-free, full-screen layout that stays clear of device notches and home bars, with adjustable text size, line spacing, chord colors, contrast, theme (light/dark/system, including open dialogs), and chords-or-lyrics display saved locally per device. Navigate with large Previous/Next and Page Up/Page Down touch targets, song jump, optional swipe gestures, guarded keyboard shortcuts, and smooth auto-scroll that pauses automatically on manual scrolling, song changes, or hiding the app.
- **Live transposition & capo:** Transpose sounding harmony and adjust guitar capo during performance without changing the original arrangement, apply overrides back to a setlist entry, or explicitly **Save as New Arrangement**.
- **Screen Wake Lock & non-disruptive updates:** Requests Screen Wake Lock while performing (reacquiring it when you return to the app and showing a calm banner when unavailable), suppresses background network checks and login dialogs during performance, and shows an **Update Ready** notice only outside Performance Mode that saves open edits first and refuses to reload if you still have unsaved work or another window is performing.
- **Preferences & version visibility:** **Settings** now includes the **Instrument** (`Guitar` / `Piano`) toggle and displays the semantic version and commit SHA (`v0.1.0 (<sha>)`, or `v0.1.0-preview.<sha>` when built with `DEPLOY_CHANNEL=preview`) alongside the build ID.

What C1 does not do yet: full-library backup/restore and device removal arrive in Slice C2, and multi-device sync arrives in Slice C3. Physical iOS/iPadOS 27 hardware verification for Slice C1 is tracked in section F of [`docs/device-verification.md`](docs/device-verification.md) (gated under Milestone D).

## What Slice C2 adds (`v0.2.0`)

Slice C2 adds full offline backup and restore, keeps your backup status truthful, and separates signing out online from erasing a device’s local songbook.

- **Full-library backup export:** From **Settings → Backup & Restore**, export your entire songbook offline as a portable `.zip` containing a versioned `backup.json` manifest, readable UTF-8 `.chordpro` chart files, setlists (including overrides and missing-arrangement placeholders), tags, display and instrument preferences, and any unresolved local drafts or open conflicts—never sign-in credentials, tokens, or account identifiers. **Last backup:** updates only after you actually hand the file off via **Save File** or **Share…**.
- **Validated preview & atomic restore:** Open **Restore From Backup…** offline to inspect any `.zip` backup before anything changes on your device. Choose **Merge With Songbook** (with conflict handling: keep both, keep existing, or replace existing) or **Replace Songbook** (with an explicit warning and an inline **Export Backup First** option), plus opt-in checkboxes for preferences and unresolved drafts. Restores run atomically—if validation fails or the songbook changes underneath, nothing is half-written.
- **Separate online Sign Out:** From **Settings → Account**, **Sign Out** (when online) ends your Cloudflare Access browser session while leaving your local songbook, setlists, and unsynced edits intact on the device.
- **Guarded Remove Local Data:** **Remove Local Data** works online or offline, warns when unsynced edits, open editor drafts, or recovered drafts exist (offering **Export Backup First** and **Export a Copy**), checks that no other tab is open or performing so nothing is erased unseen, clears this device’s local songbook, and pauses automatic re-download until you choose **Sign In** again.

What C2 does not do yet: incremental multi-device sync and two-version conflict resolution arrive in Slice C3. Physical iOS/iPadOS 27 hardware verification for Slice C2 (Files/iCloud Drive Share handoff and Cloudflare Access logout) is tracked in section G of [`docs/device-verification.md`](docs/device-verification.md) (gated under Milestone D).

## What Slice C3 adds (`v0.3.0`)

Slice C3 adds incremental multi-device cloud sync and non-destructive two-version conflict recovery while keeping offline editing and Performance Mode completely uninterrupted.

- **Foreground sync & Performance Mode isolation:** Sync runs strictly in the foreground on launch, reconnect, returning to view, local edits (debounced), and explicit **Sync Now**—never polling in the background and never touching the network or writing to IndexedDB while any tab holds the shared Performance Mode lock (`PERF-08`). When Performance Mode ends, deferred sync resumes automatically once the lock settles.
- **Two-version conflict recovery:** When two devices edit or delete the same item offline, both versions are preserved untouched—no silent overwrites. Review conflicts side by side in **Compare Versions** (**This device** vs **Other device**, with differing fields highlighted and localized timestamps) and choose **Keep Both as Arrangements** (or **Keep Both as Songs** / **Keep Both as Setlists** / **Save as New Copy**), **Keep This Device**, **Keep Other Device**, or **Keep Deleted** with atomic child cleanup.
- **Honest 14-state status & recovery (`Settings → Sync`):** Displays the exact sync state across offline, pending, syncing, paused, auth-required, storage-full, conflict, and error states, honors `Retry-After` cooldowns before making requests, and lets you retry, open, or discard rejected changes cleanly.
- **Atomic D1 sync API & migration (`0002_c3_sync.sql`):** Adds `POST /api/sync/push` and `GET /api/sync/changes` backed by `applied_operations`, `library_sync_state`, and `sync_changes.op_id`. Every push operation runs in a single D1 transaction with optimistic revision preconditions, parent/child integrity guards across all six entity types, and durable idempotent receipts so retried requests never duplicate work. `GET /api/sync/changes` is strictly read-only, returns `lastOpId` for echo matching, and responds with `410 CURSOR_EXPIRED` when compacted history requires a non-destructive full-snapshot reconciliation.
- **Upgrade tip:** Apply `drizzle/0002_c3_sync.sql` to D1 before deploying the `v0.3.0` Worker. Devices holding offline edits accumulated on `v0.2.0` or earlier should export a full backup from **Settings → Backup & Restore** before their first online sync. Physical iOS/iPadOS 27 hardware verification for Slice C3 is tracked in section H of [`docs/device-verification.md`](docs/device-verification.md) (gated under Milestone D).

## What `v0.3.1`–`v1.0.0` (ZIP Import, Milestone D Stabilization & MVP Release) add

- **Smoother PWA navigation & ZIP chart import (`v0.3.1`–`v0.5.0`):** Keeps installed iOS/iPadOS PWAs from accidentally swiping back mid-edit, lets you import multi-file `.zip` chart archives and round-trip `charts.json` multi-arrangement exports offline, and keeps Import responsive when syncing or reviewing large songbooks.
- **Milestone D — MVP stabilization & `v1.0.0` release (`v0.5.1` → `v1.0.0`):** Adds full keyboard scrolling to Performance Mode (`WCAG 2.2 AA`), imports bracketed OnSong `Key: [G]` headers cleanly, fixes recurring sync/update timing races, verifies real-world English and Spanish public-domain hymns through the full parse/transpose/editor/backup/sync pipeline (including 5,000-song benchmarks and WebKit CI coverage), and provides `pnpm test-packs` plus the consolidated physical-device `[Human Gate]` checklist in section I of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E0 adds (`v1.1.0`)

Slice E0 starts Post-MVP (P1) with a warm visual identity refresh, faster mobile browsing, touch swipe gestures, atomic bulk management, and an upgraded Song & Chart layout:

- **Hybrid Integrated Accent Bridge theme & Settings Appearance switch:** Dark mode uses Obsidian-Alabaster surfaces (`#141210` / `#1C1916` / `#26221E`) with Warm Gold primary/chords (`#D9A441` / `#EAB354`) and Terracotta bridge accents (`#E08A5E`); Light mode uses Parchment surfaces (`#FCF8F3` / `#FFFFFF` / `#F4ECE4`) with Terracotta primary/chords (`#B04A22` / `#9A4A18`) and Warm Gold bridge accents (`#D9A441` / `#85560B` AA text & star outline), switchable app-wide (`System` / `Light` / `Dark`) in the redesigned **Settings** screen and carried consistently across all 7 Performance Mode theme and high-contrast contexts.
- **Compact Library, Drafts & Setlists:** Slim 2-row header with inline search, quick Favorites star toggle, portaled **Filters** popover, removable active filter chips, and compact ~60–66 px rows with monospace Key pills and zero text clipping.
- **Edge-safe touch swipe actions with long-swipe commit:** Swipe right on songs to Favorite or Add to Setlist (long-swipe commits Add to Setlist) and swipe left to Archive/Restore or Delete (long-swipe opens Delete confirmation); swipe right on non-empty setlists to start Performance Mode and swipe left to Archive/Restore or Delete—always paired with full non-swipe button/menu parity.
- **Atomic bulk management:** Multi-select in Library and Drafts now supports bulk **Add to Setlist** (existing or inline new setlist, capped cleanly for portable bundles, opening the setlist right after), **Add Tag**, **Favorite/Unfavorite**, **Archive/Restore**, **Delete** (confirmed, preserving `SET-04` setlist entry names), and batch **Export**.
- **Musical Song View, clickable Song Map & unified section cards:** Responsive 2-row mobile header with reliable 1-click **Back** navigation (across browser tabs and installed iOS/iPadOS Home Screen PWAs), inline Key/Capo/BPM/Time pills, a horizontal clickable EN/ES **Song Map** ribbon (`I`, `V1`, `PC`, `C`, `B`, `Inst`, `O`), and clean full-border color-coded section cards (including `{comment}`-headed sections like `Intro` and `Verse 1`) without any bottom playback bar. Physical iPhone/iPad verification is tracked in section J of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E1 adds (`v1.2.0`)

Slice E1 brings hands-free stage navigation, instant chord references, and per-song reading comfort to Song View and Performance Mode—entirely offline on this device:

- **Tap-any-chord diagram popover (Song View & Performance Mode):** Tap any chord right on the chart to view a Guitar or Piano voicing without losing your place or changing your arrangement. Diagrams honor live transposition and guitar capo (showing the played guitar shape with a `Sounds [chord] · Capo [fret]` header, while Piano shows the sounding voicing cleanly, including multi-octave slash chords) and display a calm notice whenever a chord diagram isn’t available yet.
- **“Next up” stage footer & Section-jump drawer:** During a setlist, a quiet, non-interactive **Next up** strip above the transport controls shows the next song’s title, effective key and capo, tempo, and rehearsal cue (or **End of setlist** on the final song). On multi-section songs, tap **Sections** to open a right-edge drawer using the unified English/Spanish section list and jump straight to any section while pausing auto-scroll automatically.
- **Smart page turns & Bluetooth foot pedals:** Page Up and Page Down advance with ~15% visual overlap and line-boundary snapping so chord-and-lyric lines aren’t sliced in half or skipped. Pair any keyboard-mode Bluetooth page-turner pedal (such as AirTurn, PageFlip, Donner, or iRig BlueTurn) in your device’s Bluetooth settings, then pick a preset (**Standard**, **Up & Down Arrows**, **2-Button Arrows**) or assign custom keys—with held-key repeat and switch-bounce protection—in **Settings → Preferences → Foot pedal & keys** or **Performance Mode → Display → Foot pedal & keys**.
- **Per-song text size, timed auto-scroll & setlist runtime:** Adjust text size for **This song** or **All songs** and tune scroll speed per song—saved locally on this device so each screen keeps its own reading comfort without altering your charts. Add an optional **Duration** (`{duration}`) in **Edit Details** (shown in Song View, Setlist Detail, and **Setlist Order**) to pace **Timed** auto-scroll automatically to songs 30 seconds or longer and see truthful full or partial setlist runtimes. Physical iPhone, iPad, and Mac hardware verification is tracked in section L of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E2 adds (`v1.3.0`)

Slice E2 brings quiet stage timing and an offline instrument tuner directly into Performance Mode and the Tools tab—with zero external audio files, zero new dependencies, and zero cloud traffic:

- **Visual BPM pulse strip & 1-bar count-in:** Performance Mode reads each chart’s `{tempo}` and `{time}` directives (including dotted-quarter feel for compound worship meters like `6/8`, `9/8`, and `12/8`) to drive a drift-free beat pulse strip with clear visual beat hierarchy across Light, Dark, and High Contrast themes. Tap **Start 1-bar count-in** to lead directly into beat 1, or adjust session BPM and meter in the **Tempo & Meter** popover without changing your chart. Valid tempos (`20–300` BPM, including suffixed forms like `72 bpm`) normalize cleanly in both the timing strip and the **Next up** footer, while descriptive or out-of-range `{tempo}` values (such as `Slowly`, `0`, or `400`) display as raw text in **Next up** and fall back to `80 BPM` for the pulse strip.
- **Optional audible sine click with graceful silent fallback:** Click sound always starts **off** on stage to prevent accidental PA output. Turn it on when rehearsing or running in-ears for clean synthesized sine clicks—if browser audio isn’t available or is interrupted, the visual pulse keeps running silently with a calm notice.
- **Built-in offline chromatic & instrument tuner:** Open **Tuner** from Performance Mode’s timing strip or the standalone **Tools** tab to tune completely offline with **Chromatic**, **Guitar**, **Bass**, **Ukulele**, and **Violin** presets, auto-detected or tap-locked strings, and a live cents gauge. Microphone audio stays strictly in memory on your device—it is never recorded, stored, or sent anywhere, and the microphone releases immediately when you stop, close the tuner, switch tools, or leave the app.
- **Standalone Tools tab (`Library · Tools · Setlists · Settings`):** Replaces the separate Drafts tab (drafts remain one tap away under **Library → Filter → Status → Drafts**, and `/drafts` redirects there automatically) with a dedicated **Tools** tab hosting a segmented **Metronome** and **Tuner** so you can practice or tune offline without opening a song or setlist. Physical iPhone, iPad, and Mac hardware verification (`[Human Gate] E2`) is tracked in section M of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E3 adds (`v1.4.0`)

Slice E3 lets you print clean paper charts and save PDFs directly from your browser—completely offline via CSS `@media print`, with zero PDF libraries, zero new dependencies, and zero cloud traffic:

- **Single Transposed Chart (`Song View → More song actions → Print / Save PDF`):** Preview and print any arrangement in a chosen sounding key and guitar capo (or switch to **Piano** for a capo-free copy) without changing your saved chart. Adjust **Chords & lyrics / Lyrics only**, **1 or 2 columns**, and **Compact / Standard / Large** text size on a crisp light-paper preview that prints dark ink on white paper even when the app is in Dark Mode.
- **Setlist Stage Floor Sheet (`Setlist → More setlist actions → Print Stage Floor Sheet`):** Large-print, high-contrast standing-distance setlist sheet designed to fit 1 page per set, showing bold track numbers, titles, effective keys and guitar capos, tempo and duration, and optional rehearsal cues and setlist notes. Long setlists split evenly across pages so every song stays readable.
- **Setlist Chart Booklet (`Setlist → More setlist actions → Print Chart Booklet`):** Prints an optional Page 1 **Table of Contents** (with effective keys, guitar capos, tempo, durations, truthful runtime summary, and missing/archived indicators) followed by each transposed chart starting on its own fresh page with a matching `Setlist · #N of Total` header and zero blank trailing pages. Physical Safari/iOS/Mac print and Save-to-PDF verification (`[Human Gate] E3`) is tracked in section N of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E4 adds (`v1.5.0`)

Slice E4 lets you switch chord notation locally on this device and brings richer ChordPro directives to your charts—while keeping your saved English charts untouched, with zero database migrations and zero new dependencies:

- **Five display notation systems (`MUS-10`):** Switch chords at any time between **English (`C D E`)**, **Solfège (`Do Re Mi`)**, **German (`H`)**, **Nashville (`1 4 5`)**, and **Roman (`I IV V`)** from **Settings → Preferences**, **Song View → More song actions**, **Performance Mode → Display**, or **Print Preview → Options** (where you can override notation for a print session without changing your saved preference). Your saved charts and setlist key overrides stay untouched in English. In minor keys, scale-degree views are tonic-centered (`1m`, `b3`, `b6`, `b7` in Nashville; `i`, `bIII`, `bVI`, `bVII` in Roman), Roman slash-bass inversions use Arabic scale degrees (`V/7`, `V⁷/7`, `i/b7`), and keyless charts or unsupported qualities fall back calmly to English with a clear notice.
- **Solfège key import normalization:** Importing OnSong (`Key: Sol`, `Key: [Lam]`, `Key: Si bemol`, `Key: Fa sostenido menor`) or ChordPro (`{key: Sol}`, `{meta: key Lam}`) charts converts solfège key headers to English with a clear import review note so transposition and notation switching work right away.
- **`{define}` custom guitar chord shapes (`EDT-11`):** Standard ChordPro `{define}` (and `{define-guitar}` / SongBook positional) 6-string shapes override or extend built-in guitar diagrams in Song View, Performance Mode, and the Editor Chord Palette (clearly labeled **Custom shape**), with inline Source warnings for unreadable fret definitions.
- **`{chorus}` recall expansion, pre-lyric setup banner & `{soh}…{eoh}` vocal cues (`EDT-11`):** Standalone `{chorus}` directives outside sections expand the previous chorus body (honoring transposition, capo, and notation) without duplicating source text; leading pre-lyric `{comment}` notes appear as a quiet **Notes** banner above the first section; and `{soh}…{eoh}` renders as top-level or nested vocal-cue blocks (while inline SongBook `{soh}…{eoh}` pairs stay intact inside lyric lines). These standalone directives round-trip byte-for-byte between Visual and Source modes without triggering custom-formatting warnings. Preview verification (`[Human Gate] E4`) is tracked in section O of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E5 adds (`v1.6.0`)

Slice E5 brings standard-tuning **Ukulele (`G C E A`)** and **Bass (`E A D G`)** chord diagrams to your songbook—keeping your instrument preference separate from your saved charts, with zero database migrations and zero new dependencies:

- **Ukulele & Bass chord diagrams (`MUS-11`):** Switch between **Guitar**, **Ukulele**, **Bass**, and **Piano** from **Settings → Preferences**, the **Song View** and **Performance Mode** chord diagram popover, **Performance Mode → Key & Capo**, the **Editor Chord Palette**, and **Print Preview → Options**. Ukulele diagrams show standard re-entrant `G C E A` fingerings with barres and capo support; Bass diagrams show standard `E A D G` chord-tone positions anchored on the chord’s bass note (marked with a distinct square indicator alongside a `Bass [note]` caption on slash chords formatted to match your active notation). Unsupported chords stay preserved and display a calm unavailable notice rather than inventing fingerings.
- **Per-instrument capo gating (`MUS-07`):** **Guitar** and **Ukulele** show capo controls and fret shapes; **Bass** and **Piano** hide capo controls and show sounding chords while keeping saved setlist capo overrides untouched. Preview verification (`[Human Gate] E5`) is tracked in section P of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E6 adds (`v1.7.0`)

Slice E6 brings a complete Spanish interface to Alabaster Notes—keeping your saved songs, lyrics, chords, and song language tags untouched, with zero database migrations and zero new dependencies:

- **English & Spanish Language switch (`PRD §5.2`):** Switch the interface between **English** and **Español** directly under **Settings → Preferences** (grouped with **Appearance**, available both before and after signing in). Changes apply immediately across menus, screens, titles, and `<html lang>` without reloading, persist locally per library with per-account isolation, and work offline on cold launch. Your song lyrics, canonical ChordPro source, song language metadata (`en`/`es`), and independent **Chord notation** preference stay untouched.
- **Localized dates, numbers, sorting & Spanish voice:** Song edit dates, setlist calendar dates, backup/sync timestamps, tuner decimal frequencies (e.g., `440,0 Hz`), counts, foot-pedal key labels, and Spanish `ñ` title/tag sorting adapt automatically to the active language, with calm, plainspoken Spanish phrasing aligned with `COPY.md`. Preview verification (`[Human Gate] E6`) is tracked in section Q of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice E7 adds (`v1.8.0`)

Slice E7 polishes library hygiene, mobile Source editing, touch swipe ergonomics, and chart/setlist importing across English and Spanish—with zero database migrations and zero new dependencies:

- **Catalog quality audit & spelling unifier (`Settings → Catalog quality`):** Scans your library locally to find inconsistent artist and tag spellings (such as `"Hillsong"` vs `"HILLSONG"` or `"Mid-Tempo"` vs `"Mid Tempo"`) alongside active songs missing a musical key or artist. Pick an existing spelling or type your own to unify artists or tags in one atomic local save queued for sync, keeping search and backup restores consistent across devices.
- **Configurable swipe actions (`Settings → Preferences → Swipe actions`):** Customize swipe right, swipe left, and long-swipe actions independently for **Library & Drafts** (Favorite, Add to setlist, Add tag, Archive/Restore, Delete, or Off) and **Setlists** (Perform, Duplicate, Archive/Restore, Delete, or Off) locally on this device, while keeping confirmation prompts on destructive actions.
- **Mobile Source editor quick-insert bar & ChordPro quick guide:** Adds a sticky quick-insert row (`[ ]`, `/`, `#`, `{ }`, Verse, Chorus, Bridge, Note, Vocal) to **Source** mode designed to preserve focus and keep the iOS software keyboard open on tap, paired with a collapsible inline ChordPro quick guide where tapping any example inserts it directly at the cursor.
- **Importer upgrades:** Splits `{new_song}` / `{ns}` multi-song files, archives, and pasted songbooks cleanly into separate review cards; decodes UTF-16 `.txt`/`.cho`/`.chordpro` files; cleans web text symbols (`&amp;`, `&#39;`, `&oacute;`, etc.) in a single pass with a clear review note; and upgrades **Setlists → Import Setlist** to import **Setlist Helper** `.csv` and `.html` setlist exports alongside Alabaster `.zip` bundles, matching songs in your library and preserving key, capo, and note overrides. Preview verification (`[Human Gate] E7`) is tracked in section R of [`docs/device-verification.md`](docs/device-verification.md).

## What Slice G1 adds (`v1.9.0`)

Slice G1 brings temporary camera, image, and PDF digitization directly into **Import Charts**—keeping your songbook text-first with zero database migrations, zero external CDNs, and zero permanently stored scans:

- **Camera capture, image & PDF import (`IMP-05`):** Tap **Take photo** on iPhone or iPad to photograph a paper chord chart, or choose images (PNG, JPEG, WebP, BMP, GIF) and PDFs (up to 15 files per batch, 20 MB per file, 20 pages per PDF). PDFs with selectable text extract immediately on your device without loading image scanning; photos and scanned PDFs (including copier CCITT/JBIG2 and JPEG2000 pages) convert locally in a browser worker.
- **Opt-in offline scan languages (`IMP-08`, `OFF-01`):** Scan workers, WebAssembly decoders, and English (`eng`) / Spanish (`spa`) language packs are hosted same-origin and never downloaded during initial installation. Choose **English**, **Español**, or **English + Español** and download only when you ask—showing the real combined download size and marking a language **Available offline** only when both the PDF/image reader and language pack are verified on this device. Remove packs anytime to reclaim storage.
- **Chord-to-lyric alignment & review highlights (`IMP-06`):** Uses word bounding boxes to place chords above the right syllables (supporting start-of-word snaps, mid-word anchors, trailing turnaround chords, EN/ES section headings, and top metadata), while flagging uncertain slash chords, accidentals, Spanish solfège rows, low-confidence words, and handwritten marks under **Lines to check**.
- **Side-by-side review & guaranteed temporary cleanup (`IMP-07`):** Compare the temporary original preview (with zoom, page switcher, and optional highlight boxes) beside the editable ChordPro text and live chart preview. Accepting moves only the verified text into your import list; accepting, discarding, cancelling, switching accounts, or leaving the screen immediately revokes temporary previews, destroys active workers, and leaves zero scan blobs in browser storage or cloud sync. Physical iOS camera and paper-chart verification (`[Human Gate] G1`) is tracked in section S of [`docs/device-verification.md`](docs/device-verification.md).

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

`pnpm db:seed:local` adds local test accounts (such as `alice` and `bob`). For songbook content to download, also run `pnpm exec wrangler d1 execute DB --local --env= --file tests/fixtures/d1/seed-content.sql`. `pnpm dev:api` enables the local test sign-in so you can send requests as one of them with a header:

```sh
curl -H 'X-Test-Identity: alice' http://localhost:8787/api/me
```

A browser can't add that header, so the app opened at `http://localhost:8787` shows "Sign in to bring your songbook to this device." The E2E suite puts a small stand-in for Cloudflare Access in front of `wrangler dev` that adds it.

The test sign-in works only when `ENVIRONMENT=local` and `ALLOW_MOCK_AUTH=true` are both set, and only for local loopback requests (`localhost`, `127.0.0.1`, or `[::1]`). Neither `ENVIRONMENT=local` nor `ALLOW_MOCK_AUTH` belongs in `wrangler.json`, and `pnpm check:deploy-config` fails if either is added.

## Checks

| Command | What it does |
| --- | --- |
| `pnpm typecheck` | Checks that `src/server/worker-configuration.d.ts` still matches `wrangler.json` (regenerate it with `pnpm types:worker`), then strict TypeScript across the app, server API, shared code, service worker, tests, and config |
| `pnpm lint` | ESLint with zero warnings allowed |
| `pnpm format` | Format code with Prettier (Markdown stays as written) |
| `pnpm format:check` | Verify Prettier formatting |
| `pnpm test` | Unit, component, and Worker integration tests (Vitest); Worker tests run the Wrangler-built API in the local Workers runtime against Wrangler-migrated databases |
| `pnpm build` | Production build, `scripts/verify-build.ts` (including where the music engine, search and ZIP code land, and whether the license notices match the build), and a Wrangler dry-run bundle of the API |
| `pnpm notices` | Rebuilds and regenerates `src/client/legal/notices.generated.ts` from what the build bundles |
| `pnpm test:e2e` | Builds three distinct production releases (A, B, and C) plus prebuilt local D1 templates in parallel, then runs the Playwright offline, `wrangler dev` API, enrollment, editor, setlists, backup, sync, and visual suites in parallel Chromium workers |
| `pnpm test-packs` | Generates gitignored physical-device testing ZIPs in `.test-packs/` (`public-domain-charts.zip`, `public-domain-arrangements.zip`, and `representative-5000-backup.zip`) for preview `[Human Gate]` checks |
| `pnpm check:deploy-config` | Fails on any unsafe or unreviewed setting in `wrangler.json` or `bootstrap/wrangler.json`, and on any migration that could remove or change existing data without a reviewed marker (also part of `pnpm test`) |
| `pnpm check:migrations` | Fails if the database schema and the committed migrations disagree (also part of `pnpm test`) |
| `pnpm verify` | Runs typecheck, lint, format check, tests (unit, component, and Worker), build, and E2E tests in order |

Migrations may only add to the schema or rebuild a table by copying every column. A migration that removes data on purpose (dropping or renaming a column, renaming or dropping a table, or a rebuild that leaves a column out) must say so in the same file with one line per removal, for example `-- reviewed-removal: libraries.legacy_name` or `-- reviewed-removal: old_table`. Each marker must be a `--` comment on a line of its own; the same text inside a string, a quoted name or a `/* */` comment does not count. A rebuild that changes a copied column's type, or whether it is the `INTEGER PRIMARY KEY`, needs `-- reviewed-change: table.column` the same way; that lets its values change but not the column disappear. Generated columns are refused for now: the data check compares their values, but the static check cannot yet follow their expressions through a rebuild. Rebuilding an `AUTOINCREMENT` table is refused too, because it would reset the ID sequence. `pnpm check:deploy-config` refuses the migration otherwise, and also refuses a marker that matches nothing.

Passing that check does not prove a migration is safe to deploy, so `pnpm test` also applies each migration with Wrangler to a seeded database and fails if any existing table, row or value changed, apart from those the markers name, or if the migration does not apply to the seeded data. Every migration in `drizzle/` needs a seed for the schema it builds, at `tests/fixtures/d1/upgrade-seed/<migration file name>`, so the next migration can be checked against it. The seed must put at least one row in every table and a non-NULL value in every column, since an empty table or an all-NULL column cannot show a loss.

Before the first E2E run, install Chromium (and optionally WebKit for the `@webkit` mobile smoke tests run in CI with `E2E_BROWSER=webkit`):

```sh
pnpm exec playwright install chromium
pnpm exec playwright install webkit
```

## Project docs

- `PRD.md` — product requirements, acceptance criteria, and release roadmap
- `AGENTS.md` — engineering, security, local-data integrity, and delivery rules
- `COPY.md` — brand voice and approved UI strings
- `PLAN.md` — approved technical implementation plan for the active slice (Slice G1)
- `PLAN-MIDREVIEW.md` — approved plan for the mid-review cleanup (fixes, accessibility, shadcn-vue components, test cleanup)
- `docs/cloudflare-access-setup.md` — owner's checklist for setting up Cloudflare Access and deploying (`[Human Gate] A2`)
- `docs/device-verification.md` — owner’s checklists for installing and testing on real devices (`[Human Gate]` A3, B3 in §E, C1/C2/C3 in §F–§H, Milestone D in §I, Slice E0 in §J, Brand icon & splash in §K, Slice E1 in §L, Slice E2 in §M, Slice E3 in §N, Slice E4 in §O, Slice E5 in §P, Slice E6 in §Q, Slice E7 in §R, and Slice G1 in §S)
