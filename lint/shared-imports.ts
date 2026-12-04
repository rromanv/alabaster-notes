/**
 * Local import rules for src/shared and src/server (PLAN.md §2):
 * - `app-local/shared-relative-imports`: a relative import in src/shared must resolve inside
 *   src/shared. `no-restricted-imports` matches specifiers, not resolved paths, so it cannot
 *   tell `../ids` (allowed) from `../../scripts/user-admin` (not allowed) by itself.
 * - `app-local/no-dynamic-import`: `no-restricted-imports` does not see `import()`, so a
 *   dynamic import could bring in any package; neither directory needs one.
 */
import { dirname, relative, resolve, sep } from 'node:path'

import type { ESLint, Rule } from 'eslint'

const SHARED_ROOT = resolve(import.meta.dirname, '..', 'src', 'shared')

function insideShared(path: string): boolean {
  const rest = relative(SHARED_ROOT, path)
  return rest !== '' && !rest.startsWith('..') && !rest.startsWith(sep)
}

const sharedRelativeImports: Rule.RuleModule = {
  meta: {
    type: 'problem',
    messages: { outside: 'src/shared may import only other src/shared modules ({{source}}).' },
    schema: [],
  },
  create(context) {
    const from = dirname(context.physicalFilename)
    function check(node: Rule.Node, source: unknown): void {
      if (typeof source !== 'string' || !source.startsWith('.')) return
      if (!insideShared(resolve(from, source))) {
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
    'shared-relative-imports': sharedRelativeImports,
    'no-dynamic-import': noDynamicImport,
  },
}
