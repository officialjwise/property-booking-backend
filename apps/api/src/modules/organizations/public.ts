/**
 * The organizations module's public surface. Other modules learn an
 * organization's standing and authority from here, never from its tables.
 */
export { OrganizationsModule } from './organizations.module';
export {
  ORGANIZATION_AGGREGATE,
  OrganizationEvent,
  type OrganizationStatusChangedPayload,
} from './application/organization-events';
export {
  OrganizationNoticeWriter,
  type NoticeInput,
} from './application/notices/organization-notices';
export { OrganizationStatusChanger } from './application/organizations/organization-status-changer';
export { OrganizationTransition } from './domain/organization-lifecycle';
export {
  AgentLicences,
  type AgentProfileRecord,
  type LicenceVerificationSource,
} from './application/profiles/agent-licences';
export {
  PutAgentProfileUseCase,
  type LicenceChangeListener,
} from './application/profiles/put-agent-profile.use-case';
export type { LicenceVerificationState } from './domain/licensing';
// Exported as values, not only types: the data source registry needs the
// constructors to build TypeORM's metadata.
export { ORGANIZATIONS_ENTITIES } from './infrastructure/organization.entities';
