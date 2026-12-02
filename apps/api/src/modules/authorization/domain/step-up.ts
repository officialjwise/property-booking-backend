import type { Action } from './actions';
import type { UserSubject } from './subject';

/**
 * How long a re-authentication stays fresh. Short, because the operations
 * behind it are the ones an attacker holding a stolen session most wants.
 * A sign-in counts as a re-authentication: nobody is asked to prove twice in
 * a row who they are.
 */
export const STEP_UP_WINDOW_SECONDS = 300;

/** ACC-029. Populated as the operations it protects come into being. */
export const STEP_UP_ACTIONS: ReadonlySet<Action> = new Set<Action>([]);

function lastProofMs(subject: UserSubject): number {
  return Math.max(
    subject.authentication.authenticatedAt.getTime(),
    subject.authentication.stepUpAt?.getTime() ?? Number.NEGATIVE_INFINITY,
  );
}

export function stepUpValidUntil(subject: UserSubject): Date {
  return new Date(lastProofMs(subject) + STEP_UP_WINDOW_SECONDS * 1_000);
}

export function isStepUpFresh(subject: UserSubject, now: Date): boolean {
  return now.getTime() <= stepUpValidUntil(subject).getTime();
}
