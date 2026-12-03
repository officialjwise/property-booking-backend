import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  OrganizationStatus,
  VerificationSubjectType,
  type AgentProfileRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { ApprovalEnder } from '@/modules/verification/public';
import type { AgentProfileEntity } from '../../infrastructure/organization.entities';
import { OrganizationTables } from '../../infrastructure/organization-tables';
import { lockOrganization, withCurrentMemberships } from '../shared/organization-access';
import { AgentLicences, type AgentProfileRecord } from './agent-licences';

/**
 * `PUT /organizations/{organizationId}/agent-profiles/{userId}`. ORG-013,
 * LEG-002. The licence an agent practises under, as printed on it. Changing
 * any of its details ends the verification of the old ones in the same
 * transaction: a licence is valid only as verified, never as edited.
 */
@Injectable()
export class PutAgentProfileUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly licences: AgentLicences,
    private readonly approvals: ApprovalEnder,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    userId: string,
    licence: AgentProfileRequest,
  ): Promise<AgentProfileRecord> {
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.AgentProfileWrite, {
        type: 'agent_profile',
        organizationId,
        userId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      if (organization.status === OrganizationStatus.Closed) {
        throw new AppError(
          ErrorCode.ORGANIZATION_STATE_INVALID,
          'A closed organization’s agent profiles cannot be changed.',
        );
      }
      const member = await OrganizationTables.memberships.count(manager, scope, {
        userId,
        status: 'active',
      });
      if (member === 0) {
        throw notFound('Membership');
      }

      const now = this.clock.now();
      const details = {
        licenceNumber: licence.licenceNumber.trim(),
        licenceClass: licence.licenceClass.trim(),
        licenceIssuingAuthority: licence.issuingAuthority.trim(),
        licenceExpiresOn: licence.licenceExpiresOn,
      };
      const existing = await OrganizationTables.agentProfiles.findOne(manager, scope, { userId });
      let profile: AgentProfileEntity;
      let changed: boolean;
      if (existing) {
        changed = !sameLicence(existing, details);
        if (changed) {
          await OrganizationTables.agentProfiles.update(
            manager,
            scope,
            { id: existing.id },
            { ...details, updatedAt: now },
          );
        }
        profile = changed ? { ...existing, ...details, updatedAt: now } : existing;
      } else {
        changed = true;
        profile = await OrganizationTables.agentProfiles.insert(manager, scope, {
          id: randomUUID(),
          organizationId,
          userId,
          ...details,
          createdAt: now,
          updatedAt: now,
        });
      }

      if (changed) {
        // A licence is valid only as verified: an approval of the old details
        // ends here, in the same transaction, and the organization is told.
        await this.approvals.endApprovalsOf(
          manager,
          VerificationSubjectType.AgencyLicence,
          profile.id,
          'The licence details changed and must be verified again',
          { type: 'user', id: actor.userId },
        );
        await this.audit.record(
          {
            action: AuditAction.AgentProfileChanged,
            actorType: 'user',
            actorId: actor.userId,
            organizationId,
            targetType: 'agent_profile',
            targetId: profile.id,
            // The licence number is the agent's professional identifier, not
            // something the audit trail needs: references only.
            metadata: { userId, licenceExpiresOn: details.licenceExpiresOn },
          },
          manager,
        );
      }
      const described = await this.licences.describe(manager, [profile]);
      return described.get(profile.id)!;
    });
  }
}

function sameLicence(
  profile: AgentProfileEntity,
  details: {
    licenceNumber: string;
    licenceClass: string;
    licenceIssuingAuthority: string;
    licenceExpiresOn: string;
  },
): boolean {
  return (
    profile.licenceNumber === details.licenceNumber &&
    profile.licenceClass === details.licenceClass &&
    profile.licenceIssuingAuthority === details.licenceIssuingAuthority &&
    profile.licenceExpiresOn === details.licenceExpiresOn
  );
}
