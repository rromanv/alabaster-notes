import { expect } from 'vitest'

/** The headers every Worker response carries (A2 PLAN.md §7). */
export function expectApiHeaders(response: Response): void {
  expect(response.headers.get('Content-Type')).toBe('application/json; charset=utf-8')
  expect(response.headers.get('Cache-Control')).toBe('no-store')
  expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff')
  expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  expect(response.headers.get('Cross-Origin-Resource-Policy')).toBe('same-origin')
  expect(response.headers.get('Set-Cookie')).toBeNull()
}
