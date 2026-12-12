/** Baseline CSP (PLAN.md §9; G1 PLAN.md §3.1), shared by vite.config.ts and scripts/verify-build.ts. */
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' blob:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
].join('; ')

/** Static-asset response headers (PLAN.md §7): A1's policy plus `frame-ancestors`, set by Cloudflare. */
export const STATIC_HEADERS: Readonly<Record<string, string>> = {
  'Content-Security-Policy': `${CONTENT_SECURITY_POLICY}; frame-ancestors 'none'`,
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
}

/** The exact contents `public/_headers` must have: one `/*` block, these headers, nothing else. */
export function renderHeadersFile(): string {
  const lines = Object.entries(STATIC_HEADERS).map(([name, value]) => `  ${name}: ${value}`)
  return `/*\n${lines.join('\n')}\n`
}
