import { TenantScopedRepository } from '@/modules/authorization/public';
import {
  ContactDisclosureEntity,
  ConversationEntity,
  ConversationMessageEntity,
  ConversationReadMarkerEntity,
  EnquiryEntity,
  LeadEntity,
  LeadEventEntity,
  LeadSettingsEntity,
  OfferEntity,
} from './lead.entities';

/**
 * The only handles on this module's organization-owned tables. Each is
 * scoped: every query made through one carries an `OrganizationScope`.
 * ORG-006, ADR-0008. An offer belongs both to the organization handling the
 * listing and to the property's owner (LEAD-022), so it names both columns.
 */
export const LeadTables = {
  settings: new TenantScopedRepository(LeadSettingsEntity),
  leads: new TenantScopedRepository(LeadEntity),
  enquiries: new TenantScopedRepository(EnquiryEntity),
  events: new TenantScopedRepository(LeadEventEntity),
  conversations: new TenantScopedRepository(ConversationEntity),
  messages: new TenantScopedRepository(ConversationMessageEntity),
  readMarkers: new TenantScopedRepository(ConversationReadMarkerEntity),
  offers: new TenantScopedRepository(OfferEntity, ['organizationId', 'ownerOrganizationId']),
  disclosures: new TenantScopedRepository(ContactDisclosureEntity),
} as const;
