import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  asIsoDateTime,
  type StepUpRequest,
  type StepUpResponse,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  STEP_UP_WINDOW_SECONDS,
  type UserSubject,
} from '@/modules/authorization/public';
import { SessionEntity } from '../../infrastructure/entities/session.entity';
import { Reauthenticator } from '../credentials/reauthenticator';
import type { RequestOrigin } from '../shared/request-origin';

/**
 * `POST /me/step-ups`. ACC-029.
 *
 * Re-authenticates the current session, opening a short window in which the
 * sensitive operations are allowed. The proof is throttled and counted like a
 * sign-in. An impersonating support agent cannot step up on the person's
 * behalf: the policy refuses it.
 */
@Injectable()
export class StepUpUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly reauthenticator: Reauthenticator,
    private readonly audit: AuditService,
  ) {}

  async execute(
    subject: UserSubject,
    request: StepUpRequest,
    origin: RequestOrigin,
  ): Promise<StepUpResponse> {
    this.authorization.ensure(subject, Action.SessionStepUp, {
      type: 'session',
      id: subject.sessionId,
      ownerId: subject.userId,
    });

    await this.reauthenticator.confirmPassword(
      subject.userId,
      request.password,
      origin,
      AuditAction.AuthStepUpFailed,
    );

    const now = this.clock.now();
    await this.dataSource.transaction(async (manager) => {
      const result = await manager
        .createQueryBuilder()
        .update(SessionEntity)
        .set({ stepUpAt: now })
        .where('id = :id AND status = :active', { id: subject.sessionId, active: 'active' })
        .execute();
      if (result.affected !== 1) {
        // Revoked while the password was being checked.
        throw new AppError(ErrorCode.UNAUTHENTICATED);
      }
      await this.audit.record(
        {
          action: AuditAction.AuthStepUpSucceeded,
          actorType: 'user',
          actorId: subject.userId,
          targetType: 'session',
          targetId: subject.sessionId,
          sourceIp: origin.sourceAddress,
        },
        manager,
      );
    });

    return {
      stepUpValidUntil: asIsoDateTime(new Date(now.getTime() + STEP_UP_WINDOW_SECONDS * 1_000)),
    };
  }
}
