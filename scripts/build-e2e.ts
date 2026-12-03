/**
 * Builds the two E2E production builds (A and B) with distinct, ordered BUILD_IDs
 * and verifies each with verify-build (PLAN.md §12 E2E, §17 A1).
 */
import { spawnSync } from 'node:child_process'
import { relative } from 'node:path'

import { E2E_BUILDS } from '../tests/e2e/support/builds.ts'

function run(command: string, args: string[], env: Record<string, string>): void {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: { ...process.env, ...env },
    shell: process.platform === 'win32',
  })
  if (result.status !== 0) {
    process.stderr.write(`build-e2e: ${command} ${args.join(' ')} failed\n`)
    process.exit(result.status ?? 1)
  }
}

for (const build of E2E_BUILDS) {
  const outDir = relative(process.cwd(), build.dir)
  const env = { BUILD_ID: build.id, OUT_DIR: outDir }
  run('pnpm', ['exec', 'vite', 'build', '--logLevel', 'warn'], env)
  run('node', ['scripts/verify-build.ts', outDir], env)
}
