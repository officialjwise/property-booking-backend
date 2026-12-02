import type { AreaPolicies } from '../policy';
import { isOwner, isOwnerActingInPerson } from './rules';

type AccountAction =
  | 'profile.read'
  | 'profile.update'
  | 'session.list'
  | 'session.revoke'
  | 'session.step_up'
  | 'credential.change'
  | 'personal_data.export';

/**
 * A person's own account: profile, sessions, credentials and data. Nobody
 * else acts on these, platform staff and administrators of an organization
 * the person belongs to included: staff act through the administration area,
 * and organization roles govern organization resources only.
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
};
