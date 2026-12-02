import { Inject, Injectable } from '@nestjs/common';
import { AuthenticationMethod } from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { matchTotp } from '../../domain/totp';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';
import { FactorSecrets } from './factor-secrets';
import { RecoveryCodesService } from './recovery-codes.service';

/** A second-factor answer: an authenticator code or a recovery code. */
export interface SecondFactorProof {
  readonly code?: string;
  readonly recoveryCode?: string;
}

export type SecondFactorMethod =
  typeof AuthenticationMethod.Totp | typeof AuthenticationMethod.RecoveryCode;

/**
 * The answer to a proof. A refusal says whether it was a replay: a code that
 * matched, but had already been accepted. That is not a typo, and OWASP ASVS
 * 2.8.5 asks that it be logged and the person told.
 */
export type SecondFactorCheck =
  | { readonly verified: true; readonly method: SecondFactorMethod }
  | { readonly verified: false; readonly replayed: boolean };

const WRONG: SecondFactorCheck = Object.freeze({ verified: false, replayed: false });
const REPLAYED: SecondFactorCheck = Object.freeze({ verified: false, replayed: true });
const verified = (method: SecondFactorMethod): SecondFactorCheck =>
  Object.freeze({ verified: true, method });

/**
 * Checks second factors. ACC-027, ACC-028.
 *
 * A code is accepted for at most one time step of drift either way, and only
 * for a step later than the last one accepted for that factor. Spending the
 * step is a conditional update, so the same code cannot work twice, not even
 * when two requests carry it at the same moment: the second update waits for
 * the first and then finds its condition false. A recovery code is spent the
 * same way.
 *
 * Every method takes the caller's `EntityManager`, so the spend commits or
 * rolls back with whatever the proof was for.
 */
@Injectable()
export class SecondFactorVerifier {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly secrets: FactorSecrets,
    private readonly recoveryCodes: RecoveryCodesService,
  ) {}

  activeFactor(manager: EntityManager, userId: string): Promise<MfaFactorEntity | null> {
    return manager.getRepository(MfaFactorEntity).findOneBy({ userId, status: 'active' });
  }

  /** Whether the account has two-step verification on. */
  async isEnrolled(manager: EntityManager, userId: string): Promise<boolean> {
    return (await this.activeFactor(manager, userId)) !== null;
  }

  /** The time step a code matches for this factor now, or null. Spends nothing. */
  matchStep(factor: MfaFactorEntity, code: string): number | null {
    if (factor.secretCiphertext === null) {
      return null;
    }
    const secret = this.secrets.open(factor.secretCiphertext, factor);
    return matchTotp(secret, code, Math.floor(this.clock.nowMs() / 1_000));
  }

  /** Checks and spends exactly one proof. */
  async verify(
    manager: EntityManager,
    userId: string,
    proof: SecondFactorProof,
  ): Promise<SecondFactorCheck> {
    if (proof.code !== undefined) {
      const factor = await this.activeFactor(manager, userId);
      const step = factor ? this.matchStep(factor, proof.code) : null;
      if (factor === null || step === null) {
        return WRONG;
      }
      return (await this.spendStep(manager, factor.id, step))
        ? verified(AuthenticationMethod.Totp)
        : REPLAYED;
    }
    if (proof.recoveryCode !== undefined) {
      if (await this.recoveryCodes.consume(manager, userId, proof.recoveryCode)) {
        return verified(AuthenticationMethod.RecoveryCode);
      }
      return (await this.recoveryCodes.wasUsed(manager, userId, proof.recoveryCode))
        ? REPLAYED
        : WRONG;
    }
    return WRONG;
  }

  private async spendStep(
    manager: EntityManager,
    factorId: string,
    step: number,
  ): Promise<boolean> {
    const result = await manager
      .createQueryBuilder()
      .update(MfaFactorEntity)
      .set({ lastUsedStep: String(step) })
      .where('id = :factorId AND status = :active', { factorId, active: 'active' })
      .andWhere('(last_used_step IS NULL OR last_used_step < :step)', { step })
      .execute();
    return result.affected === 1;
  }
}
