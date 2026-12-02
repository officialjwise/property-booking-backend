import type { UserStatus } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { UserEntity } from '../../infrastructure/entities/user.entity';

/**
 * Row locks on an account, always taken in one order: the user row first,
 * then anything belonging to that account (its credential, its tokens, its
 * factors). Every transaction that changes an account starts here, so no two
 * of them can ever wait on each other in opposite orders, which is the only
 * way they could deadlock.
 *
 * The locks close the gap between checking an account and acting on it. A
 * sign-in verifies a password outside any transaction, because hashing is
 * slow; without a lock, a password reset or a suspension could commit in that
 * gap and the sign-in would still open a session afterwards.
 */

export interface AccountForSignIn {
  readonly status: UserStatus;
  readonly passwordHash: string | null;
}

/**
 * For opening a session. Shared on the user row, so a status change waits
 * for this transaction and one that committed first is seen here. Exclusive
 * on the credential row, because a sign-in may rehash it and two concurrent
 * sign-ins must take turns rather than deadlock upgrading shared locks.
 */
export async function lockAccountForSignIn(
  manager: EntityManager,
  userId: string,
): Promise<AccountForSignIn | null> {
  const users = await manager.query<Array<{ status: UserStatus }>>(
    `SELECT status FROM users WHERE id = $1 FOR SHARE`,
    [userId],
  );
  const user = users[0];
  if (!user) {
    return null;
  }
  const credentials = await manager.query<Array<{ password_hash: string }>>(
    `SELECT password_hash FROM user_credentials WHERE user_id = $1 FOR UPDATE`,
    [userId],
  );
  return { status: user.status, passwordHash: credentials[0]?.password_hash ?? null };
}

/**
 * For changing the account itself: its status, its credential, its factors.
 * Exclusive on the user row, which every sign-in also locks first, so a
 * change and a sign-in are strictly ordered.
 */
export function lockAccountForChange(
  manager: EntityManager,
  userId: string,
): Promise<UserEntity | null> {
  return manager
    .getRepository(UserEntity)
    .findOne({ where: { id: userId }, lock: { mode: 'pessimistic_write' } });
}
