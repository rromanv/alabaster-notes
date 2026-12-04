import { createHash } from 'node:crypto'
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { DEFAULT_PATHS } from '../../../scripts/check-deploy-config'
import { checkMigrationDrift, NO_CHANGES } from '../../../scripts/check-migrations'

const root = DEFAULT_PATHS.root
const migrationsDir = join(root, 'drizzle')
const schema = readFileSync(join(root, 'src/server/db/schema.ts'), 'utf8')

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

describe('committed migrations are forward-only (PLAN.md §8)', () => {
  const recorded = JSON.parse(
    readFileSync(join(root, 'tests/fixtures/d1/migration-hashes.json'), 'utf8'),
  ) as Record<string, string>
  const files = readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.sql'))
    .sort()

  it('records a hash for every migration and no hash without a migration', () => {
    expect(files).toEqual(Object.keys(recorded).sort())
  })

  it.each(files)('%s is unchanged since it was committed', (file) => {
    expect(sha256(join(migrationsDir, file))).toBe(recorded[file])
  })

  it('agrees with drizzle-kit’s journal', () => {
    const journal = JSON.parse(readFileSync(join(migrationsDir, 'meta/_journal.json'), 'utf8')) as {
      entries: { tag: string }[]
    }
    expect(journal.entries.map((entry) => `${entry.tag}.sql`)).toEqual(files)
  })
})

describe('schema drift check (scripts/check-migrations.ts)', () => {
  it('passes for the committed schema (positive control)', () => {
    const result = checkMigrationDrift({ root })
    expect(result.output).toContain(NO_CHANGES)
    expect(result.ok, result.output).toBe(true)
  })

  it('fails for an added column', () => {
    const result = checkMigrationDrift({
      root,
      schemaSource: schema.replace(
        "    name: text('name').notNull(),",
        "    name: text('name').notNull(),\n    color: text('color'),",
      ),
    })
    expect(result.ok).toBe(false)
    expect(result.changedFiles.length).toBeGreaterThan(0)
  })

  it('fails for a renamed column (drizzle-kit needs a prompt and may still exit 0)', () => {
    const renamed = schema.replace(
      "    name: text('name').notNull(),",
      "    title: text('title').notNull(),",
    )
    expect(renamed).not.toBe(schema)
    const result = checkMigrationDrift({ root, schemaSource: renamed })
    expect(result.ok).toBe(false)
  })

  it('fails for a corrupted snapshot', () => {
    const result = checkMigrationDrift({
      root,
      prepare: (dir) => {
        writeFileSync(join(dir, 'meta/0000_snapshot.json'), '{ "broken": ')
      },
    })
    expect(result.ok).toBe(false)
  })
})
