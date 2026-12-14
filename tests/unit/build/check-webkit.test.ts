import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

const file = 'stage.spec.ts'
function spec(id: string, tags = ['webkit'], results = ['passed']) {
  return { id, file, title: id, tags, tests: [{ results: results.map((status) => ({ status })) }] }
}

function check(discovered: ReturnType<typeof spec>[], executed: ReturnType<typeof spec>[]) {
  const cwd = mkdtempSync(join(tmpdir(), 'check-webkit-'))
  try {
    mkdirSync(join(cwd, 'tests/e2e'), { recursive: true })
    writeFileSync(join(cwd, 'tests/e2e', file), '')
    for (const [name, specs] of Object.entries({ discovery: discovered, run: executed })) {
      const suites = [{ file, specs: [], suites: [{ file, specs }] }]
      writeFileSync(join(cwd, `${name}.json`), JSON.stringify({ errors: [], suites }))
    }
    return spawnSync(process.execPath, [resolve('scripts/check-webkit.ts'), cwd], {
      cwd,
      encoding: 'utf8',
      env: { ...process.env, E2E_BROWSER: 'webkit' },
    })
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}

describe('WebKit coverage check', () => {
  const phone = spec('phone')
  const tablet = spec('tablet')
  const unrelated = spec('unrelated', ['WebKit', 'webkit-extra'])
  const inventory = [phone, tablet, unrelated]

  it('matches nested, parameterized tests by ID, not report order or tag substring', () => {
    expect(check(inventory, [tablet, phone]).status).toBe(0)
  })

  it.each([
    [[unrelated], [], 'No @webkit tests discovered'],
    [inventory, [phone], 'Missing WebKit tests'],
    [inventory, [phone, unrelated], 'Unexpected or duplicate WebKit test'],
    [inventory, [phone, phone], 'Unexpected or duplicate WebKit test'],
    [[phone, phone], [phone], 'Duplicate @webkit test IDs'],
    [[phone], [spec('phone', ['webkit'], [])], 'Expected one passing WebKit result'],
    [[phone], [spec('phone', ['webkit'], ['skipped'])], 'Expected one passing WebKit result'],
  ])('rejects invalid coverage (%#)', (discovered, executed, message) => {
    const result = check(discovered, executed)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(message)
  })
})
