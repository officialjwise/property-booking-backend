import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { allow, firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { ManagedAccountResource } from '../resources';
import type { UserSubject } from '../subject';
import { holdsRole, isNotImpersonated, isNotSelf } from './rules';

type AdministrationAction =
  | 'user.suspend'
  | 'user.reinstate'
  | 'platform_role.grant'
  | 'platform_role.revoke'
  | 'mfa_reset.request'
  | 'mfa_reset.approve'
  | 'mfa_reset.refuse'
  | 'mfa_reset.read'
  | 'user.warn'
  | 'warning.withdraw'
  | 'warning.read'
  | 'platform_overview.read'
  | 'person_directory.read'
  | 'organization_directory.read'
  | 'listing_directory.read'
  | 'booking_directory.read'
  | 'audit_event.read';

/** Who may restrict an account: the people who handle abuse reports. */
const ACCOUNT_ENFORCERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];
/** Who may change who is staff: administrators only. */
const ROLE_ADMINISTRATORS = [PlatformRole.Administrator];

/**
 * Who may search each directory: exactly the staff who may already open one
 * of its rows by its id, so a list shows nobody anything new. Kept in step
 * with `organization.read`, `listing.read` and `booking.read`.
 */
const DIRECTORY_READERS = {
  people: ACCOUNT_ENFORCERS,
  organizations: [
    PlatformRole.Administrator,
    PlatformRole.SupportAgent,
    PlatformRole.VerificationOfficer,
  ],
  listings: [PlatformRole.Administrator, PlatformRole.SupportAgent],
  bookings: [PlatformRole.Administrator, PlatformRole.SupportAgent, PlatformRole.FinanceOperator],
} as const;

/**
 * Platform staff acting on other people's accounts. ADM-001, ADM-003.
 *
 * Every rule needs an effective role, which means a multi-factor session,
 * and refuses acting on one's own account: an administrator cannot suspend
 * themselves out of reach of review or grant themselves another role. None of
 * it is available to an impersonating support agent. A support agent may
 * restrict ordinary accounts, never a staff account: otherwise a support
 * agent could lock the administrators out.
 *
 * These are not concealed: the existence of the administration area is not a
 * secret, and the route guard refuses a caller without the role before any
 * account is looked up, so a refusal says nothing about whether the target
 * exists.
 */
export const ADMINISTRATION_POLICIES: AreaPolicies<AdministrationAction> = {
  'user.suspend': (subject, account) => mayRestrict(subject, account),
  'user.reinstate': (subject, account) => mayRestrict(subject, account),
  'platform_role.grant': (subject, assignment) =>
    firstDenial(
      () => holdsRole(subject, ROLE_ADMINISTRATORS),
      () => isNotImpersonated(subject),
      () => isNotSelf(subject, assignment.userId),
    ),
  'platform_role.revoke': (subject, assignment) =>
    firstDenial(
      () => holdsRole(subject, ROLE_ADMINISTRATORS),
      () => isNotImpersonated(subject),
      () => isNotSelf(subject, assignment.userId),
    ),
  // ACC-030: asking is an enforcer's, as a suspension is, under the same
  // rules; completing is a second administrator's, never the asker's.
  'mfa_reset.request': (subject, account) => mayRestrict(subject, account),
  'mfa_reset.approve': (subject, reset) =>
    firstDenial(
      () => holdsRole(subject, ROLE_ADMINISTRATORS),
      () => isNotImpersonated(subject),
      () => isNotSelf(subject, reset.userId),
      () => isNotSelf(subject, reset.requestedBy),
    ),
  // Any enforcer who may ask may also refuse, the asker included: that is
  // withdrawing it. Refusing changes nothing on the account.
  'mfa_reset.refuse': (subject, reset) =>
    mayRestrict(subject, {
      type: 'managed_account',
      id: reset.userId,
      platformRoles: reset.platformRoles,
    }),
  'mfa_reset.read': (subject) => holdsRole(subject, ACCOUNT_ENFORCERS),
  // ADM-019, ADM-023: a warning is a restriction's lightest form, given and
  // withdrawn by whoever may restrict the account.
  'user.warn': (subject, account) => mayRestrict(subject, account),
  'warning.withdraw': (subject, account) => mayRestrict(subject, account),
  'warning.read': (subject) => holdsRole(subject, ACCOUNT_ENFORCERS),
  // Counts alone, of no one in particular: the one read the analyst has.
  'platform_overview.read': (subject) => holdsRole(subject, Object.values(PlatformRole)),
  'person_directory.read': (subject) => holdsRole(subject, DIRECTORY_READERS.people),
  'organization_directory.read': (subject) => holdsRole(subject, DIRECTORY_READERS.organizations),
  'listing_directory.read': (subject) => holdsRole(subject, DIRECTORY_READERS.listings),
  'booking_directory.read': (subject) => holdsRole(subject, DIRECTORY_READERS.bookings),
  'audit_event.read': (subject) => holdsRole(subject, ROLE_ADMINISTRATORS),
};

function mayRestrict(subject: UserSubject, account: ManagedAccountResource): Decision {
  return firstDenial(
    () => holdsRole(subject, ACCOUNT_ENFORCERS),
    () => isNotImpersonated(subject),
    () => isNotSelf(subject, account.id),
    () => staffAccountsAnswerToAdministrators(subject, account),
  );
}

function staffAccountsAnswerToAdministrators(
  subject: UserSubject,
  account: ManagedAccountResource,
): Decision {
  return account.platformRoles.length > 0 ? holdsRole(subject, ROLE_ADMINISTRATORS) : allow();
}
