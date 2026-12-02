import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import {
  ONE_TIME_TOKEN_TTL_SECONDS,
  deriveOneTimeToken,
  digestOneTimeToken,
  OneTimeTokenPurpose,
} from '../../domain/tokens';
import { AuthKeys } from '../../infrastructure/auth-keys';
import { VerificationTokenEntity } from '../../infrastructure/entities/verification-token.entity';

export interface IssuedToken {
  readonly id: string;
  readonly token: string;
  readonly expiresAt: Date;
}

/** A plausible token length. Anything else is not worth a database round trip. */
const TOKEN_LENGTH = { min: 32, max: 128 } as const;

/**
 * One-time tokens: email verification, password reset and the sign-in MFA
 * challenge. ACC-006: stored only as digests, expired within fifteen minutes
 * (the database refuses longer), and invalidated on first use.
 */
@Injectable()
export class OneTimeTokenService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly keys: AuthKeys,
  ) {}

  /**
   * Issues a token and invalidates every earlier live token of the same
   * purpose for the same person: only the newest link works, so an old email
   * that leaks later is worthless.
   */
  async issue(
    manager: EntityManager,
    userId: string,
    purpose: OneTimeTokenPurpose,
  ): Promise<IssuedToken> {
    const now = this.clock.now();
    const id = randomUUID();
    const token = deriveOneTimeToken(this.keys.oneTimeTokenKey, purpose, id);
    const expiresAt = new Date(now.getTime() + ONE_TIME_TOKEN_TTL_SECONDS[purpose] * 1_000);

    await this.invalidateLive(manager, userId, [purpose]);
    await manager.getRepository(VerificationTokenEntity).insert({
      id,
      userId,
      purpose,
      tokenDigest: digestOneTimeToken(token),
      createdAt: now,
      expiresAt,
      consumedAt: null,
      invalidatedAt: null,
      failedAttempts: 0,
    });

    return { id, token, expiresAt };
  }

  /**
   * Voids live tokens without spending them. A credential change voids every
   * purpose: a reset link or a sign-in challenge issued under the old password
   * must not outlive it.
   */
  async invalidateLive(
    manager: EntityManager,
    userId: string,
    purposes: readonly OneTimeTokenPurpose[] = Object.values(OneTimeTokenPurpose),
  ): Promise<number> {
    const result = await manager
      .createQueryBuilder()
      .update(VerificationTokenEntity)
      .set({ invalidatedAt: this.clock.now() })
      .where('user_id = :userId AND purpose IN (:...purposes)', { userId, purposes })
      .andWhere('consumed_at IS NULL AND invalidated_at IS NULL')
      .execute();
    return result.affected ?? 0;
  }

  /** Rebuilds the token for a stored row, for the outbox handler that emails it. */
  rebuild(tokenId: string, purpose: OneTimeTokenPurpose): string {
    return deriveOneTimeToken(this.keys.oneTimeTokenKey, purpose, tokenId);
  }

  /** When the newest token of this purpose was issued, if one is still live. */
  async latestLiveIssuedAt(
    manager: EntityManager,
    userId: string,
    purpose: OneTimeTokenPurpose,
  ): Promise<Date | null> {
    const row = await manager
      .getRepository(VerificationTokenEntity)
      .createQueryBuilder('token')
      .where('token.userId = :userId AND token.purpose = :purpose', { userId, purpose })
      .andWhere('token.consumedAt IS NULL AND token.invalidatedAt IS NULL')
      .andWhere('token.expiresAt > :now', { now: this.clock.now() })
      .orderBy('token.createdAt', 'DESC')
      .getOne();
    return row?.createdAt ?? null;
  }

  /** The live row a presented token names, or null for anything unknown, used, superseded or expired. */
  async findLive(
    manager: EntityManager,
    token: string,
    purpose: OneTimeTokenPurpose,
  ): Promise<VerificationTokenEntity | null> {
    if (token.length < TOKEN_LENGTH.min || token.length > TOKEN_LENGTH.max) {
      return null;
    }
    const row = await manager.getRepository(VerificationTokenEntity).findOne({
      where: { tokenDigest: digestOneTimeToken(token), purpose },
    });
    return row && this.isLive(row) ? row : null;
  }

  async findLiveById(
    manager: EntityManager,
    tokenId: string,
  ): Promise<VerificationTokenEntity | null> {
    const row = await manager.getRepository(VerificationTokenEntity).findOneBy({ id: tokenId });
    return row && this.isLive(row) ? row : null;
  }

  /**
   * The live row, locked until the caller's transaction ends, or null.
   * Concurrent answers to one challenge take turns, and the second finds it
   * spent.
   */
  async lockLive(manager: EntityManager, tokenId: string): Promise<VerificationTokenEntity | null> {
    const row = await manager.getRepository(VerificationTokenEntity).findOne({
      where: { id: tokenId },
      lock: { mode: 'pessimistic_write' },
    });
    return row && this.isLive(row) ? row : null;
  }

  /**
   * Spends the token. A conditional update, so two concurrent requests with
   * the same token cannot both succeed: exactly one gets `true`.
   */
  async consume(manager: EntityManager, tokenId: string): Promise<boolean> {
    const now = this.clock.now();
    const result = await manager
      .createQueryBuilder()
      .update(VerificationTokenEntity)
      .set({ consumedAt: now })
      .where('id = :tokenId', { tokenId })
      .andWhere('consumed_at IS NULL AND invalidated_at IS NULL AND expires_at > :now', { now })
      .execute();
    return result.affected === 1;
  }

  /** Counts a wrong answer against a token, and invalidates it at the limit. */
  async recordFailedAttempt(
    manager: EntityManager,
    tokenId: string,
    maxAttempts: number,
  ): Promise<void> {
    const now = this.clock.now();
    await manager
      .createQueryBuilder()
      .update(VerificationTokenEntity)
      .set({
        failedAttempts: () => 'failed_attempts + 1',
        invalidatedAt: () =>
          `CASE WHEN failed_attempts + 1 >= ${Number(maxAttempts)} THEN :now::timestamptz ELSE NULL END`,
      })
      .where('id = :tokenId', { tokenId })
      .andWhere('consumed_at IS NULL AND invalidated_at IS NULL')
      .setParameter('now', now)
      .execute();
  }

  private isLive(row: VerificationTokenEntity): boolean {
    return (
      row.consumedAt === null &&
      row.invalidatedAt === null &&
      row.expiresAt.getTime() > this.clock.nowMs()
    );
  }
}
