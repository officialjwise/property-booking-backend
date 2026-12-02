import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import { isNotImpersonated, isOwner } from './rules';

/**
 * A person's own account: profile and sessions. Nobody else, including
 * platform staff and administrators of an organization the person belongs to,
 * acts on these: staff act through the administration area, and organization
 * roles govern organization resources only.
 */
export const ACCOUNT_POLICIES: AreaPolicies<
  'profile.read' | 'profile.update' | 'session.list' | 'session.revoke'
> = {
  'profile.read': (subject, user) => isOwner(subject, user.id),
  'profile.update': (subject, user) =>
    firstDenial(
      () => isOwner(subject, user.id),
      () => isNotImpersonated(subject),
    ),
  'session.list': (subject, user) => isOwner(subject, user.id),
  'session.revoke': (subject, session) =>
    firstDenial(
      () => isOwner(subject, session.ownerId),
      () => isNotImpersonated(subject),
    ),
};
