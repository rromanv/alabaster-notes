import { LibraryBig, ListMusic, NotebookPen, Settings } from '@lucide/vue'
import type { Component } from 'vue'

import type { CopyKey } from '@/copy/en'

export interface NavItem {
  readonly to: string
  readonly label: CopyKey
  readonly icon: Component
}

/** One list feeds both the sidebar (≥768 px) and the bottom tab bar (PLAN.md §10). */
export const navItems: readonly NavItem[] = [
  { to: '/library', label: 'nav.library', icon: LibraryBig },
  { to: '/drafts', label: 'nav.drafts', icon: NotebookPen },
  { to: '/setlists', label: 'nav.setlists', icon: ListMusic },
  { to: '/settings', label: 'nav.settings', icon: Settings },
]
