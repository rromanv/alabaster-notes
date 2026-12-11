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

/** Lints each line together in one `lintText` call and asserts every line triggers `rule`. */
async function expectEveryLineTriggers(
  lines: readonly string[],
  filePath: string,
  rule: string,
  wrapVue = false,
): Promise<void> {
  const offset = wrapVue ? 1 : 0
  const body = lines.join('\n')
  const code = wrapVue ? `<script setup lang="ts">\n${body}\n</script>\n` : `${body}\n`
  const [result] = await eslint.lintText(code, { filePath })
  const byLine = new Map<number, string[]>()
  for (const message of result?.messages ?? []) {
    const list = byLine.get(message.line) ?? []
    list.push(message.ruleId ?? 'fatal')
    byLine.set(message.line, list)
  }
  lines.forEach((line, index) => {
    expect(byLine.get(index + 1 + offset) ?? [], `${filePath}: ${line}`).toContain(rule)
  })
}

describe('eslint.config.ts boundaries at real paths', { timeout: 20_000 }, () => {
  it('the bootstrap Worker is covered by the server rules', async () => {
    const code = [
      "import { ref } from 'vue'",
      "import { readFileSync } from 'node:fs'",
      "console.log('hi')",
      'export const x = [ref, readFileSync]',
    ].join('\n')
    const [result] = await eslint.lintText(`${code}\n`, {
      filePath: 'src/server/bootstrap/index.ts',
    })
    const byLine = new Map<number, string[]>()
    for (const m of result?.messages ?? []) {
      byLine.set(m.line, [...(byLine.get(m.line) ?? []), m.ruleId ?? 'fatal'])
    }
    expect(byLine.get(1)).toContain('no-restricted-imports')
    expect(byLine.get(2)).toContain('no-restricted-imports')
    expect(byLine.get(3)).toContain('no-console')
  })

  it('src/client rejects server-only dependencies', async () => {
    await expectEveryLineTriggers(
      ['jose', 'miniflare', 'hono', 'drizzle-orm'].map(
        (name, i) => `import * as dep${i} from '${name}'`,
      ),
      'src/client/lib/utils.ts',
      'no-restricted-imports',
    )
  })

  it('src/shared rejects runtime-specific dependencies and relative escapes', async () => {
    await expectEveryLineTriggers(
      [
        "import * as d0 from 'miniflare'",
        "import * as d1 from 'reka-ui'",
        "import * as d2 from '@lucide/vue'",
        "import * as d3 from 'clsx'",
        "import * as d4 from 'node:fs'",
        "import * as d5 from 'jose'",
        "import { Hono } from 'hono'",
        "import { sql } from 'drizzle-orm'",
        "import { sqliteTable } from 'drizzle-orm/sqlite-core'",
        "import { ref } from 'vue'",
        "import Dexie from 'dexie'",
        "import { env } from 'cloudflare:workers'",
        "import { x as c1 } from '../client/db/records'",
        "import { x as c2 } from '@/db/records'",
        "import { x as s1 } from '../server/env'",
        "import { cva } from 'class-variance-authority'",
      ],
      'src/shared/ids.ts',
      'no-restricted-imports',
    )
    await expectEveryLineTriggers(
      [
        "import { buildSql } from '../../scripts/user-admin'",
        "import { x } from '../server/env'",
        "import { x as p } from '../../tests/worker/support/paths'",
        "export * from '../../scripts/user-admin'",
      ],
      'src/shared/ids.ts',
      'app-local/shared-relative-imports',
    )
  })

  it('refuses dynamic imports in shared, server, and music layers', async () => {
    await expectEveryLineTriggers(
      [
        "export const l1 = () => import('hono')",
        "export const l2 = () => import('zod')",
        "export const l3 = () => import('./errors')",
      ],
      'src/shared/ids.ts',
      'app-local/no-dynamic-import',
    )
    for (const [filePath, name] of [
      ['src/server/app.ts', 'vue'],
      ['src/server/bootstrap/index.ts', 'node:fs'],
      ['src/server/routes/me.ts', 'drizzle-orm'],
      ['src/client/music/theory/keys.ts', '@tonaljs/note'],
    ] as const) {
      expect(await ruleIds(`export const load = () => import('${name}')\n`, filePath)).toContain(
        'app-local/no-dynamic-import',
      )
    }
  })

  it('editor libraries stay in the editor (B3 PLAN.md §12)', async () => {
    const libs = [
      '@tiptap/core',
      '@tiptap/pm/state',
      '@codemirror/view',
      '@lezer/common',
      'prosemirror-model',
    ]
    const lines = libs.map((name, i) => `import * as dep${i} from '${name}'`)
    await expectEveryLineTriggers(lines, 'src/client/library/messages.ts', 'no-restricted-imports')
    expect(await ruleIds(`${lines.join('\n')}\n`, 'src/client/editor/visual/schema.ts')).not.toContain(
      'no-restricted-imports',
    )
  })

  it('builds a Tiptap editor only in visual/create.ts (B3 §18 AM12)', async () => {
    const code = "import { Editor } from '@tiptap/core'\nexport const e = new Editor({})\n"
    expect(await ruleIds(code, 'src/client/editor/visual/commands.ts')).toContain(
      'no-restricted-syntax',
    )
    expect(await ruleIds(code, 'src/client/editor/visual/create.ts')).not.toContain(
      'no-restricted-syntax',
    )
  })

  it('src/shared allows zod and its own modules', async () => {
    const code =
      "import { z } from 'zod'\nimport { IdSchema } from './ids'\nimport { IdSchema as Up } from '../ids'\nexport const x = [z, IdSchema, Up]\n"
    expect(await ruleIds(code, 'src/shared/api/me.ts')).toEqual([])
  })

  it('drizzle-orm is refused outside the data layer and allowed inside it', async () => {
    for (const filePath of [
      'src/server/app.ts',
      'src/server/auth/middleware.ts',
      'src/server/http/headers.ts',
    ]) {
      await expectEveryLineTriggers(
        ["import { sql } from 'drizzle-orm'", "import { drizzle } from 'drizzle-orm/d1'"],
        filePath,
        'no-restricted-imports',
      )
    }
    for (const filePath of [
      'src/server/routes/me.ts',
      'src/server/auth/resolve-user.ts',
      'src/server/db/client.ts',
    ]) {
      const code =
        "import { sql } from 'drizzle-orm'\nimport { drizzle } from 'drizzle-orm/d1'\nexport const x = [sql, drizzle]\n"
      expect(await ruleIds(code, filePath)).toEqual([])
    }
  })

  it('console is allowed only in src/server/log.ts', async () => {
    expect(await ruleIds("console.log('x')\n", 'src/server/log.ts')).not.toContain('no-console')
    expect(await ruleIds("console.log('x')\n", 'src/server/app.ts')).toContain('no-console')
  })

  it('src/server rejects client/node/test/music dependencies everywhere and allows server deps', async () => {
    const forbidden = [
      "import { ref } from 'vue'",
      "import Dexie from 'dexie'",
      "import { readFile } from 'node:fs'",
      "import { x } from '../client/db/records'",
      "import { Miniflare } from 'miniflare'",
      "import { unstable_readConfig } from 'wrangler'",
      "import { defineConfig } from 'drizzle-kit'",
      "import * as Key from '@tonaljs/key'",
    ]
    await expectEveryLineTriggers(forbidden, 'src/server/app.ts', 'no-restricted-imports')
    await expectEveryLineTriggers(forbidden, 'src/server/db/client.ts', 'no-restricted-imports')

    const allowed = [
      "import { Hono } from 'hono'",
      "import { routePath } from 'hono/route'",
      "import { jwtVerify } from 'jose'",
      "import { z } from 'zod'",
      "import { ERRORS } from '../../shared/errors'",
    ].join('\n')
    expect(await ruleIds(`${allowed}\n`, 'src/server/auth/middleware.ts')).not.toContain(
      'no-restricted-imports',
    )
  })

  it('src/client/music enforces its dependency and relative-import boundary', async () => {
    await expectEveryLineTriggers(
      [
        "import { ref } from 'vue'",
        "import Dexie from 'dexie'",
        "import { defineStore } from 'pinia'",
        "import { t } from '@/copy/en'",
        "import { open } from '@/db/open'",
        "import { jsPDF } from 'jspdf'",
        "import { get } from '@tonaljs/scale'",
        "import { z } from 'zod'",
      ],
      'src/client/music/theory/keys.ts',
      'no-restricted-imports',
    )
    await expectEveryLineTriggers(
      ["import { open } from '../../db/open'", "import { t } from '../../copy/en'"],
      'src/client/music/theory/keys.ts',
      'app-local/music-relative-imports',
    )
    expect(
      await ruleIds("export * from '../stores/account'\n", 'src/client/music/index.ts'),
    ).toContain('app-local/music-relative-imports')

    const allowed = [
      "import * as Note from '@tonaljs/note'",
      "import * as Chord from '@tonaljs/chord'",
      "import { toAscii } from './accidentals'",
      "import { parseKey } from '../theory/keys'",
      "import type { MusicKey } from './types'",
      'export const x = [Note, Chord, toAscii, parseKey] as unknown as MusicKey[]',
    ].join('\n')
    expect(await ruleIds(`${allowed}\n`, 'src/client/music/theory/keys.ts')).not.toContain(
      'no-restricted-imports',
    )
  })

  it('keeps the music libraries and deep imports out of client/server consumers', async () => {
    expect(
      await ruleIds(
        "<script setup lang=\"ts\">\nimport { parseChart } from '@/music/parse/parse-chart'\nconst x = parseChart\n</script>\n",
        'src/client/components/music/ChartView.vue',
      ),
    ).toContain('no-restricted-imports')
    expect(
      await ruleIds("import * as Note from '@tonaljs/note'\nexport const y = Note\n", 'src/client/db/open.ts'),
    ).toContain('no-restricted-imports')
    expect(
      await ruleIds("import * as Chord from '@tonaljs/chord'\nexport const y = Chord\n", 'src/server/app.ts'),
    ).toContain('no-restricted-imports')

    await expectEveryLineTriggers(
      [
        "import * as m1 from '../../music/parse/parse-chart'",
        "import * as m2 from '../.././music/parse/parse-chart'",
      ],
      'src/client/components/music/ChartView.vue',
      'app-local/music-entry-only',
      true,
    )
    expect(
      await ruleIds(
        "<script setup lang=\"ts\">\nimport * as m from '../music/theory/keys'\nconst x = m\n</script>\n",
        'src/client/components/LibraryGate.vue',
      ),
    ).toContain('app-local/music-entry-only')
    expect(
      await ruleIds("import * as m from './music/types'\nexport const x = m\n", 'src/client/main.ts'),
    ).toContain('app-local/music-entry-only')

    expect(
      await ruleIds(
        "<script setup lang=\"ts\">\nimport X from './ChartView.vue'\nconst y = X\n</script>\n",
        'src/client/components/music/PianoChordView.vue',
      ),
    ).not.toContain('app-local/music-entry-only')
    expect(
      await ruleIds(
        "<script setup lang=\"ts\">\nimport A from './music/ChartView.vue'\nimport B from '../music'\nconst y = [A, B]\n</script>\n",
        'src/client/components/LibraryGate.vue',
      ),
    ).not.toContain('app-local/music-entry-only')

    await expectEveryLineTriggers(
      [
        "export const l1 = () => import('@/music/theory/keys')",
        "export const l2 = () => import('@tonaljs/chord')",
        'export const l3 = () => import(`@/music/theory/keys`)',
        'export const l4 = () => import(`@tonaljs/key`)',
      ],
      'src/client/lib/utils.ts',
      'app-local/music-entry-only',
    )
    expect(
      await ruleIds(
        "import { parseChart } from '@/music'\nexport const load = () => import('@/music')\nexport const x = parseChart\n",
        'src/client/lib/utils.ts',
      ),
    ).toEqual([])
  })

  it('blocks direct @/copy/en and @/copy/es imports in runtime client code outside src/client/copy', async () => {
    await expectEveryLineTriggers(
      [
        "import { t } from '@/copy/en'",
        "import { t } from '@/copy/es'",
        "import { t } from '../copy/en'",
        "import { t } from '../../copy/es.ts'",
      ],
      'src/client/views/SettingsView.vue',
      'no-restricted-imports',
      true,
    )
    expect(
      await ruleIds(
        "import { t } from '@/copy/en'\nexport const x = t\n",
        'src/client/editor/export.ts',
      ),
    ).toContain('no-restricted-imports')
    expect(
      await ruleIds(
        "import { t } from '@/copy/en'\nexport const x = t\n",
        'src/client/db/library/preferences.ts',
      ),
    ).toContain('no-restricted-imports')
    expect(
      await ruleIds(
        "import { t } from '@/copy'\nexport const x = t('nav.settings')\n",
        'src/client/lib/utils.ts',
      ),
    ).toEqual([])
    expect(
      await ruleIds(
        "import type { CopyKey } from './en.ts'\nexport type K = CopyKey\n",
        'src/client/copy/es.ts',
      ),
    ).toEqual([])
  })
})
