import { describe, expect, it } from 'vitest'

import {
  BACKUP_PREFERENCE_KEYS,
  PREFERENCE_DEFAULTS,
  PREFERENCE_SCHEMAS,
} from '@/db/library/preferences'
import {
  DEFAULT_SWIPE_PREFERENCES,
  isDefaultSwipePreferences,
  normalizeSwipePreferences,
  parseSwipePreferences,
  resolveSwipeSide,
} from '@/library/swipe-preferences'

describe('swipe-preferences (E7)', () => {
  it('defaults reproduce E0 swipe behavior and exclude ui.swipeActions from backups', () => {
    expect(PREFERENCE_DEFAULTS['ui.swipeActions']).toEqual(DEFAULT_SWIPE_PREFERENCES)
    expect(DEFAULT_SWIPE_PREFERENCES.library.right).toEqual({
      primary: 'addToSetlist',
      secondary: 'favorite',
      longSwipe: 'addToSetlist',
    })
    expect(DEFAULT_SWIPE_PREFERENCES.library.left).toEqual({
      primary: 'delete',
      secondary: 'archive',
      longSwipe: 'delete',
    })
    expect(DEFAULT_SWIPE_PREFERENCES.setlists.right).toEqual({
      primary: 'perform',
      secondary: 'none',
      longSwipe: 'perform',
    })
    expect(DEFAULT_SWIPE_PREFERENCES.setlists.left).toEqual({
      primary: 'delete',
      secondary: 'archive',
      longSwipe: 'delete',
    })
    expect((BACKUP_PREFERENCE_KEYS as readonly string[]).includes('ui.swipeActions')).toBe(false)
    expect(isDefaultSwipePreferences(DEFAULT_SWIPE_PREFERENCES)).toBe(true)
  })

  it('normalizes duplicate slots, promotes secondary when primary is none, and clears orphan longSwipe', () => {
    const normalized = normalizeSwipePreferences({
      library: {
        right: { primary: 'none', secondary: 'addTag', longSwipe: 'favorite' },
        left: { primary: 'archive', secondary: 'archive', longSwipe: 'archive' },
      },
      setlists: {
        right: { primary: 'none', secondary: 'none', longSwipe: 'perform' },
        left: { primary: 'duplicate', secondary: 'delete', longSwipe: 'none' },
      },
    })

    expect(normalized.library.right).toEqual({
      primary: 'addTag',
      secondary: 'none',
      longSwipe: 'none',
    })
    expect(normalized.library.left).toEqual({
      primary: 'archive',
      secondary: 'none',
      longSwipe: 'archive',
    })
    expect(normalized.setlists.right).toEqual({
      primary: 'none',
      secondary: 'none',
      longSwipe: 'none',
    })
    expect(normalized.setlists.left).toEqual({
      primary: 'duplicate',
      secondary: 'delete',
      longSwipe: 'none',
    })
    expect(isDefaultSwipePreferences(normalized)).toBe(false)
  })

  it('lenient Zod schema preserves valid slots when one slot contains an unknown value', () => {
    const parsed = PREFERENCE_SCHEMAS['ui.swipeActions'].safeParse({
      library: {
        right: { primary: 'addTag', secondary: 'notAnAction', longSwipe: 'addTag' },
        left: { primary: 'archive', secondary: 'none', longSwipe: 'none' },
      },
      setlists: {
        right: { primary: 'duplicate', secondary: 'none', longSwipe: 'none' },
      },
    })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return

    // Valid custom slots kept; invalid secondary fell back to default ('favorite').
    expect(parsed.data.library.right).toEqual({
      primary: 'addTag',
      secondary: 'favorite',
      longSwipe: 'addTag',
    })
    expect(parsed.data.library.left).toEqual({
      primary: 'archive',
      secondary: 'none',
      longSwipe: 'none',
    })
    expect(parsed.data.setlists.right).toEqual({
      primary: 'duplicate',
      secondary: 'none',
      longSwipe: 'none',
    })
    expect(parsed.data.setlists.left).toEqual(DEFAULT_SWIPE_PREFERENCES.setlists.left)
    expect(parseSwipePreferences(null)).toEqual(DEFAULT_SWIPE_PREFERENCES)
  })

  it('resolveSwipeSide handles 0/1/2 actions, disabled long-swipe, and empty-setlist perform filtering', () => {
    const noneSide = resolveSwipeSide({ primary: 'none', secondary: 'none', longSwipe: 'none' })
    expect(noneSide).toEqual({
      actions: [],
      expandingAction: null,
      collapsingAction: null,
      longSwipeAction: null,
      width: 0,
      hasActions: false,
      fullSwipe: false,
    })

    const singleNoLong = resolveSwipeSide({
      primary: 'addTag',
      secondary: 'none',
      longSwipe: 'none',
    })
    expect(singleNoLong).toEqual({
      actions: ['addTag'],
      expandingAction: 'addTag',
      collapsingAction: null,
      longSwipeAction: null,
      width: 84,
      hasActions: true,
      fullSwipe: false,
    })

    const twoSecondaryLong = resolveSwipeSide({
      primary: 'delete',
      secondary: 'archive',
      longSwipe: 'archive',
    })
    expect(twoSecondaryLong).toEqual({
      actions: ['delete', 'archive'],
      expandingAction: 'archive',
      collapsingAction: 'delete',
      longSwipeAction: 'archive',
      width: 144,
      hasActions: true,
      fullSwipe: true,
    })

    const emptySetlistRight = resolveSwipeSide(
      { primary: 'perform', secondary: 'duplicate', longSwipe: 'perform' },
      (action) => action !== 'perform',
    )
    expect(emptySetlistRight).toEqual({
      actions: ['duplicate'],
      expandingAction: 'duplicate',
      collapsingAction: null,
      longSwipeAction: null,
      width: 84,
      hasActions: true,
      fullSwipe: false,
    })
  })
})
