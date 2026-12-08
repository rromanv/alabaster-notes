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

  it.each(['@tiptap/core', '@tiptap/pm/state', '@codemirror/view', '@lezer/common', 'prosemirror-model'])(
    'editor libraries stay in the editor: %s (B3 PLAN.md §12)',
    async (name) => {
      const code = `import * as dep from '${name}'\nexport const x = dep\n`
      expect(await ruleIds(code, 'src/client/library/messages.ts')).toContain(
        'no-restricted-imports',
      )
      expect(await ruleIds(code, 'src/client/editor/visual/schema.ts')).not.toContain(
        'no-restricted-imports',
      )
    },
  )

  it('builds a Tiptap editor only in visual/create.ts (B3 §18 AM12)', async () => {
    const code = "import { Editor } from '@tiptap/core'\nexport const e = new Editor({})\n"
    expect(await ruleIds(code, 'src/client/editor/visual/commands.ts')).toContain(
      'no-restricted-syntax',
    )
    expect(await ruleIds(code, 'src/client/editor/visual/create.ts')).not.toContain(
      'no-restricted-syntax',
    )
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

  it.each([
    ['src/client/music/theory/keys.ts', "import { open } from '../../db/open'"],
    ['src/client/music/theory/keys.ts', "import { t } from '../../copy/en'"],
    ['src/client/music/index.ts', "export * from '../stores/account'"],
  ])('%s may not import outside src/client/music: %s', async (filePath, line) => {
    const ids = await ruleIds(`${line}\nexport const y = 1\n`, filePath)
    expect(ids).toContain('app-local/music-relative-imports')
  })

  it('src/client/music refuses a dynamic import', async () => {
    const code = "export const load = () => import('@tonaljs/note')\n"
    expect(await ruleIds(code, 'src/client/music/theory/keys.ts')).toContain(
      'app-local/no-dynamic-import',
    )
  })

  it('src/client/music allows its libraries and own modules', async () => {
    const code =
      "import * as Note from '@tonaljs/note'\nimport { toAscii } from './accidentals'\nexport const x = [Note, toAscii]\n"
    expect(await ruleIds(code, 'src/client/music/theory/keys.ts')).toEqual([])
  })

  it.each([
    [
      'src/client/components/music/ChartView.vue',
      "import { parseChart } from '@/music/parse/parse-chart'",
    ],
    ['src/client/db/open.ts', "import * as Note from '@tonaljs/note'"],
    ['src/server/app.ts', "import * as Chord from '@tonaljs/chord'"],
  ])('%s keeps the music libraries out: %s', async (filePath, line) => {
    const code = filePath.endsWith('.vue')
      ? `<script setup lang="ts">\n${line}\nconst x = parseChart\n</script>\n`
      : `${line}\nexport const y = 1\n`
    expect(await ruleIds(code, filePath)).toContain('no-restricted-imports')
  })

  it.each([
    ['src/client/components/music/ChartView.vue', '../../music/parse/parse-chart'],
    ['src/client/components/music/ChartView.vue', '../.././music/parse/parse-chart'],
    ['src/client/components/LibraryGate.vue', '../music/theory/keys'],
    ['src/client/main.ts', './music/types'],
  ])('%s may not deep-import the engine via %s (PR Round 1)', async (filePath, source) => {
    const code = filePath.endsWith('.vue')
      ? `<script setup lang="ts">\nimport * as m from '${source}'\nconst x = m\n</script>\n`
      : `import * as m from '${source}'\nexport const x = m\n`
    expect(await ruleIds(code, filePath)).toContain('app-local/music-entry-only')
  })

  it.each([
    ['src/client/components/music/PianoChordView.vue', './ChartView.vue'],
    ['src/client/components/LibraryGate.vue', './music/ChartView.vue'],
    ['src/client/components/LibraryGate.vue', '../music'],
  ])('%s may import %s', async (filePath, source) => {
    const code = `<script setup lang="ts">\nimport X from '${source}'\nconst y = X\n</script>\n`
    expect(await ruleIds(code, filePath)).not.toContain('app-local/music-entry-only')
  })

  it.each(["'@/music/theory/keys'", "'@tonaljs/chord'"])(
    'src/client rejects a lazy import of %s (PR Round 2)',
    async (source) => {
      const code = `export const load = () => import(${source})\n`
      expect(await ruleIds(code, 'src/client/lib/utils.ts')).toContain('app-local/music-entry-only')
    },
  )

  it.each(['`@/music/theory/keys`', '`@tonaljs/key`'])(
    'src/client rejects a template-literal lazy import of %s (PR Round 3)',
    async (source) => {
      const code = `export const load = () => import(${source})\n`
      expect(await ruleIds(code, 'src/client/lib/utils.ts')).toContain('app-local/music-entry-only')
    },
  )

  it('src/client may lazy-load the engine entry', async () => {
    const code = "export const load = () => import('@/music')\n"
    expect(await ruleIds(code, 'src/client/lib/utils.ts')).toEqual([])
  })
})

// The lists in lint/boundaries.ts, through the real config at real paths (rows that the tests
// above already cover at the same path are not repeated).
describe('lint/boundaries.ts lists at real paths', () => {
  it.each([
    "import { Hono } from 'hono'",
    "import { sql } from 'drizzle-orm'",
    "import { sqliteTable } from 'drizzle-orm/sqlite-core'",
    "import { ref } from 'vue'",
    "import Dexie from 'dexie'",
    "import { env } from 'cloudflare:workers'",
    "import { x } from '../client/db/records'",
    "import { x } from '@/db/records'",
    "import { x } from '../server/env'",
    "import { cva } from 'class-variance-authority'",
  ])('src/shared rejects `%s`', async (line) => {
    expect(await ruleIds(`${line}\n`, 'src/shared/ids.ts')).toContain('no-restricted-imports')
  })

  it.each(
    [
      "import { ref } from 'vue'",
      "import Dexie from 'dexie'",
      "import { readFile } from 'node:fs'",
      "import { x } from '../client/db/records'",
      "import { Miniflare } from 'miniflare'",
      "import { unstable_readConfig } from 'wrangler'",
      "import { defineConfig } from 'drizzle-kit'",
      "import * as Key from '@tonaljs/key'",
    ].flatMap((line) => [
      [line, 'src/server/app.ts'],
      [line, 'src/server/db/client.ts'],
    ]),
  )('src/server rejects `%s` everywhere: %s', async (line, filePath) => {
    expect(await ruleIds(`${line}\n`, filePath)).toContain('no-restricted-imports')
  })

  it('drizzle-orm/d1 is refused outside the data layer and allowed in it', async () => {
    const code = "import { drizzle } from 'drizzle-orm/d1'\nexport const x = drizzle\n"
    expect(await ruleIds(code, 'src/server/app.ts')).toContain('no-restricted-imports')
    expect(await ruleIds(code, 'src/server/db/client.ts')).toEqual([])
  })

  it.each([
    "import { Hono } from 'hono'",
    "import { routePath } from 'hono/route'",
    "import { jwtVerify } from 'jose'",
    "import { z } from 'zod'",
    "import { ERRORS } from '../../shared/errors'",
  ])('src/server allows `%s` outside the data layer', async (line) => {
    expect(await ruleIds(`${line}\n`, 'src/server/auth/middleware.ts')).not.toContain(
      'no-restricted-imports',
    )
  })

  it.each([
    "import { ref } from 'vue'",
    "import Dexie from 'dexie'",
    "import { defineStore } from 'pinia'",
    "import { t } from '@/copy/en'",
    "import { open } from '@/db/open'",
    "import { jsPDF } from 'jspdf'",
    "import { get } from '@tonaljs/scale'",
    "import { z } from 'zod'",
  ])('src/client/music rejects `%s`', async (line) => {
    expect(await ruleIds(`${line}\n`, 'src/client/music/theory/keys.ts')).toContain(
      'no-restricted-imports',
    )
  })

  it.each([
    "import * as Chord from '@tonaljs/chord'",
    "import { parseKey } from '../theory/keys'",
    "import type { MusicKey } from './types'",
  ])('src/client/music allows `%s`', async (line) => {
    expect(await ruleIds(`${line}\n`, 'src/client/music/theory/keys.ts')).not.toContain(
      'no-restricted-imports',
    )
  })

  it('the rest of src/client allows the engine entry', async () => {
    const code = "import { parseChart } from '@/music'\nexport const x = parseChart\n"
    expect(await ruleIds(code, 'src/client/lib/utils.ts')).not.toContain('no-restricted-imports')
  })
})
