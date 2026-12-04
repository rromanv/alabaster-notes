/**
 * Builds the Worker once with Wrangler and prepares one migrated, seeded D1 template per
 * environment with the Wrangler CLI (PLAN.md §10.2). Suites copy a template, so every instance
 * starts from the same Wrangler-applied state without re-running the CLI.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { TestProject } from 'vitest/node'

import { RUNS_DIR, runPaths, wrangler } from './paths'

export default function setup(project: TestProject): () => void {
  const run = runPaths(join(RUNS_DIR, randomUUID()))
  const { bootstrapBuildDir, buildDir, emptyAssetsDir, templateDirs } = run
  mkdirSync(emptyAssetsDir, { recursive: true })
  // An empty assets directory: `pnpm test` runs before `pnpm build`, so dist/ may not exist.
  wrangler(['deploy', '--dry-run', '--env=', '--assets', emptyAssetsDir, '--outdir', buildDir])
  // The deny-all bootstrap Worker, bundled exactly as the owner's first deploy would be (§12 B).
  wrangler([
    'deploy',
    '--dry-run',
    '-c',
    'bootstrap/wrangler.json',
    '--env=',
    '--outdir',
    bootstrapBuildDir,
  ])
  for (const [environment, dir] of Object.entries(templateDirs)) {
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
    // Songbook content for the snapshot suites (A3 PLAN.md §9.2).
    wrangler([
      'd1',
      'execute',
      'DB',
      '--local',
      env,
      '--persist-to',
      dir,
      '--file',
      'tests/fixtures/d1/seed-content.sql',
    ])
  }
  project.provide('a2TestRoot', run.root)
  // Only this run's directory is removed; a concurrent run keeps its own.
  return () => {
    rmSync(run.root, { recursive: true, force: true })
  }
}
