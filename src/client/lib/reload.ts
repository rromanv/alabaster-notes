/** The only reload call site. Used only from explicit user actions (PLAN.md §8). */
export function reloadApp(): void {
  window.location.reload()
}
