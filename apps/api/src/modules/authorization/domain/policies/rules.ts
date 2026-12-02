import { DenialReason, allow, deny, firstDenial, type Decision } from '../decision';
import type { UserSubject } from '../subject';

/**
 * The building blocks every area's policies are written from. A rule is a
 * pure function returning a decision; policies combine them with
 * `firstDenial`, so each rule is stated once and reads the same everywhere.
 */

/**
 * The resource belongs to the subject. Anything else is reported as absent:
 * whether another person has a session, a factor or a consent record is
 * itself personal information.
 */
export function isOwner(subject: UserSubject, ownerId: string): Decision {
  return subject.userId === ownerId ? allow() : deny(DenialReason.NotPermitted, { conceal: true });
}

/**
 * Impersonation lets support see what a user sees. It never lets support act
 * as the user: a change to a person's own account is theirs alone.
 */
export function isNotImpersonated(subject: UserSubject): Decision {
  return subject.impersonatorId === null ? allow() : deny(DenialReason.ImpersonationForbidden);
}

/** The resource is the subject's own, and the subject is acting in person. */
export function isOwnerActingInPerson(subject: UserSubject, ownerId: string): Decision {
  return firstDenial(
    () => isOwner(subject, ownerId),
    () => isNotImpersonated(subject),
  );
}
