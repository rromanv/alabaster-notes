/**
 * Builds the Worker once with Wrangler and prepares one migrated, seeded D1 template per
 * environment with the Wrangler CLI (PLAN.md §10.2). Suites copy a template, so every instance
 * starts from the same Wrangler-applied state without re-running the CLI.
 */
import { randomUUID } from 'node:crypto'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

import type { TestProject } from 'vitest/node'

import { RUNS_DIR, runPaths, wranglerAsync } from './paths'

async function prepareTemplate(environment: string, dir: string, fresh = false): Promise<void> {
  const env = environment === 'preview' ? '--env=preview' : '--env='
  await wranglerAsync(['d1', 'migrations', 'apply', 'DB', '--local', env, '--persist-to', dir])
  await wranglerAsync([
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
  if (fresh) return
  // Songbook content for the snapshot suites (A3 PLAN.md §9.2).
  await wranglerAsync([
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

export default async function setup(project: TestProject): Promise<() => void> {
  const run = runPaths(join(RUNS_DIR, randomUUID()))
  const { bootstrapBuildDir, buildDir, emptyAssetsDir, templateDirs } = run
  mkdirSync(emptyAssetsDir, { recursive: true })
  await Promise.all([
    // An empty assets directory: `pnpm test` runs before `pnpm build`, so dist/ may not exist.
    wranglerAsync([
      'deploy',
      '--dry-run',
      '--env=',
      '--assets',
      emptyAssetsDir,
      '--outdir',
      buildDir,
    ]),
    wranglerAsync([
      'deploy',
      'src/server/fresh.ts',
      '--dry-run',
      '--env=',
      '--assets',
      emptyAssetsDir,
      '--outdir',
      join(run.root, 'fresh'),
    ]),
    // The deny-all bootstrap Worker, bundled exactly as the owner's first deploy would be (§12 B).
    wranglerAsync([
      'deploy',
      '--dry-run',
      '-c',
      'bootstrap/wrangler.json',
      '--env=',
      '--outdir',
      bootstrapBuildDir,
    ]),
    ...Object.entries(templateDirs).map(([environment, dir]) => prepareTemplate(environment, dir)),
    prepareTemplate('production', join(run.root, 'fresh-db'), true),
  ])
  project.provide('a2TestRoot', run.root)
  // Only this run's directory is removed; a concurrent run keeps its own.
  return () => {
    rmSync(run.root, { recursive: true, force: true })
  }
}
