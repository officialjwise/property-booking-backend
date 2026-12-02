import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  UserStatus,
  type AcceptedResponse,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { AuditService } from '@/modules/audit/public';
import { normaliseEmail } from '../../domain/email';
import { digestIdentifier } from '../../domain/login-throttle';
import { AuthKeys } from '../../infrastructure/auth-keys';
import { EmailLinkIssuer } from '../notifications/email-link-issuer';
import { EmailLinks } from '../notifications/email-links';
import type { RequestOrigin } from '../shared/request-origin';

export interface RequestPasswordResetCommand {
  readonly email: string;
  readonly origin: RequestOrigin;
}

const ACCEPTED: AcceptedResponse = Object.freeze({ status: 'accepted' as const });

/**
 * Starts a password reset. ACC-031.
 *
 * The same `202` for every address, after the same work: one account lookup
 * under lock and one audit entry. Only an active account is sent a link, at
 * most one a minute. Every request is audited, so a run of requests against
 * addresses that are not registered shows up as the enumeration attempt it is.
 */
@Injectable()
export class RequestPasswordResetUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly keys: AuthKeys,
    private readonly links: EmailLinkIssuer,
    private readonly audit: AuditService,
  ) {}

  async execute(command: RequestPasswordResetCommand): Promise<AcceptedResponse> {
    const emailNormalized = normaliseEmail(command.email);

    await this.dataSource.transaction(async (manager) => {
      // Locked, so two concurrent requests cannot both pass the link cooldown.
      const rows = await manager.query<Array<{ id: string; status: UserStatus }>>(
        `SELECT id, status FROM users WHERE email_normalized = $1 FOR UPDATE`,
        [emailNormalized],
      );
      const account = rows[0];
      const linkSent =
        account?.status === UserStatus.Active
          ? await this.links.issue(manager, account.id, EmailLinks.PasswordReset)
          : false;

      await this.audit.record(
        {
          action: AuditAction.AuthPasswordResetRequested,
          actorType: 'system',
          actorId: null,
          targetType: account ? 'user' : 'login_identifier',
          targetId: account?.id ?? digestIdentifier(this.keys.identifierKey, emailNormalized),
          sourceIp: command.origin.sourceAddress,
          metadata: { linkSent },
        },
        manager,
      );
    });

    return ACCEPTED;
  }
}
