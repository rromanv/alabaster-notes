import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import {
  musicBoundary,
  musicConsumerRules,
  restrictImports,
  serverBoundary,
  serverOutsideDataBoundary,
  sharedBoundary,
  type ImportBoundary,
} from '../../../lint/boundaries.ts'

/** Lints a snippet with exactly the import rules eslint.config.ts applies (PLAN.md §2). */
function violations(code: string, boundary: ImportBoundary): number {
  const linter = new Linter({ configType: 'flat' })
  return linter.verify(
    code,
    [
      {
        files: ['**/*.ts'],
        languageOptions: { parser: tseslint.parser },
        rules: { 'no-restricted-imports': restrictImports(boundary) },
      },
    ],
    'fixture.ts',
  ).length
}

describe('src/shared stays runtime-neutral', () => {
  it.each([
    "import { Hono } from 'hono'",
    "import { jwtVerify } from 'jose'",
    "import { sql } from 'drizzle-orm'",
    "import { sqliteTable } from 'drizzle-orm/sqlite-core'",
    "import { ref } from 'vue'",
    "import Dexie from 'dexie'",
    "import { readFile } from 'node:fs'",
    "import { env } from 'cloudflare:workers'",
    "import { x } from '../client/db/records'",
    "import { x } from '@/db/records'",
    "import { x } from '../server/env'",
    "import { Miniflare } from 'miniflare'",
    "import { cva } from 'class-variance-authority'",
    "import { ChevronLeft } from '@lucide/vue'",
  ])('rejects `%s`', (code) => {
    expect(violations(code, sharedBoundary)).toBeGreaterThan(0)
  })

  it.each(["import { z } from 'zod'", "import { IdSchema } from '../ids'"])(
    'allows `%s`',
    (code) => {
      expect(violations(code, sharedBoundary)).toBe(0)
    },
  )
})

describe('src/server boundaries', () => {
  it.each([
    "import { ref } from 'vue'",
    "import Dexie from 'dexie'",
    "import { readFile } from 'node:fs'",
    "import { x } from '../client/db/records'",
    "import { Miniflare } from 'miniflare'",
    "import { unstable_readConfig } from 'wrangler'",
    "import { defineConfig } from 'drizzle-kit'",
  ])('rejects `%s` everywhere in src/server', (code) => {
    expect(violations(code, serverBoundary)).toBe(1)
  })

  it.each(["import { sql } from 'drizzle-orm'", "import { drizzle } from 'drizzle-orm/d1'"])(
    'keeps `%s` to the data layer',
    (code) => {
      expect(violations(code, serverOutsideDataBoundary)).toBe(1)
      expect(violations(code, serverBoundary)).toBe(0)
    },
  )

  it.each([
    "import { Hono } from 'hono'",
    "import { routePath } from 'hono/route'",
    "import { jwtVerify } from 'jose'",
    "import { z } from 'zod'",
    "import { ERRORS } from '../../shared/errors'",
  ])('allows `%s`', (code) => {
    expect(violations(code, serverOutsideDataBoundary)).toBe(0)
  })
})

describe('the music engine stays inside src/client/music (B1 PLAN.md §9)', () => {
  it.each([
    "import { ref } from 'vue'",
    "import Dexie from 'dexie'",
    "import { defineStore } from 'pinia'",
    "import { t } from '@/copy/en'",
    "import { open } from '@/db/open'",
    "import { jsPDF } from 'jspdf'",
    "import { PdfFormatter } from 'chordsheetjs/pdf'",
    "import { get } from '@tonaljs/scale'",
    "import { z } from 'zod'",
  ])('src/client/music rejects `%s`', (code) => {
    expect(violations(code, musicBoundary)).toBeGreaterThan(0)
  })

  it.each([
    "import { ChordProParser } from 'chordsheetjs'",
    "import * as Note from '@tonaljs/note'",
    "import * as Chord from '@tonaljs/chord'",
    "import { parseKey } from '../theory/keys'",
    "import type { MusicKey } from './types'",
  ])('src/client/music allows `%s`', (code) => {
    expect(violations(code, musicBoundary)).toBe(0)
  })

  it.each([
    "import { ChordProParser } from 'chordsheetjs'",
    "import * as Note from '@tonaljs/note'",
    "import { parseChart } from '@/music/parse/parse-chart'",
    "import { parseChart } from '../music/parse/parse-chart'",
    "import { parseChart } from '../../music/parse/parse-chart'",
  ])('the rest of src/client rejects `%s`', (code) => {
    expect(violations(code, musicConsumerRules)).toBeGreaterThan(0)
  })

  it.each(["import { parseChart } from '@/music'", "import { x } from '../musician'"])(
    'the rest of src/client allows `%s`',
    (code) => {
      expect(violations(code, musicConsumerRules)).toBe(0)
    },
  )

  it.each(["import { ChordProParser } from 'chordsheetjs'", "import * as Key from '@tonaljs/key'"])(
    'src/server rejects `%s`',
    (code) => {
      expect(violations(code, serverBoundary)).toBe(1)
    },
  )
})
