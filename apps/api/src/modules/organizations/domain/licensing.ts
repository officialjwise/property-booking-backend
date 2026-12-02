import {
  LicenceStatus,
  OrganizationType,
  type IsoDate,
} from '@officialjwise/property-booking-contracts';
import { DateTime } from 'luxon';

/**
 * Markets that license agency practice, and the zone a licence's dates are
 * read in there. Ghana licenses real estate brokers, agents and salespersons
 * under the Real Estate Agency Act, 2020 (Act 1047). A market is added here
 * in a reviewed change, together with its zone, because a calendar date on a
 * licence means nothing until it is placed in one.
 *
 * Deliberately not a column: no time zone is stored for an organization or a
 * property in this phase.
 */
export const LICENSED_AGENCY_MARKETS: Readonly<Record<string, { readonly timeZone: string }>> = {
  GH: { timeZone: 'Africa/Accra' },
};

/** Organization types whose members practise as agents for others. */
export const AGENCY_PRACTICE_TYPES: readonly OrganizationType[] = [
  OrganizationType.Agency,
  OrganizationType.PropertyManager,
];

/**
 * ORG-013, LEG-002, TRU-017: whether acting for this organization needs a
 * practising licence. An owner marketing its own property does not practise
 * agency; an agency in a market that licenses agents does.
 */
export function requiresPractisingLicence(organization: {
  readonly type: OrganizationType;
  readonly countryCode: string;
}): boolean {
  return (
    AGENCY_PRACTICE_TYPES.includes(organization.type) &&
    Object.prototype.hasOwnProperty.call(LICENSED_AGENCY_MARKETS, organization.countryCode)
  );
}

/**
 * The instant a licence stops being valid: the start of the day after its
 * expiry date, in the zone of the market that issued it. Outside a licensed
 * market the date is read in UTC, which matters only for display there.
 */
export function licenceLapsesAt(expiresOn: IsoDate | string, countryCode: string): Date {
  const zone = LICENSED_AGENCY_MARKETS[countryCode]?.timeZone ?? 'UTC';
  const lapse = DateTime.fromISO(expiresOn, { zone }).plus({ days: 1 }).startOf('day');
  if (!lapse.isValid) {
    throw new TypeError(`Not a licence expiry date: ${expiresOn}`);
  }
  return lapse.toJSDate();
}

/** What the licence verification says, reduced to what licence status needs. */
export interface LicenceVerificationState {
  /** A case about this licence is open: drafted, submitted or in review. */
  readonly isOpen: boolean;
  /** The latest approval's validity, when there has been one and it was not superseded. */
  readonly approvedUntil: Date | null;
}

/**
 * ORG-013: a licence's status as of `now`, derived rather than stored. Valid
 * only while an approval covers `now` and the licence itself has not lapsed;
 * an approval can never outlast the licence it approved.
 */
export function licenceStatus(input: {
  readonly hasLicence: boolean;
  readonly lapsesAt: Date | null;
  readonly verification: LicenceVerificationState;
  readonly now: Date;
}): LicenceStatus {
  if (!input.hasLicence) {
    return LicenceStatus.NotRecorded;
  }
  const { approvedUntil, isOpen } = input.verification;
  const lapsed = input.lapsesAt !== null && input.lapsesAt.getTime() <= input.now.getTime();
  if (approvedUntil !== null) {
    if (!lapsed && approvedUntil.getTime() > input.now.getTime()) {
      return LicenceStatus.Valid;
    }
    return isOpen ? LicenceStatus.PendingVerification : LicenceStatus.Expired;
  }
  return isOpen ? LicenceStatus.PendingVerification : LicenceStatus.Unverified;
}
