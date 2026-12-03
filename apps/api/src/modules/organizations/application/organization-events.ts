import type { OrganizationStatus } from '@officialjwise/property-booking-contracts';

export const ORGANIZATION_AGGREGATE = 'organization';

/**
 * Events this module publishes through the outbox. Later phases subscribe:
 * the catalogue withdraws listings when an organization leaves `active`
 * (ORG-005, PROP-022) and reassigns a removed member's leads (ORG-012).
 * Payloads carry identifiers and statuses only.
 */
export const OrganizationEvent = {
  /** `OrganizationStatusChangedPayload`. */
  StatusChanged: 'organization.status_changed',
  /** `{ organizationId, membershipId, userId, removedAt }`. Leads to reassign (phase 5). */
  MemberRemoved: 'organization.member_removed',
  /** `{ organizationId, invitationId }`. For a notification channel to deliver (phase 7). */
  InvitationCreated: 'organization.invitation_created',
} as const;
export type OrganizationEvent = (typeof OrganizationEvent)[keyof typeof OrganizationEvent];

/** `organization.member_removed`: identifiers only (ORG-012). */
export interface MemberRemovedPayload {
  readonly organizationId: string;
  readonly membershipId: string;
  readonly userId: string;
  readonly removedAt: string;
}

export interface OrganizationStatusChangedPayload {
  readonly organizationId: string;
  readonly from: OrganizationStatus;
  readonly to: OrganizationStatus;
  readonly transition: string;
  readonly reason: string;
  readonly occurredAt: string;
}
