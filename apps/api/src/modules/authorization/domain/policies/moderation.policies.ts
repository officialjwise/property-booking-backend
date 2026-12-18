import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { firstDenial } from '../decision';
import type { AreaPolicies } from '../policy';
import {
  holdsOrganizationRole,
  holdsRole,
  isMemberOf,
  isNotImpersonated,
  isNotSelf,
  staffOr,
} from './rules';

type ModerationAction =
  | 'content.report'
  | 'moderation_queue.read'
  | 'moderation_flag.read'
  | 'moderation_flag.claim'
  | 'moderation_flag.decide'
  | 'moderation.take_down'
  | 'moderation_decision.list'
  | 'moderation_appeal.create'
  | 'moderation_appeal.decide';

const MODERATORS = [PlatformRole.Moderator];
const ADMINISTRATOR = [OrganizationRole.Administrator];

/**
 * Moderation. TRU-026 to TRU-033, ADM-006 to ADM-011.
 *
 * Anyone signed in reports what is published. Moderators, and nobody else on
 * the platform, work the queue and decide; they act on published content
 * only, and this file grants them nothing on verification, evidence,
 * payments or location (SRS 3.1, INV-D7). The organization whose content it
 * is sees what was decided and why, and its administrators appeal, once; the
 * appeal is decided by a moderator who did not make the decision (TRU-030).
 * An impersonating support agent can do none of it.
 */
export const MODERATION_POLICIES: AreaPolicies<ModerationAction> = {
  // TRU-026: anyone signed in, in person. Whether the content is published,
  // and so reportable, is the use-case's to say: 404 otherwise.
  'content.report': (subject) => isNotImpersonated(subject),
  'moderation_queue.read': (subject) => holdsRole(subject, MODERATORS),
  // Who reported it is never shown, even here; what was reported is.
  'moderation_flag.read': (subject) => holdsRole(subject, MODERATORS),
  'moderation_flag.claim': (subject) =>
    firstDenial(
      () => holdsRole(subject, MODERATORS),
      () => isNotImpersonated(subject),
    ),
  // Holding the flag's claim is checked by the use-case, which answers
  // QUEUE_ITEM_CLAIMED rather than a bare 403.
  'moderation_flag.decide': (subject) =>
    firstDenial(
      () => holdsRole(subject, MODERATORS),
      () => isNotImpersonated(subject),
    ),
  // ADM-019: taken down at once, without a report, by a moderator or a
  // platform administrator; appealable like any decision.
  'moderation.take_down': (subject) =>
    firstDenial(
      () => holdsRole(subject, [...MODERATORS, PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
  // TRU-029: the organization sees what was decided about its content, and why.
  'moderation_decision.list': (subject, organization) =>
    staffOr(subject, MODERATORS, () => isMemberOf(subject, organization.id)),
  // TRU-030: its administrators appeal, in person.
  'moderation_appeal.create': (subject, decision) =>
    firstDenial(
      () => isNotImpersonated(subject),
      () => holdsOrganizationRole(subject, decision.organizationId, ADMINISTRATOR),
    ),
  // TRU-030: a moderator, never the one whose decision is appealed. The
  // database refuses it too (`moderation_appeals_another_decides`).
  'moderation_appeal.decide': (subject, appeal) =>
    firstDenial(
      () => holdsRole(subject, MODERATORS),
      () => isNotImpersonated(subject),
      () => isNotSelf(subject, appeal.originalDeciderId),
    ),
};
