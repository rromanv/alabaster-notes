import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'

import tailwindcss from '@tailwindcss/vite'
import { build, type Plugin, type Rolldown } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'

import { recordWatchedFiles } from '../../../scripts/chunk-map'
import { addStylesheets, readCssImports } from '../../../scripts/notices'

/**
 * The stylesheet check against the pinned toolchain (B1.1 PLAN.md §12 AM1, PR Round 5): every
 * package whose CSS the build emits must be one the check finds. The check takes the stylesheets
 * the build read (recorded from `addWatchFile`, as the chunk map does) and adds what its own
 * resolver finds. It may find more than the build ships, which only fails the build: safe.
 */
const root = mkdtempSync(join(tmpdir(), 'css-toolchain-'))
afterAll(() => {
  rmSync(root, { recursive: true, force: true })
})

function write(path: string, text: string): void {
  mkdirSync(dirname(join(root, path)), { recursive: true })
  writeFileSync(join(root, path), text)
}

const manifest = (name: string, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({ name, version: '1.0.0', ...extra })

write('index.html', '<link rel="stylesheet" href="/src/main.css">')
write('node_modules/pkg-deep/package.json', manifest('pkg-deep', { style: 'index.css' }))
write('node_modules/pkg-deep/index.css', '.marker-pkg-deep{color:red}\n')
// `exports` as a string, whose stylesheet imports another package.
write('node_modules/pkg-string/package.json', manifest('pkg-string', { exports: './dist/style.css' }))
write('node_modules/pkg-string/dist/style.css', '@import "pkg-deep";\n.marker-pkg-string{color:red}\n')
// Two wildcard patterns with different prefixes; the more specific one wins.
write(
  'node_modules/pkg-star/package.json',
  manifest('pkg-star', { exports: { './*': './legacy/*', './themes/*': './active/*' } }),
)
write('node_modules/pkg-star/legacy/themes/dark.css', '.marker-pkg-star-legacy{color:red}\n')
write('node_modules/pkg-star/active/dark.css', '@import "pkg-deep";\n.marker-pkg-star{color:red}\n')
// Two wildcard patterns with the same prefix; the build picks the one with a suffix.
write(
  'node_modules/pkg-tie/package.json',
  manifest('pkg-tie', { exports: { './themes/*': './a/*', './themes/*.css': './b/*.css' } }),
)
write('node_modules/pkg-tie/a/dark.css', '.marker-pkg-tie-a{color:red}\n')
write('node_modules/pkg-tie/b/dark.css', '@import "pkg-deep";\n.marker-pkg-tie{color:red}\n')
// Conditions with `production` before `default`, and a `style` field the build ignores.
write(
  'node_modules/pkg-mode/package.json',
  manifest('pkg-mode', {
    style: 'style.css',
    exports: { production: './prod.css', default: './fallback.css' },
  }),
)
write('node_modules/pkg-mode/prod.css', '@import "pkg-deep";\n.marker-pkg-mode{color:red}\n')
write('node_modules/pkg-mode/fallback.css', '.marker-pkg-mode-fallback{color:red}\n')
write('node_modules/pkg-mode/style.css', '.marker-pkg-mode-style{color:red}\n')

/** A plugin that records the stylesheets the build read, as the chunk map plugin does. */
function recorder(seen: Set<string>): Plugin {
  return {
    name: 'test:record-stylesheets',
    configResolved(config) {
      recordWatchedFiles(config, (file) => seen.add(file))
    },
  }
}

/** The `pkg-*` names whose markers the build emitted for `css`, and the stylesheets it read. */
async function emitted(css: string): Promise<{ shipped: string[]; read: string[] }> {
  write('src/main.css', css)
  const seen = new Set<string>()
  // As `pnpm build`: Tailwind picks `exports` conditions from NODE_ENV, which vitest sets to test.
  const environment = process.env.NODE_ENV
  process.env.NODE_ENV = 'production'
  const result = await build({
    root,
    configFile: false,
    // As the real build: production, so `production` export conditions apply.
    mode: 'production',
    logLevel: 'silent',
    cacheDir: join(root, 'cache'),
    plugins: [tailwindcss(), recorder(seen)],
    build: { write: false },
  }).finally(() => {
    process.env.NODE_ENV = environment
  })
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[]
  const text = outputs
    .flatMap((output) => output.output)
    .filter((chunk) => chunk.fileName.endsWith('.css'))
    .map((chunk) => (chunk.type === 'asset' ? String(chunk.source) : ''))
    .join('\n')
  // A marker is a whole class name, before `{`, `,` or whitespace (the build may join selectors).
  const names = [...text.matchAll(/\.marker-(pkg-[a-z]+)(?=[\s,{])/g)].map((match) => match[1] ?? '')
  const read = [...seen]
    .filter((file) => file.endsWith('.css'))
    .map((file) => relative(root, file).split(sep).join('/'))
  return { shipped: [...new Set(names)].sort(), read }
}

function found(read: readonly string[]): string[] {
  const { cssPackages, cssPackageFiles, unresolvedCss } = readCssImports(['src/main.css'], root)
  addStylesheets(read, cssPackages, cssPackageFiles, root)
  expect(unresolvedCss).toEqual([])
  return [...cssPackages.keys()].map((id) => id.replace(/@[^@]*$/, '')).sort()
}

describe('stylesheet imports on the pinned toolchain', () => {
  it.each([
    ['a quoted import', '@import "pkg-deep";', ['pkg-deep']],
    ['no space after @import', '@import"pkg-deep";', ['pkg-deep']],
    ['url() without quotes', '@import url(pkg-deep);', ['pkg-deep']],
    ['a relative path into node_modules', '@import "../node_modules/pkg-deep/index.css";', ['pkg-deep']],
    ['a commented-out import beside a real one', '/* @import "pkg-string"; */\n@import "pkg-deep";', ['pkg-deep']],
    ['a string exports entry with a nested import', '@import "pkg-string";', ['pkg-deep', 'pkg-string']],
    ['the more specific wildcard prefix', '@import "pkg-star/themes/dark.css";', ['pkg-deep', 'pkg-star']],
    ['a wildcard tie broken by its suffix', '@import "pkg-tie/themes/dark.css";', ['pkg-deep', 'pkg-tie']],
    ['a production condition before default', '@import "pkg-mode";', ['pkg-deep', 'pkg-mode']],
  ])('finds every package the build emits: %s', async (_label, css, expected) => {
    const { shipped, read } = await emitted(css)
    expect(shipped).toEqual(expected)
    expect(found(read)).toEqual(expect.arrayContaining(shipped))
  })
})
