import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import { runWorkerTypes, WORKER_TYPES_FILE } from '../../../scripts/worker-types'

/**
 * The generated Worker types (MR F36, A6), checked in a scratch copy of the config so the real
 * repository is never touched: local env files don't change the result, a changed binding fails.
 */
const ROOT = fileURLToPath(new URL('../../..', import.meta.url))
let scratch: string | null = null

function copy(): string {
  scratch = mkdtempSync(join(tmpdir(), 'worker-types-'))
  copyFileSync(join(ROOT, 'wrangler.json'), join(scratch, 'wrangler.json'))
  mkdirSync(join(scratch, 'src', 'server'), { recursive: true })
  copyFileSync(join(ROOT, WORKER_TYPES_FILE), join(scratch, WORKER_TYPES_FILE))
  return scratch
}

afterEach(() => {
  if (scratch !== null) rmSync(scratch, { recursive: true, force: true })
  scratch = null
})

describe('pnpm types:worker --check', () => {
  it('passes with ignored env files and a caller environment that asks Wrangler to read them', () => {
    const dir = copy()
    writeFileSync(join(dir, '.dev.vars'), 'LOCAL_SECRET=1\n')
    writeFileSync(join(dir, '.env'), 'LOCAL_SECRET=1\n')
    writeFileSync(join(dir, '.env.local'), 'LOCAL_SECRET=1\n')
    const caller = {
      ...process.env,
      CLOUDFLARE_ENV: 'preview',
      CLOUDFLARE_INCLUDE_PROCESS_ENV: 'true',
      CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'true',
      MR_TYPES_STRAY: '1',
    }
    expect(runWorkerTypes(true, dir, caller)).toBe(0)
  }, 60_000)

  it('fails once a binding in wrangler.json changes', () => {
    const dir = copy()
    const config = readFileSync(join(dir, 'wrangler.json'), 'utf8')
    writeFileSync(join(dir, 'wrangler.json'), config.replace('"binding": "DB"', '"binding": "DATA"'))
    expect(runWorkerTypes(true, dir)).toBe(1)
  }, 60_000)
})
