import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { ErrorCode } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';
import { lockOwnActiveAccount } from '../shared/account-locks';
import type { RequestOrigin } from '../shared/request-origin';
import { factorResource, findLiveFactor, retireFactors } from './factors';
import { MfaChange, MfaChangeEffects } from './mfa-change-effects';
import { RecoveryCodesService } from './recovery-codes.service';
import { SecondFactorVerifier } from './second-factor-verifier';

export interface MfaFactorActivation {
  readonly factor: MfaFactorEntity;
  /** Shown once. */
  readonly recoveryCodes: readonly string[];
}

/**
 * `POST /me/mfa-factors/{factorId}/activations`. ACC-026 to ACC-029.
 *
 * The first code from the authenticator proves the secret made it into the
 * app; only then does the factor take effect. Its step is recorded as used,
 * so the code that activated it cannot also sign in.
 *
 * Activation replaces any active authenticator in the same transaction, so a
 * person, staff included, is never without one in between; issues a fresh set
 * of recovery codes; and ends every other session.
 */
@Injectable()
export class ActivateMfaFactorUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly verifier: SecondFactorVerifier,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly effects: MfaChangeEffects,
  ) {}

  async execute(
    subject: UserSubject,
    factorId: string,
    code: string,
    origin: RequestOrigin,
  ): Promise<MfaFactorActivation> {
    const found = await findLiveFactor(this.dataSource.manager, factorId);
    this.authorization.ensure(
      subject,
      Action.MfaActivate,
      await factorResource(this.dataSource.manager, found),
    );

    return this.dataSource.transaction(async (manager) => {
      await lockOwnActiveAccount(manager, subject.userId);
      const factor = await findLiveFactor(manager, factorId, { lock: true });
      if (factor.status !== 'pending') {
        throw conflict('This authenticator is already active.');
      }
      const step = this.verifier.matchStep(factor, code);
      if (step === null) {
        throw new AppError(
          ErrorCode.MFA_INVALID,
          'That code is not valid. Check that the time on the device is set automatically.',
        );
      }

      const now = this.clock.now();
      const replaced = await retireFactors(manager, subject.userId, 'active', now);
      await manager
        .getRepository(MfaFactorEntity)
        .update(
          { id: factor.id },
          { status: 'active', activatedAt: now, lastUsedStep: String(step) },
        );
      const recoveryCodes = await this.recoveryCodes.replace(manager, subject.userId);
      await this.effects.apply(manager, {
        change: MfaChange.FactorActivated,
        userId: subject.userId,
        sessionId: subject.sessionId,
        target: { type: 'mfa_factor', id: factor.id },
        origin,
        metadata: { replacedFactorIds: replaced },
      });

      return {
        factor: { ...factor, status: 'active', activatedAt: now, lastUsedStep: String(step) },
        recoveryCodes,
      };
    });
  }
}
