import type { Action } from './actions';
import type { Decision } from './decision';
import type { ResourceFor } from './resources';
import type { UserSubject } from './subject';

/**
 * A policy answers one question: may this subject perform this action on
 * this specific resource. It is a pure function. Step-up freshness is applied
 * after it, by `evaluate`, so nobody is asked to re-authenticate for something
 * they could not do anyway.
 */
export type Policy<A extends Action> = (
  subject: UserSubject,
  resource: ResourceFor<A>,
  now: Date,
) => Decision;

/** One policy per action, with no gaps: the compiler refuses a table missing one. */
export type PolicyTable = { readonly [A in Action]: Policy<A> };

/** The policies an area of the product contributes to the table. */
export type AreaPolicies<A extends Action> = { readonly [K in A]: Policy<K> };
