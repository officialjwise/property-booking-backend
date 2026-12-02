import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { AuditAction, SessionRevocationReason } from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AuditService } from '@/modules/audit/public';
import type { UserSubject } from '@/modules/authorization/public';
import { SessionRevoker } from './session-revoker';

/**
 * Ends the session the request was made with. ACC-023.
 *
 * No policy check beyond authentication: the caller is the session, and
 * ending it can only ever reduce what they can do.
 */
@Injectable()
export class SignOutUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly revoker: SessionRevoker,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject): Promise<void> {
    await this.dataSource.transaction(async (manager) => {
      const revoked = await this.revoker.revoke(
        manager,
        subject.sessionId,
        SessionRevocationReason.Logout,
      );
      if (revoked) {
        await this.audit.record(
          {
            action: AuditAction.AuthLogout,
            actorType: 'user',
            actorId: subject.userId,
            targetType: 'session',
            targetId: subject.sessionId,
          },
          manager,
        );
      }
    });
  }
}
