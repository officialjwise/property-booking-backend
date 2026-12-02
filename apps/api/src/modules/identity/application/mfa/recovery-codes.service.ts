import { Inject, Injectable } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import {
  digestRecoveryCode,
  generateRecoveryCodes,
  normaliseRecoveryCode,
} from '../../domain/recovery-codes';
import { AuthKeys } from '../../infrastructure/auth-keys';
import { MfaRecoveryCodeEntity } from '../../infrastructure/entities/mfa-recovery-code.entity';

/**
 * Recovery codes. ACC-028: issued as a set and shown once, stored only as
 * keyed digests, each usable once.
 */
@Injectable()
export class RecoveryCodesService {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly keys: AuthKeys,
  ) {}

  /** A fresh set, returned for showing once. Every earlier code, used or not, stops working. */
  async replace(manager: EntityManager, userId: string): Promise<string[]> {
    const codes = generateRecoveryCodes();
    await this.store(manager, userId, codes);
    return codes;
  }

  /** Makes exactly these codes the person's set, stored as digests. */
  async store(manager: EntityManager, userId: string, codes: readonly string[]): Promise<void> {
    const now = this.clock.now();
    await this.discardAll(manager, userId);
    await manager.getRepository(MfaRecoveryCodeEntity).insert(
      codes.map((code) => ({
        userId,
        codeDigest: this.digest(canonical(code)),
        createdAt: now,
        usedAt: null,
      })),
    );
  }

  async discardAll(manager: EntityManager, userId: string): Promise<void> {
    await manager.getRepository(MfaRecoveryCodeEntity).delete({ userId });
  }

  remaining(manager: EntityManager, userId: string): Promise<number> {
    return manager
      .getRepository(MfaRecoveryCodeEntity)
      .createQueryBuilder('code')
      .where('code.userId = :userId AND code.usedAt IS NULL', { userId })
      .getCount();
  }

  /**
   * Spends a code. One conditional update, so a code works once even when it
   * is presented twice at the same moment.
   */
  async consume(manager: EntityManager, userId: string, input: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(input);
    if (normalised === null) {
      return false;
    }
    const result = await manager
      .createQueryBuilder()
      .update(MfaRecoveryCodeEntity)
      .set({ usedAt: this.clock.now() })
      .where('user_id = :userId AND code_digest = :digest AND used_at IS NULL', {
        userId,
        digest: this.digest(normalised),
      })
      .execute();
    return result.affected === 1;
  }

  /** Whether this was one of the person's codes, already spent: a replay, not a typo. */
  async wasUsed(manager: EntityManager, userId: string, input: string): Promise<boolean> {
    const normalised = normaliseRecoveryCode(input);
    return (
      normalised !== null &&
      (await manager
        .getRepository(MfaRecoveryCodeEntity)
        .createQueryBuilder('code')
        .where('code.userId = :userId AND code.codeDigest = :digest', {
          userId,
          digest: this.digest(normalised),
        })
        .andWhere('code.usedAt IS NOT NULL')
        .getExists())
    );
  }

  private digest(normalisedCode: string): string {
    return digestRecoveryCode(this.keys.recoveryCodeKey, normalisedCode);
  }
}

function canonical(code: string): string {
  const normalised = normaliseRecoveryCode(code);
  if (normalised === null) {
    throw new Error('A recovery code to store is not in the recovery code format');
  }
  return normalised;
}
