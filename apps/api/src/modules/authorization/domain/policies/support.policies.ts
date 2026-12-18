import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { allow, firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import type { ImpersonationResource, SupportCaseResource } from '../resources';
import type { UserSubject } from '../subject';
import {
  holdsRole,
  isNotImpersonated,
  isNotSelf,
  isOwner,
  isOwnerActingInPerson,
  staffOr,
} from './rules';

type SupportAction =
  | 'support_case.open'
  | 'support_case.read'
  | 'support_case.reply'
  | 'support_case.note'
  | 'support_case.manage'
  | 'support_case_queue.read'
  | 'impersonation_consent.grant'
  | 'impersonation_consent.withdraw'
  | 'impersonation.start'
  | 'impersonation.end';

/** Who works support cases. */
const SUPPORT_STAFF = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** Staff work someone else's case, in person, never their own. */
function worksCase(subject: UserSubject, supportCase: SupportCaseResource) {
  return firstDenial(
    () => holdsRole(subject, SUPPORT_STAFF),
    () => isNotImpersonated(subject),
    () => isNotSelf(subject, supportCase.requesterId),
  );
}

/**
 * Support cases. ADM-024.
 *
 * Anyone signed in opens a case about something of theirs, and reads and
 * answers their own. To anyone else a case does not exist. Support staff read
 * every case, write notes the requester never sees, and move and assign
 * cases, but not their own: a member of staff who needs help is a requester
 * like anyone else.
 */
export const SUPPORT_POLICIES: AreaPolicies<SupportAction> = {
  'support_case.open': (subject, user) => isOwnerActingInPerson(subject, user.id),
  'support_case.read': (subject, supportCase) =>
    staffOr(subject, SUPPORT_STAFF, () => isOwner(subject, supportCase.requesterId)),
  'support_case.reply': (subject, supportCase) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => staffOr(subject, SUPPORT_STAFF, () => isOwner(subject, supportCase.requesterId)),
    ),
  'support_case.note': worksCase,
  'support_case.manage': worksCase,
  'support_case_queue.read': (subject) => holdsRole(subject, SUPPORT_STAFF),
  // ADM-025. The consent is the requester's alone, given and withdrawn in
  // person. Viewing the site as them is support's, on someone else's case,
  // with a fresh step-up (`STEP_UP_ACTIONS`); whether the case is open, the
  // consent in force and the requester no member of staff, the use-case
  // checks under the case's lock.
  'impersonation_consent.grant': (subject, supportCase) =>
    isOwnerActingInPerson(subject, supportCase.requesterId),
  'impersonation_consent.withdraw': (subject, supportCase) =>
    isOwnerActingInPerson(subject, supportCase.requesterId),
  'impersonation.start': worksCase,
  'impersonation.end': (subject, impersonation: ImpersonationResource) =>
    firstDenial(
      () => holdsRole(subject, SUPPORT_STAFF),
      () => isNotImpersonated(subject),
      () =>
        impersonation.startedBy === subject.userId
          ? allow()
          : holdsRole(subject, [PlatformRole.Administrator]),
    ),
};
