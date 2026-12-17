import { OrganizationRole, PlatformRole } from '@officialjwise/property-booking-contracts';
import { DenialReason, allow, deny, firstDenial, type Decision } from '../decision';
import type { AreaPolicies } from '../policy';
import type { UserSubject } from '../subject';
import {
  holdsOrganizationRole,
  holdsRole,
  isMemberOf,
  isNotImpersonated,
  isOwner,
  staffOr,
} from './rules';

type EngagementAction =
  | 'enquiry.create'
  | 'enquiry.list_own'
  | 'lead.list'
  | 'lead.read'
  | 'lead.update'
  | 'lead.assign'
  | 'lead_settings.read'
  | 'lead_settings.update'
  | 'lead_statistics.read'
  | 'conversation.list_own'
  | 'conversation.list'
  | 'booking_conversation.open'
  | 'conversation.read'
  | 'conversation.message'
  | 'offer.create'
  | 'offer.read'
  | 'offer.list'
  | 'offer.list_own'
  | 'offer.respond'
  | 'offer.withdraw'
  | 'offer_acceptance_notice.create'
  | 'contact_disclosure.create'
  | 'viewing.request'
  | 'viewing.create'
  | 'viewing.list'
  | 'viewing.list_own'
  | 'viewing.read'
  | 'viewing.update'
  | 'viewing.propose'
  | 'viewing.confirm'
  | 'viewing.cancel'
  | 'viewing.complete'
  | 'viewing.assign'
  | 'viewing_assignment.list'
  | 'viewing_travel.record'
  | 'viewing_travel.list'
  | 'viewing_settings.read'
  | 'viewing_settings.update'
  | 'tracking_session.create'
  | 'tracking_session.read'
  | 'tracking_consent.grant'
  | 'tracking_consent.decline'
  | 'tracking_consent.revoke'
  | 'tracking_sample.submit'
  | 'tracking_stream.open';

/** Members who work leads and attend viewings (LEAD-010). */
const LEAD_WORKERS = [OrganizationRole.Administrator, OrganizationRole.Agent];

/**
 * Staff who may read an organization's leads, offers and viewings, to
 * resolve a complaint. Not a conversation, which is between its two sides,
 * and never a position (INV-C10).
 */
const STAFF_READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

/** The person on the other side of the organization: who enquired, offered or is to view. */
function isParty(subject: UserSubject, userId: string): Decision {
  return isOwner(subject, userId);
}

/** Acting in person as the party. */
function partyInPerson(subject: UserSubject, userId: string): Decision {
  return firstDenial(
    () => isParty(subject, userId),
    () => isNotImpersonated(subject),
  );
}

/** Working the organization's leads in person: an administrator or agent. */
function leadWork(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => holdsOrganizationRole(subject, organizationId, LEAD_WORKERS),
    () => isNotImpersonated(subject),
  );
}

function administer(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => holdsOrganizationRole(subject, organizationId, [OrganizationRole.Administrator]),
    () => isNotImpersonated(subject),
  );
}

function memberRead(subject: UserSubject, organizationId: string): Decision {
  return staffOr(subject, STAFF_READERS, () => isMemberOf(subject, organizationId));
}

/**
 * Allowed when any route allows. Otherwise the open refusal if there is one,
 * since a subject refused openly on one route can see the thing anyway; and
 * only when every route conceals is the thing reported absent.
 */
function eitherOf(...decisions: Array<() => Decision>): Decision {
  const denials: Decision[] = [];
  for (const decide of decisions) {
    const decision = decide();
    if (decision.allowed) {
      return decision;
    }
    denials.push(decision);
  }
  return (
    denials.find((denial) => !denial.allowed && !denial.concealExistence) ??
    denials[0] ??
    deny(DenialReason.NotPermitted, { conceal: true })
  );
}

/**
 * Asking about a published listing from outside the organization that
 * handles it, in person. A member enquiring about the organization's own
 * listing would be a lead the organization made for itself.
 */
function askAbout(subject: UserSubject, organizationId: string): Decision {
  return firstDenial(
    () => isNotImpersonated(subject),
    () =>
      subject.memberships.some((membership) => membership.organizationId === organizationId)
        ? deny(DenialReason.NotPermitted)
        : allow(),
  );
}

/**
 * Enquiries, leads, conversations, offers and contact disclosure (LEAD-001
 * to LEAD-026, MSG-001 to MSG-011); viewings (TRK-001 to TRK-015); and live
 * tracking (TRK-016 to TRK-042).
 *
 * The person who enquired sees their own side and nothing of the
 * organization's working: never another person's offer (LEAD-022), never the
 * organization's safety note. A member sees the organization's leads and
 * viewings; administrators and agents work them. Nothing is written while
 * impersonating, and a position is never read while impersonating or by
 * staff (INV-C10). Live tracking is decided per participant here and per
 * role (sharer, named recipient) in the use-case, against the session as it
 * stands at that moment (TRK-025).
 */
export const ENGAGEMENT_POLICIES: AreaPolicies<EngagementAction> = {
  'enquiry.create': (subject, listing) => askAbout(subject, listing.organizationId),
  'enquiry.list_own': (subject, user) => isOwner(subject, user.id),
  'lead.list': (subject, organization) => memberRead(subject, organization.id),
  'lead.read': (subject, lead) => memberRead(subject, lead.organizationId),
  'lead.update': (subject, lead) => leadWork(subject, lead.organizationId),
  'lead.assign': (subject, lead) => leadWork(subject, lead.organizationId),
  'lead_settings.read': (subject, organization) => memberRead(subject, organization.id),
  'lead_settings.update': (subject, organization) => administer(subject, organization.id),
  'lead_statistics.read': (subject, organization) => memberRead(subject, organization.id),

  'conversation.list_own': (subject, user) => isOwner(subject, user.id),
  // The inbox: the organization's own members, and no member of staff (MSG-010).
  'conversation.list': (subject, organization) => isMemberOf(subject, organization.id),
  // MSG-002: the two sides of a booking's conversation are its guest and the
  // organization that listed the stay, which is the guest's one counterpart
  // even where the unit is another organization's (BOOK-044).
  'booking_conversation.open': (subject, booking) =>
    eitherOf(
      () => partyInPerson(subject, booking.guestUserId),
      () => leadWork(subject, booking.organizationId),
    ),
  'conversation.read': (subject, conversation) =>
    eitherOf(
      () => isParty(subject, conversation.seekerUserId),
      () => isMemberOf(subject, conversation.organizationId),
    ),
  'conversation.message': (subject, conversation) =>
    eitherOf(
      () => partyInPerson(subject, conversation.seekerUserId),
      () => leadWork(subject, conversation.organizationId),
    ),

  'offer.create': (subject, listing) => askAbout(subject, listing.organizationId),
  'offer.read': (subject, offer) =>
    eitherOf(
      () => isParty(subject, offer.offerorUserId),
      () => memberRead(subject, offer.organizationId),
      () => isMemberOf(subject, offer.ownerOrganizationId),
    ),
  'offer.list': (subject, organization) => memberRead(subject, organization.id),
  'offer.list_own': (subject, user) => isOwner(subject, user.id),
  // Which side may answer is the use-case's: the side that did not make it.
  'offer.respond': (subject, offer) =>
    eitherOf(
      () => partyInPerson(subject, offer.offerorUserId),
      () => leadWork(subject, offer.organizationId),
    ),
  'offer.withdraw': (subject, offer) =>
    eitherOf(
      () => partyInPerson(subject, offer.offerorUserId),
      () => leadWork(subject, offer.organizationId),
    ),
  'offer_acceptance_notice.create': (subject) =>
    firstDenial(
      () => holdsRole(subject, [PlatformRole.Administrator]),
      () => isNotImpersonated(subject),
    ),
  'contact_disclosure.create': (subject, listing) => askAbout(subject, listing.organizationId),

  'viewing.request': (subject, listing) => askAbout(subject, listing.organizationId),
  'viewing.create': (subject, lead) => leadWork(subject, lead.organizationId),
  'viewing.list': (subject, organization) => memberRead(subject, organization.id),
  'viewing.list_own': (subject, user) => isOwner(subject, user.id),
  'viewing.read': (subject, viewing) =>
    eitherOf(
      () => isParty(subject, viewing.seekerUserId),
      () => memberRead(subject, viewing.organizationId),
    ),
  'viewing.update': (subject, viewing) => leadWork(subject, viewing.organizationId),
  'viewing.propose': (subject, viewing) =>
    eitherOf(
      () => partyInPerson(subject, viewing.seekerUserId),
      () => leadWork(subject, viewing.organizationId),
    ),
  'viewing.confirm': (subject, viewing) =>
    eitherOf(
      () => partyInPerson(subject, viewing.seekerUserId),
      () => leadWork(subject, viewing.organizationId),
    ),
  'viewing.cancel': (subject, viewing) =>
    eitherOf(
      () => partyInPerson(subject, viewing.seekerUserId),
      () => leadWork(subject, viewing.organizationId),
    ),
  'viewing.complete': (subject, viewing) => leadWork(subject, viewing.organizationId),
  'viewing.assign': (subject, viewing) => leadWork(subject, viewing.organizationId),
  'viewing_assignment.list': (subject, viewing) => memberRead(subject, viewing.organizationId),
  // TRK-013: whoever attends reports their own travel, by hand; an
  // administrator may record it for them.
  'viewing_travel.record': (subject, viewing) =>
    eitherOf(
      () =>
        firstDenial(
          () =>
            viewing.attendeeUserIds.includes(subject.userId)
              ? allow()
              : deny(DenialReason.NotPermitted, { conceal: true }),
          () => isNotImpersonated(subject),
        ),
      () => administer(subject, viewing.organizationId),
    ),
  'viewing_travel.list': (subject, viewing) =>
    eitherOf(
      () => isParty(subject, viewing.seekerUserId),
      () => memberRead(subject, viewing.organizationId),
    ),
  'viewing_settings.read': (subject, organization) => memberRead(subject, organization.id),
  'viewing_settings.update': (subject, organization) => administer(subject, organization.id),

  // TRK-017: only a participant of the viewing, in person, opens a session.
  'tracking_session.create': (subject, viewing) =>
    firstDenial(
      () =>
        viewing.seekerUserId === subject.userId || viewing.attendeeUserIds.includes(subject.userId)
          ? allow()
          : deny(DenialReason.NotPermitted, { conceal: true }),
      () => isNotImpersonated(subject),
    ),
  'tracking_session.read': (subject, session) => participant(subject, session.participantUserIds),
  'tracking_consent.grant': (subject, session) => participant(subject, session.participantUserIds),
  'tracking_consent.decline': (subject, session) =>
    participant(subject, session.participantUserIds),
  'tracking_consent.revoke': (subject, session) => participant(subject, session.participantUserIds),
  'tracking_sample.submit': (subject, session) => participant(subject, session.participantUserIds),
  'tracking_stream.open': (subject, session) => participant(subject, session.participantUserIds),
};

/**
 * A participant of the session's viewing, in person. Anyone else is told the
 * session does not exist (TRK-026): no staff role and no impersonation reads
 * a position.
 */
function participant(subject: UserSubject, participantUserIds: readonly string[]): Decision {
  return firstDenial(
    () =>
      participantUserIds.includes(subject.userId)
        ? allow()
        : deny(DenialReason.NotPermitted, { conceal: true }),
    () => isNotImpersonated(subject),
  );
}
