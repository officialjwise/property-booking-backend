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

export type Resource = UserResource | SessionResource;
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
} as const satisfies Record<Action, ResourceType>;

export type ResourceFor<A extends Action> = Extract<
  Resource,
  { readonly type: (typeof ACTION_RESOURCE_TYPES)[A] }
>;
