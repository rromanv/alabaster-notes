import { extractPlaceholders, formatTemplate, type CopyParams } from './format-string.ts'

export type { CopyParams }

/**
 * The English copy catalog. Components read every user-facing string through `t(key)` or
 * `format(key, params)` from `@/copy`; templates never contain raw text.
 *
 * - `approved` values are copied verbatim from COPY.md (tests enforce this).
 * - `proposed` values were added outside COPY.md. Strings from Slices A1–E5 were approved in
 *   their PRs; Slice E6 strings await owner review in `[Human Gate] E6`.
 */
export const approved = {
  'app.name': 'Alabaster Notes',
  'app.shortName': 'Alabaster',
  'app.tagline': 'Every note, a fragrant offering.',

  'nav.library': 'Library',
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

  'empty.library.body': 'Start a new song from scratch, or bring in charts you already have.',
  'empty.drafts.body':
    'Unfinished ideas live here until you’re ready to bring them into your main library.',
  'empty.search.headline': 'No songs match “{query}”.',
  'empty.search.body': 'Try a lyric line, author, tag, or key.',
  'action.newSong': 'New Song',
  'action.importCharts': 'Import Charts',
  'action.startDraft': 'Start a Draft',
  'action.clearSearch': 'Clear Search',

  'save.saved': 'Saved',
  'save.saving': 'Saving…',
  'save.savedOnDevice': 'Saved on this device',
  'save.unsaved': 'Your latest changes haven’t been saved. Keep editing or export a copy.',
  'save.failed': 'Couldn’t save — tap to retry or export a copy.',

  'import.invalidChart':
    'Some parts of this chart couldn’t be read. Review and correct them before saving.',

  // Slice B3: the chart editor (B3 PLAN.md §11).
  'save.unsavedShort': 'Unsaved changes',
  'palette.basedOnKey':
    'Suggestions based on the key of {key}. Nothing changes until you choose it.',
  'palette.noKey': 'Choose a key to explore chord suggestions.',
  'editor.customFormatting':
    'This chart has custom formatting that the visual editor doesn’t support yet. You can keep editing it safely in Source mode.',

  // Slice C1: setlists, performance mode, and non-disruptive updates (C1 PLAN.md §6).
  'empty.setlists.body':
    'Gather songs for your next rehearsal or service, each in the key that fits.',
  'action.createSetlist': 'Create Setlist',
  'setlist.overrideNote':
    'Adjusted for this setlist only. Your original arrangement stays untouched.',
  'perform.wakeLockUnavailable':
    'This device may still dim or lock the screen. Check your display settings before you play.',
  'update.ready':
    'A new version of Alabaster Notes is ready. Refresh when you have a moment to apply the update.',
  'setlist.missingArrangement':
    'The arrangement “{name}” is no longer in your library. Pick another arrangement or remove it from this setlist.',

  // Slice C2: full backup, restore, sign-out and local device removal (COPY.md).
  'backup.reminder.headline': 'Keep a copy that’s always yours.',
  'backup.reminder.body':
    'Browsers can occasionally clear local storage. Export a full backup to Files or iCloud Drive so your songs, setlists, and arrangements stay safe.',
  'backup.lastBackup': 'Last backup: {date}',
  'backup.neverExported': 'No backup exported yet',
  'backup.restored': 'Your backup has been restored.',
  'backup.creationFailed':
    'Your backup couldn’t be created. Try again before removing this device.',
  'backup.restoreRejected':
    'This backup couldn’t be restored. Your existing library hasn’t changed.',
  'account.signOut.body':
    'Sign out of online sync on this device. Your local library stays on this device unless you choose to remove it.',
  'account.remove.unsyncedHeadline': 'You have edits that haven’t synced yet.',
  'account.remove.unsyncedBody':
    'Removing this device will erase its local copy of your library. Export a backup first so you don’t lose recent work.',
  'action.exportBackupFirst': 'Export Backup First',
  'action.removeLocalData': 'Remove Local Data',

  // Slice C3: incremental sync & conflict recovery (COPY.md).
  'storage.full':
    'This device is running low on storage. Export a backup before making more changes.',
  'sync.upToDate': 'All changes are up to date.',
  'sync.offline':
    'Working offline. Saved edits stay on this device and will sync when you’re back online.',
  'sync.authRequired':
    'Sign in again to sync your latest changes. You can keep reading and editing offline in the meantime.',
  'sync.paused':
    'Sync is paused for now. You can keep working on this device or export a backup anytime.',
  'sync.conflict.headline': 'Two versions of “{title}” exist.',
  'sync.conflict.body':
    'This song was also edited on another device while you were offline. Both versions have been kept—choose which one to keep, or save both as separate arrangements.',
  'action.compareVersions': 'Compare Versions',
  'action.keepBothArrangements': 'Keep Both as Arrangements',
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
  'enroll.occupiedUnverified':
    'Setup stopped because existing local data couldn’t be verified. Nothing was removed—don’t erase local data. Recheck the original account and device storage, or contact the songbook owner.',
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
  'account.switch.backupOptional': 'Export Backup (Optional)',
  'account.switch.body':
    '{owner}’s songbook stays saved on this device and won’t change. To use it again, sign in as {owner} and switch back.',
  'account.switch.bodyIncomplete':
    '{owner}’s songbook hasn’t been downloaded to this device yet. You can switch back later by signing in as {owner}.',
  'account.switch.unsynced': '{owner} has edits that haven’t synced yet. They stay on this device.',
  'account.switch.unsyncedUnknown':
    'Nothing has changed. {owner}’s songbook can’t be read right now, so Alabaster Notes can’t check for unsynced edits. Try again before switching.',
  'account.switch.confirm': 'Switch Account',

  // Slice B2: library, song screens, import, export, About.
  'library.count.one': '1 song',
  'library.count.other': '{count} songs',
  'drafts.count.one': '1 draft',
  'drafts.count.other': '{count} drafts',
  'library.search.label': 'Search your songbook',
  'library.search.preparing': 'Searching titles while full search gets ready…',
  'library.search.updating': 'Updating search results…',
  'library.search.limited': 'Search is limited right now. You can still browse your songs.',
  'library.search.titlesOnly': 'Only titles are searchable right now. Try again for full results.',
  'library.search.delayed': 'Search results may be out of date. Try again to update them.',
  'library.search.summary': '{results} — Order: {order}',
  'library.search.changed': 'The song list updated. Check your songs and try again.',
  'library.sort.label': 'Sort',
  'library.sort.relevance': 'Relevance',
  'library.sort.title': 'Title A–Z',
  'library.sort.recent': 'Recently edited',
  'library.filter.favorites': 'Favorites',
  'library.filter.language': 'Language',
  'library.filter.anyLanguage': 'Any language',
  'library.filter.tags': 'Tags',
  'library.filter.status': 'Show',
  'library.status.active': 'Active songs',
  'library.status.drafts': 'Drafts',
  'library.status.archived': 'Archived',
  'library.empty.filtered': 'No songs match these filters.',
  'library.showMore': 'Show more songs',
  'library.select': 'Select',
  'library.selectAll': 'Select all ({count})',
  'library.selectDone': 'Done',
  'library.selectedCount': '{count} selected',

  'song.draft': 'Draft',
  'song.finished': 'Finished',
  'song.archived': 'Archived',
  'song.lastEdited': 'Last edited {date}',
  'song.favorite': 'Favorite “{title}”',
  'song.notFound': 'This song isn’t in your songbook.',
  'song.backToLibrary': 'Back to Library',
  'song.noChart':
    'This song doesn’t have a chart yet. Write one with Edit Chart, or add one from Import Charts.',
  'song.arrangement': 'Arrangement',
  'song.actions': 'Song actions',
  'song.moreActions': 'More song actions',
  'song.group.song': 'Song',
  'song.group.arrangement': 'Arrangement',
  'song.group.export': 'Export',
  'song.tags': 'Tags',
  'song.notes': 'Notes',
  'song.details': 'Details',
  'song.chart': 'Chart',

  'action.editDetails': 'Edit Details',
  'action.markDraft': 'Mark as Draft',
  'action.markFinished': 'Mark as Finished',
  'action.duplicateSong': 'Duplicate Song',
  'action.addArrangement': 'Add Arrangement',
  'action.renameArrangement': 'Rename Arrangement',
  'action.deleteArrangement': 'Delete Arrangement',
  'action.archive': 'Archive',
  'action.restore': 'Restore',
  'action.deleteSong': 'Delete Song',
  'action.save': 'Save',
  'action.loadLatest': 'Load Latest',
  'action.exportCopy': 'Export a Copy',
  'action.keepEditing': 'Keep Editing',
  'action.leave': 'Leave Without Saving',
  'action.rename': 'Rename',

  'confirm.deleteSong.title': 'Delete “{title}”?',
  'confirm.deleteSong.body':
    'This removes the song and all of its arrangements from your songbook. It can’t be undone.',
  'confirm.deleteArrangement.title': 'Delete the arrangement “{name}”?',
  'confirm.deleteArrangement.body':
    'The song and its other arrangements stay in your songbook. Only this arrangement is removed, and it can’t be undone.',
  'confirm.archive.title': 'Archive “{title}”?',
  'confirm.archive.body':
    'Archived songs leave your main list but stay in your songbook. You can restore them anytime.',
  'confirm.leave.title': 'Leave without saving?',
  'confirm.leave.body':
    'Your changes haven’t been saved yet. If you leave now, they won’t be kept.',
  'confirm.leave.conflictBody':
    'The chart on screen is no longer the saved version. To keep it, stay and export a copy.',
  'song.actionFailed': 'That change wasn’t saved. Try again in a moment.',
  'song.changedElsewhere':
    'This song changed in another window, so that change wasn’t saved. Check it and try again.',
  'rename.title': 'Rename arrangement',
  'rename.label': 'Arrangement name',
  'rename.description': 'The new name shows wherever this arrangement is listed.',
  'rename.error.empty': 'Give the arrangement a name.',

  'name.original': 'Original',
  'name.copy': '{name} (copy)',
  'name.imported': 'Imported',
  'name.untitled': 'Untitled song',

  'form.newTitle': 'New Song',
  'form.newDraftTitle': 'New Draft',
  'form.editTitle': 'Edit Details',
  'form.editTitleOf': 'Edit “{title}”',
  'form.songGroup': 'Song details',
  'form.chartGroup': 'Chart details for “{name}”',
  'form.chartGroupNew': 'Chart details',
  'form.title': 'Title',
  'form.alternateTitle': 'Alternate title',
  'form.language': 'Language',
  'form.languageNone': 'Not set',
  'form.languageEnglish': 'English',
  'form.languageSpanish': 'Spanish',
  'form.notes': 'Notes',
  'form.sourceReference': 'Source reference',
  'form.tags': 'Tags',
  'form.tagsHint': 'Separate tags with commas.',
  'form.removeTag': 'Remove the tag “{tag}”',
  'form.draft': 'Save as a draft',
  'form.artist': 'Artist',
  'form.composer': 'Composer',
  'form.addArtist': 'Add Artist',
  'form.addComposer': 'Add Composer',
  'form.removeEntry': 'Remove “{value}”',
  'form.removeEmptyArtist': 'Remove this empty artist line',
  'form.removeEmptyComposer': 'Remove this empty composer line',
  'form.artistN': 'Artist {n}',
  'form.composerN': 'Composer {n}',
  'form.key': 'Key',
  'form.keyNone': 'Not set',
  'form.tempo': 'Tempo (BPM)',
  'form.time': 'Time signature',
  'form.copyright': 'Copyright',
  'form.error.title': 'Give the song a title.',
  'form.error.tooLong': 'This is too long.',
  'form.error.braces': 'Curly braces and line breaks can’t be used here.',
  'form.error.tempo': 'Use a whole number of beats per minute.',
  'form.error.time': 'Use a time signature like 4/4.',
  'form.changed':
    'This song changed in another window. Your edits are still here — load the latest version or keep editing.',
  'form.deletedElsewhere':
    'This song was deleted in another window. Your edits are still here — export a copy to keep them.',
  'form.chartDeletedElsewhere':
    'The chart you were editing was deleted in another window. Your edits are still here — export a copy to keep them.',
  'form.bothChanged': 'Changed in both windows — your edits are kept here: {fields}',
  'form.storageFull':
    'This device is running low on storage, so this change wasn’t saved. Free up some space or export a copy, then try again.',
  'song.storageFull':
    'This device is running low on storage, so that change wasn’t saved. Free up some space on your device, then try again.',
  'form.unsavedHeading': 'Chart',

  'action.import': 'Import {count} Charts',
  'action.importOne': 'Import 1 Chart',
  'action.clearSkipped': 'Remove Skipped',
  'action.clearList': 'Clear List',
  'action.reviewPaste': 'Review Pasted Text',
  'action.showChart': 'Show Chart',
  'action.hideChart': 'Hide Chart',
  'action.editChartText': 'Edit Chart Text',
  'action.useSuggestion': 'Use “{value}” as the {field}',
  'import.title': 'Import Charts',
  'import.intro': 'Choose files, take a photo, or paste text. Review each chart before saving.',
  'import.filesLabel': 'Files: text, ChordPro, OnSong, ZIP, images, or PDFs',
  'import.fileHint':
    'You may need a connection to load the PDF reader the first time. Scan support for images and scanned PDFs downloads only if you confirm.',
  'import.pasteAction': 'Paste text',
  'import.cameraFallback':
    'No photo was added. You can choose an existing image, PDF, or chart file instead.',
  'import.route.scans': 'Images and PDFs go to the scan section below. Check their status there.',
  'import.route.charts': 'Check the chart import list below for files to review or any notices.',
  'import.route.mixed':
    'Images and PDFs go to the scan section here. Check below it for the other files.',
  'import.route.busy':
    'Scanning is busy, so images and PDFs weren’t added. Choose them again when it finishes. If you chose other files, check below for them.',
  'import.reading': 'Reading files…',
  'import.readyCount.one': '1 chart ready to review.',
  'import.readyCount.other': '{count} charts ready to review.',
  'import.pasteLabel': 'Paste a chart',
  'import.pastedName': 'Pasted text',
  'import.review.summary': 'Added to the import list: {added}. Still here: {remaining}.',
  'import.review.position': 'Part #{position}',
  'import.review.pasteLimit':
    'This text is too large. Copy it somewhere safe and paste less at a time.',
  'import.review.tooLarge':
    'This part is too large. Shorten it or split it into smaller parts, then try again.',
  'import.review.tooMany': 'The import list was full. Import or clear some charts, then try again.',
  'import.review.empty': 'Add text to this part or discard it.',
  'import.review.unreadable':
    'Remove the unreadable character at position {position}, then try again.',
  'import.review.readFailed': 'Couldn’t check this part against your songbook. Try again.',
  'import.review.retry': 'Retry remaining parts',
  'import.review.discard': 'Discard this part',
  'import.review.previous': 'Previous part',
  'import.review.next': 'Next part',
  'import.review.leave':
    'Charts you’ve already imported stay in your songbook. Leaving clears unimported text, the import list, and temporary scans.',
  'import.format': 'Format',
  'import.format.chordpro': 'ChordPro',
  'import.format.onsong': 'OnSong',
  'import.format.chordsOverLyrics': 'Chords over lyrics',
  'import.format.lyricsOnly': 'Lyrics only',
  'import.chartText': 'Chart text',
  'import.choice': 'What to do',
  'import.choice.new': 'Import as a new song',
  'import.choice.arrangement': 'Add as an arrangement',
  'import.choice.skip': 'Skip',
  'import.target': 'Song',
  'import.chooseSong': 'Choose a song…',
  'import.targetGroup.thisImport': 'In this import',
  'import.targetGroup.songbook': 'In your songbook',
  'import.targetOption.inImport': '{title} (new song)',
  'import.targetOption.inImportDetail': '{title} — {detail} (new song)',
  'import.arrangementName': 'Arrangement name',
  'import.matchedInImport': 'Will be added as an arrangement of “{title}” from this import.',
  'import.matchedInSongbook': 'Will be added as an arrangement of “{title}” in your songbook.',
  'import.linkedChildren.one':
    '1 other chart in this import will be added as an arrangement of this song.',
  'import.linkedChildren.other':
    '{count} other charts in this import will be added as arrangements of this song.',
  'import.drafts': 'Save new songs as drafts',
  'import.sameChart': 'This chart is already in your songbook.',
  'import.sameTitle': 'A song called “{title}” is already in your songbook.',
  'import.sameTitleInImport': 'Another chart in this import has the same title.',
  'import.field.title': 'title',
  'import.field.artist': 'artist',
  'import.problems': 'Lines to check',
  'import.flag.checkTitle': 'Check the title.',
  'import.flag.tabs':
    'Line {line}: this chord line uses tabs, so chords may sit one or two letters off.',
  'import.flag.maybeChords': 'Line {line}: this might be a line of chords. It’s kept as written.',
  'import.flag.padded': 'Line {line}: some chords sit past the end of the lyric.',
  'import.flag.bracketText': 'Line {line}: text in square brackets may be read as chords.',
  'import.flag.braceText': 'Line {line}: text in curly braces may be read as formatting.',
  'import.flag.hashText':
    'Line {line}: a line starting with # is hidden and won’t show on the chart.',
  'import.flag.unknownHeader':
    'Line {line}: this header line is kept as a visible note on the chart.',
  'import.flag.headerBraces':
    'Line {line}: this header line has curly braces, so it’s kept as written.',
  'import.flag.headerValue':
    'Line {line}: this looks like a header, but its value doesn’t fit, so it’s kept as written.',
  'import.flag.readAsDetails':
    'Line {line}: this was read as song details. If it’s a lyric, edit the chart text.',
  'import.flag.invalidEdit': 'The title or key can’t be written into this chart as typed.',
  'import.flag.tooLarge':
    'This chart is too large to save as shown. Shorten the chart text or arrangement name.',
  'import.rejected': 'Not imported',
  'import.reject.type':
    '{name}: this file type can’t be imported here. Use ChordPro, OnSong, or plain text, or choose an image or PDF directly.',
  'import.reject.setlistHelper':
    '{name}: CSV and HTML files aren’t imported as charts. For a Setlist Helper export, use Setlists → Import Setlist.',
  'import.reject.unreadable':
    '{name}: this file couldn’t be read as text. Save it as UTF-8 text and try again.',
  'import.reject.tooLarge': '{name}: this chart is too large to import.',
  'import.reject.empty': '{name}: this file is empty.',
  'import.reject.tooMany': '{name}: only {max} charts can be imported at once.',
  'import.reject.tooManyZips': '{name}: only {max} ZIP files can be opened at once.',
  'import.reject.nestedZip':
    '{name}: ZIP files inside another ZIP aren’t opened automatically. Unzip it first to import the charts inside.',
  'import.reject.zipEmpty': '{name}: this ZIP file doesn’t contain any chart files.',
  'import.reject.zipTooLarge':
    '{name}: this ZIP file is too large to open. Split it into smaller ZIP files or import the charts directly.',
  'import.reject.zipTooManyEntries':
    '{name}: this ZIP file has too many files to open at once. Import them in smaller batches.',
  'import.reject.zipEncrypted':
    '{name}: password-protected ZIP files can’t be imported. Unzip it first to import the charts inside.',
  'import.reject.zipUnsafe':
    '{name}: this ZIP file has unsafe file names or links and can’t be opened. Export a fresh ZIP or import the original chart files instead.',
  'import.reject.zipCorrupted':
    '{name}: this ZIP file couldn’t be opened. Try exporting or zipping it again.',
  'import.reject.zipLoadFailed':
    '{name}: ZIP support couldn’t be loaded right now. Reload the page while online, or import individual chart files.',
  'import.reject.backupManifest':
    '{name}: backup details aren’t imported here, only individual chart files. Use Settings → Backup & Restore to restore your full songbook.',
  'import.reject.setlistManifest':
    '{name}: setlist order isn’t imported here, only individual chart files. Use Setlists to import a setlist bundle.',
  'import.reject.chartsManifest':
    '{name}: arrangement details couldn’t be read, so any charts inside are reviewed one by one.',
  'import.reject.chartsManifestVersion':
    '{name}: arrangement details were made with a newer version of Alabaster Notes, so any charts inside are reviewed one by one.',
  'import.rejectMore.type': '{name}: {count} more unsupported files weren’t imported.',
  'import.rejectMore.tooLarge': '{name}: {count} more charts are too large to import.',
  'import.rejectMore.tooMany': '{name}: {count} more charts are over the {max}-chart limit.',
  'import.rejectMore.nestedZip': '{name}: {count} more ZIP files inside this ZIP weren’t opened.',
  'import.rejectMore.unreadable': '{name}: {count} more files couldn’t be read as UTF-8 text.',
  'import.rejectMore.empty': '{name}: {count} more files are empty.',
  'import.rejectMore.other': '{name}: {count} more files weren’t imported.',
  'import.rejectMore.loose': '{count} more files weren’t imported.',
  'import.rejectMore.setlistHelper':
    '{count} more CSV or HTML files weren’t imported as charts. For Setlist Helper exports, use Setlists → Import Setlist.',
  'import.rejectMore.looseTooMany': '{count} more charts are over the {max}-chart limit.',
  'import.rejectMore.looseTooManyZips': '{count} more ZIP files are over the {max}-ZIP limit.',
  'import.rejectMore.looseZipLoadFailed':
    '{count} more ZIP files couldn’t be opened because ZIP support couldn’t be loaded right now. Reload the page while online, or import individual chart files.',
  'import.done.one': '1 chart imported.',
  'import.done.other': '{count} charts imported.',
  'import.failed': 'Nothing was imported, so your songbook hasn’t changed. Try again.',
  'import.editedNote':
    'You’ve edited this chart’s text, so it’s imported as shown here. To read the original another way, start over.',
  'action.resetChartText': 'Start Over From the Original',
  'import.targetGone': 'That song was deleted. Choose another song, or import this as a new song.',
  'import.targetBatchGone':
    'That chart isn’t being imported as a new song anymore. Choose another song, or import this as a new song.',
  'import.targetNoneLeft':
    'There’s no song left to add this to. Import it as a new song, or skip it.',
  'import.fixFirst': 'Fix the marked charts before importing.',
  'import.readFailed':
    'Your songbook couldn’t be read to check these charts, so nothing was added for review. Try again in a moment.',
  'import.storageFull':
    'This device is running low on storage, so nothing was imported. Free up some space on your device, then try again.',
  'import.changed':
    'A song you chose was changed or deleted in another window, so nothing was imported. Check your choices and try again.',
  'import.rechecked': 'Nothing was imported. Check each chart’s choice, then try again.',
  'import.nothingChosen': 'Every chart is set to Skip.',

  'export.chordpro': 'Export as ChordPro',
  'export.plainText': 'Export as Plain Text',
  'export.preparing': 'Preparing your file…',
  'export.save': 'Save File',
  'export.share': 'Share…',
  'export.ready': '“{name}” is ready.',
  'export.handed': 'Alabaster Notes handed “{name}” to your browser.',
  'export.notBackup': 'This is a set of chart files, not a full backup.',
  'export.leftOut': 'Left out (no chart yet): {titles}',
  'export.nothing': 'None of these songs has a chart to export yet.',
  'export.failed': 'This file couldn’t be prepared. Try again.',
  'export.revalidationFailed':
    'The songbook or active account changed, so this file wasn’t exported. Recheck the active account and prepare it again.',
  'export.key': 'Key: {key}',
  'export.tempo': 'Tempo: {tempo}',
  'export.time': 'Time: {time}',
  'export.songsFirst': 'Export Songs First',

  'settings.openSource': 'Open-source software',
  'settings.openSourceBody':
    'Alabaster Notes includes code from these open-source projects. Select any entry below to read its license.',
  'settings.licenseTitle': 'License for {name}',
  'settings.licenseMissing': 'This license isn’t available.',
  'settings.backToSettings': 'Back to Settings',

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
  // Slice B3 (B3 PLAN.md §11), refined in the Voice & Copy pass.
  'section.intro': 'Intro',
  'section.instrumental': 'Instrumental',
  'section.outro': 'Outro',
  'section.custom': 'Custom',
  'diagram.guitar.label': '{chord} on guitar',
  'diagram.guitar.strings': 'Strings from low to high: {frets}',
  'diagram.guitar.muted': 'muted',
  'diagram.capo': 'Capo {fret}',
  'diagram.baseFret': 'Fret {fret}',
  'diagram.piano.label': '{chord} on piano: {notes}',
  'diagram.piano.bass': 'Bass {note}',

  // Slice B3: the chart editor (B3 PLAN.md §11).
  'action.editChart': 'Edit Chart',
  'action.done': 'Done',
  'action.undo': 'Undo',
  'action.redo': 'Redo',
  'editor.title': 'Edit Chart',
  'editor.titleOf': 'Edit the chart for “{title}”',
  'editor.toolbar': 'Chart editing tools',
  'editor.moreActions': 'More chart actions',
  'editor.mode.label': 'Editing mode',
  'editor.mode.visual': 'Visual',
  'editor.mode.source': 'Source',
  'editor.mode.preview': 'Preview',
  'editor.visualLabel': 'Chart, visual editor',
  'editor.sourceLabel': 'Chart, ChordPro source',
  'editor.previewHeading': 'Preview',
  'editor.sideBySide': 'Show Preview Alongside',
  'editor.hint.syntax': 'That’s part of ChordPro formatting. Use Source mode to add it.',
  'editor.hint.plainOnly': 'Only plain text can be pasted here.',
  'editor.hint.lineEnding': 'This line ending can’t be changed here. Edit it in Source mode.',
  'editor.hint.sourceLineEnding':
    'That would join two line breaks into one, so nothing changed. To remove a line, select its line break too.',
  'editor.hint.tooLong':
    'That would make this chart longer than a chart can be, so nothing changed.',
  'editor.hint.pasteLineEnding':
    'That would join two line breaks into one, so nothing was pasted. Paste it in Source mode instead.',
  'editor.locked.details': 'Change it with Edit Details or in Source mode.',
  'editor.locked.source': 'Change it in Source mode.',
  'editor.locked.section': 'Change it with Sections or in Source mode.',
  'editor.locked.custom': 'Kept as written. Change it in Source mode.',
  'editor.role.details': 'Song details',
  'editor.role.meta': 'Chart details',
  'editor.role.note': 'Note',
  'editor.role.block': 'Block',
  'editor.role.custom': 'Kept as written',
  'editor.chordName': 'Chord {chord}',
  'editor.cueName': 'Cue {cue}',
  'editor.sectionEnd': 'End of {name}',
  'editor.visualUnavailable':
    'Part of this chart couldn’t be read, so it can be edited only in Source mode.',
  'editor.visualTooLong':
    'This chart is too long for the visual editor, so it can be edited only in Source mode.',
  'editor.switchedToSource':
    'This version of the chart can be edited only in Source mode, so Source mode is open.',
  'editor.visualConfirmTitle': 'Switch to the visual editor?',
  'action.keepSource': 'Keep Editing in Source',
  'action.switchToVisual': 'Switch to Visual',
  'editor.tooLong': 'This chart is too long to save. Shorten it, or export a copy to keep it.',
  'editor.switched':
    'Another songbook is active on this device, so this draft can’t be saved or exported here. Return to its original account to retry export.',
  'editor.updatedElsewhere': 'This chart was updated in another window.',
  'editor.changedElsewhere':
    'This chart changed in another window. Your version is still here — save it as a new arrangement or load the latest version.',
  'confirm.loadLatest.title': 'Load the latest version?',
  'confirm.loadLatest.body':
    'Your version in this window will be replaced. Save it as a new arrangement first to keep both.',
  'action.keepMine': 'Keep My Version',
  'action.saveAsArrangement': 'Save as New Arrangement',
  'editor.savedAsArrangement': 'Saved as the new arrangement “{name}”.',
  'editor.recovery': 'Unsaved changes from before the account switch are still in this window.',
  'editor.recoveryDeleted':
    'The chart for “{title}” from before the account switch is still in this window. The song was deleted, so export a copy to keep it.',
  'action.restoreThem': 'Restore Them',
  'action.discard': 'Discard',
  'switch.checking': 'Checking for unsaved changes…',
  'switch.conflictChart':
    'The chart for “{title}” on screen is no longer the saved version. Export a copy before switching to keep it.',
  'switch.unsavedChart':
    'Changes to the chart for “{title}” haven’t been saved. Export a copy before switching to keep them.',

  'palette.heading': 'Chords',
  'palette.keyLabel': 'Key for suggestions',
  'palette.keyChart': 'As in the chart',
  'palette.scale': 'Notes in {key}: {notes}',
  'palette.triads': 'Chords in this key',
  'palette.sevenths': 'Seventh chords',
  'palette.inSong': 'Chords in this song',
  'palette.typeLabel': 'Type a chord',
  'palette.typeHint': 'For example G, Em7, Dsus4 or D/F♯.',
  'palette.invalid':
    'This isn’t a chord Alabaster Notes recognizes yet. Try something like G, Em7 or D/F♯.',
  'palette.current': 'Now: {chord}',
  'palette.candidate': 'New: {chord}',
  'palette.instrument': 'Instrument',
  'palette.placeCursor': 'Place the cursor in a lyric line to add a chord.',
  'palette.inPreview': 'Switch to Visual or Source to add a chord.',
  'action.insertChord': 'Insert {chord}',
  'action.insertAChord': 'Insert Chord',
  'action.replaceOnly': 'Replace {chord}',
  'action.replaceChord': 'Replace {from} with {to}',
  'action.removeChord': 'Remove {chord}',
  'instrument.guitar': 'Guitar',
  'instrument.piano': 'Piano',

  'sections.heading': 'Sections',
  'sections.empty': 'This chart has no sections yet.',
  'sections.kindLabel': 'Kind of section',
  'sections.customName': 'Section name',
  'sections.verseN': 'Verse {n}',
  'sections.malformed':
    'Some sections in this chart can’t be read cleanly, so they can be changed only in Source mode.',
  'sections.boundary':
    'This section shares a line with other text, so it can be moved, duplicated, or deleted only in Source mode.',
  'sections.looseLines': 'Loose lines sit next to this section, so reorder it in Source mode.',
  'sections.attribute': 'This section’s name is written in a way only Source mode can change.',
  'sections.nameError': 'Section names can’t use curly braces.',
  'sections.commentNameError': 'Use a standard section name like Verse 2, Chorus, or Bridge.',
  'sections.emptyName': 'Give the section a name.',
  'sections.renameTitle': 'Rename section',
  'sections.renameDescription': 'The new name shows as this section’s heading.',
  'sections.lineEnding':
    'That would join two line breaks into one, so nothing changed. Edit these lines in Source mode.',
  'sections.changedMeanwhile':
    'The chart changed while this was open, so nothing was changed. Try again.',
  'action.addSection': 'Add Section',
  'action.renameSection': 'Rename “{name}”',
  'action.duplicateSection': 'Duplicate “{name}”',
  'action.moveUp': 'Move “{name}” up',
  'action.moveDown': 'Move “{name}” down',
  'action.deleteSection': 'Delete “{name}”',
  'confirm.deleteSection.title': 'Delete the section “{name}”?',
  'confirm.deleteSection.body':
    'Its lyrics and chords are removed from this chart. You can bring them back with Undo.',
  'action.delete': 'Delete',
  'action.duplicate': 'Duplicate',

  'source.issues': 'Lines to check',
  'source.issueLine': 'Line {line}: {message}',
  'source.issueChart': 'Whole chart: {message}',
  'action.goToLine': 'Go to Line {line}',
  'lint.unreadableLine': 'This line can’t be read as ChordPro, so it’s shown exactly as written.',
  'lint.sectionMismatch': 'A section opens or closes out of order here.',
  'lint.unclosedBlock': 'A block (such as a tab or chord grid) never closes.',
  'lint.invalidKey': 'This key can’t be read. Use a key like G or Em.',
  'lint.invalidCapo': 'Use a capo fret from 0 to 11.',
  'lint.unsupportedChord':
    '“{text}” isn’t a chord Alabaster Notes recognizes, so it stays as written.',
  'lint.unrecognizedQuality':
    '“{text}” looks like a chord, but Alabaster Notes doesn’t know its type, so it stays as written.',
  'lint.solfegeChords': 'This chart uses solfège chord names, so its chords stay as written.',
  'lint.transposeInstruction': 'This transpose instruction isn’t applied automatically.',
  'lint.capoHint': 'This chart suggests capo {text}. Its chords aren’t adjusted automatically.',
  'lint.tooLarge': 'This chart is too long to read, so it’s shown exactly as written.',
  'lint.unreadable': 'Part of this chart couldn’t be read, so it’s shown exactly as written.',

  // Slice C1: setlists, performance mode, updates & settings visibility.
  'settings.build': 'Build',
  'settings.preferencesHeading': 'Preferences',
  'settings.instrumentHelp':
    'Guitar and ukulele show capo controls and fret shapes; bass and piano hide capo and show sounding chords.',

  'update.refresh': 'Refresh',
  'update.later': 'Later',
  'update.blocked.unsaved':
    'Your unsaved changes are still here. Save or export a copy, then refresh.',
  'update.blocked.performing': 'Another window is in Performance Mode. Finish there, then refresh.',
  'update.blocked.busy': 'Another action is finishing. Try refreshing again in a moment.',
  'update.blocked.unavailable': 'That update isn’t waiting anymore.',

  'setlists.count.one': '1 setlist',
  'setlists.count.other': '{count} setlists',
  'setlists.songCount.zero': 'No songs yet',
  'setlists.songCount.one': '1 song',
  'setlists.songCount.other': '{count} songs',
  'setlists.filter.active': 'Active',
  'setlists.filter.archived': 'Archived',
  'setlists.emptyArchived': 'No archived setlists.',
  'setlists.import': 'Import Setlist',
  'setlists.notFound': 'This setlist isn’t in your songbook.',
  'setlists.backToList': 'Back to Setlists',

  'setlist.form.createTitle': 'Create Setlist',
  'setlist.form.editTitle': 'Edit Setlist Details',
  'setlist.form.description':
    'Name this setlist and add an optional date or notes for rehearsal or service.',
  'setlist.form.name': 'Setlist name',
  'setlist.form.nameRequired': 'Give this setlist a name.',
  'setlist.form.nameTooLong': 'Keep the name to {max} characters or fewer.',
  'setlist.form.date': 'Date (optional)',
  'setlist.form.dateInvalid': 'Enter a valid calendar date.',
  'setlist.form.notes': 'Notes (optional)',
  'setlist.form.notesTooLong': 'Keep notes to {max} characters or fewer.',
  'setlist.form.save': 'Save Setlist',

  'setlist.actions': 'Setlist actions',
  'setlist.moreActions': 'More setlist actions',
  'setlist.startPerformance': 'Start Performance',
  'setlist.check.local': '{usable} of {total} available on this device',
  'setlist.check.missing': 'Missing: {count}',
  'setlist.check.archived': 'Archived, still available: {count}',
  'setlist.check.unknown': 'Without duration: {count}',
  'setlist.check.synced': 'Last library sync: {date}',
  'setlist.check.noSync': 'No library sync recorded',
  'setlist.check.review': 'Entries to review',
  'setlist.check.missingRow': 'Missing arrangement',
  'setlist.check.untimed': 'No duration',
  'setlist.check.none':
    'No entries are available. Pick another arrangement or add a song to start.',
  'setlist.check.opener':
    'The first arrangement is missing. Missing entries keep their place—start at song 1 or from another song below.',
  'setlist.check.order': 'Missing arrangements keep their place in the setlist.',
  'setlist.check.start': 'Start at Song {n}',
  'setlist.check.changed': 'This setlist changed. Review the entries before starting.',
  'setlist.check.unavailable':
    'Couldn’t check this setlist on this device. Try again before starting.',
  'setlist.addSong': 'Add Song',
  'setlist.editDetails': 'Edit Details',
  'setlist.duplicate': 'Duplicate Setlist',
  'setlist.archive': 'Archive Setlist',
  'setlist.restore': 'Restore Setlist',
  'setlist.delete': 'Delete Setlist',
  'setlist.exportBundle': 'Export Setlist Bundle',
  'setlist.exportNote':
    'Exports this setlist and its charts as a portable bundle. This isn’t a full library backup.',
  'setlist.exportNoteWithMissing.one':
    'Exports this setlist as a portable bundle, not a full library backup. 1 missing entry has no chart file included.',
  'setlist.exportNoteWithMissing.other':
    'Exports this setlist as a portable bundle, not a full library backup. {count} missing entries have no chart file included.',
  'setlist.exportTooLarge': 'This setlist is too large to export as one bundle.',
  'setlist.exportInvalidText':
    'Export stopped because a chart in this setlist contains invalid or unreadable text. No bundle was exported. Correct the chart and export again.',
  'setlist.copySuffix': '(copy)',
  'setlist.importedSuffix': '(imported)',
  'setlist.archivedBadge': 'Archived',
  'setlist.emptyEntries':
    'No songs in this setlist yet. Add songs from your library to build the order.',
  'setlist.confirmDelete.title': 'Delete “{name}”?',
  'setlist.confirmDelete.body':
    'Your songs and arrangements stay in your library. Only this setlist and its order will be removed.',
  'setlist.unnamedArrangement': 'Untitled arrangement',

  'setlist.entry.songNumber': 'Song {n}',
  'setlist.entry.arrangement': 'Arrangement',
  'setlist.entry.key': 'Key for this setlist',
  'setlist.entry.keyOriginal': 'Original ({key})',
  'setlist.entry.keyOriginalUnset': 'Original key',
  'setlist.entry.capo': 'Capo',
  'setlist.entry.capoNone': 'No capo',
  'setlist.entry.capoFret': 'Capo {fret}',
  'setlist.entry.notes': 'Performance notes',
  'setlist.entry.notesPlaceholder': 'Intro, transitions, or cues for this setlist',
  'setlist.entry.performFromHere': 'Start from Here',
  'setlist.entry.control': '{action}: “{title}”, position {n}',
  'setlist.entry.actions': 'Move or remove',
  'setlist.entry.drag': 'Drag to reorder, or press to move or remove',
  'setlist.entry.up': 'Move Up',
  'setlist.entry.down': 'Move Down',
  'setlist.entry.moved': 'Moved “{title}” from position {from} to {to}.',
  'setlist.entry.removed': 'Removed “{title}” from position {n}.',
  'setlist.entry.changed':
    'This setlist changed, so that action was canceled. Review the setlist and try again.',
  'setlist.entry.confirmTitle': 'Remove “{title}” (position {n}) from this setlist?',
  'setlist.entry.confirmBody':
    'No songs or arrangements will be deleted from your library. This removes only this entry, including its settings and performance notes. This can’t be undone.',
  'setlist.entry.remove': 'Remove from Setlist',
  'setlist.entry.pickAnother': 'Pick Another Arrangement',
  'setlist.entry.restoreSong': 'Restore Song',
  'setlist.entry.archivedNotice':
    'This song is archived in your library. Restore it, pick another arrangement, or keep it as is.',
  'setlist.entry.saveNotes': 'Save Notes',
  'setlist.entry.editOverrides': 'Edit',
  'setlist.notes.removeHold':
    'Removing this entry and deleting this setlist are unavailable while these notes are unsaved.',
  'setlist.notes.conflict':
    'These notes changed elsewhere, but your draft is still here. Compare both versions before choosing one.',
  'setlist.notes.draft': 'Your unsaved notes',
  'setlist.notes.stored': 'Notes saved on this device',
  'setlist.notes.empty': 'No notes',
  'setlist.notes.keepStored': 'Keep Saved Version',
  'setlist.notes.replace': 'Replace with My Notes',
  'setlist.notes.failed':
    'Your notes are still here, but they couldn’t be saved. Try again or copy the text.',
  'setlist.notes.full':
    'This device is low on storage, so these notes weren’t saved. Free up space and try again, or copy the text.',
  'setlist.notes.unavailable':
    'These notes couldn’t be saved here. Copy the text before discarding or leaving.',
  'setlist.notes.removed':
    'This entry is no longer in the setlist. Copy your unsaved notes before discarding them.',
  'setlist.notes.removedEmpty': 'This entry was removed before your change could be saved.',
  'setlist.notes.review': 'Some notes haven’t been saved. Review them, then try again.',
  'setlist.notes.retryLeave': 'Try Saving Again',
  'setlist.notes.leaveTitle': 'Leave with unsaved notes?',
  'setlist.notes.leaveBody':
    'Your latest notes haven’t been saved. Stay to review them, or discard all unsaved notes in this setlist and leave.',
  'setlist.notes.stay': 'Stay and Review',
  'setlist.notes.discardLeave': 'Discard and Leave',

  'setlist.picker.addTitle': 'Add a song to this setlist',
  'setlist.picker.replaceTitle': 'Pick another arrangement',
  'setlist.picker.description': 'Choose a song and arrangement from your songbook.',
  'setlist.picker.searchPlaceholder': 'Search by title, lyric, or key',
  'setlist.picker.includeDrafts': 'Include drafts',
  'setlist.picker.empty': 'No matching songs with a chart are available.',
  'setlist.picker.add': 'Add',
  'setlist.picker.choose': 'Use Arrangement',

  'setlist.import.title': 'Import Setlist',
  'setlist.import.description':
    'Choose an Alabaster setlist bundle (.zip) or a Setlist Helper export (.csv, .html) to review songs before importing.',
  'setlist.import.chooseFile': 'Choose a .zip, .csv, or .html file',
  'setlist.import.reading': 'Checking setlist file…',
  'setlist.import.entryCount.one': '1 entry',
  'setlist.import.entryCount.other': '{count} entries',
  'setlist.import.chartCount.one': '1 chart',
  'setlist.import.chartCount.other': '{count} charts',
  'setlist.import.copyNotice':
    'This setlist is already in your songbook, so it will be added as a separate copy.',
  'setlist.import.missingNotice.one':
    '1 entry has no chart in this bundle and will show as missing until you pick an arrangement or remove it.',
  'setlist.import.missingNotice.other':
    '{count} entries have no chart in this bundle and will show as missing until you pick an arrangement or remove them.',
  'setlist.import.status.reuse': 'Matches your songbook',
  'setlist.import.status.attach': 'Adds arrangement to existing song',
  'setlist.import.status.new': 'New song',
  'setlist.import.status.conflict': 'Differs from the version in your songbook',
  'setlist.import.choice.new': 'Import as new arrangement',
  'setlist.import.choice.existing': 'Use existing arrangement',
  'setlist.import.confirm': 'Import Setlist',
  'setlist.import.stale':
    'Your songbook changed while this preview was open, so nothing was imported yet. Review the updated summary before importing.',
  'setlist.import.error.notZip': 'Choose a .zip setlist bundle.',
  'setlist.import.error.tooLarge': 'This file is too large to import safely.',
  'setlist.import.error.invalid':
    'This file couldn’t be read. Your existing songbook hasn’t changed.',

  'action.perform': 'Perform',
  'perform.title': 'Performance',
  'perform.exit': 'Exit Performance',
  'perform.backToLibrary': 'Back to Library',
  'perform.backToSetlist': 'Back to Setlist',
  'perform.position': '{current} of {total}',
  'perform.previous': 'Previous Song',
  'perform.next': 'Next Song',
  'perform.pageUp': 'Page Up',
  'perform.pageDown': 'Page Down',
  'perform.songJump': 'Setlist Order',
  'perform.songJumpDescription': 'Jump directly to any song in this setlist.',
  'perform.display': 'Display',
  'perform.displayDescription': 'Saved on this device only. Your charts stay unchanged.',
  'perform.settings': 'Settings',
  'perform.settings.chartTab': 'Chart',
  'perform.settings.arrangement': 'Arrangement',
  'perform.settings.keyHeader': 'Key',
  'perform.settings.keyOriginalTempo': 'Original ({key}) · {bpm} BPM',
  'perform.settings.openChart': '{summary} — Chart settings',
  'keyPicker.group': 'Musical key',
  'keyPicker.flat': 'Flat',
  'keyPicker.sharp': 'Sharp',
  'keyPicker.major': 'Major',
  'keyPicker.minor': 'Minor',
  'keyPicker.mode': 'Key mode',
  'keyPicker.resetOriginal': 'Original ({key})',
  'keyPicker.clear': 'Clear key',
  'capoPicker.group': 'Capo position',
  'capoPicker.fretWithShape': 'Capo {fret} — playing shapes in {shape}',
  'setlist.entry.capoFretWithShape': 'Capo {fret} ({shape})',
  'perform.fontSize': 'Text size',
  'perform.fontSizeValue': '{size} px',
  'perform.decreaseFont': 'Smaller text',
  'perform.increaseFont': 'Larger text',
  'perform.lineSpacing': 'Line spacing',
  'perform.spacing.compact': 'Compact',
  'perform.spacing.normal': 'Normal',
  'perform.spacing.relaxed': 'Relaxed',
  'perform.chordColor': 'Chord color',
  'perform.chordColor.default': 'Neutral',
  'perform.chordColor.accent': 'Warm',
  'perform.chordColor.highContrast': 'High contrast',
  'perform.contrast': 'Contrast',
  'perform.contrast.standard': 'Standard',
  'perform.contrast.high': 'High',
  'perform.theme': 'Theme',
  'perform.theme.system': 'System',
  'perform.theme.light': 'Light',
  'perform.theme.dark': 'Dark',
  'perform.viewMode': 'Chart content',
  'perform.viewMode.chords': 'Chords & lyrics',
  'perform.viewMode.lyrics': 'Lyrics only',
  'perform.layout': 'Layout',
  'perform.layout.sheets': 'Sheets',
  'perform.layout.scroll': 'Scroll',
  'perform.sheet.previous': 'Previous Sheet',
  'perform.sheet.next': 'Next Sheet',
  'perform.sheet.pagination': 'Song sheets',
  'perform.sheet.indicator': 'Sheet {current} of {total}',
  'perform.sheet.goTo': 'Go to sheet {number} of {total}',
  'perform.swipeNav': 'Swipe left or right to change songs',
  'perform.swipeNavSheets': 'Swipe left or right to turn sheets and change songs',
  'perform.autoScroll': 'Auto-scroll',
  'perform.autoScroll.start': 'Start Auto-scroll',
  'perform.autoScroll.pause': 'Pause Auto-scroll',
  'perform.autoScroll.reset': 'Back to Top',
  'perform.autoScroll.speedValue': 'Speed {speed}',
  'perform.autoScroll.slower': 'Slower scroll',
  'perform.autoScroll.faster': 'Faster scroll',
  'perform.transposeDown': 'Down half step',
  'perform.transposeUp': 'Up half step',
  'perform.shapeKey': 'Playing shapes in {key}',
  'perform.halfStepShift.one': '{delta} half step',
  'perform.halfStepShift.other': '{delta} half steps',
  'perform.resetKeyCapo': 'Reset to Default',
  'perform.applyToSetlist': 'Save to This Setlist Entry',
  'perform.appliedToSetlist': 'Updated for this setlist entry.',
  'perform.saveAsArrangement': 'Save as New Arrangement',
  'perform.saveAsArrangementDescription':
    'Creates a new transposed arrangement without changing the original. Capo stays a display setting.',
  'perform.saveAsArrangementNoTranspose':
    'Transpose the sounding key first to save a transposed arrangement. Capo stays a display setting.',
  'perform.saveAsArrangementName': 'New arrangement name',
  'perform.saveAsArrangementConfirm': 'Save Arrangement',
  'perform.savedArrangement': 'Saved as “{name}”.',
  'perform.modeMismatchNotice':
    'This setlist’s saved key no longer matches the chart’s major or minor mode, so chords were shifted by half steps.',
  'perform.keylessNotice':
    'This chart has no key set yet. Use the half-step buttons to transpose during performance.',
  'perform.archivedNotice': 'This song is archived in your library.',
  'perform.emptySetlist': 'This setlist has no songs yet.',
  'perform.notReady': 'Your songbook isn’t ready on this device yet.',
  'perform.notFound': 'This chart isn’t available in your songbook.',
  'perform.dismissNotice': 'Dismiss notice',

  'perform.saveRefused.unreadable':
    'Part of this chart couldn’t be read cleanly, so it can’t be saved transposed automatically.',
  'perform.saveRefused.unclosedBlock':
    'A section or block in this chart isn’t closed, so it can’t be saved transposed automatically.',
  'perform.saveRefused.ambiguousChord':
    'One of the transposed chords would read ambiguously, so nothing was saved.',
  'perform.saveRefused.transposeInstruction':
    'This chart includes a transpose instruction, so it can’t be saved transposed automatically.',
  'perform.saveRefused.chordGrid':
    'This chart includes a chord grid that can’t be saved transposed automatically.',
  'perform.saveRefused.conditionalKey':
    'This chart uses a conditional key line that can’t be saved transposed automatically.',
  'perform.saveRefused.invalidKey':
    'This chart’s key line couldn’t be read, so it can’t be saved transposed automatically.',
  'perform.saveRefused.noKey': 'This chart has no key set, so it can’t be saved to a named key.',
  'perform.saveRefused.modeMismatch':
    'The chosen key doesn’t match this chart’s major or minor mode, so nothing was saved.',

  'account.pendingDeletion':
    'Finishing cleanup of a removed songbook on this device. Close any other open tabs of Alabaster Notes to complete it.',
  'account.removedPaused':
    'This device’s songbook was removed. Sign in when you’re ready to bring a songbook back.',

  // Slice C2: backup, restore, sign-out and local device removal (C2 PLAN.md §3).
  'action.signOut': 'Sign Out',
  'action.retryRemoval': 'Retry Removal',
  'backup.heading': 'Backup & Restore',
  'backup.exportAction': 'Export Full Backup',
  'backup.partialAction': 'Export Partial Backup',
  'backup.partialFirst': 'Export Partial Backup First',
  'backup.partialWarning':
    'This partial backup leaves out items or recent edits that couldn’t be verified. It won’t update the last full backup date.',
  'backup.partialRemove':
    'Removing local data erases this device’s copy of your library. A backup exported here leaves out unverified items and edits. Cancel to keep them on this device.',
  'backup.partialReplace':
    'A backup exported here leaves out unverified items and edits. Replacing your songbook could overwrite or remove them. Cancel to keep them on this device.',
  'backup.partialReady':
    'Partial backup “{name}” is ready. Unverified items and edits aren’t included.',
  'backup.partialHanded':
    'Alabaster Notes handed the partial backup “{name}” to your browser. The last full backup date hasn’t changed.',
  'backup.exportNote':
    'Includes all songs, arrangements, setlists, tags, and display settings. Never includes sign-in credentials.',
  'backup.restoreAction': 'Restore From Backup…',
  'backup.copySuffix': '(from backup)',
  'backup.draftSuffix': '(backup draft)',
  'backup.error.fullUnavailable':
    'Full backup unavailable—some items exceed limits or aren’t supported. Local edits stay untouched and your last backup date didn’t change.',
  'backup.archived.heading': 'Sync conflicts in this backup',
  'backup.archived.guidance':
    'Review archived versions separately. Choose whether to recover additional versions where available. Song and setlist copies include details only, without arrangements or entries. Arrangements save in new drafts, and tags save on their own. Past deletions, link changes, and old sync actions aren’t replayed. Recovered items save as new work and may sync.',
  'backup.archived.protected':
    'This optional tag is protected by pending changes or a conflict. It stays in the backup file, and other changes can proceed.',
  'backup.restore.protectedTags':
    'Tag or link changes need review, so this restore can’t proceed right now. Select Cancel, sync your devices, and resolve any conflicts. Then reopen the backup (.zip) for a fresh preview to see what can be restored.',
  'backup.archived.evidence':
    'Archived sync records from this backup are kept separately on this device and aren’t applied as sync work.',
  'backup.archived.prior': 'Earlier version',
  'backup.archived.desired': 'Intended local version',
  'backup.archived.alternative': 'Other observed version',
  'backup.archived.unavailable': 'Content unavailable',
  'backup.archived.include.one': 'Also recover 1 conflict version',
  'backup.archived.include.other': 'Also recover {count} conflict versions',
  'backup.archived.none': 'No additional versions to recover',
  'backup.archived.local': 'Exporting device',
  'backup.archived.remote': 'Other device at export',
  'backup.archived.previous': 'Previous',
  'backup.archived.next': 'Next',
  'backup.archived.different': 'Different',
  'backup.archived.missing': 'Missing',
  'backup.archived.createdAt': 'Recorded',
  'backup.archived.savedArrangementName': 'Saved arrangement name',
  'backup.archived.savedSongTitle': 'Saved song title',
  'backup.archived.recoveredSuffix': '(recovered)',
  'backup.archived.open': 'Unresolved on this device',
  'backup.archived.resolved': 'Resolved on this device',
  'backup.archived.noChanges': 'No changes',
  'backup.archived.exportError':
    'A sync conflict can’t be saved safely in a backup. Resolve your sync conflicts first, then try exporting again.',
  'backup.archived.textError':
    'A chart or draft contains invalid text that can’t be saved in a backup. Review and correct the text, then try again.',
  'backup.archived.included': 'In library or restore',
  'backup.archived.ordinaryCopy': 'Copied by ordinary restore',
  'backup.archived.keptExisting': 'Existing version kept',
  'backup.archived.skippedDeleted': 'Skipped — kept deleted',
  'backup.archived.deleted': 'Deleted — nothing to recover',
  'backup.archived.relationship': 'Links follow ordinary restore only',
  'backup.archived.reserved': 'An unresolved sync conflict may use this tag; stays in the backup',
  'backup.archived.spelling':
    'An equivalent tag is in your library or this restore selection; this spelling stays in the backup',
  'backup.archived.skipped': 'Not selected',
  'backup.archived.duplicate': 'Same as another selected version',
  'backup.archived.copy': 'New standalone copy',
  'backup.archived.draft': 'Arrangement in a new draft',
  'backup.error.duplicateTagLinks':
    'Full backup export stopped because the same tag is linked to a song more than once, which can happen after syncing. No backup was exported. Open Settings → Review catalog → Duplicate tag links, review each affected pair, choose Keep one link, then try exporting again.',
  'backup.error.duplicateTags':
    'Full backup export stopped because your songbook has duplicate tag names, which can happen after syncing. No backup was exported. Open Settings → Review catalog → Tag spellings, review the groups marked “Duplicate — blocks full backup” first, then choose Unify only on those groups and try again.',
  'backup.error.draftTooLarge':
    'One unsaved draft is too large for a full backup. Save or trim it first, or export a copy of that chart.',
  'backup.restore.title': 'Restore From Backup',
  'backup.restore.description':
    'Choose an Alabaster Notes backup (.zip) to review what it contains before anything changes on this device.',
  'backup.restore.chooseFile': 'Choose Backup File',
  'backup.restore.chooseAnother': 'Choose Another Backup',
  'backup.restore.exportedDate': 'Backup exported {date}',
  'backup.restore.counts':
    '{songs} songs, {arrangements} arrangements, {setlists} setlists, and {tags} tags.',
  'backup.restore.modeLabel': 'How to restore',
  'backup.restore.mode.merge': 'Merge With Songbook',
  'backup.restore.mode.replace': 'Replace Songbook',
  'backup.restore.replaceWarningTitle': 'This will replace the songbook on this device.',
  'backup.restore.replaceWarningBody':
    'Your current {songs} songs, {arrangements} arrangements, {setlists} setlists, and {tags} tags will be replaced with this backup. Items not in the backup will be removed.',
  'backup.restore.replaceUnsynced.one':
    'You also have 1 change on this device that hasn’t synced yet.',
  'backup.restore.replaceUnsynced.other':
    'You also have {count} changes on this device that haven’t synced yet.',
  'backup.restore.conflictsLabel.one':
    '1 item already exists with different content. Choose what to keep:',
  'backup.restore.conflictsLabel.other':
    '{count} items already exist with different content. Choose what to keep:',
  'backup.restore.showAllConflicts': 'Show all {count} conflicting items',
  'backup.restore.showFewerConflicts': 'Show fewer conflicting items',
  'backup.restore.conflict.keepBoth': 'Keep existing and add copies from backup',
  'backup.restore.conflict.keepExisting': 'Keep existing items on this device',
  'backup.restore.conflict.replaceExisting': 'Replace existing items with the backup',
  'backup.restore.includePreferences': 'Also restore display and instrument settings',
  'backup.restore.includeUnresolved.one': 'Also import 1 unsaved draft as a separate draft',
  'backup.restore.includeUnresolved.other': 'Also import {count} unsaved drafts as separate drafts',
  'backup.restore.effectSummary':
    'Preview: {added} to add, {updated} to update, {removed} to remove.',
  'backup.restore.effectDetail':
    'Songs: +{songsAdded} / ~{songsUpdated} / -{songsRemoved} · Arrangements: +{arrAdded} / ~{arrUpdated} / -{arrRemoved} · Setlists: +{setlistsAdded} / ~{setlistsUpdated} / -{setlistsRemoved} · Setlist entries: +{entriesAdded} / ~{entriesUpdated} / -{entriesRemoved} · Tags: +{tagsAdded} / ~{tagsUpdated} / -{tagsRemoved} · Tag links: +{linksAdded} / -{linksRemoved}',
  'backup.restore.confirm': 'Restore Backup',
  'backup.restore.confirmReplace': 'Replace Songbook',
  'backup.restore.tagConflict':
    'With an unresolved tag conflict on this device, restoring this selection could cause duplicate tag names (including if you later choose Save as New Copy). This entire restore selection is blocked. Resolve any tag conflicts first, then review the restore again.',
  'backup.restore.duplicateTags':
    'Replace Songbook isn’t available because this device has duplicate tag names. Select Cancel, open Settings → Review catalog → Tag spellings, and choose Unify only on the groups marked “Duplicate — blocks full backup”. Then reopen the backup for a fresh preview.',
  'backup.restore.duplicateTagLinks':
    'Replace Songbook isn’t available because the same tag is linked to a song more than once on this device. Select Cancel, open Settings → Review catalog → Duplicate tag links, and choose Keep one link for each affected pair. Then reopen the backup for a fresh preview.',
  'backup.restore.tagIdentityConflict':
    'Replace Songbook isn’t available because this backup contains a different tag with an equivalent name that would replace the existing tag “{tag}” on this device. Try Merge With Songbook to keep the existing tag, or select Cancel.',
  'backup.restore.pendingTagDelete':
    'This backup can’t be restored because an unsynced removal of the tag “{tag}” on this device conflicts with the restore. Select Cancel, sync your devices, and resolve any conflicts. Then reopen the backup for a fresh preview.',
  'backup.restore.pendingLinkDelete':
    'This backup can’t be restored because an unsynced removal of the tag “{tag}” from a song on this device conflicts with the restore. Select Cancel, sync your devices, and resolve any conflicts. Then reopen the backup for a fresh preview.',
  'backup.restore.staleNoChanges':
    'Your songbook changed while this preview was open. Nothing was restored, and the updated summary shows no changes to apply. Review it or select Done.',
  'backup.restore.stalePreview':
    'Your songbook changed while this preview was open. Review the updated summary and confirm again.',
  'backup.restore.error.setlistBundle':
    'This file is a setlist bundle, not a full backup. Open Setlists to import it there.',
  'backup.restore.error.chartsExport':
    'This file is a set of exported charts, not a full backup. Open Import Charts to import them.',
  'backup.restore.error.unsupportedVersion':
    'This backup was made with a newer version of Alabaster Notes. Update the app before restoring it.',
  'backup.restore.error.notZip': 'Choose a backup file ending in .zip.',
  'backup.restore.error.tooLarge': 'This backup file is larger than Alabaster Notes can open.',

  'account.signOut.title': 'Sign out on this browser?',
  'account.signOut.offline': 'Connect to the internet to sign out of your online session.',
  'account.remove.title': 'Remove local data from this device?',
  'account.remove.cleanBody':
    'This erases the local copy of {email}’s songbook from this browser. You can sign in again anytime to bring it back.',
  'account.remove.unreadable':
    'Alabaster Notes couldn’t check whether this device has unsynced edits. Try again before removing local data.',
  'account.remove.unsavedChart':
    '“{title}” has unsaved changes that couldn’t be saved. Export a copy before removing local data to keep them.',
  'account.remove.conflictChart':
    '“{title}” changed in another window. Export a copy before removing local data to keep your version.',
  'account.remove.recoveriesNote.one':
    'You also have 1 recovered unsaved draft held in this tab that will be lost.',
  'account.remove.recoveriesNote.other':
    'You also have {count} recovered unsaved drafts held in this tab that will be lost.',
  'account.remove.dirtyFormsNote': 'You have unsaved changes open in a form that will be lost.',
  'account.remove.exportCopyHint':
    'Use Export a Copy below to save any oversized chart before removing local data.',
  'account.remove.done': 'Local data has been removed from this device.',
  'account.remove.error.performing':
    'Leave Performance Mode in all open tabs before removing local data.',
  'account.remove.error.otherTabs':
    'Close every other tab of Alabaster Notes before removing local data so nothing is erased unseen.',
  'account.remove.error.locksUnavailable':
    'This browser can’t verify whether other tabs are open, so local data wasn’t removed. Clear this site’s data in your browser settings, or use a supported browser.',
  'account.remove.error.blocked':
    'This device’s songbook was disconnected, but another tab is still using local storage. Close other tabs and choose Retry Removal.',
  'account.remove.error.failed': 'Local data couldn’t be removed right now. Try again in a moment.',
  'account.remove.error.changed':
    'Your songbook changed while this dialog was open. Review the updated details and confirm again.',
  'account.remove.error.notRemoved':
    'The active account changed before removal began. Nothing was erased.',

  // Slice C3: incremental sync & conflict recovery (C3 PLAN.md §3.4).
  'sync.heading': 'Sync',
  'sync.retained.label': 'Retained on this device (inactive, not synced)',
  'sync.resolution.verified': 'Resolution verified',
  'sync.resolution.pending': 'Resolution saved on this device — pending sync',
  'sync.protected.heading': 'Protected versions after restore',
  'sync.protected.body':
    'After a restore, this device keeps these versions for review if incoming changes differ. Later edits can also need review. This protection isn’t synced to other devices.',
  'sync.protected.count.one': '1 protected version',
  'sync.protected.count.other': '{count} protected versions',
  'sync.protected.scope.merge': 'From merging a backup',
  'sync.protected.scope.replace': 'From replacing your songbook',
  'sync.protected.protectedAt': 'Protected {date}',
  'sync.protected.status.diverged': 'Differs from the current or synced version',
  'sync.protected.status.matches': 'Matches the current version on this device',
  'sync.protected.inspectAction': 'Inspect Protected Versions',
  'sync.protected.inspectItem': 'Inspect protected versions for “{title}”',
  'sync.protected.listLabel': 'Locally protected versions after restore',
  'sync.protected.empty': 'No versions are currently protected on this device.',
  'sync.protected.releaseAction': 'Stop Protecting',
  'sync.protected.releaseItemLabel': 'Stop protecting “{title}”',
  'sync.protected.releaseTitle.one': 'Stop protecting 1 version on this device?',
  'sync.protected.releaseTitle.other': 'Stop protecting {count} versions on this device?',
  'sync.protected.releaseBody':
    'This releases the local safeguard on this device so future changes can apply without this check. It won’t choose an incoming version, erase any current item, resolve conflicts, or cancel your edits.',
  'sync.protected.releaseCancel': 'Keep Protecting',
  'sync.protected.released.one':
    'Local protection was removed for 1 version on this device. No current item was changed, and future changes can apply without this check.',
  'sync.protected.released.other':
    'Local protection was removed for {count} versions on this device. No current items were changed, and future changes can apply without this check.',
  'sync.protected.releaseChanged':
    'Your songbook changed while you were reviewing this. Look over the updated list before stopping protection.',
  'sync.protected.releaseFailed':
    'Couldn’t update local protection right now. Try again in a moment.',
  'sync.conflict.historyHeadline': 'Multiple versions of “{title}” were recorded.',
  'sync.conflict.historyWarning':
    'Review the earlier recorded versions below before choosing. Nothing is removed right away. Once your choice is verified online, these versions will no longer be listed for comparison.',
  'sync.conflict.historyCount.one': '1 earlier recorded version',
  'sync.conflict.historyCount.other': '{count} earlier recorded versions',
  'sync.conflict.historyRegionLabel': 'Earlier recorded versions',
  'sync.conflict.historyVersionLabel': 'Earlier version {index}',
  'sync.conflict.equalHeadline':
    'Both versions show the same content, but the two choices work differently.',
  'sync.conflict.equalBody':
    'Keeping this device’s version asks to record that you kept it. If verified online, earlier out-of-date edits or deletions can’t apply unchanged. Choosing the synced version accepts it without that protection.',
  'sync.conflict.equalKeepThisHint':
    'Asks to record keeping this version so earlier out-of-date edits or deletions can’t apply unchanged if verified online.',
  'sync.conflict.equalKeepOtherHint': 'Accepts the current synced version without that protection.',
  'sync.syncing': 'Syncing changes…',
  'sync.pending.one': '1 change waiting to sync.',
  'sync.pending.other': '{count} changes waiting to sync.',
  'sync.pullingMore': 'More changes are waiting to finish downloading.',
  'sync.lastSynced': 'Last synced: {date}',
  'sync.neverSynced': 'Not synced yet',
  'sync.device': 'This device: {label}',
  'sync.error.server':
    'Your changes stay safe on this device, but couldn’t finish syncing just now. Try again shortly.',
  'sync.error.validation':
    'Some changes couldn’t be accepted online. Open them below to adjust or discard so syncing can continue.',
  'sync.error.locksUnavailable':
    'Multi-tab protection isn’t available in this browser, so automatic sync is paused. Export a backup to keep a safe copy.',
  'sync.error.failedItems':
    'Some changes couldn’t be synced. Review them below to try again, edit, or discard.',
  'sync.error.storageFullBackup': 'Go to Backup & Restore',
  'sync.rejected.heading': 'Changes that couldn’t be synced',
  'sync.rejected.item': '{kind} “{title}” couldn’t be synced.',
  'sync.rejected.actionFailed': 'That change couldn’t be updated right now. Try again in a moment.',
  'sync.rejected.discardTitle': 'Discard unsynced changes?',
  'sync.rejected.discardBodySynced':
    'All queued unsynced edits for this item will be removed and replaced with the latest synced version on the next sync.',
  'sync.rejected.discardBodyLocal':
    'This unsynced item—and any local items inside it—will be removed from this device so the rest of your songbook can keep syncing.',

  'sync.entity.song': 'Song',
  'sync.entity.arrangement': 'Arrangement',
  'sync.entity.setlist': 'Setlist',
  'sync.entity.setlistEntry': 'Setlist song',
  'sync.entity.tag': 'Tag',
  'sync.entity.songTag': 'Song tag',

  'sync.field.title': 'Title',
  'sync.field.alternateTitle': 'Alternate title',
  'sync.field.language': 'Language',
  'sync.field.sourceReference': 'Source',
  'sync.field.notes': 'Notes',
  'sync.field.isFavorite': 'Favorite',
  'sync.field.isDraft': 'Draft',
  'sync.field.isArchived': 'Archived',
  'sync.field.arrangement': 'Arrangement',
  'sync.field.chart': 'Chart',
  'sync.field.name': 'Name',
  'sync.field.date': 'Date',
  'sync.field.order': 'Order',
  'sync.field.keyOverride': 'Key override',
  'sync.field.capoOverride': 'Capo override',
  'sync.field.tag': 'Tag',
  'sync.field.song': 'Song',
  'sync.value.yes': 'Yes',
  'sync.value.no': 'No',

  'sync.conflict.songBody':
    'This song was also edited on another device while you were offline. Both versions have been kept—choose which one to keep, or save both as separate songs.',
  'sync.conflict.entityBody':
    'This item was also edited on another device while you were offline. Both versions have been kept—choose which one to keep.',
  'sync.conflict.remoteDeletedHeadline': '“{title}” was deleted on another device.',
  'sync.conflict.remoteDeletedBody':
    'You edited this item while offline, and it was removed on another device. Restore your version as a new copy, or keep it deleted.',
  'sync.conflict.songTagParentDeletedBody':
    'The song or tag was removed on another device. Keep it deleted to clear this conflict.',
  'sync.conflict.bothDeletedBody':
    'This item was deleted on both this device and another device. Keep it deleted to clear this conflict.',
  'sync.conflict.localDeletedHeadline': '“{title}” was edited on another device.',
  'sync.conflict.localDeletedBody':
    'You deleted this item on this device, while another device saved newer changes. Choose whether to keep the other device’s version or delete it.',
  'sync.conflict.liveChildrenHeadline': '“{title}” still has items on another device.',
  'sync.conflict.liveChildrenBody':
    'Another device added or kept items inside this entry while you deleted it offline. Keep it for now so those items can finish syncing before you decide whether to delete it.',
  'sync.conflict.multipleHeadline': '{count} items have two versions.',
  'sync.conflict.multipleBody':
    'Changes were made on more than one device while offline. Everything has been kept until you choose what to keep.',
  'sync.conflict.parentDeletedNote':
    'The parent item was deleted on another device. Saving your version will create a fresh copy.',
  'sync.conflict.thisDevice': 'This device',
  'sync.conflict.otherDevice': 'Other device',
  'sync.conflict.editedAt': 'Updated {date}',
  'sync.conflict.deletedOnOther': 'Deleted on another device',
  'sync.conflict.deletedOnThis': 'Deleted on this device',
  'sync.conflict.stepCount': 'Conflict {current} of {total}',
  'sync.conflict.changedRetry':
    'This item changed while you were reviewing it. Look over the latest versions and choose again.',
  'sync.conflict.resolved': 'Conflict resolved.',
  'sync.conflict.failed': 'Couldn’t save your choice. Try again in a moment.',
  'sync.conflict.copySuffix': '(copy)',
  'sync.conflict.dialogTitle': 'Resolve sync conflicts',
  'sync.conflict.dialogDescription':
    'Compare both versions side by side. Nothing is lost until you choose.',
  'sync.conflict.empty': 'All sync conflicts are resolved.',

  'action.syncNow': 'Sync Now',
  'action.reviewConflicts': 'Review Conflicts',
  'action.keepThisDevice': 'Keep This Device',
  'action.keepOtherDevice': 'Keep Other Device',
  'action.keepSong': 'Keep Song',
  'action.keepSetlist': 'Keep Setlist',
  'action.keepTag': 'Keep Tag',
  'action.keepBothSongs': 'Keep Both as Songs',
  'action.keepBothSetlists': 'Keep Both as Setlists',
  'action.saveAsNewCopy': 'Save as New Copy',
  'action.keepDeleted': 'Keep Deleted',
  'action.discardAndReload': 'Discard & Reload',
  'action.deleteLocalCopy': 'Delete Local Copy',
  'action.editItem': 'Open Item',

  // Slice E0: visual revamp, compact lists, swipe actions, bulk management, song map.
  'action.back': 'Back',
  'action.newShort': 'New',
  'action.addToSetlist': 'Add to Setlist',
  'action.addTag': 'Add Tag',
  'action.favorite': 'Favorite',
  'action.unfavorite': 'Unfavorite',
  'action.filters': 'Filters',
  'action.filtersActive.one': 'Filters (1 active)',
  'action.filtersActive.other': 'Filters ({count} active)',
  'action.clearFilters': 'Clear Filters',
  'action.removeFilter': 'Remove filter “{label}”',
  'library.search.placeholder': 'Search songs, artists, lyrics, or keys…',
  'library.filters.heading': 'Sort & filter',
  'library.bulk.landmark': 'Bulk actions',
  'library.bulk.deleteTitle.one': 'Delete 1 song?',
  'library.bulk.deleteTitle.other': 'Delete {count} songs?',
  'library.bulk.deleteBody.one':
    'This removes this song and all of its arrangements from your songbook. Setlists that include it will show missing entries. It can’t be undone.',
  'library.bulk.deleteBody':
    'This removes the selected songs and all of their arrangements from your songbook. Setlists that include them will show missing entries. It can’t be undone.',
  'library.bulk.deleteBodyLarge':
    'This removes {count} songs and all of their arrangements from your songbook. Consider exporting a full backup in Settings first. Setlists that include them will show missing entries. It can’t be undone.',
  'library.bulk.archiveTitle.one': 'Archive 1 song?',
  'library.bulk.archiveTitle.other': 'Archive {count} songs?',
  'library.bulk.deleted.one': 'Deleted 1 song.',
  'library.bulk.deleted.other': 'Deleted {count} songs.',
  'library.bulk.archived.one': 'Archived 1 song.',
  'library.bulk.archived.other': 'Archived {count} songs.',
  'library.bulk.restored.one': 'Restored 1 song.',
  'library.bulk.restored.other': 'Restored {count} songs.',
  'library.bulk.favorited.one': 'Favorited 1 song.',
  'library.bulk.favorited.other': 'Favorited {count} songs.',
  'library.bulk.unfavorited.one': 'Removed 1 song from Favorites.',
  'library.bulk.unfavorited.other': 'Removed {count} songs from Favorites.',
  'library.bulk.tagged.one': 'Tagged 1 song with “{tag}”.',
  'library.bulk.tagged.other': 'Tagged {count} songs with “{tag}”.',
  'library.bulk.alreadyTagged': 'All selected songs already have the tag “{tag}”.',
  'library.bulk.addedToSetlist.one': 'Added 1 song to “{name}”.',
  'library.bulk.addedToSetlist.other': 'Added {count} songs to “{name}”.',
  'library.bulk.noChanges': 'No songs needed changes.',
  'library.bulk.noneAvailable': 'Selected songs are no longer available.',
  'library.bulk.tagDialogTitle.one': 'Add tag to 1 song',
  'library.bulk.tagDialogTitle.other': 'Add tag to {count} songs',
  'library.bulk.tagDialogDescription': 'Choose an existing tag or type a new tag name.',
  'library.bulk.tagLabel': 'Tag name',
  'library.bulk.tagPlaceholder': 'e.g. Worship, Acoustic, Easter',
  'library.bulk.tagExisting': 'Existing tags',
  'library.bulk.tagEmpty': 'Enter a tag name.',
  'library.bulk.tagTooLong': 'Keep tag names to {max} characters or fewer.',
  'library.bulk.setlistDialogTitle.one': 'Add 1 song to a setlist',
  'library.bulk.setlistDialogTitle.other': 'Add {count} songs to a setlist',
  'library.bulk.setlistDialogDescription': 'Choose an active setlist or create a new one.',
  'library.bulk.setlistModeLabel': 'Setlist destination',
  'library.bulk.setlistModeExisting': 'Existing setlist',
  'library.bulk.setlistModeNew': 'New setlist',
  'library.bulk.setlistChoose': 'Setlist',
  'library.bulk.setlistNone': 'No active setlists yet. Create a new one below.',
  'library.bulk.setlistLimit':
    'A setlist can hold up to {max} entries. Choose another setlist or fewer songs.',
  'library.bulk.setlistMissing': 'Select a setlist first.',
  'library.swipe.setlist': 'Setlist',
  'library.swipe.unfavorite': 'Unfavorite “{title}”',
  'library.swipe.addToSetlist': 'Add “{title}” to a setlist',
  'library.swipe.archive': 'Archive “{title}”',
  'library.swipe.restore': 'Restore “{title}”',
  'library.swipe.delete': 'Delete “{title}”',
  'setlists.swipe.perform': 'Perform “{name}”',
  'setlists.swipe.archive': 'Archive “{name}”',
  'setlists.swipe.restore': 'Restore “{name}”',
  'setlists.swipe.delete': 'Delete “{name}”',
  'setlists.confirmArchive.title': 'Archive “{name}”?',
  'setlists.confirmArchive.body':
    'Archived setlists leave your active list, and you can restore them anytime.',
  'setlists.status.archived': 'Archived “{name}”.',
  'setlists.status.restored': 'Restored “{name}”.',
  'setlists.status.deleted': 'Deleted “{name}”.',
  'song.sectionMap': 'Song sections',
  'settings.appearance': 'Appearance',
  'settings.appearanceHelp': 'Choose light, dark, or match your device appearance.',

  // Slice E1: Stage performance, chord popover, section jump, pedals & duration.
  'chart.showChordDiagram': 'Show chord diagram for {chord}',
  'diagram.popover.close': 'Close chord diagram',
  'diagram.popover.instrumentSwitch': 'Diagram instrument',
  'diagram.popover.soundingWithCapo': 'Sounds {chord} · Capo {fret}',
  'form.duration': 'Duration',
  'form.durationPlaceholder': '4:30',
  'form.error.duration': 'Use a length like 4:30 or 1:05:00.',
  'setlist.runtime.full': 'Total runtime: {duration}',
  'setlist.runtime.partial': '{duration} ({timed} of {total} songs timed)',
  'perform.tempoBpm': '{bpm} BPM',
  'perform.nextUp.label': 'Next up',
  'perform.nextUp.endOfSetlist': 'End of setlist',
  'perform.nextUp.missing': 'Missing',
  'perform.sections': 'Sections',
  'perform.sectionsDescription': 'Jump directly to any section in this song.',
  'perform.sectionsClose': 'Close sections',
  'perform.fontScope': 'Text size scope',
  'perform.fontScope.song': 'This song',
  'perform.fontScope.all': 'All songs',
  'perform.fontScope.songOverrideHint': 'This song uses {size} px until reset.',
  'perform.defaultScrollSpeed': 'Default scroll speed',
  'perform.resetSongOverrides': 'Reset this song’s text size & scroll',
  'perform.autoScroll.timed': 'Timed {duration}',
  'perform.autoScroll.switchToManual': 'Timed {duration}. Switch to manual speed.',
  'perform.autoScroll.switchToTimed': 'Speed {speed}. Switch to timed scroll ({duration}).',
  'perform.pedals': 'Foot pedal & keys',
  'perform.pedalsConfigure': 'Configure…',
  'perform.pedalsDescription':
    'Pair your page-turner pedal in your device’s Bluetooth settings, then choose a preset or assign keys below.',
  'perform.pedalsSummary': 'Page turns: {down} / {up}',
  'perform.pedalsSummaryUnset': 'Custom pedal & key settings',
  'perform.pedals.presets': 'Preset',
  'perform.pedals.preset.standard': 'Standard',
  'perform.pedals.preset.arrowsVertical': 'Up & Down Arrows',
  'perform.pedals.preset.twoButtonArrows': '2-Button Arrows',
  'perform.pedals.preset.custom': 'Custom',
  'perform.pedals.action.pageDown': 'Page down',
  'perform.pedals.action.pageUp': 'Page up',
  'perform.pedals.action.nextSong': 'Next song',
  'perform.pedals.action.prevSong': 'Previous song',
  'perform.pedals.action.toggleAutoScroll': 'Start or pause auto-scroll',
  'perform.pedals.action.nextSection': 'Next section',
  'perform.pedals.action.prevSection': 'Previous section',
  'perform.pedals.unbound': 'Not set',
  'perform.pedals.change': 'Change',
  'perform.pedals.changeAction': 'Change key for {action}',
  'perform.pedals.clear': 'Clear',
  'perform.pedals.clearAction': 'Clear key for {action}',
  'perform.pedals.listening': 'Press a pedal or key…',
  'perform.pedals.reset': 'Reset to Defaults',
  'perform.pedals.bound': 'Assigned {action} to {key}.',
  'perform.pedals.boundCleared': 'Assigned {action} to {key}. {previous} was cleared.',
  'perform.pedals.cleared': 'Cleared key for {action}.',
  'perform.pedals.cancelled': 'Key assignment canceled.',
  'perform.pedals.unsupportedKey':
    'That key can’t be assigned. Try a pedal button, arrow, or letter key.',
  'perform.pedals.presetApplied': 'Applied {preset} preset.',
  'perform.pedals.resetDone': 'Restored default pedal keys.',
  // Slice E2: Stage timing & offline tuner.
  'nav.tools': 'Tools',
  'tools.subtitle': 'Metronome and offline tuner, ready anytime.',
  'tools.modeLabel': 'Stage tool',
  'tools.tab.metronome': 'Metronome',
  'tools.tab.tuner': 'Tuner',
  'tools.metronome.description':
    'Visual beat pulse, 1-bar count-in, and optional sine click. Works completely offline.',
  'tools.metronome.tempoUnit': 'BPM · {meter}',
  'tools.metronome.resetDefault': 'Reset to Default',
  'tools.metronome.start': 'Start',
  'tools.metronome.stop': 'Stop',
  'tools.metronome.countIn': '1-Bar Count-in',
  'tools.metronome.clickOn': 'Click On',
  'tools.metronome.clickOff': 'Click Off',
  'perform.timing.region': 'Stage timing and tuner',
  'perform.timing.startPulse': 'Start beat pulse',
  'perform.timing.stopPulse': 'Stop beat pulse',
  'perform.timing.countIn': 'Start 1-bar count-in',
  'perform.timing.countInProgress': 'Count-in {beat} of {total}',
  'perform.timing.clickOn': 'Turn click sound off',
  'perform.timing.clickOff': 'Turn click sound on',
  'perform.timing.openTempo': '{bpm} · {meter} — adjust tempo and time signature',
  'perform.timing.tempoMeter': '{bpm} · {meter}',
  'perform.timing.tempoTitle': 'Tempo & Meter',
  'perform.timing.tempoLabel': 'Tempo',
  'perform.timing.stepBpm': '{delta} BPM',
  'perform.timing.meterLabel': 'Time signature',
  'perform.timing.sourceChart': 'From this chart.',
  'perform.timing.sourceDefault': 'No BPM set on this chart — using {bpm} BPM.',
  'perform.timing.sourceSession': 'Adjusted for this session only. Your chart stays untouched.',
  'perform.timing.resetToChart': 'Reset to Chart',
  'perform.timing.silentSwitchHint': 'No sound? Check your device volume or silent switch.',
  'perform.timing.audioFallback': 'Sound couldn’t start yet. Visual beat pulse continues silently.',
  'perform.timing.audioUnavailable':
    'Click sound isn’t available on this device. Visual beat pulse continues silently.',
  'perform.timing.retrySound': 'Retry Sound',
  'perform.timing.openTuner': 'Open tuner',
  'tuner.title': 'Tuner',
  'tuner.description':
    'Works offline. Microphone audio stays on this device and is never recorded or sent.',
  'tuner.presetLabel': 'Instrument',
  'tuner.preset.chromatic': 'Chromatic',
  'tuner.preset.guitar': 'Guitar',
  'tuner.preset.bass': 'Bass',
  'tuner.preset.ukulele': 'Ukulele',
  'tuner.preset.violin': 'Violin',
  'tuner.start': 'Start Tuner',
  'tuner.stop': 'Stop Tuner',
  'tuner.starting': 'Starting microphone…',
  'tuner.idleHint': 'Tap Start Tuner and play a note.',
  'tuner.listeningHint': 'Listening — play a steady note.',
  'tuner.inTune': 'In tune',
  'tuner.tuneUp': 'Flat — tune up',
  'tuner.tuneDown': 'Sharp — tune down',
  'tuner.centsPositive': '+{cents} cents',
  'tuner.centsNegative': '−{cents} cents',
  'tuner.centsZero': '0 cents',
  'tuner.frequencyHz': '{hz} Hz',
  'tuner.gaugeLabel': 'Tuning accuracy gauge',
  'tuner.stringsLabel': 'Strings',
  'tuner.stringAutoHint': 'Auto-detecting nearest string. Tap a string to lock.',
  'tuner.stringLockedHint': 'Locked to {note}. Tap again for auto.',
  'tuner.referencePitch': 'Reference A4 = {hz} Hz',
  'tuner.error.denied':
    'Microphone access was blocked. Allow microphone access in your browser or device settings, then try again.',
  'tuner.error.noDevice': 'No microphone was found on this device.',
  'tuner.error.unavailable': 'Microphone tuning isn’t available in this browser.',
  'tuner.error.generic':
    'Microphone couldn’t start or was interrupted. Tap Start Tuner to try again.',

  // Slice E3: Print & PDF export (BAK-06)
  'print.title': 'Print & PDF',
  'print.action.printNow': 'Print / Save PDF',
  'print.action.printShort': 'Print / PDF',
  'print.action.openInSafari': 'Open in Safari',
  'print.action.shareLink': 'Share Link',
  'print.action.copyLink': 'Copy Link',
  'print.action.linkCopied': 'Link copied',
  'print.action.options': 'Options',
  'print.action.floorSheet': 'Print Stage Floor Sheet',
  'print.action.booklet': 'Print Chart Booklet',
  'print.group.printExport': 'Print & Export',
  'print.backToSong': 'Back to Song',
  'print.backToSetlist': 'Back to Setlist',
  'print.pdfHint': 'Use your browser’s print dialog to print or save a PDF.',
  'print.iosStandaloneHint':
    'iPhone and iPad Home Screen apps can’t open the print dialog directly. Open in Safari, or share or copy this link to print or save a PDF.',
  'print.nonDestructiveNote':
    'Changes here are for printing only. Your saved arrangement stays untouched.',
  'print.incomplete':
    'This setlist couldn’t be verified in full on this device, so printing isn’t available. Return to the setlist and try again.',
  'print.unavailable':
    'Printing isn’t available in this browser. Try using your browser’s Print or Share menu instead.',
  'print.missingEntriesNotice.one':
    '1 song in this setlist is no longer in your library. No blank chart page will print, and it stays listed when the table of contents is included.',
  'print.missingEntriesNotice.other':
    '{count} songs in this setlist are no longer in your library. No blank chart pages will print, and they stay listed when the table of contents is included.',
  'print.floorMultiPageNote':
    'Long setlists split evenly across pages so every song stays readable.',
  'print.bookletNothingToPrint':
    'Turn on the table of contents or replace missing songs to print this booklet.',
  'print.emptySong': 'Add a chart to this song before printing.',
  'print.emptySetlist': 'Add at least one song to this setlist before printing.',
  'print.loading': 'Preparing print layout…',
  'print.mode.label': 'Print layout',
  'print.mode.floor': 'Stage Floor Sheet',
  'print.mode.booklet': 'Chart Booklet',
  'print.option.arrangement': 'Arrangement',
  'print.option.key': 'Key',
  'print.option.keyDown': 'Transpose down one half-step',
  'print.option.keyUp': 'Transpose up one half-step',
  'print.option.instrument': 'Instrument',
  'print.option.capo': 'Capo',
  'print.option.capoNone': 'No capo',
  'print.option.display': 'Show',
  'print.option.chordsAndLyrics': 'Chords & lyrics',
  'print.option.lyricsOnly': 'Lyrics only',
  'print.option.columns': 'Columns',
  'print.option.oneColumn': '1 column',
  'print.option.twoColumns': '2 columns',
  'print.option.textSize': 'Text size',
  'print.option.sizeCompact': 'Compact',
  'print.option.sizeStandard': 'Standard',
  'print.option.sizeLarge': 'Large',
  'print.option.reset': 'Reset',
  'print.option.includeToc': 'Include table of contents',
  'print.option.showTiming': 'Show tempo & duration',
  'print.option.showCues': 'Show cues',
  'print.option.showNotes': 'Show setlist notes',
  'print.booklet.tocTitle': 'Table of Contents',
  'print.booklet.runningHeader': '{setlist} · #{position} of {total}',
  'print.booklet.colNumber': '#',
  'print.booklet.colSong': 'Song',
  'print.booklet.colKey': 'Key',
  'print.booklet.colTempo': 'Tempo',
  'print.booklet.colLength': 'Length',
  'print.floor.pageOf': 'Page {page} of {total}',
  'print.keyCapo': 'Capo {fret}',
  'print.keyWithCapo': '{key} · Capo {fret} ({shape})',
  'print.keyWithCapoNoShape': '{key} · Capo {fret}',
  'print.titleSuffix.floor': 'Stage Floor Sheet',
  'print.titleSuffix.booklet': 'Chart Booklet',
  'print.meta.bpm': '{bpm} BPM',
  'print.meta.emptyCell': '—',
  'print.meta.separator': '·',
  'print.missingBadge': 'Missing',

  // Slice E4: Notation systems & ChordPro directives (MUS-10, EDT-11)
  'settings.notation': 'Chord notation',
  'settings.notationHelp':
    'Choose how chords appear on this device. Your saved charts stay untouched.',
  'notation.english': 'English (C D E)',
  'notation.solfege': 'Solfège (Do Re Mi)',
  'notation.german': 'German (H)',
  'notation.nashville': 'Nashville (1 4 5)',
  'notation.roman': 'Roman (I IV V)',
  'notation.short.nashville': 'Nashville numbers',
  'notation.short.roman': 'Roman numerals',
  'chart.setupBanner': 'Notes',
  'section.harmony': 'Vocal cue',
  'chart.notationNeedsKey':
    'Add a key to view chords in {notation}. Chords are shown in English for now.',
  'chart.notationUnsupportedQuality':
    'Some chords can’t be shown as Roman numerals, so they stay in English.',
  'diagram.guitar.customShape': 'Custom shape',
  'diagram.popover.soundingOnly': 'Sounds {chord}',
  'editor.role.define': 'Custom chord',
  'editor.role.chorusRecall': 'Chorus recall',
  'lint.invalidDefine':
    'This custom chord definition can’t be read. Check the chord name and fret numbers.',
  'import.flag.keyNormalized':
    'Line {line}: a solfège key was converted to English so transposition and notation switching work.',

  // Slice E5: Ukulele & Bass chord diagram adapters (MUS-11)
  'instrument.ukulele': 'Ukulele',
  'instrument.bass': 'Bass',
  'diagram.ukulele.label': '{chord} on ukulele',
  'diagram.ukulele.strings': 'Strings G, C, E, A: {frets}',
  'diagram.bass.label': '{chord} on bass',
  'diagram.bass.strings': 'Bass note {note}. Strings E, A, D, G: {frets}',
  'diagram.bass.note': 'Bass {note}',

  // Slice E6: Spanish UI (PRD §5.2)
  'settings.language': 'Language',
  'settings.languageHelp':
    'Changes menus and controls on this device. Your songs and their language tags stay untouched.',
  'settings.language.en': 'English',
  'settings.language.es': 'Español',
  'library.swipe.unfavoriteLabel': 'Unfavorite',
  'sync.thisDevice': 'This device',
  'pedal.key.pageDown': 'Page Down',
  'pedal.key.pageUp': 'Page Up',
  'pedal.key.arrowDown': 'Down Arrow',
  'pedal.key.arrowUp': 'Up Arrow',
  'pedal.key.arrowRight': 'Right Arrow',
  'pedal.key.arrowLeft': 'Left Arrow',
  'pedal.key.space': 'Space',
  'pedal.key.enter': 'Enter',
  'pedal.key.home': 'Home',
  'pedal.key.end': 'End',
  'pedal.key.backspace': 'Backspace',
  'pedal.key.delete': 'Delete',

  // Slice E7: Catalog quality audit, mobile Source toolbar, swipe customization & importer polish.
  'import.flag.entitiesCleaned':
    'Line {line}: web text symbols were cleaned up into plain characters. Review the lyrics before importing.',
  'setlist.import.error.unsupportedFormat':
    'Choose a .zip setlist bundle or a Setlist Helper .csv or .html file.',
  'setlist.import.error.empty':
    'No songs were found in this setlist file. Your existing songbook hasn’t changed.',
  'setlist.import.setlistName': 'Setlist name',
  'setlist.import.truncated.one':
    'Only the first {limit} songs can be imported into one setlist. 1 more song was left out.',
  'setlist.import.truncated.other':
    'Only the first {limit} songs can be imported into one setlist. {count} more songs were left out.',
  'setlist.import.status.skip': 'Skipped',
  'setlist.import.helperChoice.reuse': 'Use “{title}” from songbook',
  'setlist.import.helperChoice.new': 'Create as new song',
  'setlist.import.helperChoice.skip': 'Skip this song',
  'setlist.import.helperChoice.pick': 'Match “{title}”',
  'setlist.import.helperChoice.label': 'Action for “{title}”',
  'setlist.import.helperSummary': '{included} of {total} songs ready to import',
  'setlist.import.keyCapoBadge': 'Key {key} · Capo {capo}',
  'setlist.import.keyBadge': 'Key {key}',
  'setlist.import.capoBadge': 'Capo {capo}',

  'settings.catalogQuality': 'Catalog quality',
  'settings.catalogQualityHelp':
    'Find inconsistent artist or tag spellings and songs missing a key or artist.',
  'settings.catalogQualityOpen': 'Review catalog',
  'audit.title': 'Catalog Quality',
  'audit.backToSettings': 'Back to Settings',
  'audit.subtitle':
    'Clean up spelling variations across your songbook. Changes save on this device and sync when you’re online.',
  'audit.loading': 'Reviewing your songbook…',
  'audit.allClearTitle': 'Your catalog looks tidy.',
  'audit.allClearBody':
    'No inconsistent artist or tag spellings and no missing song details were found.',
  'audit.artistsHeading': 'Artist spellings',
  'audit.artistsEmpty': 'All artist spellings are consistent.',
  'audit.tagsHeading': 'Tag spellings',
  'audit.duplicateTags': 'Duplicate — blocks full backup',
  'audit.duplicateTagLinks': 'Duplicate tag links',
  'audit.tagLinkHelp':
    'Cleaning up each pair keeps the tag on the song once and removes only the extra links. Changes save on this device and sync when you’re online.',
  'audit.keepOneLink': 'Keep one link',
  'audit.tagLinkFixed': 'Kept one link for this song and tag.',
  'audit.tagNameTaken': '“{name}” already belongs to another tag. Choose a different spelling.',
  'audit.ambiguousTagName':
    'That spelling matches more than one tag, so it can’t be used to unify this group. Choose a different spelling, or unify the group marked “Duplicate — blocks full backup” first.',
  'audit.tagsEmpty': 'All tag spellings are consistent.',
  'audit.missingKeyHeading': 'Songs missing a key',
  'audit.missingArtistHeading': 'Songs missing an artist',
  'audit.missingEmpty': 'Every active song has this detail filled in.',
  'audit.groupCount.one': '1 song',
  'audit.groupCount.other': '{count} songs',
  'audit.chooseSpelling': 'Keep spelling',
  'audit.customSpellingLabel': 'Spelling to keep',
  'audit.unify': 'Unify',
  'audit.unifying': 'Unifying…',
  'audit.artistUnified.one': 'Updated 1 song to “{name}”.',
  'audit.artistUnified.other': 'Updated {count} songs to “{name}”.',
  'audit.artistUnifiedSkipped.one': '1 chart couldn’t be updated automatically.',
  'audit.artistUnifiedSkipped.other': '{count} charts couldn’t be updated automatically.',
  'audit.tagUnified.one': 'Unified tags into “{name}” across 1 song.',
  'audit.tagUnified.other': 'Unified tags into “{name}” across {count} songs.',
  'audit.tagUnifiedNoSongs': 'Unified tags into “{name}”.',
  'audit.invalidArtist':
    'Enter an artist name up to {max} characters, without braces or line breaks.',
  'audit.invalidTag': 'Enter a tag name up to 60 characters.',

  'settings.swipeActions': 'Swipe actions',
  'settings.swipeActionsConfigure': 'Configure',
  'settings.swipeActionsSummaryDefault': 'Default actions on this device',
  'settings.swipeActionsSummaryCustom': 'Custom actions saved on this device',
  'settings.swipe.dialogTitle': 'Swipe Actions',
  'settings.swipe.dialogDescription':
    'Choose which actions appear when you swipe songs or setlists on this device. Deleting always asks for confirmation first.',
  'settings.swipe.tabLibrary': 'Library & Drafts',
  'settings.swipe.tabSetlists': 'Setlists',
  'settings.swipe.rightHeading': 'Swipe right',
  'settings.swipe.leftHeading': 'Swipe left',
  'settings.swipe.primary': 'Primary action',
  'settings.swipe.secondary': 'Secondary action',
  'settings.swipe.longSwipe': 'Long swipe',
  'settings.swipe.none': 'Off',
  'settings.swipe.action.favorite': 'Favorite / Unfavorite',
  'settings.swipe.action.addToSetlist': 'Add to setlist',
  'settings.swipe.action.addTag': 'Add tag',
  'settings.swipe.action.archive': 'Archive / Restore',
  'settings.swipe.action.delete': 'Delete',
  'settings.swipe.action.perform': 'Perform',
  'settings.swipe.action.duplicate': 'Duplicate',
  'settings.swipe.reset': 'Reset to defaults',
  'library.swipe.tagLabel': 'Tag',
  'library.swipe.addTag': 'Add tag to “{title}”',
  'setlists.swipe.duplicate': 'Duplicate “{name}”',
  'setlists.duplicated': 'Duplicated “{name}”.',

  'editor.sourceToolbar.label': 'Source quick insert',
  'editor.sourceToolbar.chord': 'Insert chord brackets',
  'editor.sourceToolbar.slash': 'Insert slash bass',
  'editor.sourceToolbar.sharp': 'Insert sharp or note mark',
  'editor.sourceToolbar.tag': 'Insert tag braces',
  'editor.sourceToolbar.verse': 'Verse',
  'editor.sourceToolbar.verseLabel': 'Insert verse block',
  'editor.sourceToolbar.chorus': 'Chorus',
  'editor.sourceToolbar.chorusLabel': 'Insert chorus block',
  'editor.sourceToolbar.bridge': 'Bridge',
  'editor.sourceToolbar.bridgeLabel': 'Insert bridge block',
  'editor.sourceToolbar.comment': 'Note',
  'editor.sourceToolbar.commentLabel': 'Insert performance note',
  'editor.sourceToolbar.harmony': 'Vocal',
  'editor.sourceToolbar.harmonyLabel': 'Insert vocal cue',
  'editor.sourceToolbar.cheatSheet': 'Guide',
  'editor.sourceToolbar.cheatSheetLabel': 'Toggle ChordPro quick guide',
  'editor.cheatSheet.title': 'ChordPro quick guide',
  'editor.cheatSheet.subtitle': 'Tap any example to insert it at the cursor.',
  'editor.cheatSheet.group.chords': 'Chords & cues',
  'editor.cheatSheet.group.details': 'Song details',
  'editor.cheatSheet.group.sections': 'Sections & repeats',
  'editor.cheatSheet.group.notes': 'Notes & custom shapes',
  'editor.cheatSheet.item.chord': 'Place a chord above the next syllable',
  'editor.cheatSheet.item.slash': 'Chord with an alternate bass note',
  'editor.cheatSheet.item.inlineCue': 'Short cue shown inline above lyrics',
  'editor.cheatSheet.item.title': 'Song title',
  'editor.cheatSheet.item.artist': 'Artist or songwriter',
  'editor.cheatSheet.item.key': 'Original musical key',
  'editor.cheatSheet.item.tempo': 'Tempo in beats per minute',
  'editor.cheatSheet.item.duration': 'Song length for auto-scroll and setlist time',
  'editor.cheatSheet.item.verse': 'Wrap a verse section',
  'editor.cheatSheet.item.chorus': 'Wrap a chorus section',
  'editor.cheatSheet.item.chorusRecall': 'Repeat the chorus here',
  'editor.cheatSheet.item.comment': 'Performance note or band cue',
  'editor.cheatSheet.item.harmony': 'Vocal harmony or backing cue',
  'editor.cheatSheet.item.define': 'Custom guitar chord shape',

  // Slice G1 — Temporary camera/image/PDF scanning & batch conversion (IMP-05–08)
  'import.flag.ocrUncertain': 'Line {line}: some scanned chords or words need a quick check.',
  'import.scan.heading': 'Scan paper chart or import PDF',
  'import.scan.intro':
    'Converted locally on this device. Original images and PDFs are temporary and never saved or synced.',
  'import.scan.takePhoto': 'Take photo',
  'import.scan.chooseFiles': 'Choose images or PDFs',
  'import.scan.languageLabel': 'Scan language',
  'import.scan.lang.eng': 'English',
  'import.scan.lang.spa': 'Español',
  'import.scan.lang.both': 'English + Español',
  'import.scan.packsHeading': 'Offline scan languages',
  'import.scan.pack.checking': 'Checking scan languages on this device…',
  'import.scan.pack.timeout': 'Couldn’t confirm scan languages in time. Try again.',
  'import.scan.pack.unavailable': 'Couldn’t confirm scan languages on this device. Try again.',
  'import.scan.pack.unsupported':
    'This browser can’t read images or scanned PDFs. You can still import PDFs with selectable text.',
  'import.scan.pack.noWorker': 'This browser can’t read images or PDFs. Import plain text instead.',
  'import.scan.pack.detached':
    'This window isn’t connected to offline scan support yet. Finish any review first, then reload — reloading clears temporary scans.',
  'import.scan.pack.outdated':
    'This window is running a different version of Alabaster Notes. Finish any review first, then reload — reloading clears temporary scans.',
  'import.scan.pack.online':
    'This needs an internet connection and downloads the scan reader for these files only. It won’t be saved for offline use.',
  'import.scan.pack.changed':
    'The scan files to download changed. Check the updated size before downloading.',
  'import.scan.pack.continues':
    'Cancelling conversion clears pending scans, but a started download may continue even if you leave.',
  'import.scan.pack.uncertain':
    'The download may still be running. Check status before downloading again.',
  'import.scan.status.retry': 'Ready to try converting again.',
  'import.scan.error.startup': 'Couldn’t start the scan reader. Try again.',
  'import.scan.packsDevNote':
    'Offline scan languages aren’t saved in this mode, but you can still download the scan reader online for each batch.',
  'import.scan.pack.available': 'Available offline',
  'import.scan.pack.updateNeeded': 'Update needed ({size})',
  'import.scan.pack.notDownloaded': 'Not downloaded ({size})',
  'import.scan.pack.download': 'Download',
  'import.scan.pack.update': 'Update',
  'import.scan.pack.remove': 'Remove',
  'import.scan.pack.downloading': 'Downloading scan files ({completed} of {total})…',
  'import.scan.pack.sizeMb': '{mb} MB',
  'import.scan.prompt.title': 'Download {language} scan support ({size})?',
  'import.scan.prompt.body':
    'This downloads the local reader once from this app so images and scanned PDFs convert on this device, even offline.',
  'import.scan.prompt.confirm': 'Download & convert',
  'import.scan.prompt.cancel': 'Cancel',
  'import.scan.status.queued': 'Queued',
  'import.scan.status.waitingAssets': 'Waiting for scan language download',
  'import.scan.status.reading': 'Reading page {current} of {total}…',
  'import.scan.status.converting': 'Converting…',
  'import.scan.status.ready': 'Ready to review',
  'import.scan.status.readyPages': 'Ready · {count} pages',
  'import.scan.status.readyCheck.one': 'Ready · 1 item to check',
  'import.scan.status.readyCheck.other': 'Ready · {count} items to check',
  'import.scan.status.readyPagesCheck.one': 'Ready · {pages} pages · 1 item to check',
  'import.scan.status.readyPagesCheck.other': 'Ready · {pages} pages · {count} items to check',
  'import.scan.combineImages.label': 'Combine selected images into one song',
  'import.scan.combineImages.hint':
    'Treats multiple photos or screenshots chosen together as pages of one song in order. PDFs stay separate.',
  'import.scan.source.pdfText': 'Text from PDF',
  'import.scan.source.image': 'Read from image',
  'import.scan.source.mixed': 'PDF text & image',
  'import.scan.source.ai': 'Smart Scan',
  'import.scan.modeLabel': 'Scan mode',
  'import.scan.mode.local': 'On-device',
  'import.scan.mode.smart': 'Smart Scan (Online)',
  'import.scan.mode.localHint':
    'Runs privately on this device and works offline once a scan language is downloaded.',
  'import.scan.mode.smartHint':
    'Sends temporary resized page images to the server only for conversion (never stored or logged) for better two-column, dark-mode, and cluttered-chart accuracy. Falls back to on-device scanning when offline.',
  'import.scan.status.fallbackNotice':
    'Smart Scan wasn’t available, so this file was read on this device instead. Review carefully.',
  'import.scan.error.smartOffline':
    'Smart Scan needs an internet connection. Connect and try again, or switch to On-device scan.',
  'import.scan.error.smartRetry':
    'Smart Scan is busy right now. Try again shortly, or switch to On-device scan.',
  'import.scan.error.smartAuth':
    'Sign in again to use Smart Scan. Your local songbook stays safe, and you can switch to On-device scan anytime.',
  'import.scan.error.smartFailed':
    'Smart Scan couldn’t read this file right now. Try again or switch to On-device scan.',
  'import.scan.review.aiReminder':
    'Double-check chords and lyrics against the original image before accepting.',
  'import.scan.review.parserWarningsHeading': 'Chart notes to check',
  'import.scan.review.parserLine': 'Line {line} · {message}',
  'import.scan.action.review': 'Review side by side',
  'import.scan.action.accept': 'Accept',
  'import.scan.action.discard': 'Discard',
  'import.scan.action.acceptAll': 'Accept all to import list',
  'import.scan.action.cancel': 'Cancel conversion',
  'import.scan.action.cancelSelection': 'Cancel this selection',
  'import.scan.action.clearAll': 'Clear all scans',
  'import.scan.reviewWarning':
    'Scanning can misread chords or words. Review each chart before saving.',
  'import.scan.error.type': '{name}: choose a PNG, JPEG, WebP, BMP, GIF, or PDF file.',
  'import.scan.error.tooLarge': '{name}: this file is larger than 20 MB.',
  'import.scan.error.named': '{name}: {reason}',
  'import.scan.error.fileAccess':
    'Couldn’t open this file. Make sure it’s available on this device, then choose it again.',
  'import.scan.error.dimensions':
    'This image exceeds 8192 pixels on one side or 36 MP in total. Choose a smaller photo or screenshot.',
  'import.scan.error.header':
    'Couldn’t verify this file as a still image. Choose a still PNG or JPEG instead.',
  'import.scan.error.previewFull':
    'There isn’t room for this preview. Your other scans and edits are intact. Accept or discard earlier scans, or split a large PDF, then choose the file again.',
  'import.scan.error.pdfLoad':
    'The PDF reader couldn’t load or stopped. Check your connection and choose the file again.',
  'import.scan.error.pdfSupport':
    'The PDF reader can’t be used here. Import images or plain text instead.',
  'import.scan.error.pdfDimensions':
    'An image in this PDF is over 36 MP. Reduce its resolution and choose the PDF again.',
  'import.scan.error.pdfEmpty':
    'No readable text was found. Large images may have been skipped. Try a lower-resolution PDF or import the pages as images.',
  'import.scan.error.timeout':
    'This file took too long to read. Choose it again or try a smaller copy.',
  'import.scan.error.previousImage':
    'Couldn’t open this file while an earlier image was still loading. Wait a moment, then choose this file again.',
  'import.scan.pdfWarning':
    'Large images may be missing from the preview and text. Check the original PDF before saving.',
  'import.scan.error.tooMany': 'Only {max} images or PDFs can be queued at once.',
  'import.scan.error.tooManyPages':
    'This PDF has {pages} pages. Split it into files of {max} pages or fewer.',
  'import.scan.error.unreadable':
    'This file couldn’t be read. Try a clearer photo or export it as plain text.',
  'import.scan.error.empty': 'No readable chart text was found in this file.',
  'import.scan.error.offline':
    'Connect to the internet once to download this scan language for offline use.',
  'import.scan.error.auth':
    'Your local songbook stays safe. Sign in again or refresh the app to download scan files.',
  'import.scan.error.storageFull':
    'This device is running low on storage. Free some space or export a backup before downloading scan languages.',
  'import.scan.error.performing': 'Finish Performance Mode in all windows, then try again.',
  'import.scan.error.failed':
    'Couldn’t download the scan files right now. Check your connection and try again.',
  'import.scan.review.description':
    'Compare the temporary original with the editable text. You can correct any parts that weren’t added to the import list.',
  'import.scan.review.batchPosition': '{current} of {total}',
  'import.scan.review.prevItem': 'Previous',
  'import.scan.review.nextItem': 'Next',
  'import.scan.review.viewModeLabel': 'Review layout',
  'import.scan.review.pane.both': 'Side by side',
  'import.scan.review.pane.original': 'Original',
  'import.scan.review.pane.chart': 'Editable chart',
  'import.scan.review.pagePosition': 'Page {current} of {total}',
  'import.scan.review.prevPage': 'Previous page',
  'import.scan.review.nextPage': 'Next page',
  'import.scan.review.zoomIn': 'Zoom in',
  'import.scan.review.fitView': 'Fit to view',
  'import.scan.review.showHighlights': 'Show highlights',
  'import.scan.review.tempNote':
    'This temporary preview is removed when you add all parts to the import list, discard the scan, or leave.',
  'import.scan.review.noPreview': 'Original preview unavailable for this item.',
  'import.scan.review.editText': 'Edit text',
  'import.scan.review.previewChart': 'Preview chart',
  'import.scan.review.acceptToList': 'Accept to import list',
  'import.scan.review.discardScan': 'Discard scan',
  'import.scan.review.close': 'Close',
  'import.scan.review.previewAlt': 'Temporary preview of {name}, page {page}',
  'import.scan.reason.slashChord': 'Check slash chord',
  'import.scan.reason.accidental': 'Check sharp or flat',
  'import.scan.reason.handwrittenMark': 'Possible handwritten mark',
  'import.scan.reason.lowConfidence': 'Hard to read clearly',
  'import.scan.reason.ambiguousChord': 'Check chord symbol',
  'import.scan.review.flagLine': 'Line {line} · {token} · {reason}',
} as const

export const catalog = { ...approved, ...proposed } as const

export type CopyKey = keyof typeof catalog

const EN_NUMBER = new Intl.NumberFormat('en')

export function t(key: CopyKey): string {
  return catalog[key]
}

/** The placeholder names in a catalog string, in order. */
export function placeholders(key: CopyKey): string[] {
  return extractPlaceholders(catalog[key])
}

/**
 * Fills `{name}` placeholders. Every placeholder needs a value and every value a placeholder, so
 * a missing or stray parameter is a bug, not a silent blank (tests check each key).
 */
export function format(key: CopyKey, params: CopyParams = {}): string {
  return formatTemplate(key, catalog[key], params, (value) => EN_NUMBER.format(value))
}

/** Joins a screen name with the app name for `document.title`. */
export function documentTitle(screen: CopyKey): string {
  return screen === 'app.name' ? t('app.name') : documentTitleFor(t(screen))
}

/** A title from the musician's own text, such as a song title (MR F27). */
export function documentTitleFor(text: string): string {
  return `${text} · ${t('app.name')}`
}
