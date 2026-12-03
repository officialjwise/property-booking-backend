import type { ListingIntent } from '@officialjwise/property-booking-contracts';

export const MANDATE_AGGREGATE = 'mandate';

/**
 * Events this module publishes. `Revoked` and `Expired` are the ones the
 * catalogue reacts to from phase 3, withdrawing every listing that rested on
 * the mandate (ORG-019, INV-D2): each names every property and intent the
 * mandate covered, both organizations and the reason. In this phase the
 * organizations are told.
 */
export const MandateEvent = {
  Granted: 'mandate.granted',
  Accepted: 'mandate.accepted',
  Revised: 'mandate.revised',
  /** `MandateEndedPayload`. */
  Revoked: 'mandate.revoked',
  /** `MandateEndedPayload`. */
  Expired: 'mandate.expired',
} as const;

export interface MandateEndedPayload {
  readonly mandateId: string;
  readonly grantingOrganizationId: string;
  readonly receivingOrganizationId: string;
  /** Every property and intent the mandate covered: what depended on it. */
  readonly coverage: ReadonlyArray<{ readonly propertyId: string; readonly intent: ListingIntent }>;
  readonly reason: string;
  readonly endedAt: string;
}
