import type { InjectionKey } from 'vue'

import type { Timers } from './autosave'

/** Optional timer injection for deterministic editor tests; defaults to native timers at runtime. */
export const EDITOR_TIMERS: InjectionKey<Timers> = Symbol('alabaster:editor-timers')
