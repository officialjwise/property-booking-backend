import type { IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { ListingIntent, MandateStatus } from './enums';

/**
 * Mandates and commercial terms. ORG-016 to ORG-028.
 *
 * A mandate is the only thing that gives an organization authority over a
 * property it does not own: the owner grants it, for named properties and
 * intents, for a period, on commission terms. Changing the terms makes a new
 * version; what was in force on any past date stays readable. Every path is
 * relative to `/api/v1`.
 */

/** How a mandate's commission is stated. Never a float. */
export const CommissionBasis = {
  /** Basis points of the transaction value: 250 is 2.5%. */
  Percentage: 'percentage',
  /** A fixed amount in minor units of a currency. */
  FixedAmount: 'fixed_amount',
} as const;
export type CommissionBasis = (typeof CommissionBasis)[keyof typeof CommissionBasis];

export interface CommissionTerms {
  readonly basis: CommissionBasis;
  /** For `percentage`: 1 to 10000 basis points. */
  readonly rateBasisPoints?: number;
  /** For `fixed_amount`. */
  readonly amount?: Money;
}

/**
 * `POST /mandates`. An administrator of the owning organization grants it,
 * as a draft offer; it confers authority once the receiving organization
 * accepts it (`POST /mandates/{id}/acceptances`). Every property must be
 * owned by the granting organization. A second live exclusive mandate for a
 * property and intent, or any mandate overlapping an exclusive one, is
 * refused with `EXCLUSIVE_MANDATE_CONFLICT`.
 */
export interface GrantMandateRequest {
  readonly grantingOrganizationId: Uuid;
  readonly receivingOrganizationId: Uuid;
  /** 1 to 50 properties. */
  readonly propertyIds: readonly Uuid[];
  readonly intents: readonly ListingIntent[];
  readonly isExclusive: boolean;
  /** Instants, so no time zone is assumed: the client converts the agreed dates. */
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  readonly commission: CommissionTerms;
}

/** `POST /mandates/{id}/versions`. New terms take effect now; the old version is kept. */
export interface ReviseMandateRequest {
  readonly endsAt?: IsoDateTime;
  readonly commission?: CommissionTerms;
}

/** `POST /mandates/{id}/revocations`. The owner, at any time, with immediate effect. */
export interface RevokeMandateRequest {
  /** Recorded, and shown to the receiving organization. 3 to 500 characters. */
  readonly reason: string;
}

export interface MandateVersionView {
  readonly version: number;
  readonly startsAt: IsoDateTime;
  readonly endsAt: IsoDateTime;
  readonly commission: CommissionTerms;
  /** When these terms took effect; they stay in force until the next version's. */
  readonly effectiveFrom: IsoDateTime;
  readonly createdAt: IsoDateTime;
}

export interface MandateView {
  readonly id: Uuid;
  readonly grantingOrganizationId: Uuid;
  readonly receivingOrganizationId: Uuid;
  readonly propertyIds: readonly Uuid[];
  readonly intents: readonly ListingIntent[];
  readonly isExclusive: boolean;
  readonly status: MandateStatus;
  /** The terms in force now. */
  readonly current: MandateVersionView;
  readonly grantedAt: IsoDateTime;
  readonly acceptedAt: IsoDateTime | null;
  readonly revokedAt: IsoDateTime | null;
  readonly revocationReason: string | null;
  readonly expiredAt: IsoDateTime | null;
}

/* --------------------------------------------------------- commercial terms */

export const PayoutSchedule = {
  Weekly: 'weekly',
  Monthly: 'monthly',
} as const;
export type PayoutSchedule = (typeof PayoutSchedule)[keyof typeof PayoutSchedule];

/**
 * `POST /admin/organizations/{id}/commercial-terms`. Platform administrators
 * and finance operators set an organization's terms with the platform. Never
 * edited: a change is a new version, effective from now.
 */
export interface SetCommercialTermsRequest {
  /** The platform's commission, 0 to 10000 basis points. */
  readonly commissionRateBasisPoints: number;
  readonly payoutSchedule: PayoutSchedule;
}

export interface CommercialTermsView {
  readonly organizationId: Uuid;
  readonly version: number;
  readonly commissionRateBasisPoints: number;
  readonly payoutSchedule: PayoutSchedule;
  readonly effectiveFrom: IsoDateTime;
}

/* -------------------------------------------------------------- eligibility */

/**
 * A condition for acting on a property: publishing it (phase 3), or being
 * assigned a viewing of it (phase 5). Every unmet one is returned, never only
 * the first. Phase 3 adds its own (completeness, media, moderation).
 */
export const AuthorityCondition = {
  OrganizationActive: 'organization_active',
  OrganizationVerified: 'organization_verified',
  LicenceValid: 'licence_valid',
  AuthorityHeld: 'authority_held',
} as const;
export type AuthorityCondition = (typeof AuthorityCondition)[keyof typeof AuthorityCondition];

/**
 * `GET /organizations/{id}/publishing-eligibility?propertyId=&intent=`.
 * Whether the organization, with the caller as the publishing agent, may
 * publish this property for this intent right now, as far as authority
 * goes. Read at the instant asked: a revoked or expired mandate, an expired
 * licence or a suspended organization shows here at once.
 */
export interface EligibilityView {
  readonly eligible: boolean;
  readonly unmetConditions: readonly AuthorityCondition[];
  /** How authority is held, when it is. */
  readonly authority: {
    readonly basis: 'ownership' | 'mandate';
    readonly mandateId: Uuid | null;
  } | null;
  readonly evaluatedAt: IsoDateTime;
}
