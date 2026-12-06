/**
 * Local import rules for src/shared and src/server (PLAN.md §2):
 * - `app-local/shared-relative-imports`: a relative import in src/shared must resolve inside
 *   src/shared. `no-restricted-imports` matches specifiers, not resolved paths, so it cannot
 *   tell `../ids` (allowed) from `../../scripts/user-admin` (not allowed) by itself.
 * - `app-local/music-relative-imports`: the same rule for src/client/music (B1 PLAN.md §9), so
 *   the engine can't reach `../db` or `../stores` and pull Dexie or Pinia in.
 * - `app-local/music-entry-only`: outside src/client/music, a relative import may reach the engine
 *   only through its folder (index) or its light entry, never a deep module (B1 PLAN.md §9, B2 §2).
 * - `app-local/light-engine-only`: src/client/library and src/client/db may use `@/music/light`
 *   only, never the full engine, statically or lazily (B2 PLAN.md §2, §17 AM9).
 * - `app-local/no-dynamic-import`: `no-restricted-imports` does not see `import()`, so a
 *   dynamic import could bring in any package; neither directory needs one.
 */
import { dirname, relative, resolve, sep } from 'node:path'

import type { ESLint, Rule } from 'eslint'

function insideRoot(root: string, path: string): boolean {
  const rest = relative(root, path)
  return rest !== '' && !rest.startsWith('..') && !rest.startsWith(sep)
}

/** A rule that keeps relative imports of files under `root` inside `root`. */
function relativeImportsWithin(root: string, label: string): Rule.RuleModule {
  return {
    meta: {
      type: 'problem',
      messages: { outside: `${label} may import only other ${label} modules ({{source}}).` },
      schema: [],
    },
    create(context) {
      const from = dirname(context.physicalFilename)
      function check(node: Rule.Node, source: unknown): void {
        if (typeof source !== 'string' || !source.startsWith('.')) return
        if (!insideRoot(root, resolve(from, source))) {
          context.report({ node, messageId: 'outside', data: { source } })
        }
      }
      return {
        ImportDeclaration(node) {
          check(node, node.source.value)
        },
        ExportAllDeclaration(node) {
          check(node, node.source.value)
        },
        ExportNamedDeclaration(node) {
          if (node.source !== null && node.source !== undefined) check(node, node.source.value)
        },
        ImportExpression(node) {
          if (node.source.type === 'Literal') check(node, node.source.value)
        },
      }
    },
  }
}

const SRC = resolve(import.meta.dirname, '..', 'src')
const MUSIC = resolve(SRC, 'client', 'music')

/** Outside src/client/music, relative imports may name the engine folder only. */
const musicEntryOnly: Rule.RuleModule = {
  meta: {
    type: 'problem',
    messages: {
      deep: 'Import the music engine from @/music or @/music/light only ({{source}}).',
      lazy: 'Lazy imports may load the music engine from @/music only ({{source}}).',
    },
    schema: [],
  },
  create(context) {
    if (insideRoot(MUSIC, context.physicalFilename)) return {}
    const from = dirname(context.physicalFilename)
    function check(node: Rule.Node, source: unknown): void {
      if (typeof source !== 'string' || !source.startsWith('.')) return
      const target = resolve(from, source)
      if (
        insideRoot(MUSIC, target) &&
        target !== resolve(MUSIC, 'index') &&
        target !== resolve(MUSIC, 'light')
      ) {
        context.report({ node, messageId: 'deep', data: { source } })
      }
    }
    return {
      ImportDeclaration(node) {
        check(node, node.source.value)
      },
      ExportAllDeclaration(node) {
        check(node, node.source.value)
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null && node.source !== undefined) check(node, node.source.value)
      },
      ImportExpression(node) {
        // A plain string or a template with no substitutions (PR Round 3).
        const source =
          node.source.type === 'Literal'
            ? node.source.value
            : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
              ? node.source.quasis[0]?.value.cooked
              : undefined
        check(node, source)
        // `no-restricted-imports` doesn't see import(): keep its music bans for lazy loads too.
        if (
          typeof source === 'string' &&
          (/^@\/music\/(?!light$)./.test(source) ||
            /^chordsheetjs(?:\/|$)/.test(source) ||
            source.startsWith('@tonaljs/'))
        ) {
          context.report({ node, messageId: 'lazy', data: { source } })
        }
      },
    }
  },
}

/** The full engine (`@/music`, or the folder by a relative path), as opposed to its light entry. */
function isFullEngine(from: string, source: unknown): source is string {
  if (typeof source !== 'string') return false
  if (source === '@/music' || source === '@/music/index') return true
  if (!source.startsWith('.')) return false
  const target = resolve(from, source)
  return target === MUSIC || target === resolve(MUSIC, 'index')
}

const lightEngineOnly: Rule.RuleModule = {
  meta: {
    type: 'problem',
    messages: {
      full: 'This folder may use @/music/light only; the full engine stays out of it ({{source}}).',
    },
    schema: [],
  },
  create(context) {
    const from = dirname(context.physicalFilename)
    function check(node: Rule.Node, source: unknown): void {
      if (isFullEngine(from, source)) context.report({ node, messageId: 'full', data: { source } })
    }
    return {
      ImportDeclaration(node) {
        check(node, node.source.value)
      },
      ExportAllDeclaration(node) {
        check(node, node.source.value)
      },
      ExportNamedDeclaration(node) {
        if (node.source !== null && node.source !== undefined) check(node, node.source.value)
      },
      ImportExpression(node) {
        const source =
          node.source.type === 'Literal'
            ? node.source.value
            : node.source.type === 'TemplateLiteral' && node.source.expressions.length === 0
              ? node.source.quasis[0]?.value.cooked
              : undefined
        check(node, source)
      },
    }
  },
}

const noDynamicImport: Rule.RuleModule = {
  meta: {
    type: 'problem',
    messages: {
      dynamic: 'Use a static import here, so the import boundaries can check it.',
    },
    schema: [],
  },
  create(context) {
    return {
      ImportExpression(node) {
        context.report({ node, messageId: 'dynamic' })
      },
    }
  },
}

export const appLocalPlugin: ESLint.Plugin = {
  rules: {
    'shared-relative-imports': relativeImportsWithin(resolve(SRC, 'shared'), 'src/shared'),
    'music-entry-only': musicEntryOnly,
    'light-engine-only': lightEngineOnly,
    'music-relative-imports': relativeImportsWithin(
      resolve(SRC, 'client', 'music'),
      'src/client/music',
    ),
    'no-dynamic-import': noDynamicImport,
  },
}
