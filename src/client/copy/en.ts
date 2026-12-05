/**
 * The English copy catalog (PLAN.md §11). Components read every user-facing string
 * through `t(key)`; templates never contain raw text.
 *
 * - `approved` values are copied verbatim from COPY.md (tests enforce this).
 * - `proposed` values are new (Slices A1, A3 and B1) and await owner approval in the PR.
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
  'readiness.downloading': 'Bringing your songs to this device…',

  'access.denied':
    'This account hasn’t been invited to Alabaster Notes. Contact the person who invited you.',

  // COPY.md's empty-state supporting lines invite New Song, Import and Create Setlist; they return
  // with those actions (B2, C1). Until then A3 shows its own bodies below (A3 PLAN.md §15 C6).
  'empty.library.headline': 'Your songbook is empty.',
  'empty.setlists.headline': 'No setlists yet.',
  'empty.drafts.headline': 'No drafts in progress.',

  'diagram.unavailable': 'This chord is preserved, but a diagram isn’t available yet.',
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
    'Another version of Alabaster Notes is saved on this device. Close every Alabaster Notes window, then open it again to use it.',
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

  // Slice A3 (A3 PLAN.md §6, §15 C6).
  'action.signIn': 'Sign In',
  'action.cancel': 'Cancel',

  'enroll.signInToFinish': 'Sign in to bring your songbook to this device.',
  'enroll.noLibrary':
    'This account doesn’t have a songbook yet. Contact the person who invited you.',
  'enroll.unreachable':
    'Alabaster Notes can’t reach your songbook online right now. Try again in a moment.',
  'enroll.serverError':
    'Something went wrong on our side while bringing your songbook to this device. Try again in a moment.',
  'enroll.failed':
    'Your songbook couldn’t be brought to this device, so nothing was saved yet. Try again.',
  'enroll.storageFull':
    'This device doesn’t have enough free storage for your songbook. Free up some space, then try again.',

  'account.heading': 'Account',
  'account.owner': 'This device’s songbook: {email}',
  'account.support': 'For support',
  'account.id': 'Account ID',
  'account.safe': 'Your songbook stays saved on this device.',
  'account.signedOut': 'You’re signed out for now.',
  'account.mismatch':
    'You’re signed in as {current}. The songbook saved on this device belongs to {owner}.',
  'account.mismatchIncomplete':
    'You’re signed in as {current}. This device started setting up {owner}’s songbook, but it isn’t downloaded yet.',
  'account.switchAction': 'Switch to {current}',
  'account.switch.title': 'Switch this device to {current}?',
  'account.switch.body':
    '{owner}’s songbook stays saved on this device and won’t change. To use it again, sign in as {owner} and switch back.',
  'account.switch.bodyIncomplete':
    '{owner}’s songbook hasn’t been downloaded to this device yet. You can switch back later by signing in as {owner}.',
  'account.switch.unsynced': '{owner} has edits that haven’t synced yet. They stay on this device.',
  'account.switch.confirm': 'Switch Account',

  'saved.songs.one': '1 song is saved on this device.',
  'saved.songs.other': '{count} songs are saved on this device.',
  'saved.drafts.one': '1 draft is saved on this device.',
  'saved.drafts.other': '{count} drafts are saved on this device.',
  'saved.setlists.one': '1 setlist is saved on this device.',
  'saved.setlists.other': '{count} setlists are saved on this device.',

  // A3 empty states: A1's approved bodies invite actions that arrive in B2/C1.
  'empty.library.bodyNow': 'There are no songs in this songbook yet.',
  'empty.drafts.bodyNow': 'There are no drafts in this songbook yet.',
  'empty.setlists.bodyNow': 'There are no setlists in this songbook yet.',

  'notFound.title': 'This page isn’t here.',
  'notFound.body': 'That link may be outdated or mistyped. Head back to Library to continue.',
  'notFound.action': 'Go to Library',

  // Slice B1 (B1 PLAN.md §8, §17 AM6): chart notices, default section headings, diagram labels.
  'chart.keptAsWritten':
    'Some markings in this chart aren’t chords Alabaster Notes recognizes, so they stay as written.',
  'chart.linesAsWritten': 'Part of this chart couldn’t be read, so it’s shown exactly as written.',
  'chart.transposeInstruction':
    'This chart includes a transpose instruction that isn’t applied automatically.',
  'chart.capoHint':
    'This chart suggests capo {fret}. Alabaster Notes doesn’t adjust its chords automatically.',
  'chart.gridNotChanged': 'Chord grids in this chart stay as written.',
  'chart.chorusRecall': 'Chorus',
  'section.verse': 'Verse',
  'section.chorus': 'Chorus',
  'section.bridge': 'Bridge',
  'section.tab': 'Tab',
  'section.grid': 'Chord grid',
  'diagram.guitar.label': '{chord} on guitar',
  'diagram.guitar.strings': 'Strings from low to high: {frets}',
  'diagram.guitar.muted': 'muted',
  'diagram.capo': 'Capo {fret}',
  'diagram.baseFret': 'Fret {fret}',
  'diagram.piano.label': '{chord} on piano: {notes}',
  'diagram.piano.bass': 'Bass {note}',
} as const

export const catalog = { ...approved, ...proposed } as const

export type CopyKey = keyof typeof catalog

export function t(key: CopyKey): string {
  return catalog[key]
}

export type CopyParams = Readonly<Record<string, string | number>>

const PLACEHOLDER = /\{([a-zA-Z]+)\}/g

/** The placeholder names in a catalog string, in order. */
export function placeholders(key: CopyKey): string[] {
  return [...catalog[key].matchAll(PLACEHOLDER)].map((match) => match[1] ?? '')
}

/**
 * Fills `{name}` placeholders. Every placeholder needs a value and every value a placeholder, so
 * a missing or stray parameter is a bug, not a silent blank (tests check each key).
 */
export function format(key: CopyKey, params: CopyParams = {}): string {
  const names = placeholders(key)
  const given = Object.keys(params)
  if (names.some((name) => !(name in params)) || given.some((name) => !names.includes(name))) {
    throw new Error(`Copy "${key}" expects {${names.join(', ')}}, got {${given.join(', ')}}.`)
  }
  return catalog[key].replace(PLACEHOLDER, (_match, name: string) => String(params[name]))
}

/** Joins a screen name with the app name for `document.title`. */
export function documentTitle(screen: CopyKey): string {
  return screen === 'app.name' ? t('app.name') : `${t(screen)} · ${t('app.name')}`
}
