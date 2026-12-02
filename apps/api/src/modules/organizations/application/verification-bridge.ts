import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  OrganizationNoticeKind,
  VerificationOutcome,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { OrganizationScope } from '@/modules/authorization/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import {
  VerificationEvent,
  VerificationSubjectRegistry,
  type ResolvedSubject,
  type VerificationApprovalEndedPayload,
  type VerificationCasePayload,
  type VerificationDecidedPayload,
} from '@/modules/verification/public';
import { licenceLapsesAt } from '../domain/licensing';
import { OrganizationTransition } from '../domain/organization-lifecycle';
import { OrganizationTables } from '../infrastructure/organization-tables';
import { OrganizationNoticeWriter } from './notices/organization-notices';
import { OrganizationStatusChanger } from './organizations/organization-status-changer';

/**
 * Where organizations meet verification, in this direction only:
 * verification never imports organizations.
 *
 * - It tells verification what an organization answers for: itself, its
 *   agents' licences and its members' identities (TRU-002).
 * - It moves an organization through its lifecycle on its legal
 *   verification: submitted, approved, rejected (ORG-003).
 * - It tells the organization when one of its approvals ends, with the
 *   reason (ORG-019, TRU-004).
 */
@Injectable()
export class VerificationBridge implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly subjects: VerificationSubjectRegistry,
    private readonly handlers: OutboxHandlerRegistry,
    private readonly status: OrganizationStatusChanger,
    private readonly notices: OrganizationNoticeWriter,
  ) {}

  onModuleInit(): void {
    const theOrganizationItself = async (
      manager: EntityManager,
      subjectId: string,
      organizationId: string,
    ): Promise<ResolvedSubject | null> =>
      subjectId === organizationId &&
      (await OrganizationTables.organizations.count(manager, this.scopeFor(organizationId))) > 0
        ? { approvalCeiling: null }
        : null;
    this.subjects.register(VerificationSubjectType.OrganizationLegal, theOrganizationItself);
    this.subjects.register(VerificationSubjectType.PayoutBeneficiary, theOrganizationItself);
    this.subjects.register(
      VerificationSubjectType.AgencyLicence,
      (manager, subjectId, organizationId) => this.agentLicence(manager, subjectId, organizationId),
    );
    this.subjects.register(
      VerificationSubjectType.IndividualIdentity,
      async (manager, subjectId, organizationId) =>
        (await OrganizationTables.memberships.count(manager, this.scopeFor(organizationId), {
          userId: subjectId,
          status: 'active',
        })) > 0
          ? { approvalCeiling: null }
          : null,
    );

    this.handlers.register(VerificationEvent.CaseSubmitted, (event) => this.onSubmitted(event));
    this.handlers.register(VerificationEvent.Decided, (event) => this.onDecided(event));
    this.handlers.register(VerificationEvent.ApprovalEnded, (event) => this.onApprovalEnded(event));
  }

  private scopeFor(organizationId: string): OrganizationScope {
    return OrganizationScope.forSystem('subject-resolution', [organizationId]);
  }

  /** An agent's licence: approvals of it cannot outlast the licence itself. */
  private async agentLicence(
    manager: EntityManager,
    agentProfileId: string,
    organizationId: string,
  ): Promise<ResolvedSubject | null> {
    const scope = this.scopeFor(organizationId);
    const profile = await OrganizationTables.agentProfiles.findOne(manager, scope, {
      id: agentProfileId,
    });
    const organization = await OrganizationTables.organizations.findOne(manager, scope, {});
    if (
      !profile ||
      !organization ||
      profile.licenceNumber === null ||
      profile.licenceExpiresOn === null
    ) {
      return null;
    }
    return {
      approvalCeiling: licenceLapsesAt(profile.licenceExpiresOn, organization.countryCode),
      licence: {
        market: organization.countryCode,
        number: profile.licenceNumber,
        expiresOn: profile.licenceExpiresOn,
      },
    };
  }

  private async onSubmitted(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as VerificationCasePayload;
    if (payload.subjectType !== VerificationSubjectType.OrganizationLegal) {
      return;
    }
    await this.dataSource.transaction((manager) =>
      this.status.applyBySystem(
        manager,
        payload.organizationId,
        OrganizationTransition.SubmitForVerification,
        'Its legal verification was submitted',
      ),
    );
  }

  private async onDecided(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as VerificationDecidedPayload;
    if (payload.subjectType !== VerificationSubjectType.OrganizationLegal) {
      return;
    }
    const transition =
      payload.outcome === VerificationOutcome.Approved
        ? OrganizationTransition.Activate
        : payload.outcome === VerificationOutcome.Rejected
          ? OrganizationTransition.ReturnToDraft
          : null;
    if (transition === null) {
      return;
    }
    await this.dataSource.transaction((manager) =>
      this.status.applyBySystem(
        manager,
        payload.organizationId,
        transition,
        transition === OrganizationTransition.Activate
          ? 'Its legal verification was approved'
          : 'Its legal verification was rejected',
      ),
    );
  }

  private async onApprovalEnded(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as VerificationApprovalEndedPayload;
    await this.dataSource.transaction((manager) =>
      this.notices.record(manager, {
        organizationId: payload.organizationId,
        kind: OrganizationNoticeKind.VerificationExpired,
        reason: payload.reason,
        reference: { type: 'verification_case', id: payload.caseId },
        details: {
          subjectType: payload.subjectType,
          subjectId: payload.subjectId,
          cause: payload.cause,
          endedAt: payload.endedAt,
        },
        sourceEventId: event.id,
      }),
    );
  }
}
