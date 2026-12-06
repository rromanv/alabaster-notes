import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import {
  checkCredits,
  checkEmitted,
  checkEntries,
  checkInventory,
  checkSingleVersions,
  cssImports,
  readCssImports,
  findChordSheetJS,
  licenseParts,
  type BuildFacts,
  type Entry,
} from '../../../scripts/notices'
import {
  ALLOWED_LICENSES,
  BUILD_OUTPUTS,
  COPIED,
  CSS_PACKAGES,
  HELPER_PACKAGES,
  HELPERS,
  PACKAGES,
  type Review,
} from '../../../scripts/provenance'

/** The §4.3 checks as pure functions, on hand-built builds (B1.1 PLAN.md §6.3). */
const ROOT = fileURLToPath(new URL('../../../', import.meta.url))
const MIT: Review = { license: 'MIT', embeds: [] }

function facts(overrides: Partial<BuildFacts> = {}): BuildFacts {
  return {
    packages: new Map([
      ['dexie@4.4.7', { dir: '/x/dexie', files: ['dist/dexie.js'] }],
      ['zod@4.6.7', { dir: '/x/zod', files: ['v4/core/core.js'] }],
    ]),
    cssPackages: new Map([['tailwindcss@4.3.5', '/x/tailwindcss']]),
    injected: new Set(['vite/preload-helper.js']),
    chunkFiles: new Set(['assets/index-a.js', 'sw.js']),
    cssModules: new Set(['src/client/styles/main.css']),
    cssFiles: new Set(['assets/index-b.css']),
    unresolvedCss: [],
    cssPackageFiles: new Map([['tailwindcss@4.3.5', ['index.css']]]),
    ...overrides,
  }
}

const inventory = {
  packages: { 'dexie@4.4.7': { license: 'Apache-2.0', embeds: [] }, 'zod@4.6.7': MIT },
  cssPackages: { 'tailwindcss@4.3.5': MIT },
  helpers: { 'vite/preload-helper.js': 'vite' },
  helperPackages: { 'vite@8.4.0': {} },
}

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: 'pkg@1.0.0',
    name: 'pkg',
    version: '1.0.0',
    license: 'MIT',
    texts: [{ file: 'LICENSE', text: 'MIT License' }],
    declared: 'MIT',
    reviewedDeclared: undefined,
    ...overrides,
  }
}

describe('the provenance inventory (B1.1 PLAN.md §4.2, §4.3)', () => {
  it('passes a build it fully accounts for', () => {
    expect(checkInventory(facts(), inventory)).toEqual([])
  })

  it('fails on a bundled package with no entry, and on an entry the build no longer ships', () => {
    const build = facts({
      packages: new Map([['dexie@4.4.7', { dir: '/x/dexie', files: ['dist/dexie.js'] }]]),
    })
    expect(checkInventory(build, { ...inventory, packages: { ...inventory.packages, 'left@1.0.0': MIT } })).toEqual([
      'zod@4.6.7 is in scripts/provenance.ts but not in the build.',
      'left@1.0.0 is in scripts/provenance.ts but not in the build.',
    ])
    const extra = facts({
      packages: new Map([
        ...facts().packages,
        ['new-pkg@2.0.0', { dir: '/x/new-pkg', files: ['index.js'] }],
      ]),
    })
    expect(checkInventory(extra, inventory)).toEqual([
      'new-pkg@2.0.0 is bundled but has no entry in scripts/provenance.ts.',
    ])
  })

  it('fails when a version changes, until it is reviewed again', () => {
    const build = facts({
      packages: new Map([
        ['dexie@4.5.0', { dir: '/x/dexie', files: ['dist/dexie.js'] }],
        ['zod@4.6.7', { dir: '/x/zod', files: ['v4/core/core.js'] }],
      ]),
    })
    expect(checkInventory(build, inventory)).toEqual([
      'dexie@4.5.0 is bundled but has no entry in scripts/provenance.ts.',
      'dexie@4.4.7 is in scripts/provenance.ts but not in the build.',
    ])
  })

  it('checks the packages stylesheets import', () => {
    const build = facts({ cssPackages: new Map([['tw-animate-css@1.4.0', '/x/tw']]) })
    expect(checkInventory(build, inventory)).toEqual([
      'A stylesheet imports tw-animate-css@1.4.0, which has no entry in scripts/provenance.ts.',
      'tailwindcss@4.3.5 is in scripts/provenance.ts but no stylesheet imports it.',
    ])
  })

  it('fails on an injected module it doesn’t know, and on a helper the build no longer injects', () => {
    const build = facts({ injected: new Set(['rolldown/runtime.js']) })
    expect(checkInventory(build, inventory)).toEqual([
      'The build injects rolldown/runtime.js, which has no entry in scripts/provenance.ts.',
      'vite/preload-helper.js is in scripts/provenance.ts but not in the build.',
      'vite@8.4.0 is in scripts/provenance.ts but no helper uses it.',
    ])
    const noPackage = { ...inventory, helperPackages: {} }
    expect(checkInventory(facts(), noPackage)).toEqual([
      'The helper package vite has no entry in scripts/provenance.ts.',
    ])
    const unused = { ...inventory, helperPackages: { ...inventory.helperPackages, 'rolldown@1.3.4': {} } }
    expect(checkInventory(facts(), unused)).toEqual([
      'rolldown@1.3.4 is in scripts/provenance.ts but no helper uses it.',
    ])
  })

  it('fails on a stylesheet import no installed package provides', () => {
    const build = facts({
      unresolvedCss: ['src/client/styles/main.css imports missing-css, which no installed package provides'],
    })
    expect(checkInventory(build, inventory)).toEqual([
      'src/client/styles/main.css imports missing-css, which no installed package provides.',
    ])
  })

  it('fails when a path marked for review starts shipping', () => {
    const packages = {
      ...inventory.packages,
      'zod@4.6.7': { ...MIT, unreviewed: [{ path: 'v4/agent', reason: 'other provenance' }] },
    }
    const build = facts({
      packages: new Map([
        ...facts().packages,
        ['zod@4.6.7', { dir: '/x/zod', files: ['v4/core/core.js', 'v4/agent/tools.js'] }],
      ]),
    })
    expect(checkInventory(build, { ...inventory, packages })).toEqual([
      'zod@4.6.7 now bundles v4/agent, which needs a new review: other provenance.',
    ])
  })

  it('reads the packages a stylesheet imports, without their subpaths', () => {
    expect(
      cssImports(
        "@import 'tailwindcss';\n@import \"@scope/pkg/sub.css\";\n@import './local.css';\n@import url('https://x.example/a.css');\n@import url(\"tw-animate-css\");",
      ),
    ).toEqual(['tailwindcss', '@scope/pkg', 'tw-animate-css'])
  })
})

describe('license checks (B1.1 PLAN.md §4.3)', () => {
  it('passes allowed licenses with their texts', () => {
    expect(checkEntries([entry(), entry({ id: 'b@1', license: 'Apache-2.0', declared: 'Apache-2.0' })])).toEqual([])
  })

  it('fails a GPL entry', () => {
    expect(checkEntries([entry({ license: 'GPL-2.0-only', declared: 'GPL-2.0-only' })])).toEqual([
      "pkg@1.0.0 is licensed GPL-2.0-only, which AGENTS.md doesn't allow.",
    ])
  })

  it('needs a reviewed choice for an OR license', () => {
    const declared = '(MIT OR GPL-3.0-or-later)'
    expect(checkEntries([entry({ declared })])).toEqual([
      'pkg@1.0.0 is licensed (MIT OR GPL-3.0-or-later): record the reviewed choice.',
    ])
    expect(checkEntries([entry({ declared, reviewedDeclared: declared })])).toEqual([])
    expect(
      checkEntries([entry({ declared, reviewedDeclared: declared, license: 'BSD-2-Clause' })]),
    ).toEqual(["pkg@1.0.0: BSD-2-Clause isn't one of (MIT OR GPL-3.0-or-later)."])
  })

  it('needs a text for every part of an AND license', () => {
    const license = 'MIT AND Zlib'
    expect(checkEntries([entry({ license, declared: '(MIT AND Zlib)' })])).toEqual([
      'pkg@1.0.0 is licensed MIT AND Zlib but ships 1 text(s).',
    ])
    const texts = [
      { file: 'LICENSE', text: 'MIT' },
      { file: 'lib/zlib/README', text: 'zlib' },
    ]
    expect(checkEntries([entry({ license, declared: '(MIT AND Zlib)', texts })])).toEqual([])
  })

  it('fails a package with no license text, or a shown license it doesn’t declare', () => {
    expect(checkEntries([entry({ texts: [] })])).toEqual(['pkg@1.0.0 has no license text.'])
    expect(checkEntries([entry({ texts: [{ file: 'LICENSE', text: '  ' }] })])).toEqual([
      'pkg@1.0.0 has no license text.',
    ])
    expect(checkEntries([entry({ declared: 'ISC' })])).toEqual([
      'pkg@1.0.0 declares ISC but is shown as MIT.',
    ])
  })

  it('reads license expressions', () => {
    expect(licenseParts('(MIT OR GPL-3.0-or-later)')).toEqual({
      operator: 'OR',
      parts: ['MIT', 'GPL-3.0-or-later'],
    })
    expect(licenseParts('MIT AND Zlib')).toEqual({ operator: 'AND', parts: ['MIT', 'Zlib'] })
    expect(licenseParts('MIT')).toEqual({ operator: null, parts: ['MIT'] })
  })
})

describe('emitted files (§12 AM1)', () => {
  const publicFiles = new Map([
    ['robots.txt', 'r'],
    ['icon.svg', 'i'],
  ])
  const today = [
    'assets/index-a.js',
    'assets/index-b.css',
    'icon.svg',
    'index.html',
    'manifest.webmanifest',
    'robots.txt',
    'sw.js',
  ]
  const hashes = new Map(today.map((file) => [file, publicFiles.get(file) ?? 'x']))

  it('passes today’s outputs', () => {
    expect(checkEmitted(today, facts(), publicFiles, hashes, BUILD_OUTPUTS)).toEqual([])
  })

  it('fails an unlisted file under assets/, and a changed copy of public/', () => {
    const files = [...today, 'assets/font-a.woff2']
    const changed = new Map([...hashes, ['robots.txt', 'other']])
    expect(checkEmitted(files, facts(), publicFiles, changed, BUILD_OUTPUTS)).toEqual([
      'robots.txt differs from public/robots.txt.',
      "assets/font-a.woff2 isn't accounted for: list its source in scripts/provenance.ts.",
    ])
  })

  it('fails CSS built from an unreviewed module, or that no chunk built', () => {
    const build = facts({ cssModules: new Set(['vendor/theme.css']) })
    expect(checkEmitted(today, build, publicFiles, hashes, BUILD_OUTPUTS)).toEqual([
      "assets/index-b.css isn't accounted for: list its source in scripts/provenance.ts.",
    ])
    const stray = [...today, 'assets/third-party.css']
    expect(checkEmitted(stray, facts(), publicFiles, hashes, BUILD_OUTPUTS)).toEqual([
      "assets/third-party.css isn't accounted for: list its source in scripts/provenance.ts.",
    ])
  })
})

describe('no trace of ChordSheetJS (§4.3, §12 AM15)', () => {
  it('finds it in the lockfile or the output, in any case', () => {
    expect(
      findChordSheetJS([
        { name: 'pnpm-lock.yaml', text: '  chordsheetjs@18.0.0:' },
        { name: 'dist/assets/a.js', text: 'new ChordSheetJS.Parser()' },
        { name: 'dist/sw.js', text: 'clean' },
      ]),
    ).toEqual(['pnpm-lock.yaml mentions ChordSheetJS.', 'dist/assets/a.js mentions ChordSheetJS.'])
  })
})

describe('stylesheet imports (§12 AM1, PR Round 2)', () => {
  it('follows relative imports and package stylesheets to every package they reach', () => {
    const root = mkdtempSync(join(process.env.TMPDIR ?? ROOT, 'css-'))
    try {
      const write = (path: string, text: string): void => {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), text)
      }
      write('src/main.css', "@import './nested/more.css';\n@import 'sub-pkg/extra/styles.css';\n")
      write('node_modules/sub-pkg/package.json', '{"name":"sub-pkg","version":"3.0.0"}')
      write('node_modules/sub-pkg/index.css', 'a{}\n')
      write('node_modules/sub-pkg/extra/styles.css', "@import 'deep-pkg';\n")
      write('node_modules/deep-pkg/package.json', '{"name":"deep-pkg","version":"4.0.0"}')
      write('node_modules/deep-pkg/index.css', '/* Copyright (c) 2020 Deep */\n')
      write('src/nested/more.css', "@import 'theme-pkg';\n@import './missing.css';\n")
      write('node_modules/theme-pkg/package.json', '{"name":"theme-pkg","version":"1.0.0","style":"theme.css"}')
      write('node_modules/theme-pkg/theme.css', "@import 'base-pkg';\n")
      write('node_modules/base-pkg/package.json', '{"name":"base-pkg","version":"2.0.0"}')
      write('node_modules/base-pkg/index.css', 'a{}\n')
      const { cssPackages, cssPackageFiles, unresolvedCss } = readCssImports(['src/main.css'], root)
      // A subpath import is followed to that file, not the package's own stylesheet.
      expect([...cssPackages.keys()].sort()).toEqual([
        'base-pkg@2.0.0',
        'deep-pkg@4.0.0',
        'sub-pkg@3.0.0',
        'theme-pkg@1.0.0',
      ])
      expect(cssPackageFiles.get('sub-pkg@3.0.0')).toEqual(['extra/styles.css'])
      expect(cssPackageFiles.get('deep-pkg@4.0.0')).toEqual(['index.css'])
      expect(unresolvedCss).toEqual(["src/nested/more.css imports src/nested/missing.css, which doesn't exist"])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('follows url() imports, relative paths into node_modules and wildcard exports (PR Round 4)', () => {
    const root = mkdtempSync(join(process.env.TMPDIR ?? ROOT, 'css-'))
    try {
      const write = (path: string, text: string): void => {
        mkdirSync(join(root, path, '..'), { recursive: true })
        writeFileSync(join(root, path), text)
      }
      write(
        'src/main.css',
        [
          '@import url(url-pkg);',
          '@import "../node_modules/path-pkg/index.css";',
          "@import 'star-pkg/themes/dark.css';",
          "@import url('https://example.com/remote.css');",
          '',
        ].join('\n'),
      )
      write('node_modules/url-pkg/package.json', '{"name":"url-pkg","version":"1.0.0"}')
      write('node_modules/url-pkg/index.css', 'a{}\n')
      write('node_modules/path-pkg/package.json', '{"name":"path-pkg","version":"2.0.0"}')
      write('node_modules/path-pkg/index.css', '/* Copyright (c) 2020 Path */\n')
      write(
        'node_modules/star-pkg/package.json',
        '{"name":"star-pkg","version":"3.0.0","exports":{"./themes/*":{"style":"./dist/themes/*"}}}',
      )
      write('node_modules/star-pkg/dist/themes/dark.css', 'b{}\n')
      const { cssPackages, cssPackageFiles, unresolvedCss } = readCssImports(['src/main.css'], root)
      expect([...cssPackages.keys()].sort()).toEqual(['path-pkg@2.0.0', 'star-pkg@3.0.0', 'url-pkg@1.0.0'])
      expect(cssPackageFiles.get('path-pkg@2.0.0')).toEqual(['index.css'])
      expect(cssPackageFiles.get('star-pkg@3.0.0')).toEqual(['dist/themes/dark.css'])
      expect(unresolvedCss).toEqual([
        "src/main.css imports https://example.com/remote.css, which the check can't follow",
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('credits in shipped code (PR Round 2)', () => {
  const build = (): Pick<BuildFacts, 'packages' | 'cssPackages' | 'cssPackageFiles'> => ({
    packages: new Map([['pkg@1.0.0', { dir: '/pkg', files: ['index.js'] }]]),
    cssPackages: new Map(),
    cssPackageFiles: new Map(),
  })
  it('reads a package’s JS files and its stylesheets together', () => {
    const seen: string[][] = []
    const both = {
      packages: new Map([['pkg@1.0.0', { dir: '/pkg', files: ['index.js'] }]]),
      cssPackages: new Map([['pkg@1.0.0', '/pkg']]),
      cssPackageFiles: new Map([['pkg@1.0.0', ['styles.css']]]),
    }
    checkCredits(both, {}, (dir, files) => {
      seen.push([...files])
      return []
    })
    expect(seen).toEqual([['index.js', 'styles.css']])
  })

  it('fails on an unreviewed credit, and on a reviewed one that is gone', () => {
    const reviewed = { 'pkg@1.0.0': { 'Copyright (c) 2020 Pkg': 'its own notice' } }
    const read = (lines: string[]) => () => lines
    expect(checkCredits(build(), reviewed, read(['Copyright (c) 2020 Pkg Authors']))).toEqual([])
    expect(checkCredits(build(), reviewed, read(['Copyright (c) 2020 Pkg', 'Adapted from other-lib']))).toEqual([
      'pkg@1.0.0 has an unreviewed credit: "Adapted from other-lib". Review it in REVIEWED_CREDITS.',
    ])
    expect(checkCredits(build(), reviewed, read([]))).toEqual([
      'pkg@1.0.0: the reviewed credit "Copyright (c) 2020 Pkg" is gone; update REVIEWED_CREDITS.',
    ])
    expect(checkCredits(build(), { ...reviewed, 'old@1.0.0': {} }, read(['Copyright (c) 2020 Pkg']))).toEqual([
      "REVIEWED_CREDITS lists old@1.0.0, which the build doesn't ship.",
    ])
  })
})

describe('the inventory itself', () => {
  it('shows only allowed licenses, and every helper has its package', () => {
    const reviews = [
      ...Object.values(PACKAGES),
      ...Object.values(CSS_PACKAGES),
      ...Object.values(HELPER_PACKAGES),
    ]
    const licenses = [
      ...reviews.flatMap((review) => [review.license, ...review.embeds.map((e) => e.license)]),
      ...COPIED.map((copied) => copied.license),
    ]
    for (const license of licenses) {
      for (const part of licenseParts(license).parts) expect(ALLOWED_LICENSES).toContain(part)
    }
    for (const owner of new Set(Object.values(HELPERS))) {
      expect(Object.keys(HELPER_PACKAGES).some((id) => id.startsWith(`${owner}@`))).toBe(true)
    }
  })

  it('keeps every repository text it names', () => {
    const embeds = [
      ...Object.values(PACKAGES),
      ...Object.values(CSS_PACKAGES),
      ...Object.values(HELPER_PACKAGES),
    ].flatMap((review) => review.embeds)
    for (const embedded of [...embeds, ...COPIED]) {
      for (const text of embedded.texts) {
        if ('repo' in text) expect(existsSync(`${ROOT}${text.repo}`)).toBe(true)
      }
    }
  })
})

describe('one version per package (MR F23)', () => {
  it('passes one installed version of each package', () => {
    expect(checkSingleVersions(['@vueuse/core@14.4.0', '@vueuse/shared@14.4.0', 'clsx@2.1.1'])).toEqual(
      [],
    )
  })

  it('fails a package installed and bundled at two versions', () => {
    expect(checkSingleVersions(['@vueuse/core@15.1.0', '@vueuse/core@14.4.0'])).toEqual([
      '@vueuse/core ships at more than one version: 14.4.0, 15.1.0.',
    ])
  })
})
