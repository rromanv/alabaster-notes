import { and, eq, sql } from 'drizzle-orm'

import { ApiError } from '../http/errors'
import { d1, type Db } from '../db/client'
import { userIdentities, users } from '../db/schema'

export interface AuthUser {
  readonly id: string
  readonly email: string
}

export type IdentityClaim =
  | {
      readonly kind: 'jwt'
      readonly issuer: string
      readonly subject: string
      readonly email: string
    }
  | { readonly kind: 'mock'; readonly issuer: string; readonly subject: string }

interface LinkedRow {
  readonly id: string
  readonly email: string
  readonly status: 'active' | 'disabled'
}

async function findLinked(db: Db, issuer: string, subject: string): Promise<LinkedRow | undefined> {
  const rows = await d1(() =>
    db
      .select({ id: users.id, email: users.email, status: users.status })
      .from(userIdentities)
      .innerJoin(users, eq(users.id, userIdentities.userId))
      .where(and(eq(userIdentities.issuer, issuer), eq(userIdentities.subject, subject)))
      .limit(1),
  )
  return rows[0]
}

function accept(row: LinkedRow, claim: IdentityClaim): AuthUser {
  if (row.status !== 'active') throw new ApiError('ACCESS_DENIED')
  // A stale or mismatched row never overrides the verified email (PLAN.md §5.4 step 1).
  if (claim.kind === 'jwt' && row.email !== claim.email) {
    throw new ApiError('ACCESS_DENIED', 'IDENTITY_CONFLICT')
  }
  return { id: row.id, email: row.email }
}

/**
 * One guarded statement: links only to an active user with the same verified email who has no
 * identity for this issuer yet. Untargeted ON CONFLICT absorbs a lost race on either unique
 * index, so this never raises a constraint error (PLAN.md §5.4 step 4).
 */
async function link(
  db: Db,
  claim: Extract<IdentityClaim, { kind: 'jwt' }>,
  now: number,
): Promise<void> {
  const id = crypto.randomUUID()
  await d1(() =>
    db.run(sql`
      INSERT INTO user_identities (id, user_id, issuer, subject, email, created_at)
      SELECT ${id}, u.id, ${claim.issuer}, ${claim.subject}, ${claim.email}, ${now}
      FROM users u
      WHERE u.email = ${claim.email} AND u.status = 'active'
        AND NOT EXISTS (
          SELECT 1 FROM user_identities i WHERE i.user_id = u.id AND i.issuer = ${claim.issuer}
        )
      ON CONFLICT DO NOTHING
    `),
  )
}

/** For logs only: why a link did not happen. Both answers are the same 403 to the client. */
async function denialReason(
  db: Db,
  claim: Extract<IdentityClaim, { kind: 'jwt' }>,
): Promise<string> {
  const rows = await d1(() =>
    db
      .select({ id: users.id })
      .from(users)
      .innerJoin(userIdentities, eq(userIdentities.userId, users.id))
      .where(and(eq(users.email, claim.email), eq(userIdentities.issuer, claim.issuer)))
      .limit(1),
  )
  return rows.length > 0 ? 'IDENTITY_CONFLICT' : 'NOT_PROVISIONED'
}

/**
 * Resolves a verified identity to an active internal user (PLAN.md §5.4). Only the JWT path may
 * link, and only when `mayLink` allowed it; the mock path never writes.
 */
export async function resolveUser(
  db: Db,
  claim: IdentityClaim,
  options: { readonly allowLink: boolean; readonly now: number },
): Promise<AuthUser> {
  const linked = await findLinked(db, claim.issuer, claim.subject)
  if (linked !== undefined) return accept(linked, claim)

  if (claim.kind === 'mock') throw new ApiError('AUTH_REQUIRED')
  if (!options.allowLink) throw new ApiError('ACCESS_DENIED', 'NOT_LINKED')

  await link(db, claim, options.now)
  const after = await findLinked(db, claim.issuer, claim.subject)
  if (after !== undefined) return accept(after, claim)
  throw new ApiError('ACCESS_DENIED', await denialReason(db, claim))
}
