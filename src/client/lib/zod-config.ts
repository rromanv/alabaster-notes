import { z } from 'zod'

/**
 * The CSP forbids eval (A1 PLAN.md §9). Zod decides whether to compile a fast path when each
 * object schema is constructed, so this must run before any schema module is evaluated: main.ts
 * imports it first. Without it, Zod probes `new Function`, which the browser reports as a CSP
 * violation even though Zod catches it.
 */
z.config({ jitless: true })
