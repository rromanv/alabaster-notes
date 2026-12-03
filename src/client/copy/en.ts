/**
 * The English copy catalog (PLAN.md §11). Components read every user-facing string
 * through `t(key)`; templates never contain raw text.
 *
 * - `approved` values are copied verbatim from COPY.md (tests enforce this).
 * - `proposed` values are new in Slice A1 and await owner approval in the PR.
 */
export const approved = {
  'app.name': 'Alabaster Notes',
  'app.shortName': 'Alabaster',
  'app.tagline': 'Every note, a fragrant offering.',

  'nav.library': 'Library',
  'nav.drafts': 'Drafts',
  'nav.setlists': 'Setlists',
  'nav.settings': 'Settings',

  'readiness.readyOffline.title': 'Ready offline.',
  'readiness.readyOffline.body':
    'Your library is saved on this device and ready for rehearsal or service, even in airplane mode.',
  'readiness.incompleteSetup':
    'Connect to the internet to finish preparing your songbook for offline use.',

  'empty.library.headline': 'Your songbook is empty.',
  'empty.library.body': 'Start a new song from scratch, or bring in charts you already have.',
  'empty.setlists.headline': 'No setlists yet.',
  'empty.setlists.body':
    'Gather songs for your next rehearsal or service, each in the key that fits.',
  'empty.drafts.headline': 'No drafts in progress.',
  'empty.drafts.body':
    'Unfinished ideas live here until you’re ready to bring them into your main library.',
} as const

export const proposed = {
  'a11y.skipToContent': 'Skip to main content',
  'nav.landmark': 'Main',

  'recovery.chunkFailed': 'Part of Alabaster Notes didn’t load. Reload to try again.',
  'action.reload': 'Reload',
  'action.tryAgain': 'Try Again',

  'readiness.checking': 'Checking this device…',
  'readiness.notOnDevice': 'Your songbook isn’t on this device yet.',
  'readiness.songbookSaved': 'Your songbook is saved on this device.',
  'readiness.appSaved': 'Alabaster Notes is saved on this device for offline use.',
  'readiness.savingApp': 'Saving Alabaster Notes to this device for offline use…',
  'readiness.appIncomplete':
    'Some parts of Alabaster Notes aren’t saved on this device. Try again to save what’s missing.',
  'readiness.appOutdated':
    'This window is running a different version of Alabaster Notes. Reload to use the version saved on this device.',
  'readiness.appDetached':
    'Alabaster Notes is saved on this device, but this window isn’t using it yet. Reload to use it offline.',
  'readiness.appSuperseded':
    'A newer version of Alabaster Notes is saved on this device. Close every Alabaster Notes window, then open it again to use it.',
  'readiness.appError': 'Alabaster Notes couldn’t be saved for offline use. Try again in a moment.',
  'readiness.appConnectOffline':
    'Connect to the internet to finish saving Alabaster Notes on this device.',
  'readiness.offlineUnavailable':
    'Offline use isn’t available in this browser. You can still use Alabaster Notes while online.',

  'storage.blocked':
    'Alabaster Notes is open in another tab or window. Close it there to continue.',
  'storage.reloadRequired':
    'A newer version of Alabaster Notes updated this device’s data. Reload to continue.',
  'storage.unavailable':
    'Alabaster Notes hasn’t erased anything, but device storage isn’t available right now. Try again.',

  'settings.offlineHeading': 'Offline readiness',
  'settings.aboutHeading': 'About',
  'settings.version': 'Version',

  'notFound.title': 'This page isn’t here.',
  'notFound.body': 'That link may be outdated or mistyped. Head back to Library to continue.',
  'notFound.action': 'Go to Library',
} as const

export const catalog = { ...approved, ...proposed } as const

export type CopyKey = keyof typeof catalog

export function t(key: CopyKey): string {
  return catalog[key]
}

/** Joins a screen name with the app name for `document.title`. */
export function documentTitle(screen: CopyKey): string {
  return screen === 'app.name' ? t('app.name') : `${t(screen)} · ${t('app.name')}`
}
