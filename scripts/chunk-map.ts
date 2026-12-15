import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, relative, sep } from 'node:path'

import type { Plugin, ResolvedConfig } from 'vite'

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

/** The chunk map file: the chunks, and the stylesheets the build read (B1.1 PR Round 5). */
export interface ChunkMap {
  readonly chunks: readonly ChunkRecord[]
  /** Every stylesheet a plugin read while building, relative to the root (`addWatchFile`). */
  readonly stylesheets: readonly string[]
}

type Transform = (this: unknown, ...args: unknown[]) => unknown

/**
 * Records every file a plugin's `transform` hook reports through `addWatchFile`. That is how
 * Tailwind and Vite's CSS plugin report the stylesheets they inline, so the notices check sees
 * exactly what the build read instead of resolving `@import` again.
 */
export function recordWatchedFiles(config: ResolvedConfig, record: (file: string) => void): void {
  for (const plugin of config.plugins) {
    const hook = plugin.transform as Transform | { handler: Transform } | undefined
    if (hook === undefined || plugin.name.startsWith('alabaster:')) continue
    const handler = typeof hook === 'function' ? hook : hook.handler
    const wrapped: Transform = function (...args) {
      const context = new Proxy(this as object, {
        get(target, property) {
          const value: unknown = Reflect.get(target, property, target)
          if (property === 'addWatchFile' && typeof value === 'function') {
            return (file: string) => {
              record(file)
              return (value as (file: string) => unknown).call(target, file)
            }
          }
          return typeof value === 'function' ? (value as () => unknown).bind(target) : value
        },
      })
      return handler.apply(context, args)
    }
    Object.assign(plugin, {
      transform: typeof hook === 'function' ? wrapped : { ...hook, handler: wrapped },
    })
  }
}

export const BUILD_MAPS = ['main', 'sw', 'pixels'] as const
type BuildMap = (typeof BUILD_MAPS)[number]

export function chunkMapPath(root: string, outDir: string, label: BuildMap): string {
  return join(root, 'build', 'chunks', `${basename(outDir)}-${label}.json`)
}

export function chunkMap(root: string, outDir: string, label: BuildMap): Plugin {
  const watched = new Set<string>()
  return {
    name: `alabaster:chunk-map-${label}`,
    apply: 'build',
    configResolved(config) {
      recordWatchedFiles(config, (file) => watched.add(file))
    },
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
      const stylesheets = [...watched]
        .filter((file) => /\.css$/i.test(file.split('?')[0] ?? file))
        .map((file) => relative(root, file).split(sep).join('/'))
        .sort()
      const map: ChunkMap = { chunks, stylesheets }
      writeFileSync(path, `${JSON.stringify(map, null, 2)}\n`)
    },
  }
}
