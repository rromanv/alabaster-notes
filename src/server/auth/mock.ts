/**
 * Local-only mock identities (PLAN.md §5.2). The issuer is a URN that can never equal a
 * validated `https://…cloudflareaccess.com` issuer, so mock and Access identities never meet.
 */
export const MOCK_ISSUER = 'urn:alabaster:local-mock'
export const MOCK_IDENTITY_HEADER = 'X-Test-Identity'

const MOCK_SUBJECT = /^[a-z0-9-]{1,32}$/
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]'])

/** Narrows only: a request at Cloudflare's edge carries the routed hostname, never loopback. */
export function isLoopbackHost(url: URL): boolean {
  return LOOPBACK_HOSTS.has(url.hostname)
}

/** The mock subject to use, or null when the mock path does not apply to this request. */
export function mockSubject(mockAuth: boolean, url: URL, headers: Headers): string | null {
  if (!mockAuth || !isLoopbackHost(url)) return null
  const value = headers.get(MOCK_IDENTITY_HEADER)
  if (value === null) return null
  return MOCK_SUBJECT.test(value) ? value : ''
}
