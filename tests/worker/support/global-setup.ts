/**
 * Builds the Worker once with Wrangler and prepares one migrated, seeded D1 template per
 * environment with the Wrangler CLI (PLAN.md §10.2). Suites copy a template, so every instance
 * starts from the same Wrangler-applied state without re-running the CLI.
 */
import { mkdirSync, rmSync } from 'node:fs'

import {
  BOOTSTRAP_BUILD_DIR,
  BUILD_DIR,
  EMPTY_ASSETS_DIR,
  TEMPLATE_DIRS,
  TEST_ROOT,
  wrangler,
} from './paths'

export default function setup(): void {
  rmSync(TEST_ROOT, { recursive: true, force: true })
  mkdirSync(EMPTY_ASSETS_DIR, { recursive: true })
  // An empty assets directory: `pnpm test` runs before `pnpm build`, so dist/ may not exist.
  wrangler(['deploy', '--dry-run', '--env=', '--assets', EMPTY_ASSETS_DIR, '--outdir', BUILD_DIR])
  // The deny-all bootstrap Worker, bundled exactly as the owner's first deploy would be (§12 B).
  wrangler([
    'deploy',
    '--dry-run',
    '-c',
    'bootstrap/wrangler.json',
    '--env=',
    '--outdir',
    BOOTSTRAP_BUILD_DIR,
  ])
  for (const [environment, dir] of Object.entries(TEMPLATE_DIRS)) {
    const env = environment === 'preview' ? '--env=preview' : '--env='
    wrangler(['d1', 'migrations', 'apply', 'DB', '--local', env, '--persist-to', dir])
    wrangler([
      'd1',
      'execute',
      'DB',
      '--local',
      env,
      '--persist-to',
      dir,
      '--file',
      'tests/fixtures/d1/seed-local.sql',
    ])
  }
}
