import { DenialReason, allow, deny, firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { MfaFactorResource } from '../resources';
import type { UserSubject } from '../subject';
import { isOwner, isOwnerActingInPerson } from './rules';

type AccountAction =
  | 'profile.read'
  | 'profile.update'
  | 'session.list'
  | 'session.revoke'
  | 'session.step_up'
  | 'credential.change'
  | 'personal_data.export'
  | 'mfa.read'
  | 'mfa.enrol'
  | 'mfa.activate'
  | 'mfa.remove'
  | 'mfa.recovery_codes.regenerate'
  | 'consent.read'
  | 'consent.record'
  | 'account.close'
  | 'notification.list'
  | 'notification.change';

/**
 * A person's own account: profile, sessions, credentials, second factors,
 * consent and data, and closing it. Nobody else acts on these, platform staff and administrators of an
 * organization the person belongs to included: staff act through the
 * administration area, and organization roles govern organization resources
 * only.
 *
 * Reading is open to an impersonating support agent, so they can see what the
 * person sees. Every change, and proving identity on the person's behalf, is
 * not.
 */
export const ACCOUNT_POLICIES: AreaPolicies<AccountAction> = {
  'profile.read': (subject, user) => isOwner(subject, user.id),
  'profile.update': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'session.list': (subject, user) => isOwner(subject, user.id),
  'session.revoke': (subject, session) => isOwnerActingInPerson(subject, session.ownerId),
  'session.step_up': (subject, session) => isOwnerActingInPerson(subject, session.ownerId),
  'credential.change': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'personal_data.export': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'mfa.read': (subject, user) => isOwner(subject, user.id),
  'mfa.enrol': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'mfa.activate': (subject, factor) => isOwnerActingInPerson(subject, factor.ownerId),
  'mfa.remove': (subject, factor) =>
    firstDenial(
      () => isOwnerActingInPerson(subject, factor.ownerId),
      () => staffKeepTheirLastFactor(subject, factor),
    ),
  'mfa.recovery_codes.regenerate': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'consent.read': (subject, user) => isOwner(subject, user.id),
  'consent.record': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'account.close': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'notification.list': (subject, user) => isOwner(subject, user.id),
  'notification.change': (subject, user) => isOwnerActingInPerson(subject, user.id),
};

/**
 * ACC-025, ADM-002: a person holding any platform role cannot remove their
 * last active second factor. Held, not effective: a staff member must keep it
 * even when signed in without it, or the role could be orphaned. The
 * database refuses the same change on its own (mfa_factors_staff_keep_one).
 */
function staffKeepTheirLastFactor(subject: UserSubject, factor: MfaFactorResource): Decision {
  return factor.isLastActiveFactor && subject.assignedPlatformRoles.length > 0
    ? deny(DenialReason.MfaMandatory)
    : allow();
}
