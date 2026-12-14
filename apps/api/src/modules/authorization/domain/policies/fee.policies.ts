import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import type { UserSubject } from '../subject';
import type { Decision } from '../decision';
import { holdsOrganizationRole, holdsRole, isMemberOf, isNotImpersonated, staffOr } from './rules';

type FeeAction =
  | 'listing_fee.set'
  | 'listing_fee_invoice.issue'
  | 'listing_fee_invoice.read'
  | 'listing_fee_dispute.read'
  | 'listing_fee_dispute.respond'
  | 'fee_reconciliation.run'
  | 'fee_reconciliation.read'
  | 'fee_reconciliation.resolve';

/**
 * Members who look after an organization's listings or its bills: they
 * invoice a listing's next period and pay it.
 */
const BILLING_MEMBERS = [
  OrganizationRole.Administrator,
  OrganizationRole.Agent,
  OrganizationRole.Finance,
];

/** Staff who read any organization's fee invoices: finance for the money, support for a complaint. */
const INVOICE_STAFF = [
  PlatformRole.Administrator,
  PlatformRole.FinanceOperator,
  PlatformRole.SupportAgent,
];

/** Staff who keep the platform's books: they work disputes and reconcile fee payments. */
const FINANCE = [PlatformRole.Administrator, PlatformRole.FinanceOperator];

/** Finance staff acting as themselves: never through someone else's session. */
function financeInPerson(subject: UserSubject): Decision {
  return firstDenial(
    () => holdsRole(subject, FINANCE),
    () => isNotImpersonated(subject),
  );
}

/**
 * Listing fees (ADR-0010). Platform administrators set the fee schedule, in
 * person, and setting it also needs a fresh re-authentication
 * (`STEP_UP_ACTIONS`); anyone may read it, so it has no read action (FEE-001,
 * FEE-003). The listing organization's administrators, agents and finance
 * members invoice and pay a listing's periods; any member and invoice staff
 * read them. Nothing is invoiced or paid through another person's session.
 *
 * Disputes and reconciliation of fee payments (PAY-050 to PAY-054) are
 * finance staff's: they read them, and act on them in person.
 */
export const FEE_POLICIES: AreaPolicies<FeeAction> = {
  'listing_fee.set': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
  'listing_fee_invoice.issue': (subject, listing) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, listing.organizationId, BILLING_MEMBERS),
    ),
  'listing_fee_invoice.read': (subject, listing) =>
    staffOr(subject, INVOICE_STAFF, () => isMemberOf(subject, listing.organizationId)),
  'listing_fee_dispute.read': (subject) => holdsRole(subject, FINANCE),
  'listing_fee_dispute.respond': (subject) => financeInPerson(subject),
  'fee_reconciliation.run': (subject) => financeInPerson(subject),
  'fee_reconciliation.read': (subject) => holdsRole(subject, FINANCE),
  'fee_reconciliation.resolve': (subject) => financeInPerson(subject),
};
