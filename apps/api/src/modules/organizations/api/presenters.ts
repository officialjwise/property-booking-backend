import {
  asIsoDateTime,
  type AgentProfileView,
  type BranchView,
  type InvitationView,
  type IsoDate,
  type IsoDateTime,
  type MembershipView,
  type OrganizationListItem,
  type OrganizationNoticeView,
  type OrganizationStatusChangeResponse,
  type OrganizationView,
  type PublicOrganizationProfile,
  type TrustSignal,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { Clock } from '@/common/clock/clock';
import { invitationStatus } from '../domain/memberships';
import type { InvitationRecord } from '../application/invitations/invitation.use-cases';
import type { MembershipRecord } from '../application/memberships/membership-describer';
import type { DirectoryOrganization } from '../application/organizations/organization-directory';
import type { OrganizationRecord } from '../application/organizations/organization-record';
import type { OrganizationStatusChange } from '../application/organizations/organization-status-changer';
import type { PublicProfileRecord } from '../application/organizations/public-profile.use-case';
import type { AgentProfileRecord } from '../application/profiles/agent-licences';
import type {
  BranchEntity,
  OrganizationNoticeEntity,
} from '../infrastructure/organization.entities';

/*
 * Allowlist serialisers. Each names every field it emits; an entity is never
 * returned, so a column added later is not exposed until someone adds it here.
 */

const uuid = (value: string): Uuid => value as Uuid;
const instant = (value: Date | null): IsoDateTime | null => (value ? asIsoDateTime(value) : null);

export function presentOrganization(record: OrganizationRecord): OrganizationView {
  const { organization } = record;
  return {
    id: uuid(organization.id),
    type: organization.type,
    status: organization.status,
    legalName: organization.legalName,
    displayName: organization.displayName,
    countryCode: organization.countryCode,
    ownerKind: record.ownerKind,
    myRole: record.myRole,
    createdAt: asIsoDateTime(organization.createdAt),
    activatedAt: instant(organization.activatedAt),
    suspendedAt: instant(organization.suspendedAt),
    closedAt: instant(organization.closedAt),
  };
}

export function presentListItem(record: DirectoryOrganization): OrganizationListItem {
  const { organization } = record;
  return {
    id: uuid(organization.id),
    type: organization.type,
    status: organization.status,
    legalName: organization.legalName,
    displayName: organization.displayName,
    countryCode: organization.countryCode,
    ownerKind: record.ownerKind,
    memberCount: record.memberCount,
    createdAt: asIsoDateTime(organization.createdAt),
    activatedAt: instant(organization.activatedAt),
    suspendedAt: instant(organization.suspendedAt),
    closedAt: instant(organization.closedAt),
  };
}

export function presentStatusChange(
  change: OrganizationStatusChange,
): OrganizationStatusChangeResponse {
  return {
    organizationId: uuid(change.organizationId),
    status: change.status,
    changedAt: asIsoDateTime(change.changedAt),
  };
}

export function presentAgentProfile(record: AgentProfileRecord): AgentProfileView {
  const { profile } = record;
  return {
    id: uuid(profile.id),
    userId: uuid(profile.userId),
    licence:
      profile.licenceNumber === null
        ? null
        : {
            number: profile.licenceNumber,
            class: profile.licenceClass ?? '',
            issuingAuthority: profile.licenceIssuingAuthority ?? '',
            expiresOn: (profile.licenceExpiresOn ?? '') as IsoDate,
            status: record.licenceStatus,
          },
    updatedAt: asIsoDateTime(profile.updatedAt),
  };
}

export function presentMembership(record: MembershipRecord): MembershipView {
  const { membership } = record;
  return {
    id: uuid(membership.id),
    organizationId: uuid(membership.organizationId),
    userId: uuid(membership.userId),
    displayName: record.displayName,
    role: membership.role,
    status: membership.status,
    joinedAt: asIsoDateTime(membership.joinedAt),
    agentProfile: record.agentProfile ? presentAgentProfile(record.agentProfile) : null,
  };
}

export function presentInvitation(record: InvitationRecord, clock: Clock): InvitationView {
  const { invitation } = record;
  return {
    id: uuid(invitation.id),
    organizationId: uuid(invitation.organizationId),
    organizationDisplayName: record.organizationDisplayName,
    email: invitation.emailNormalized,
    role: invitation.role,
    status: invitationStatus(invitation.status, invitation.expiresAt, clock.now()),
    createdAt: asIsoDateTime(invitation.createdAt),
    expiresAt: asIsoDateTime(invitation.expiresAt),
  };
}

export function presentNotice(notice: OrganizationNoticeEntity): OrganizationNoticeView {
  return {
    id: uuid(notice.id),
    organizationId: uuid(notice.organizationId),
    kind: notice.kind,
    reason: notice.reason,
    reference: { type: notice.referenceType, id: uuid(notice.referenceId) },
    details: notice.details,
    createdAt: asIsoDateTime(notice.createdAt),
  };
}

export function presentBranch(branch: BranchEntity): BranchView {
  return {
    id: uuid(branch.id),
    organizationId: uuid(branch.organizationId),
    name: branch.name,
    createdAt: asIsoDateTime(branch.createdAt),
  };
}

/**
 * What anyone may see of an organization (TRU-022 to TRU-025). Never its
 * legal name, members, status history or anything about its verifications
 * beyond kind, level and the end of validity.
 */
export function presentPublicProfile(record: PublicProfileRecord): PublicOrganizationProfile {
  const { organization, verifications } = record;
  return {
    id: uuid(organization.id),
    displayName: organization.displayName,
    type: organization.type,
    countryCode: organization.countryCode,
    trustSignals: verifications.flatMap((summary): TrustSignal[] =>
      summary.level !== null && summary.validUntil !== null
        ? [
            {
              subjectType: summary.subjectType,
              level: summary.level,
              validUntil: summary.validUntil,
            },
          ]
        : [],
    ),
  };
}
