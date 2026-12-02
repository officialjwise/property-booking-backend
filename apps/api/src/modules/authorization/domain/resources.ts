import type { PlatformRole } from '@officialjwise/property-booking-contracts';
import type { Action } from './actions';

/**
 * Resource descriptors.
 *
 * Plain values describing the specific thing being acted on, built by the
 * module that owns it. Authorization never loads a resource itself, which is
 * what keeps this module free of every other module's tables.
 */

/** A person's account, as the target of an action. */
export interface UserResource {
  readonly type: 'user';
  readonly id: string;
}

export interface SessionResource {
  readonly type: 'session';
  readonly id: string;
  readonly ownerId: string;
}

export interface MfaFactorResource {
  readonly type: 'mfa_factor';
  readonly id: string;
  readonly ownerId: string;
  /** Removing it would leave the owner with no active second factor. */
  readonly isLastActiveFactor: boolean;
}

/**
 * A person's account as the target of a staff action. It carries the staff
 * roles the account holds, because a staff account answers to administrators
 * alone.
 */
export interface ManagedAccountResource {
  readonly type: 'managed_account';
  readonly id: string;
  readonly platformRoles: readonly PlatformRole[];
}

/** A platform role, held or to be held by a person. */
export interface PlatformRoleAssignmentResource {
  readonly type: 'platform_role_assignment';
  readonly userId: string;
  readonly role: PlatformRole;
}

export type Resource =
  | UserResource
  | SessionResource
  | MfaFactorResource
  | ManagedAccountResource
  | PlatformRoleAssignmentResource;
export type ResourceType = Resource['type'];

/**
 * Which resource each action is evaluated against. `satisfies` makes a new
 * action without an entry here a compile error rather than a runtime surprise.
 */
export const ACTION_RESOURCE_TYPES = {
  'profile.read': 'user',
  'profile.update': 'user',
  'session.list': 'user',
  'session.revoke': 'session',
  'session.step_up': 'session',
  'credential.change': 'user',
  'personal_data.export': 'user',
  'mfa.read': 'user',
  'mfa.enrol': 'user',
  'mfa.activate': 'mfa_factor',
  'mfa.remove': 'mfa_factor',
  'mfa.recovery_codes.regenerate': 'user',
  'consent.read': 'user',
  'consent.record': 'user',
  'account.close': 'user',
  'user.suspend': 'managed_account',
  'user.reinstate': 'managed_account',
  'platform_role.grant': 'platform_role_assignment',
  'platform_role.revoke': 'platform_role_assignment',
} as const satisfies Record<Action, ResourceType>;

export type ResourceFor<A extends Action> = Extract<
  Resource,
  { readonly type: (typeof ACTION_RESOURCE_TYPES)[A] }
>;
