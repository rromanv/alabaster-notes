/**
 * Owner user administration (PLAN.md §12). Prints reviewed SQL to stdout; it never touches a
 * database. Apply the output with `wrangler d1 execute DB --remote --env … --file <file>`.
 *
 * Usage:
 *   node scripts/user-admin.ts provision --email <address> --library-name "<name>"
 *   node scripts/user-admin.ts disable --email <address>
 *   node scripts/user-admin.ts enable --email <address>
 *   node scripts/user-admin.ts unlink --email <address>
 */
import { randomUUID } from 'node:crypto'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { z } from 'zod'

const CONTROL = /[\u0000-\u001f\u007f]/

const EmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .refine((value) => !CONTROL.test(value) && !value.includes("'"), 'invalid characters')
  .pipe(z.email())

const LibraryNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .refine((value) => !CONTROL.test(value), 'invalid characters')

export type Command = 'provision' | 'disable' | 'enable' | 'unlink'

export interface BuildOptions {
  readonly email: string
  readonly libraryName?: string
  readonly now: number
  readonly uuid: () => string
}

/** SQL string literal with single quotes doubled. Inputs are validated before quoting. */
function literal(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export function buildSql(command: string, options: BuildOptions): string {
  const email = EmailSchema.parse(options.email)
  const now = String(options.now)
  switch (command) {
    case 'provision': {
      const name = LibraryNameSchema.parse(options.libraryName)
      const userId = options.uuid()
      const libraryId = options.uuid()
      return [
        `-- Provision ${email} with one library.`,
        `INSERT INTO users (id, email, status, created_at, updated_at) VALUES (${literal(userId)}, ${literal(email)}, 'active', ${now}, ${now});`,
        `INSERT INTO libraries (id, owner_user_id, name, created_at, updated_at, deleted_at) VALUES (${literal(libraryId)}, ${literal(userId)}, ${literal(name)}, ${now}, ${now}, NULL);`,
        '',
      ].join('\n')
    }
    case 'disable':
    case 'enable': {
      const status = command === 'disable' ? 'disabled' : 'active'
      return [
        `-- Set ${email} to ${status}.`,
        `UPDATE users SET status = '${status}', updated_at = ${now} WHERE email = ${literal(email)};`,
        '',
      ].join('\n')
    }
    case 'unlink':
      return [
        `-- Remove ${email}'s Access sign-in links so the next sign-in links again. Revoke their sessions first.`,
        `DELETE FROM user_identities WHERE user_id = (SELECT id FROM users WHERE email = ${literal(email)}) AND issuer LIKE 'https://%.cloudflareaccess.com';`,
        '',
      ].join('\n')
    default:
      throw new Error(`Unknown command "${command}". Use provision, disable, enable or unlink.`)
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { positionals, values } = parseArgs({
      allowPositionals: true,
      options: { email: { type: 'string' }, 'library-name': { type: 'string' } },
    })
    const [command] = positionals
    if (command === undefined || values.email === undefined) {
      throw new Error(
        'Usage: node scripts/user-admin.ts <provision|disable|enable|unlink> --email <address>',
      )
    }
    process.stdout.write(
      buildSql(command, {
        email: values.email,
        libraryName: values['library-name'],
        now: Date.now(),
        uuid: randomUUID,
      }),
    )
  } catch (error) {
    const message =
      error instanceof z.ZodError
        ? z.prettifyError(error)
        : error instanceof Error
          ? error.message
          : String(error)
    process.stderr.write(`user-admin: ${message}\n`)
    process.exit(1)
  }
}
