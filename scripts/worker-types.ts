/**
 * Generates src/server/worker-configuration.d.ts from wrangler.json (MR PLAN-MIDREVIEW.md F36),
 * or with `--check` fails when the file no longer matches the configuration. Both run the same
 * command, from the repo root, with nothing local to infer from: the Wrangler-selecting variables
 * are removed and the env file is empty, so an ignored `.dev.vars` or `.env` never changes the
 * result (A6). `--check` compares the hash in the file's header with the configuration; it proves
 * the file was generated from this config, not that its body wasn't edited by hand.
 */
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const ROOT = join(import.meta.dirname, '..')
export const WORKER_TYPES_FILE = 'src/server/worker-configuration.d.ts'

/** `wrangler types` arguments, relative to the directory holding wrangler.json. */
export function workerTypesArgs(check: boolean): string[] {
  return [
    'types',
    WORKER_TYPES_FILE,
    '--config',
    'wrangler.json',
    '--env-interface',
    'WranglerEnv',
    '--include-runtime=false',
    '--include-main-module=false',
    '--strict-vars=false',
    '--env-file',
    '/dev/null',
    ...(check ? ['--check'] : []),
  ]
}

/** The environment without anything that would pick a Wrangler environment or file. */
export function workerTypesEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(
      ([name]) => name !== 'CLOUDFLARE_ENV' && !name.startsWith('WRANGLER_'),
    ),
  )
}

export function runWorkerTypes(check: boolean, cwd = ROOT, env = process.env): number {
  const result = spawnSync(join(ROOT, 'node_modules', '.bin', 'wrangler'), workerTypesArgs(check), {
    cwd,
    env: workerTypesEnv(env),
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
  })
  if (cwd === ROOT) process.stdout.write(`${result.stdout}${result.stderr}`)
  return result.status ?? 1
}

if (import.meta.main) process.exit(runWorkerTypes(process.argv.includes('--check')))
