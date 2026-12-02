import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  UserStatus,
  type AcceptedResponse,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OutboxService } from '@/modules/outbox/public';
import { DEFAULT_LOCALE } from '../../domain/account';
import { normaliseEmail } from '../../domain/email';
import { EmailLinkIssuer } from '../notifications/email-link-issuer';
import { EmailLinks } from '../notifications/email-links';
import { IdentityEvent, USER_AGGREGATE } from '../notifications/identity-events';
import type { RequestOrigin } from '../shared/request-origin';

export interface RegisterAccountCommand {
  readonly email: string;
  readonly locale?: string;
  readonly timeZone?: string;
  readonly origin: RequestOrigin;
}

/** At most one "someone tried to register your address" email per account per hour. */
const EXISTING_ACCOUNT_NOTICE_COOLDOWN_SECONDS = 3_600;

const ACCEPTED: AcceptedResponse = Object.freeze({ status: 'accepted' as const });

/**
 * Starts a registration. ACC-001 to ACC-003, ACC-007.
 *
 * The answer is the same `202` whether the address is new, pending or already
 * an account, so registration cannot be used to find out who is registered.
 * What differs is the email the inbox owner receives: a verification link for
 * a new or pending address, a "someone tried to register" notice for an
 * existing account. Both are rate limited per account, so the form cannot be
 * turned into a way to flood someone's inbox.
 *
 * Nothing but the address is reserved here. The password, profile and
 * consents are set when the emailed link is completed, by whoever controls the
 * inbox, so an account can never be pre-loaded with a stranger's password.
 */
@Injectable()
export class RegisterAccountUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly links: EmailLinkIssuer,
    private readonly outbox: OutboxService,
    private readonly audit: AuditService,
  ) {}

  async execute(command: RegisterAccountCommand): Promise<AcceptedResponse> {
    const email = command.email.trim();

    await this.dataSource.transaction(async (manager) => {
      const account = await this.reserve(manager, {
        email,
        emailNormalized: normaliseEmail(email),
        locale: command.locale ?? DEFAULT_LOCALE,
        timeZone: command.timeZone ?? this.config.domain.defaultTimezone,
      });

      if (account.status === UserStatus.PendingVerification) {
        const sent = await this.links.issue(manager, account.id, EmailLinks.EmailVerification);
        if (sent) {
          await this.audit.record(
            {
              action: AuditAction.AuthRegistrationRequested,
              actorType: 'system',
              actorId: null,
              targetType: 'user',
              targetId: account.id,
              sourceIp: command.origin.sourceAddress,
            },
            manager,
          );
        }
      } else if (account.status === UserStatus.Active || account.status === UserStatus.Suspended) {
        await this.noticeExistingAccount(manager, account.id, command.origin);
      }
    });

    return ACCEPTED;
  }

  /**
   * Inserts the pending account or finds the existing one, and locks it.
   * `ON CONFLICT DO NOTHING` then `SELECT ... FOR UPDATE` lets two concurrent
   * registrations of one address serialise on the row instead of one of them
   * failing on the unique index mid-transaction.
   */
  private async reserve(
    manager: EntityManager,
    input: { email: string; emailNormalized: string; locale: string; timeZone: string },
  ): Promise<{ id: string; status: UserStatus }> {
    const now = this.clock.now();
    await manager.query(
      `INSERT INTO users (id, status, email, email_normalized, locale, time_zone, created_at, updated_at)
       VALUES ($1, 'pending_verification', $2, $3, $4, $5, $6, $6)
       ON CONFLICT (email_normalized) WHERE email_normalized IS NOT NULL DO NOTHING`,
      [randomUUID(), input.email, input.emailNormalized, input.locale, input.timeZone, now],
    );
    const rows = await manager.query<Array<{ id: string; status: UserStatus }>>(
      `SELECT id, status FROM users WHERE email_normalized = $1 FOR UPDATE`,
      [input.emailNormalized],
    );
    const account = rows[0];
    if (!account) {
      throw new Error('A reserved account vanished inside its own transaction');
    }
    return account;
  }

  /**
   * Every attempt is audited, which makes an enumeration attempt against
   * known addresses visible. The email is sent at most once an hour per
   * account; the audit trail itself is the record of when it last went out,
   * read under the account's row lock and compared on the database's clock,
   * the clock that stamped it.
   */
  private async noticeExistingAccount(
    manager: EntityManager,
    userId: string,
    origin: RequestOrigin,
  ): Promise<void> {
    const recent = await manager.query<unknown[]>(
      `SELECT 1 FROM audit_events
        WHERE action = $1 AND target_type = 'user' AND target_id = $2
          AND occurred_at > now() - ($3 * interval '1 second')
          AND metadata ->> 'noticeSent' = 'true'
        LIMIT 1`,
      [
        AuditAction.AuthRegistrationExistingAccount,
        userId,
        EXISTING_ACCOUNT_NOTICE_COOLDOWN_SECONDS,
      ],
    );
    const noticeSent = recent.length === 0;

    if (noticeSent) {
      await this.outbox.publish(
        {
          aggregateType: USER_AGGREGATE,
          aggregateId: userId,
          eventType: IdentityEvent.ExistingAccountRegistrationAttempted,
          payload: {},
        },
        manager,
      );
    }
    await this.audit.record(
      {
        action: AuditAction.AuthRegistrationExistingAccount,
        actorType: 'system',
        actorId: null,
        targetType: 'user',
        targetId: userId,
        sourceIp: origin.sourceAddress,
        metadata: { noticeSent },
      },
      manager,
    );
  }
}
