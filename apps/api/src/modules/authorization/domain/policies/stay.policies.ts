import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { DenialReason, deny, firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { BookingResource } from '../resources';
import { holdsEffectiveRole, type UserSubject } from '../subject';
import {
  holdsOrganizationRole,
  holdsRole,
  isMemberOf,
  isNotImpersonated,
  isOwner,
  isOwnerActingInPerson,
  staffOr,
} from './rules';

type StayAction =
  | 'cancellation_policy.create'
  | 'cancellation_policy.read'
  | 'rate_plan.create'
  | 'rate_plan.read'
  | 'rate_plan.update'
  | 'availability.read'
  | 'availability.update'
  | 'tax_rule.manage'
  | 'tax_rule.read'
  | 'stay_quote.create'
  | 'stay_quote.read'
  | 'stay_hold.create'
  | 'stay_hold.read'
  | 'stay_hold.release'
  | 'booking.create'
  | 'booking.list_own'
  | 'booking.list'
  | 'booking.read'
  | 'booking.cancel'
  | 'booking.amend'
  | 'booking.record_stay'
  | 'booking.respond'
  | 'reconciliation.read';

/** Members who keep a unit's calendar and look after guests. */
const FRONT_DESK = [OrganizationRole.Administrator, OrganizationRole.Agent];

/** Staff who may read an organization's rates and bookings, to resolve a complaint. */
const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** Staff who read a booking: support, and finance for its money. */
const BOOKING_STAFF = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
  PlatformRole.FinanceOperator,
];

/** Staff who keep the platform's taxes and work its reconciliation. */
const FINANCE = [PlatformRole.Administrator, PlatformRole.FinanceOperator];

function administer(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => holdsOrganizationRole(subject, organizationId, [OrganizationRole.Administrator]),
    () => isNotImpersonated(subject),
  );
}

function frontDesk(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => holdsOrganizationRole(subject, organizationId, FRONT_DESK),
    () => isNotImpersonated(subject),
  );
}

function memberRead(subject: UserSubject, organizationId: string): Decision {
  return staffOr(subject, STAFF_READERS, () => isMemberOf(subject, organizationId));
}

function finance(subject: UserSubject): Decision {
  return firstDenial(
    () => holdsRole(subject, FINANCE),
    () => isNotImpersonated(subject),
  );
}

/**
 * Allowed when any route allows. Otherwise the open refusal if there is one;
 * only when every route conceals is the booking reported absent.
 */
function eitherOf(...decisions: Array<() => Decision>): Decision {
  const denials: Decision[] = [];
  for (const decide of decisions) {
    const decision = decide();
    if (decision.allowed) {
      return decision;
    }
    denials.push(decision);
  }
  return (
    denials.find((denial) => !denial.allowed && !denial.concealExistence) ??
    denials[0] ??
    deny(DenialReason.NotPermitted, { conceal: true })
  );
}

/** The guest, members of either organization, and support and finance staff. */
function readsBooking(subject: UserSubject, booking: BookingResource): Decision {
  return staffOr(subject, BOOKING_STAFF, () =>
    eitherOf(
      () => isOwner(subject, booking.guestUserId),
      () => isMemberOf(subject, booking.organizationId),
      () => isMemberOf(subject, booking.hostOrganizationId),
    ),
  );
}

/**
 * A change to a booking. Someone who may see the booking is refused openly:
 * they know it exists. Only someone who may not even see it is told it does
 * not exist, whichever route refused them (ORG-006).
 */
function changingBooking(
  subject: UserSubject,
  booking: BookingResource,
  decide: () => Decision,
): Decision {
  const decision = decide();
  if (decision.allowed || !decision.concealExistence) {
    return decision;
  }
  return readsBooking(subject, booking).allowed ? deny(DenialReason.NotPermitted) : decision;
}

/**
 * Short stays: rates, availability, quotes, holds and bookings (RATE-001 to
 * RATE-034, BOOK-001 to BOOK-042).
 *
 * The organization that owns a unit keeps its rates and cancellation
 * policies (administrators) and its calendar (administrators and agents).
 * A guest's quotes, holds and bookings are the guest's own, made in person.
 * A booking is seen by its guest, by members of the organization that sold
 * it and of the one whose unit it is, and by support and finance staff. The
 * guest cancels or amends in person; either organization's front desk
 * cancels or records the stay; the listing organization's front desk
 * answers a requested reservation; a platform administrator cancels, in
 * person.
 * Nothing is written while impersonating.
 */
export const STAY_POLICIES: AreaPolicies<StayAction> = {
  'cancellation_policy.create': (subject, organization) => administer(subject, organization.id),
  'cancellation_policy.read': (subject, organization) => memberRead(subject, organization.id),
  'rate_plan.create': (subject, unit) => administer(subject, unit.organizationId),
  'rate_plan.read': (subject, unit) => memberRead(subject, unit.organizationId),
  'rate_plan.update': (subject, unit) => administer(subject, unit.organizationId),
  'availability.read': (subject, unit) => memberRead(subject, unit.organizationId),
  'availability.update': (subject, unit) => frontDesk(subject, unit.organizationId),
  'tax_rule.manage': (subject) => finance(subject),
  'tax_rule.read': (subject) => holdsRole(subject, [...FINANCE, PlatformRole.SupportAgent]),

  // Anyone signed in may ask what a stay costs, in person. Whether the
  // listing is public and bookable is the use-case's to say.
  'stay_quote.create': (subject) => isNotImpersonated(subject),
  'stay_quote.read': (subject, user) => isOwner(subject, user.id),
  'stay_hold.create': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'stay_hold.read': (subject, user) => isOwner(subject, user.id),
  'stay_hold.release': (subject, user) => isOwnerActingInPerson(subject, user.id),

  'booking.create': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'booking.list_own': (subject, user) => isOwner(subject, user.id),
  'booking.list': (subject, organization) => memberRead(subject, organization.id),
  'booking.read': (subject, booking) => readsBooking(subject, booking),
  'booking.cancel': (subject, booking) =>
    changingBooking(subject, booking, () =>
      holdsEffectiveRole(subject, [PlatformRole.Administrator])
        ? isNotImpersonated(subject)
        : eitherOf(
            () => isOwnerActingInPerson(subject, booking.guestUserId),
            () => frontDesk(subject, booking.organizationId),
            () => frontDesk(subject, booking.hostOrganizationId),
          ),
    ),
  'booking.amend': (subject, booking) =>
    changingBooking(subject, booking, () => isOwnerActingInPerson(subject, booking.guestUserId)),
  'booking.record_stay': (subject, booking) =>
    changingBooking(subject, booking, () =>
      eitherOf(
        () => frontDesk(subject, booking.organizationId),
        () => frontDesk(subject, booking.hostOrganizationId),
      ),
    ),
  // BOOK-044: the organization that listed the stay answers its requests,
  // through the members who keep its calendar. Not the unit's organization
  // when that is another: the listing is the agency's word to the guest.
  'booking.respond': (subject, booking) =>
    changingBooking(subject, booking, () => frontDesk(subject, booking.organizationId)),
  'reconciliation.read': (subject) => holdsRole(subject, FINANCE),
};
