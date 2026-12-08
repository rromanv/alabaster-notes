import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Linter } from 'eslint'
import tseslint from 'typescript-eslint'
import { describe, expect, it } from 'vitest'

import { ban, restrictedSyntax, type BanName } from '../../../lint/restrictions.ts'

const ROOT = fileURLToPath(new URL('../../../', import.meta.url))

/** Lints a snippet with exactly the selectors eslint.config.ts uses for src/client. */
function violations(code: string, ...allowed: BanName[]): string[] {
  const linter = new Linter({ configType: 'flat' })
  return linter
    .verify(
      code,
      [
        {
          files: ['**/*.ts'],
          languageOptions: { parser: tseslint.parser },
          rules: { 'no-restricted-syntax': restrictedSyntax(...allowed) },
        },
      ],
      'fixture.ts',
    )
    .map((message) => message.message)
}

describe('A8 and A5 syntax bans (lint/restrictions.ts)', () => {
  it.each<[BanName, string]>([
    ['skipWaiting', 'void self.skipWaiting()'],
    ['skipWaiting', "void self['skipWaiting']()"],
    ['skipWaiting', "const name = 'skipWaiting'"],
    ['controllerLifecycle', 'controller.install(event)'],
    ['controllerLifecycle', "controller['install'](event)"],
    ['controllerLifecycle', "controller['activate'](event)"],
    ['workboxLifecycle', 'precacheAndRoute([])'],
    ['workboxLifecycle', "workbox['precache']([])"],
    ['workboxLifecycle', 'const strategy = PrecacheStrategy'],
    ['deleteDatabase', "indexedDB.deleteDatabase('x')"],
    ['deleteDatabase', "indexedDB['deleteDatabase']('x')"],
    ['dexieDelete', 'void db.delete()'],
    ['dexieDelete', "void db['delete']()"],
    ['dexieStaticDelete', "void Dexie.delete('x')"],
    ['dexieStaticDelete', "void Dexie['delete']('x')"],
    ['reload', 'location.reload()'],
    ['reload', "window.location['reload']()"],
    ['newDexie', "new Dexie('x')"],
    ['createMode', "const mode = 'create-or-open'"],
    ['testCreationCapability', 'const capability = TEST_LIBRARY_CREATION'],
    ['swRegister', "void navigator.serviceWorker.register('/sw.js')"],
    ['swRegister', "void container.register('/sw.js')"],
    ['bootstrapCreationCapability', 'const capability = BOOTSTRAP_LIBRARY_CREATION'],
    ['identityHeader', "headers.set('X-Test-Identity', 'alice')"],
    ['identityHeader', 'const name = `cf-access-jwt-assertion`'],
    ['identityHeader', "const h = { 'Cf-Access-Authenticated-User-Email': e }"],
    ['fetchCall', "void fetch('/api/me')"],
    ['fetchCall', "void window.fetch('/api/me')"],
    ['fetchCall', "void globalThis['fetch']('/api/me')"],
    ['fetchCall', "void self.fetch('/api/me')"],
    ['editorContent', "editor.commands.setContent('<p>x</p>')"],
    ['editorContent', "editor.chain().insertContent('<b>x</b>').run()"],
    ['editorContent', "editor.commands['insertContentAt'](0, '<i>x</i>')"],
    ['editorContent', "const editor = new Editor({ content: '<p>x</p>' })"],
  ])('%s catches `%s`', (name, code) => {
    expect(violations(code)).toContain(ban[name].message)
    // The module allowed to use it is not flagged for that ban.
    expect(violations(code, name)).not.toContain(ban[name].message)
  })

  it.each([
    'await cache.match(key, { ignoreVary: true })',
    'await cache.delete(key)',
    "controller.getCacheKeyForURL('/')",
    'await installBuild(options)',
    'db.close({ disableAutoOpen: true })',
    "const mode = 'open-existing'",
    'registration.update()',
    "const header = 'X-Request-Id'",
    'const fetched = cache.fetched',
  ])('allows `%s`', (code) => {
    expect(violations(code)).toEqual([])
  })

  it('exempts deleteDatabase exclusively in src/client/db/delete-library.ts (C2 AUTH-06)', () => {
    const config = readFileSync(join(ROOT, 'eslint.config.ts'), 'utf8')
    const matches = [...config.matchAll(/restrictedSyntax\(([^)]*deleteDatabase[^)]*)\)/g)]
    expect(matches).toHaveLength(1)
    expect(config).toMatch(
      /files:\s*\['src\/client\/db\/delete-library\.ts'\][\s\S]{0,120}restrictedSyntax\('deleteDatabase'\)/,
    )
  })
})
