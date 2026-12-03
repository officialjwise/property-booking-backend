import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  AgentProfileEntity,
  BranchEntity,
  CommercialTermsEntity,
  OrganizationEntity,
  OrganizationInvitationEntity,
  OrganizationLogoEntity,
  OrganizationMembershipEntity,
  OrganizationNoticeEntity,
  OwnerProfileEntity,
} from './organization.entities';

/**
 * The only handles on this module's tables. Each is scoped: every query made
 * through one carries the caller's `OrganizationScope`. ORG-006, ADR-0008.
 */
export const OrganizationTables = {
  /** The organization row is its own tenant: scoped by its id. */
  organizations: new TenantScopedRepository(OrganizationEntity, 'id'),
  ownerProfiles: new TenantScopedRepository(OwnerProfileEntity),
  invitations: new TenantScopedRepository(OrganizationInvitationEntity),
  memberships: new TenantScopedRepository(OrganizationMembershipEntity),
  agentProfiles: new TenantScopedRepository(AgentProfileEntity),
  branches: new TenantScopedRepository(BranchEntity),
  notices: new TenantScopedRepository(OrganizationNoticeEntity),
  commercialTerms: new TenantScopedRepository(CommercialTermsEntity),
  logos: new TenantScopedRepository(OrganizationLogoEntity),
} as const;
