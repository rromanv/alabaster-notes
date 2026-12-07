/**
 * Transaction metadata the visual editor sets (B3 PLAN.md §3.4). `app`: made by the app from text
 * it just projected (undo, sections, Load Latest, another window, a checked paste), so the guard
 * lets it through. `session`: it came from the session, so it isn't reported back. `command`: one
 * undo step of its own. `paste`: may add locked lines (§18 AM6).
 */
export const APP = 'alabaster:app'
export const FROM_SESSION = 'alabaster:session'
export const COMMAND = 'alabaster:command'
export const PASTE = 'alabaster:paste'
