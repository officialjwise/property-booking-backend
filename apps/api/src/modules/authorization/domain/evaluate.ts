import type { Action } from './actions';
import { DenialReason, deny, type Decision } from './decision';
import type { Policy } from './policy';
import { POLICIES } from './policy-table';
import { ACTION_RESOURCE_TYPES, type ResourceFor } from './resources';
import { STEP_UP_ACTIONS, isStepUpFresh } from './step-up';
import type { Subject } from './subject';

/**
 * The authorization decision, as a pure function of who, what, which and
 * when. No I/O, no clock read, no framework: everything it needs is passed
 * in, so the full role and resource matrix is testable in milliseconds.
 *
 * Order matters and is deliberate:
 *   1. an anonymous caller is unauthenticated, full stop
 *   2. a partner never acts on account resources (INV-E2)
 *   3. a resource of the wrong type is refused rather than coerced
 *   4. the action's policy decides, concealing existence where it must
 *   5. only then is step-up freshness required, so step-up is never
 *      requested for something the caller could not do anyway
 */
export function evaluate<A extends Action>(
  subject: Subject,
  action: A,
  resource: ResourceFor<A>,
  now: Date,
): Decision {
  if (subject.kind === 'anonymous') {
    return deny(DenialReason.Unauthenticated);
  }
  if (subject.kind !== 'user') {
    return deny(DenialReason.NotPermitted, { conceal: true });
  }
  if (resource.type !== ACTION_RESOURCE_TYPES[action]) {
    return deny(DenialReason.ResourceMismatch);
  }

  // The table is complete over `Action` by construction; the lookup cannot
  // miss, but TypeScript cannot correlate the key with the value's generic.
  const policy = POLICIES[action] as Policy<A>;
  const decision = policy(subject, resource, now);
  if (!decision.allowed) {
    return decision;
  }

  if (STEP_UP_ACTIONS.has(action) && !isStepUpFresh(subject, now)) {
    return deny(DenialReason.StepUpRequired);
  }
  return decision;
}
