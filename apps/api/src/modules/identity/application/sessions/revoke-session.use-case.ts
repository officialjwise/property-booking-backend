import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, SessionRevocationReason } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { Action, AuthorizationService, type UserSubject } from '@/modules/authorization/public';
import { SessionEntity } from '../../infrastructure/entities/session.entity';
import { SessionRevoker } from './session-revoker';

/**
 * Ends one of the caller's sessions, from the session list. ACC-022.
 *
 * Another person's session is reported as not found, exactly like a session
 * that does not exist, so the endpoint cannot be used to probe for them.
 * Revoking an already revoked session succeeds: the caller asked for it to be
 * over, and it is.
 */
@Injectable()
export class RevokeSessionUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly revoker: SessionRevoker,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, sessionId: string): Promise<void> {
    const session = await this.dataSource.getRepository(SessionEntity).findOneBy({ id: sessionId });
    if (!session) {
      throw notFound('Session');
    }
    this.authorization.ensure(subject, Action.SessionRevoke, {
      type: 'session',
      id: session.id,
      ownerId: session.userId,
    });

    await this.dataSource.transaction(async (manager) => {
      const revoked = await this.revoker.revoke(
        manager,
        session.id,
        SessionRevocationReason.RevokedByUser,
      );
      if (revoked) {
        await this.audit.record(
          {
            action: AuditAction.AuthSessionRevoked,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'session',
            targetId: session.id,
          },
          manager,
        );
      }
    });
  }
}
