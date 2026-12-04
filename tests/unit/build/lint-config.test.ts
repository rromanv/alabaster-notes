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

  it('src/shared allows zod and its own modules', async () => {
    const code =
      "import { z } from 'zod'\nimport { IdSchema } from './ids'\nexport const x = [z, IdSchema]\n"
    expect(await ruleIds(code, 'src/shared/ids.ts')).toEqual([])
  })

  it('console is allowed only in src/server/log.ts', async () => {
    expect(await ruleIds("console.log('x')\n", 'src/server/log.ts')).not.toContain('no-console')
    expect(await ruleIds("console.log('x')\n", 'src/server/app.ts')).toContain('no-console')
  })
})
