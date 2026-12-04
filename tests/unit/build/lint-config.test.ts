import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

/**
 * Lints snippets through the real eslint.config.ts at real file paths, so the `files` globs
 * are covered too (PLAN.md §2, §17 B8).
 */
const eslint = new ESLint({ cwd: process.cwd() })

async function ruleIds(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath })
  return (result?.messages ?? []).map((message) => message.ruleId ?? 'fatal')
}

describe('eslint.config.ts boundaries at real paths', () => {
  it.each([
    ["import { ref } from 'vue'\nexport const x = ref(1)\n", 'no-restricted-imports'],
    ["console.log('hi')\n", 'no-console'],
    [
      "import { readFileSync } from 'node:fs'\nexport const x = readFileSync\n",
      'no-restricted-imports',
    ],
  ])('the bootstrap Worker is covered by the server rules: %s', async (code, rule) => {
    expect(await ruleIds(code, 'src/server/bootstrap/index.ts')).toContain(rule)
  })

  it.each(['jose', 'miniflare', 'hono', 'drizzle-orm'])('src/client rejects %s', async (name) => {
    const code = `import * as dep from '${name}'\nexport const x = dep\n`
    expect(await ruleIds(code, 'src/client/lib/utils.ts')).toContain('no-restricted-imports')
  })

  it.each(['miniflare', 'reka-ui', '@lucide/vue', 'clsx', 'node:fs', 'jose'])(
    'src/shared rejects %s',
    async (name) => {
      const code = `import * as dep from '${name}'\nexport const x = dep\n`
      expect(await ruleIds(code, 'src/shared/ids.ts')).toContain('no-restricted-imports')
    },
  )

  it.each([
    "import { buildSql } from '../../scripts/user-admin'",
    "import { x } from '../server/env'",
    "import { x } from '../../tests/worker/support/paths'",
    "export * from '../../scripts/user-admin'",
  ])('src/shared rejects a relative import that leaves src/shared: %s', async (line) => {
    const ids = await ruleIds(`${line}\nexport const y = 1\n`, 'src/shared/ids.ts')
    expect(ids).toContain('app-local/shared-relative-imports')
  })

  it.each([
    ['src/shared/ids.ts', 'hono'],
    ['src/shared/ids.ts', 'zod'],
    ['src/shared/ids.ts', './errors'],
    ['src/server/app.ts', 'vue'],
    ['src/server/bootstrap/index.ts', 'node:fs'],
    ['src/server/routes/me.ts', 'drizzle-orm'],
  ])('%s refuses a dynamic import of %s', async (filePath, name) => {
    const code = `export const load = () => import('${name}')\n`
    expect(await ruleIds(code, filePath)).toContain('app-local/no-dynamic-import')
  })

  it('src/shared allows relative imports that stay inside it', async () => {
    const code = "import { IdSchema } from '../ids'\nexport const x = IdSchema\n"
    expect(await ruleIds(code, 'src/shared/api/me.ts')).toEqual([])
  })

  it('src/shared allows zod and its own modules', async () => {
    const code =
      "import { z } from 'zod'\nimport { IdSchema } from './ids'\nexport const x = [z, IdSchema]\n"
    expect(await ruleIds(code, 'src/shared/ids.ts')).toEqual([])
  })

  it.each(['src/server/app.ts', 'src/server/auth/middleware.ts', 'src/server/http/headers.ts'])(
    'drizzle-orm is refused outside the data layer: %s',
    async (filePath) => {
      const code = "import { sql } from 'drizzle-orm'\nexport const x = sql\n"
      expect(await ruleIds(code, filePath)).toContain('no-restricted-imports')
    },
  )

  it.each([
    'src/server/routes/me.ts',
    'src/server/auth/resolve-user.ts',
    'src/server/db/client.ts',
  ])('drizzle-orm is allowed in the data layer: %s', async (filePath) => {
    const code = "import { sql } from 'drizzle-orm'\nexport const x = sql\n"
    expect(await ruleIds(code, filePath)).toEqual([])
  })

  it('console is allowed only in src/server/log.ts', async () => {
    expect(await ruleIds("console.log('x')\n", 'src/server/log.ts')).not.toContain('no-console')
    expect(await ruleIds("console.log('x')\n", 'src/server/app.ts')).toContain('no-console')
  })
})
