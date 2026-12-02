import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { conflict } from '@/common/errors/app-error';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { lockOwnActiveAccount } from '../shared/account-locks';
import type { RequestOrigin } from '../shared/request-origin';
import { MfaChange, MfaChangeEffects } from './mfa-change-effects';
import { RecoveryCodesService } from './recovery-codes.service';
import { SecondFactorVerifier } from './second-factor-verifier';

export interface RegeneratedRecoveryCodes {
  readonly recoveryCodes: readonly string[];
  readonly generatedAt: Date;
}

/** `POST /me/mfa-recovery-codes`. ACC-028, ACC-029: a fresh set, and the old one dies. */
@Injectable()
export class RegenerateRecoveryCodesUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly verifier: SecondFactorVerifier,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly effects: MfaChangeEffects,
  ) {}

  async execute(subject: UserSubject, origin: RequestOrigin): Promise<RegeneratedRecoveryCodes> {
    this.authorization.ensure(subject, Action.MfaRecoveryCodesRegenerate, {
      type: 'user',
      id: subject.userId,
    });

    return this.dataSource.transaction(async (manager) => {
      await lockOwnActiveAccount(manager, subject.userId);
      if (!(await this.verifier.isEnrolled(manager, subject.userId))) {
        throw conflict('Recovery codes come with two-step verification. Turn it on first.');
      }
      const recoveryCodes = await this.recoveryCodes.replace(manager, subject.userId);
      await this.effects.apply(manager, {
        change: MfaChange.RecoveryCodesRegenerated,
        userId: subject.userId,
        sessionId: subject.sessionId,
        target: { type: 'user', id: subject.userId },
        origin,
      });
      return { recoveryCodes, generatedAt: this.clock.now() };
    });
  }
}
