import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  ErrorCode,
  OrganizationRole,
  VerificationSubjectType,
  type SetPayoutBeneficiaryRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { runWithConflictRetry } from '@/common/database/transaction';
import { AppError, notFound } from '@/common/errors/app-error';
import { APP_CONFIG, guestPaymentsEnabled, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { IdentityEvent } from '@/modules/identity/public';
import {
  OrganizationQueries,
  activeMembersOf,
  lockOrganization,
  withCurrentMemberships,
} from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { PAYMENT_GATEWAY, type PaymentGateway } from '@/modules/payments/public';
import { ApprovalEnder, VerificationQueries } from '@/modules/verification/public';
import { PayoutTables } from '../infrastructure/payout-tables';
import type { PayoutBeneficiaryEntity } from '../infrastructure/payout.entities';

/** Where an organization's payouts go now, and whether they may go there. */
export interface BeneficiaryStanding {
  readonly beneficiary: PayoutBeneficiaryEntity;
  /**
   * PAY-049: a payout verification is in force whose evidence was
   * submitted after these details were set. Until one is, payouts are
   * suspended.
   */
  readonly verified: boolean;
}

const system = (organizationId: string) =>
  OrganizationScope.forSystem('eligibility-evaluation', [organizationId]);

/**
 * Read-only: an organization's current payout details and whether they are
 * verified. What a payout checks before money moves (PAY-046, PAY-049).
 */
@Injectable()
export class PayoutBeneficiaries {
  constructor(private readonly verification: VerificationQueries) {}

  async standing(
    manager: EntityManager,
    organizationId: string,
    at: Date,
  ): Promise<BeneficiaryStanding | null> {
    const beneficiary = await PayoutTables.beneficiaries.findOne(manager, system(organizationId), {
      status: 'current',
    });
    if (!beneficiary) {
      return null;
    }
    // Evidence submitted before the details changed was evidence of other details.
    const verified = await this.verification.isVerifiedSince(
      manager,
      VerificationSubjectType.PayoutBeneficiary,
      organizationId,
      at,
      beneficiary.createdAt,
    );
    return { beneficiary, verified };
  }
}

/**
 * ADR-0010: the platform pays nobody out, so where payouts would go is a
 * question for the dormant guest-payment path alone. Switched off, the
 * endpoints answer `FEATURE_DISABLED` to everyone, before anything is read.
 */
function ensurePayoutDetailsEnabled(config: AppConfig): void {
  if (!guestPaymentsEnabled(config)) {
    throw new AppError(
      ErrorCode.FEATURE_DISABLED,
      'The platform pays nobody out: guests settle stays with the host directly.',
    );
  }
}

/** `GET /organizations/{organizationId}/payout-beneficiary`. */
@Injectable()
export class GetPayoutBeneficiaryUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly beneficiaries: PayoutBeneficiaries,
  ) {}

  async execute(subject: UserSubject, organizationId: string): Promise<BeneficiaryStanding> {
    ensurePayoutDetailsEnabled(this.config);
    return this.dataSource.transaction(async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.PayoutBeneficiaryRead, {
        type: 'organization',
        id: organizationId,
      });
      const standing = await this.beneficiaries.standing(manager, organizationId, this.clock.now());
      if (!standing) {
        throw notFound('Payout beneficiary');
      }
      return standing;
    });
  }
}

/**
 * `PUT /organizations/{organizationId}/payout-beneficiary` (PAY-049). New
 * details are a new version; the old one is kept, superseded. The payout
 * verification in force ends with the change, so payouts wait until the new
 * details are verified, and every administrator is told by email.
 *
 * The provider receives the account number and keeps it. Only its reference
 * and the last four digits reach this database, and nothing logs the number.
 */
@Injectable()
export class SetPayoutBeneficiaryUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PAYMENT_GATEWAY) private readonly gateway: PaymentGateway,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly approvals: ApprovalEnder,
    private readonly organizations: OrganizationQueries,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    input: SetPayoutBeneficiaryRequest,
  ): Promise<BeneficiaryStanding> {
    ensurePayoutDetailsEnabled(this.config);
    const resource = { type: 'organization', id: organizationId } as const;
    // Refused before the provider hears of it.
    await this.dataSource.transaction(async (manager) => {
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.PayoutBeneficiarySet, resource);
    });
    const id = randomUUID();
    const { providerReference } = await this.gateway.registerBeneficiary({
      beneficiaryId: id,
      organizationId,
      method: input.method,
      accountHolder: input.accountHolder,
      institutionCode: input.institutionCode,
      accountNumber: input.accountNumber,
    });
    const accountEnding = input.accountNumber.slice(-4);

    return runWithConflictRetry(this.dataSource, async (manager) => {
      const scope = system(organizationId);
      // The organization's lock orders concurrent changes; the memberships
      // are read again under it, so a removed administrator cannot slip in.
      const organization = await lockOrganization(manager, scope, organizationId);
      if (!organization) {
        throw notFound('Organization');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.PayoutBeneficiarySet, resource);
      const now = this.clock.now();
      const previous = await PayoutTables.beneficiaries.findOne(manager, scope, {
        status: 'current',
      });
      if (previous) {
        await PayoutTables.beneficiaries.update(
          manager,
          scope,
          { id: previous.id, status: 'current' },
          { status: 'superseded', supersededAt: now },
        );
      }
      const beneficiary: PayoutBeneficiaryEntity = {
        id,
        organizationId,
        version: (previous?.version ?? 0) + 1,
        method: input.method,
        accountHolder: input.accountHolder.trim(),
        institutionCode: input.institutionCode,
        accountEnding,
        providerReference,
        status: 'current',
        createdBy: actor.userId,
        createdAt: now,
        supersededAt: null,
      };
      await PayoutTables.beneficiaries.insert(manager, scope, beneficiary);
      const ended = await this.approvals.endApprovalsOf(
        manager,
        VerificationSubjectType.PayoutBeneficiary,
        organizationId,
        'The payout details changed: the new details need verifying.',
        { type: 'user', id: actor.userId },
      );
      await this.audit.record(
        {
          action: AuditAction.PayoutBeneficiaryChanged,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'payout_beneficiary',
          targetId: id,
          metadata: {
            version: beneficiary.version,
            previousVersion: previous?.version ?? null,
            method: beneficiary.method,
            accountEnding,
            approvalsEnded: ended,
          },
        },
        manager,
      );
      // Out of band: every administrator, by email, whoever made the change.
      const standing = await this.organizations.standingOf(manager, organizationId);
      const administrators = (await activeMembersOf(manager, organizationId)).filter(
        (member) => member.role === OrganizationRole.Administrator,
      );
      for (const administrator of administrators) {
        await this.outbox.publish(
          {
            aggregateType: 'user',
            aggregateId: administrator.userId,
            eventType: IdentityEvent.PayoutDetailsChanged,
            payload: {
              organizationId,
              organizationName: standing?.displayName ?? '',
              accountEnding,
            },
          },
          manager,
        );
      }
      return { beneficiary, verified: false };
    });
  }
}
