import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { MfaFactorEntity } from '../../infrastructure/entities/mfa-factor.entity';
import { lockOwnActiveAccount } from '../shared/account-locks';
import { currentStanding } from '../shared/current-standing';
import type { RequestOrigin } from '../shared/request-origin';
import { factorResource, findLiveFactor } from './factors';
import { MfaChange, MfaChangeEffects } from './mfa-change-effects';
import { RecoveryCodesService } from './recovery-codes.service';

/**
 * `DELETE /me/mfa-factors/{factorId}`. ACC-025, ACC-029.
 *
 * Removing a pending factor abandons an enrolment. Removing the active one
 * turns two-step verification off: the recovery codes go with it and every
 * other session ends. A person holding a staff role cannot remove their last
 * active factor; the policy refuses it here, and the database refuses it at
 * commit even if this check were bypassed.
 *
 * Authorized twice: before taking any lock, so a stranger cannot hold locks
 * on someone else's account, and again under the lock against the factors
 * and roles as they are now, so a staff role granted a moment ago is seen.
 */
@Injectable()
export class RemoveMfaFactorUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly recoveryCodes: RecoveryCodesService,
    private readonly effects: MfaChangeEffects,
  ) {}

  async execute(subject: UserSubject, factorId: string, origin: RequestOrigin): Promise<void> {
    const found = await findLiveFactor(this.dataSource.manager, factorId);
    this.authorization.ensure(
      subject,
      Action.MfaRemove,
      await factorResource(this.dataSource.manager, found),
    );

    await this.dataSource.transaction(async (manager) => {
      await lockOwnActiveAccount(manager, subject.userId);
      const owner = await currentStanding(manager, subject);
      const factor = await findLiveFactor(manager, factorId, { lock: true });
      this.authorization.ensure(owner, Action.MfaRemove, await factorResource(manager, factor));

      const wasActive = factor.status === 'active';
      await manager
        .getRepository(MfaFactorEntity)
        .update(
          { id: factor.id },
          { status: 'removed', secretCiphertext: null, removedAt: this.clock.now() },
        );
      if (wasActive) {
        await this.recoveryCodes.discardAll(manager, subject.userId);
      }
      await this.effects.apply(manager, {
        change: wasActive ? MfaChange.FactorRemoved : MfaChange.EnrolmentCancelled,
        userId: subject.userId,
        sessionId: subject.sessionId,
        target: { type: 'mfa_factor', id: factor.id },
        origin,
      });
    });
  }
}
