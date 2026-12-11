import { AudioLines, LibraryBig, ListMusic, Settings } from '@lucide/vue'
import type { Component } from 'vue'

import type { CopyKey } from '@/copy'

export interface NavItem {
  readonly to: string
  readonly label: CopyKey
  readonly icon: Component
  /** Other paths that belong to this section: a song and Import are part of the Library. */
  readonly match?: readonly string[]
}

/**
 * `page` on the item's own screen, `true` on a screen inside its section, so the navigation still
 * shows where you are on a song or on Import (MR F28).
 */
export function currentOf(item: NavItem, path: string): 'page' | 'true' | undefined {
  if (path === item.to) return 'page'
  return item.match?.some((prefix) => path.startsWith(prefix)) === true ? 'true' : undefined
}

/** One list feeds both the sidebar (≥768 px) and the bottom tab bar (PLAN.md §10). */
export const navItems: readonly NavItem[] = [
  { to: '/library', label: 'nav.library', icon: LibraryBig, match: ['/songs/', '/import'] },
  { to: '/tools', label: 'nav.tools', icon: AudioLines },
  { to: '/setlists', label: 'nav.setlists', icon: ListMusic, match: ['/setlists/'] },
  { to: '/settings', label: 'nav.settings', icon: Settings, match: ['/settings/'] },
]
