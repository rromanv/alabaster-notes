import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'

import type { Plugin } from 'vite'

/**
 * Writes which modules ended up in which output chunk (B2 PLAN.md §9, §17 AM18), outside `dist`,
 * so `verify-build` can check that the engine stays out of the entry and `notices` can list every
 * bundled package. Vite's own `build.manifest` would land in `dist` and break the precache check.
 */
export interface ChunkRecord {
  readonly fileName: string
  readonly isEntry: boolean
  readonly imports: readonly string[]
  readonly dynamicImports: readonly string[]
  readonly modules: readonly string[]
  /** CSS files built from this chunk's modules (B1.1 PLAN.md §12 AM1). */
  readonly css: readonly string[]
}

export function chunkMapPath(root: string, outDir: string, label: 'main' | 'sw'): string {
  return join(root, 'build', 'chunks', `${basename(outDir)}-${label}.json`)
}

export function chunkMap(root: string, outDir: string, label: 'main' | 'sw'): Plugin {
  return {
    name: `alabaster:chunk-map-${label}`,
    apply: 'build',
    generateBundle(_options, bundle) {
      const chunks: ChunkRecord[] = []
      for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') continue
        const { viteMetadata } = output as { viteMetadata?: { importedCss?: Set<string> } }
        chunks.push({
          fileName: output.fileName,
          isEntry: output.isEntry,
          imports: output.imports,
          dynamicImports: output.dynamicImports,
          // Relative, forward-slash paths, so the map reads the same on every machine.
          modules: Object.keys(output.modules).map((id) =>
            relative(root, id.replace(/^\0/, '').split('?')[0] ?? id)
              .split(sep)
              .join('/'),
          ),
          css: [...(viteMetadata?.importedCss ?? [])].sort(),
        })
      }
      const path = chunkMapPath(root, outDir, label)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, `${JSON.stringify({ chunks }, null, 2)}\n`)
    },
  }
}
