/**
 * `app-local/shared-relative-imports`: a relative import in src/shared must resolve inside
 * src/shared (PLAN.md §2). `no-restricted-imports` matches specifiers, not resolved paths, so
 * it cannot tell `../ids` (allowed) from `../../scripts/user-admin` (not allowed) by itself.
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

export const appLocalPlugin: ESLint.Plugin = {
  rules: { 'shared-relative-imports': sharedRelativeImports },
}
