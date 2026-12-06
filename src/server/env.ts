import { z } from 'zod'

/** Worker bindings (wrangler.json). Vars arrive as strings or not at all. */
/**
 * The Worker's bindings: `WranglerEnv` is generated from wrangler.json by `pnpm types:worker`
 * (worker-configuration.d.ts; typecheck fails when it's out of date). ALLOW_MOCK_AUTH is passed
 * only with `--var` locally, never in wrangler.json, so it's declared here (MR F36).
 */
export interface Env extends WranglerEnv {
  readonly ALLOW_MOCK_AUTH?: string
}

export const TEAM_DOMAIN_PATTERN = /^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/
export const AUD_PATTERN = /^[0-9a-f]{64}$/

const AccessSettingsSchema = z.object({
  teamDomain: z.string().regex(TEAM_DOMAIN_PATTERN),
  aud: z.string().regex(AUD_PATTERN),
})

export interface ServerConfig {
  readonly access: z.infer<typeof AccessSettingsSchema>
  /** True only for ENVIRONMENT=local and ALLOW_MOCK_AUTH=true, exact strings (PLAN.md §5.1). */
  readonly mockAuth: boolean
}

export type ConfigResult =
  { readonly ok: true; readonly config: ServerConfig } | { readonly ok: false }

/**
 * Fails closed only when real JWT validation cannot run (invalid Access settings). Any mock-flag
 * state other than exactly `local` + `true` turns mock auth off and leaves JWT validation on.
 */
export function parseServerConfig(env: Partial<Env>): ConfigResult {
  const access = AccessSettingsSchema.safeParse({
    teamDomain: env.ACCESS_TEAM_DOMAIN,
    aud: env.ACCESS_AUD,
  })
  if (!access.success) return { ok: false }
  const mockAuth = env.ENVIRONMENT === 'local' && env.ALLOW_MOCK_AUTH === 'true'
  return { ok: true, config: { access: access.data, mockAuth } }
}
