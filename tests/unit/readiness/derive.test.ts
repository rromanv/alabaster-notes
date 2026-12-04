import { describe, expect, expectTypeOf, it } from 'vitest'

import { catalog } from '@/copy/en'
import {
  appLineCopy,
  libraryGateCopy,
  overallCopy,
  settingsReadinessView,
  songbookLineCopy,
  storageErrorCopy,
  type CopyVariants,
} from '@/readiness/copy-map'
import {
  deriveLibraryGate,
  deriveReadiness,
  type DeviceDatabaseState,
  type LibraryState,
  type ShellState,
  type StorageErrorReason,
} from '@/readiness/derive'

const SHELLS: readonly ShellState[] = [
  'checking',
  'unsupported',
  'installing',
  'verified',
  'incomplete',
  'superseded',
  'outdated',
  'detached',
  'error',
]
const DATABASES: readonly DeviceDatabaseState[] = [
  'opening',
  'open',
  'reconnecting',
  'suspended',
  'blocked',
  'newer-version',
  'closed-by-newer-version',
  'unavailable',
]
const LIBRARIES: readonly LibraryState[] = ['unknown', 'absent', 'incomplete', 'complete']

function* everySignal(): Generator<{
  shell: ShellState
  database: DeviceDatabaseState
  library: LibraryState
}> {
  for (const shell of SHELLS)
    for (const database of DATABASES)
      for (const library of LIBRARIES) yield { shell, database, library }
}

describe('deriveReadiness precedence (first matching rule wins)', () => {
  it('1. blocked → storage-error/blocked, even with everything else ready', () => {
    expect(
      deriveReadiness({ shell: 'verified', database: 'blocked', library: 'complete' }),
    ).toEqual({
      state: 'storage-error',
      reason: 'blocked',
    })
  })

  it.each<DeviceDatabaseState>(['newer-version', 'closed-by-newer-version'])(
    '2. %s → storage-error/reload-required',
    (database) => {
      expect(deriveReadiness({ shell: 'verified', database, library: 'complete' })).toEqual({
        state: 'storage-error',
        reason: 'reload-required',
      })
    },
  )

  it('3. unavailable → storage-error/unavailable', () => {
    expect(
      deriveReadiness({ shell: 'checking', database: 'unavailable', library: 'unknown' }),
    ).toEqual({ state: 'storage-error', reason: 'unavailable' })
  })

  it.each<[ShellState, DeviceDatabaseState, LibraryState]>([
    ['verified', 'opening', 'complete'],
    ['verified', 'reconnecting', 'complete'],
    ['verified', 'suspended', 'complete'],
    ['verified', 'open', 'unknown'],
    ['checking', 'open', 'complete'],
  ])('4. shell %s, database %s, library %s → checking', (shell, database, library) => {
    expect(deriveReadiness({ shell, database, library })).toEqual({ state: 'checking' })
  })

  it('5. verified + complete → ready-offline', () => {
    expect(deriveReadiness({ shell: 'verified', database: 'open', library: 'complete' })).toEqual({
      state: 'ready-offline',
    })
  })

  it('6. otherwise → setup-incomplete with both lines', () => {
    expect(deriveReadiness({ shell: 'verified', database: 'open', library: 'absent' })).toEqual({
      state: 'setup-incomplete',
      library: 'absent',
      shell: 'verified',
    })
    expect(deriveReadiness({ shell: 'error', database: 'open', library: 'complete' })).toEqual({
      state: 'setup-incomplete',
      library: 'complete',
      shell: 'error',
    })
  })

  it('ready-offline implies shell verified, database open and library complete', () => {
    for (const signals of everySignal()) {
      if (deriveReadiness(signals).state === 'ready-offline') {
        expect(signals).toEqual({ shell: 'verified', database: 'open', library: 'complete' })
      }
    }
  })

  it('never reaches ready-offline with an A1 library (never complete)', () => {
    for (const signals of everySignal()) {
      if (signals.library === 'complete') continue
      expect(deriveReadiness(signals).state).not.toBe('ready-offline')
    }
  })
})

describe('copy maps', () => {
  const maps: Record<string, Record<string, CopyVariants>> = {
    overallCopy,
    storageErrorCopy,
    songbookLineCopy,
    appLineCopy,
  }

  it('resolve every entry, online and offline, to catalog keys', () => {
    for (const map of Object.values(maps)) {
      for (const variants of Object.values(map)) {
        for (const entry of [variants.online, variants.offline]) {
          expect(catalog[entry.body]).toBeTypeOf('string')
          if (entry.title !== undefined) expect(catalog[entry.title]).toBeTypeOf('string')
        }
      }
    }
  })

  it('never tells someone who is online to connect', () => {
    for (const map of Object.values(maps)) {
      for (const variants of Object.values(map)) {
        expect(variants.online.body).not.toBe('readiness.incompleteSetup')
      }
    }
  })

  it('never maps an absent songbook to Incomplete Setup', () => {
    expect(songbookLineCopy.absent.online.body).toBe('readiness.notOnDevice')
    expect(songbookLineCopy.absent.offline.body).toBe('readiness.notOnDevice')
  })

  it('uses Incomplete Setup offline only where connecting is the next step', () => {
    // COPY.md's sentence names the songbook, so it stays on the songbook line.
    expect(songbookLineCopy.incomplete.offline.body).toBe('readiness.incompleteSetup')
    for (const shell of ['installing', 'incomplete', 'error'] as const) {
      expect(appLineCopy[shell].offline.body).toBe('readiness.appConnectOffline')
    }
    expect(appLineCopy.outdated.offline.body).toBe('readiness.appOutdated')
    expect(appLineCopy.unsupported.offline.body).toBe('readiness.offlineUnavailable')
  })

  it('never shows the same sentence on both Settings lines', () => {
    for (const signals of everySignal()) {
      for (const online of [true, false]) {
        const view = settingsReadinessView(deriveReadiness(signals), online)
        if (view.kind === 'lines') expect(view.songbook.body).not.toBe(view.app.body)
      }
    }
  })

  it('pairs every storage error that needs one with a next step', () => {
    expect(storageErrorCopy['reload-required'].online.action).toBe('reload')
    expect(storageErrorCopy.unavailable.online.action).toBe('try-again')
    expect(appLineCopy.error.online.action).toBe('try-again')
    expect(appLineCopy.incomplete.online.action).toBe('try-again')
    expect(appLineCopy.outdated.online.action).toBe('reload')
  })

  it('only shows "Ready offline." for the ready-offline state', () => {
    for (const signals of everySignal()) {
      for (const online of [true, false]) {
        const view = settingsReadinessView(deriveReadiness(signals), online)
        const titles = view.kind === 'lines' ? [] : [view.entry.title]
        const isReady = titles.includes('readiness.readyOffline.title')
        expect(isReady).toBe(deriveReadiness(signals).state === 'ready-offline')
      }
    }
  })
})

describe('LibraryGate derivation', () => {
  // A3 adds the active library database's storage error as an input; the shell is still not one.
  it('ignores the shell entirely: its only inputs are the databases and library', () => {
    expectTypeOf(deriveLibraryGate).parameters.toEqualTypeOf<
      [DeviceDatabaseState, LibraryState, (StorageErrorReason | null)?]
    >()
    for (const { shell, database, library } of everySignal()) {
      // A slow or failed worker never changes or delays what the gate shows.
      const gate = deriveLibraryGate(database, library)
      if (shell === 'checking' && database === 'open' && library === 'absent') {
        expect(gate).toEqual({ kind: 'songbook-line', library: 'absent' })
      }
    }
  })

  it('shows storage errors, then nothing while checking, then content or the songbook line', () => {
    expect(deriveLibraryGate('blocked', 'unknown')).toEqual({
      kind: 'storage-error',
      reason: 'blocked',
    })
    expect(deriveLibraryGate('opening', 'unknown')).toEqual({ kind: 'pending' })
    expect(deriveLibraryGate('open', 'unknown')).toEqual({ kind: 'pending' })
    expect(deriveLibraryGate('open', 'complete')).toEqual({ kind: 'content' })
    expect(deriveLibraryGate('open', 'absent')).toEqual({
      kind: 'songbook-line',
      library: 'absent',
    })
    expect(libraryGateCopy({ kind: 'songbook-line', library: 'absent' }, false)?.body).toBe(
      'readiness.notOnDevice',
    )
    expect(libraryGateCopy({ kind: 'pending' }, true)).toBeNull()
  })
})
