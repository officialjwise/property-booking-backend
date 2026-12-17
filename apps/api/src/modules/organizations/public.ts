/**
 * The organizations module's public surface. Other modules learn an
 * organization's standing and authority from here, never from its tables.
 */
export { OrganizationsModule } from './organizations.module';
export {
  ORGANIZATION_AGGREGATE,
  OrganizationEvent,
  type MemberRemovedPayload,
  type OrganizationStatusChangedPayload,
} from './application/organization-events';
export {
  OrganizationNoticeWriter,
  type NoticeInput,
} from './application/notices/organization-notices';
// How many organizations there are, for the staff overview.
export { OrganizationDirectory } from './application/organizations/organization-directory';
export { OrganizationStatusChanger } from './application/organizations/organization-status-changer';
export {
  OrganizationStatusHooks,
  type ChangedOrganizationStatus,
  type OrganizationStatusHook,
} from './application/organizations/organization-status-hooks';
export { OrganizationTransition } from './domain/organization-lifecycle';
// ADS-020: the module holding subscriptions provides the seat count.
export { StaffSeats, type StaffSeatSource } from './application/shared/staff-seats';
// A module acting on an organization's rows takes the organization's lock and
// re-reads the actor's memberships under it, as this module does (ORG-012).
export {
  activeMembersAmong,
  activeMembersOf,
  lockOrganization,
  scopeOf,
  withCurrentMemberships,
} from './application/shared/organization-access';
export {
  OrganizationQueries,
  type OrganizationStanding,
} from './application/commercial-terms/commercial-terms.use-cases';
export { LICENSED_AGENCY_MARKETS, requiresPractisingLicence } from './domain/licensing';
export { AgentLicences, type AgentProfileRecord } from './application/profiles/agent-licences';
export { PutAgentProfileUseCase } from './application/profiles/put-agent-profile.use-case';
export type { LicenceVerificationState } from './domain/licensing';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata.
export { ORGANIZATIONS_ENTITIES } from './infrastructure/organization.entities';
// The trust signal's schema, so a storefront describes it with the same one (ADS-003).
export { TrustSignalDto } from './api/dto/organization.dto';
