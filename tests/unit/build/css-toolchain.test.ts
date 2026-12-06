import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import tailwindcss from '@tailwindcss/vite'
import { build, type Rolldown } from 'vite'
import { afterAll, describe, expect, it } from 'vitest'

import { readCssImports } from '../../../scripts/notices'

/**
 * The stylesheet check against the pinned toolchain (B1.1 PLAN.md §12 AM1, PR Round 5): every
 * package whose CSS the build emits must be one `readCssImports` finds, for each import form. It
 * may find more (an import the build leaves as written), which only fails the build: safe.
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
// `exports` as a string, whose stylesheet imports another package.
write('node_modules/pkg-string/package.json', manifest('pkg-string', { exports: './dist/style.css' }))
write('node_modules/pkg-string/dist/style.css', '@import "pkg-deep";\n.marker-pkg-string{color:red}\n')
write('node_modules/pkg-deep/package.json', manifest('pkg-deep', { style: 'index.css' }))
write('node_modules/pkg-deep/index.css', '.marker-pkg-deep{color:red}\n')
// Two wildcard patterns; the more specific one wins.
write(
  'node_modules/pkg-star/package.json',
  manifest('pkg-star', { exports: { './*': './legacy/*', './themes/*': './active/*' } }),
)
write('node_modules/pkg-star/legacy/themes/dark.css', '.marker-pkg-star-legacy{color:red}\n')
write('node_modules/pkg-star/active/dark.css', '@import "pkg-deep";\n.marker-pkg-star{color:red}\n')

/** The `pkg-*` names whose markers the build emitted for `css`. */
async function emitted(css: string): Promise<string[]> {
  write('src/main.css', css)
  const result = await build({
    root,
    configFile: false,
    logLevel: 'silent',
    cacheDir: join(root, 'cache'),
    plugins: [tailwindcss()],
    build: { write: false },
  })
  const outputs = (Array.isArray(result) ? result : [result]) as Rolldown.RolldownOutput[]
  const text = outputs
    .flatMap((output) => output.output)
    .filter((chunk) => chunk.fileName.endsWith('.css'))
    .map((chunk) => (chunk.type === 'asset' ? String(chunk.source) : ''))
    .join('\n')
  const names = [...text.matchAll(/\.marker-(pkg-[a-z]+)\{/g)].map((match) => match[1] ?? '')
  return [...new Set(names)].sort()
}

function found(): string[] {
  const { cssPackages, unresolvedCss } = readCssImports(['src/main.css'], root)
  expect(unresolvedCss).toEqual([])
  return [...cssPackages.keys()].map((id) => id.replace(/@[^@]*$/, '')).sort()
}

describe('stylesheet imports on the pinned toolchain', () => {
  it.each([
    ['a quoted import', '@import "pkg-deep";'],
    ['no space after @import', '@import"pkg-deep";'],
    ['url() without quotes', '@import url(pkg-deep);'],
    ['a relative path into node_modules', '@import "../node_modules/pkg-deep/index.css";'],
    ['a commented-out import beside a real one', '/* @import "pkg-string"; */\n@import "pkg-deep";'],
    ['a string exports entry with a nested import', '@import "pkg-string";'],
    ['the more specific wildcard', '@import "pkg-star/themes/dark.css";'],
  ])('finds every package the build emits: %s', async (_label, css) => {
    const shipped = await emitted(css)
    expect(shipped.length).toBeGreaterThan(0)
    expect(found()).toEqual(expect.arrayContaining(shipped))
  })
})
