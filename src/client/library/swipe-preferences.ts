export const LIBRARY_SWIPE_ACTIONS = [
  'favorite',
  'addToSetlist',
  'addTag',
  'archive',
  'delete',
] as const
export type LibrarySwipeAction = (typeof LIBRARY_SWIPE_ACTIONS)[number]
export type LibrarySwipeSlot = LibrarySwipeAction | 'none'

export const SETLIST_SWIPE_ACTIONS = ['perform', 'duplicate', 'archive', 'delete'] as const
export type SetlistSwipeAction = (typeof SETLIST_SWIPE_ACTIONS)[number]
export type SetlistSwipeSlot = SetlistSwipeAction | 'none'

export interface SwipeSideConfig<A extends string> {
  readonly primary: A | 'none'
  readonly secondary: A | 'none'
  readonly longSwipe: A | 'none'
}

export interface SwipePreferences {
  readonly library: {
    readonly right: SwipeSideConfig<LibrarySwipeAction>
    readonly left: SwipeSideConfig<LibrarySwipeAction>
  }
  readonly setlists: {
    readonly right: SwipeSideConfig<SetlistSwipeAction>
    readonly left: SwipeSideConfig<SetlistSwipeAction>
  }
}

export interface ResolvedSwipeSide<A extends string> {
  readonly actions: readonly A[]
  readonly expandingAction: A | null
  readonly collapsingAction: A | null
  readonly longSwipeAction: A | null
  readonly width: 0 | 84 | 144
  readonly hasActions: boolean
  readonly fullSwipe: boolean
}

export const DEFAULT_SWIPE_PREFERENCES: SwipePreferences = {
  library: {
    right: { primary: 'addToSetlist', secondary: 'favorite', longSwipe: 'addToSetlist' },
    left: { primary: 'delete', secondary: 'archive', longSwipe: 'delete' },
  },
  setlists: {
    right: { primary: 'perform', secondary: 'none', longSwipe: 'perform' },
    left: { primary: 'delete', secondary: 'archive', longSwipe: 'delete' },
  },
}

function parseSlot<A extends string>(
  raw: unknown,
  allowed: readonly A[],
  fallback: A | 'none',
): A | 'none' {
  if (raw === 'none') return 'none'
  if (typeof raw === 'string' && (allowed as readonly string[]).includes(raw)) {
    return raw as A
  }
  return fallback
}

export function normalizeSwipeSide<A extends string>(side: SwipeSideConfig<A>): SwipeSideConfig<A> {
  let primary = side.primary
  let secondary = side.secondary
  if (primary === 'none' && secondary !== 'none') {
    primary = secondary
    secondary = 'none'
  }
  if (secondary === primary) {
    secondary = 'none'
  }
  let longSwipe = side.longSwipe
  if (longSwipe !== 'none' && longSwipe !== primary && longSwipe !== secondary) {
    longSwipe = 'none'
  }
  return { primary, secondary, longSwipe }
}

function parseSide<A extends string>(
  raw: unknown,
  allowed: readonly A[],
  fallback: SwipeSideConfig<A>,
): SwipeSideConfig<A> {
  if (typeof raw !== 'object' || raw === null) return fallback
  const obj = raw as Record<string, unknown>
  return normalizeSwipeSide({
    primary: parseSlot(obj.primary, allowed, fallback.primary),
    secondary: parseSlot(obj.secondary, allowed, fallback.secondary),
    longSwipe: parseSlot(obj.longSwipe, allowed, fallback.longSwipe),
  })
}

export function parseSwipePreferences(raw: unknown): SwipePreferences {
  if (typeof raw !== 'object' || raw === null) return DEFAULT_SWIPE_PREFERENCES
  const obj = raw as Record<string, unknown>
  const libRaw = typeof obj.library === 'object' && obj.library !== null ? obj.library : null
  const setRaw = typeof obj.setlists === 'object' && obj.setlists !== null ? obj.setlists : null
  const lib = libRaw as Record<string, unknown> | null
  const set = setRaw as Record<string, unknown> | null

  return {
    library: {
      right: parseSide(lib?.right, LIBRARY_SWIPE_ACTIONS, DEFAULT_SWIPE_PREFERENCES.library.right),
      left: parseSide(lib?.left, LIBRARY_SWIPE_ACTIONS, DEFAULT_SWIPE_PREFERENCES.library.left),
    },
    setlists: {
      right: parseSide(set?.right, SETLIST_SWIPE_ACTIONS, DEFAULT_SWIPE_PREFERENCES.setlists.right),
      left: parseSide(set?.left, SETLIST_SWIPE_ACTIONS, DEFAULT_SWIPE_PREFERENCES.setlists.left),
    },
  }
}

export function normalizeSwipePreferences(prefs: SwipePreferences): SwipePreferences {
  return {
    library: {
      right: normalizeSwipeSide(prefs.library.right),
      left: normalizeSwipeSide(prefs.library.left),
    },
    setlists: {
      right: normalizeSwipeSide(prefs.setlists.right),
      left: normalizeSwipeSide(prefs.setlists.left),
    },
  }
}

export function isDefaultSwipePreferences(prefs: SwipePreferences): boolean {
  const n = normalizeSwipePreferences(prefs)
  const d = DEFAULT_SWIPE_PREFERENCES
  const sameSide = <A extends string>(a: SwipeSideConfig<A>, b: SwipeSideConfig<A>): boolean =>
    a.primary === b.primary && a.secondary === b.secondary && a.longSwipe === b.longSwipe
  return (
    sameSide(n.library.right, d.library.right) &&
    sameSide(n.library.left, d.library.left) &&
    sameSide(n.setlists.right, d.setlists.right) &&
    sameSide(n.setlists.left, d.setlists.left)
  )
}

export function resolveSwipeSide<A extends string>(
  side: SwipeSideConfig<A>,
  isAvailable: (action: A) => boolean = () => true,
): ResolvedSwipeSide<A> {
  const normalized = normalizeSwipeSide(side)
  const actions: A[] = []
  if (normalized.primary !== 'none' && isAvailable(normalized.primary)) {
    actions.push(normalized.primary)
  }
  if (normalized.secondary !== 'none' && isAvailable(normalized.secondary)) {
    actions.push(normalized.secondary)
  }

  if (actions.length === 0) {
    return {
      actions: [],
      expandingAction: null,
      collapsingAction: null,
      longSwipeAction: null,
      width: 0,
      hasActions: false,
      fullSwipe: false,
    }
  }

  if (actions.length === 1) {
    const [only] = actions as [A]
    const fullSwipe = normalized.longSwipe === only
    return {
      actions,
      expandingAction: only,
      collapsingAction: null,
      longSwipeAction: fullSwipe ? only : null,
      width: 84,
      hasActions: true,
      fullSwipe,
    }
  }

  const [first, second] = actions as [A, A]
  if (normalized.longSwipe === second) {
    return {
      actions: [first, second],
      expandingAction: second,
      collapsingAction: first,
      longSwipeAction: second,
      width: 144,
      hasActions: true,
      fullSwipe: true,
    }
  }
  if (normalized.longSwipe === first) {
    return {
      actions: [second, first],
      expandingAction: first,
      collapsingAction: second,
      longSwipeAction: first,
      width: 144,
      hasActions: true,
      fullSwipe: true,
    }
  }
  return {
    actions: [second, first],
    expandingAction: first,
    collapsingAction: second,
    longSwipeAction: null,
    width: 144,
    hasActions: true,
    fullSwipe: false,
  }
}
