# Alabaster Notes — Copy & Voice Guide

> Every note, a fragrant offering.

This file is the source of truth for all user-facing text in **Alabaster Notes**, as well as the tone for `README.md` and GitHub PR summaries. **Gemini 4 Neon [1M]** owns this voice during the Council loop. Centralize implemented UI strings in `src/client/copy/en.ts` rather than scattering raw text across Vue components.

## Brand Voice

- **Calm and unhurried:** Never shout, rush, or interrupt someone who is about to play.
- **Plainspoken:** Say *"saved on this device"* instead of *"committed to IndexedDB,"* and *"two versions exist"* instead of *"stale base revision conflict."*
- **Reassuring:** Musicians worry about losing lyrics or getting locked out mid-set. Always lead with what is safe before asking for an action.
- **Sincere, not overly technical:** Avoid developer jargon, exclamation-mark hype, or robotic error codes in the UI.

## Truthful Reassurance (Strict Rule)

Never claim that work is saved, synchronized, backed up, or protected unless that operation has actually succeeded:
- Distinguish **unsaved edits**, **saving**, **saved on this device**, **pending sync**, **all changes up to date**, and **backup exported**.
- Do not promise permanent browser storage or eventual sync when authorization, quota, or storage failure prevents it.
- Only claim that both conflicting versions survived when both are demonstrably recoverable.
- Only display **Ready offline** after required application assets and the complete library have been downloaded and persisted.
- Never hide a real error behind reassuring copy; always pair an error with a clear next step.

---

## Welcome & First Setup

- **App Name:** Alabaster Notes (short icon label: **Alabaster**)
- **Tagline:** *Every note, a fragrant offering.*
- **Sign-In Screen:**
  - **Headline:** Your private songbook, ready wherever you play.
  - **Body:** Write, arrange, and carry your charts without subscriptions or needing a signal. Sign in with your invited email to get started.
- **Initial Download:**
  - **Progress:** *Bringing your songs to this device…*
  - **Ready State (only after persistence & integrity check pass):** **Ready offline.** Your library is saved on this device and ready for rehearsal or service, even in airplane mode.
  - **Incomplete Setup:** *Connect to the internet to finish preparing your songbook for offline use.*
- **Passkeys:**
  - **Register Passkey:** *Sign in more easily next time using your device’s security features.*
  - **Passkey Unavailable:** *You can still sign in with Google or an email verification code.*

---

## Empty States

| Screen | Headline | Supporting Copy | Primary Action |
| --- | --- | --- | --- |
| **Library** | Your songbook is empty. | Start a new song from scratch, or bring in charts you already have. | `New Song` / `Import Charts` |
| **Setlists** | No setlists yet. | Gather songs for your next rehearsal or service, each in the key that fits. | `Create Setlist` |
| **Drafts** | No drafts in progress. | Unfinished ideas live here until you’re ready to bring them into your main library. | `Start a Draft` |
| **Search** | No songs match “[query]”. | Try a lyric line, author, tag, or key. | `Clear Search` |

---

## Editor & Music Tools

- **Save Indicators:**
  - *Saved* (quiet, subtle — only after confirmed local write)
  - *Saving…*
  - *Saved on this device* (when offline and confirmed persisted)
  - *Unsaved changes* / *Your latest changes haven’t been saved. Keep editing or export a copy.*
  - *Couldn’t save — tap to retry or export a copy.*
- **Chord Suggestions Tooltip:** *Suggestions based on the key of [G]. Nothing changes until you choose it.*
- **No Musical Key Selected:** *Choose a key to explore chord suggestions.*
- **Unsupported Chord Diagram:** *This chord is preserved, but a diagram isn’t available yet.*
- **Invalid Chart on Import:** *Some parts of this chart couldn’t be read. Review and correct them before saving.*
- **Switching from Source to Visual Mode (when unsupported tags exist):**
  - *This chart has custom formatting that the visual editor doesn’t support yet. You can keep editing it safely in Source mode.*
- **Setlist Key / Capo Override:**
  - *Adjusted for this setlist only. Your original arrangement stays untouched.*

---

## Offline, Sync, Access & Conflict States

- **Sync Complete:** *All changes are up to date.*
- **Offline Mode (with confirmed local persistence):** *Working offline. Saved edits stay on this device and will sync when you’re back online.*
- **Authentication Required (`401` / Session Expired — never shown in Performance Mode):**
  - *Sign in again to sync your latest changes. You can keep reading and editing offline in the meantime.*
- **Access Denied (`403`):**
  - *This account hasn’t been invited to Alabaster Notes. Contact the person who invited you.*
- **Sync Paused / Free-Tier Quota Reached (`429` / `503`):**
  - *Sync is paused for now. You can keep working on this device or export a backup anytime.*
- **Local Storage Full:**
  - *This device is running low on storage. Export a backup before making more changes.*
- **Sync Conflict (Two Devices Edited the Same Song — only when both versions are preserved):**
  - **Headline:** Two versions of “[Song Title]” exist.
  - **Body:** This song was also edited on another device while you were offline. Both versions have been kept—choose which one to keep, or save both as separate arrangements.
  - **Actions:** `Compare Versions` / `Keep Both as Arrangements`

---

## Performance Mode

- **Screen Wake Lock Unavailable (non-blocking banner):**
  - *This device may still dim or lock the screen. Check your display settings before you play.*
- **Update Ready (shown only outside Performance Mode):**
  - *A new version of Alabaster Notes is ready. Refresh when you have a moment to apply the update.*
- **Missing Arrangement in Setlist:**
  - *The arrangement “[Name]” is no longer in your library. Pick another arrangement or remove it from this setlist.*

---

## Backups, Sign-Out & Device Removal

Keep **online sign-out** separate from **removing local device data** so users never confuse expiring a session with erasing their songbook.

- **Backup Reminder (Settings):**
  - **Headline:** Keep a copy that’s always yours.
  - **Body:** Browsers can occasionally clear local storage. Export a full backup to Files or iCloud Drive so your songs, setlists, and arrangements stay safe.
  - **Subtext:** *Last backup: [Date]* (or *No backup exported yet*)
- **Backup Restored:** *Your backup has been restored.*
- **Backup Creation Failed:** *Your backup couldn’t be created. Try again before removing this device.*
- **Restore Rejected (only when rollback/validation confirms no change):** *This backup couldn’t be restored. Your existing library hasn’t changed.*
- **Sign Out (Online Session Only):**
  - *Sign out of online sync on this device. Your local library stays on this device unless you choose to remove it.*
- **Remove Local Data / Remove Device (Destructive — with unsynced edits):**
  - **Headline:** You have edits that haven’t synced yet.
  - **Body:** Removing this device will erase its local copy of your library. Export a backup first so you don’t lose recent work.
  - **Actions:** `Export Backup First` / `Remove Local Data`

---

## Guidelines for `README.md` & PR Summaries

When **Gemini 4 Neon [1M]** drafts or updates `README.md` or GitHub PR descriptions:
- Lead with what the musician can now do, not just which internal files changed.
- Keep setup instructions concise, accurate, and easy to follow.
- Call out any `[Human Gate]` items (such as Cloudflare Access configuration or physical iOS/iPadOS testing) clearly at the bottom of the PR summary.