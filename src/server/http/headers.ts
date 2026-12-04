/** Headers on every Worker response (PLAN.md §7). */
export const API_HEADERS: Readonly<Record<string, string>> = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
}

export function applyApiHeaders(headers: Headers): void {
  for (const [name, value] of Object.entries(API_HEADERS)) headers.set(name, value)
  headers.delete('Set-Cookie')
}
