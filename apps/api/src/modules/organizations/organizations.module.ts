import { Module } from '@nestjs/common';
import { StaffSeats } from './application/shared/staff-seats';
import { AuditModule } from '@/modules/audit/public';
import { AuthorizationModule } from '@/modules/authorization/public';
import { IdentityModule } from '@/modules/identity/public';
import { ModerationModule } from '@/modules/moderation/public';
import { OutboxModule } from '@/modules/outbox/public';
import { VerificationModule } from '@/modules/verification/public';
import {
  InvitationResponsesController,
  OrganizationMembersController,
} from './api/memberships.controller';
import {
  AdminOrganizationsController,
  OrganizationsController,
  PublicOrganizationProfilesController,
} from './api/organizations.controller';
import { CreateBranchUseCase, ListBranchesUseCase } from './application/branches/branch.use-cases';
import {
  AcceptInvitationUseCase,
  InviteMemberUseCase,
  ListMyInvitationsUseCase,
  RevokeInvitationUseCase,
} from './application/invitations/invitation.use-cases';
import { MembershipDescriber } from './application/memberships/membership-describer';
import {
  ChangeMembershipRoleUseCase,
  ListMembershipsUseCase,
  MembershipChanger,
  RemoveMembershipUseCase,
} from './application/memberships/membership.use-cases';
import { OrganizationMembershipResolver } from './application/memberships/organization-membership-resolver';
import {
  ListOrganizationNoticesUseCase,
  OrganizationNoticeWriter,
  OrganizationStatusNoticeHandler,
} from './application/notices/organization-notices';
import { ModerationBridge } from './application/moderation-bridge';
import { OrganizationDirectory } from './application/organizations/organization-directory';
import { CreateOrganizationUseCase } from './application/organizations/create-organization.use-case';
import {
  CloseOrganizationUseCase,
  OrganizationStatusChanger,
  ReinstateOrganizationUseCase,
  SuspendOrganizationUseCase,
} from './application/organizations/organization-status-changer';
import { OrganizationStatusHooks } from './application/organizations/organization-status-hooks';
import { GetPublicOrganizationProfileUseCase } from './application/organizations/public-profile.use-case';
import {
  GetOrganizationUseCase,
  ListMyOrganizationsUseCase,
} from './application/organizations/read-organizations.use-cases';
import { AgentLicences } from './application/profiles/agent-licences';
import { PutAgentProfileUseCase } from './application/profiles/put-agent-profile.use-case';
import { VerificationBridge } from './application/verification-bridge';
import { CommercialTermsController } from './api/commercial-terms.controller';
import {
  ListCommercialTermsUseCase,
  OrganizationQueries,
  SetCommercialTermsUseCase,
} from './application/commercial-terms/commercial-terms.use-cases';

/**
 * Organizations: the boundary of data access, the employer of agents and
 * the holder of their licences. Never, by itself, authority over a property.
 * ORG-001 to ORG-015. Its tables are reached only through
 * `TenantScopedRepository` (ADR-0008).
 */
import { OrganizationLogoController } from './api/organization-logo.controller';
import {
  PutOrganizationLogoUseCase,
  RemoveOrganizationLogoUseCase,
  ServeOrganizationLogoUseCase,
} from './application/logos/organization-logo.use-cases';

@Module({
  imports: [
    AuditModule,
    AuthorizationModule,
    IdentityModule,
    ModerationModule,
    OutboxModule,
    VerificationModule,
  ],
  controllers: [
    OrganizationLogoController,
    OrganizationsController,
    PublicOrganizationProfilesController,
    AdminOrganizationsController,
    OrganizationMembersController,
    InvitationResponsesController,
    CommercialTermsController,
  ],
  providers: [
    OrganizationDirectory,
    StaffSeats,
    PutOrganizationLogoUseCase,
    RemoveOrganizationLogoUseCase,
    ServeOrganizationLogoUseCase,
    OrganizationStatusHooks,
    OrganizationMembershipResolver,
    CreateOrganizationUseCase,
    GetOrganizationUseCase,
    ListMyOrganizationsUseCase,
    OrganizationStatusChanger,
    SuspendOrganizationUseCase,
    ReinstateOrganizationUseCase,
    CloseOrganizationUseCase,
    OrganizationNoticeWriter,
    OrganizationStatusNoticeHandler,
    ListOrganizationNoticesUseCase,
    MembershipDescriber,
    MembershipChanger,
    ListMembershipsUseCase,
    ChangeMembershipRoleUseCase,
    RemoveMembershipUseCase,
    InviteMemberUseCase,
    RevokeInvitationUseCase,
    ListMyInvitationsUseCase,
    AcceptInvitationUseCase,
    AgentLicences,
    PutAgentProfileUseCase,
    CreateBranchUseCase,
    ListBranchesUseCase,
    VerificationBridge,
    ModerationBridge,
    GetPublicOrganizationProfileUseCase,
    SetCommercialTermsUseCase,
    ListCommercialTermsUseCase,
    OrganizationQueries,
  ],
  exports: [
    OrganizationDirectory,
    StaffSeats,
    OrganizationStatusHooks,
    OrganizationStatusChanger,
    OrganizationNoticeWriter,
    AgentLicences,
    PutAgentProfileUseCase,
    OrganizationQueries,
  ],
})
export class OrganizationsModule {}
