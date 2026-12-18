import { PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import type { SupportCaseResource } from '../resources';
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
  | 'support_case_queue.read';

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
};
