import {
  asCurrencyCode,
  asIsoDateTime,
  type ContactDisclosureView,
  ConversationContext,
  type ConversationMessageView,
  type ConversationView,
  type EnquiryView,
  type IsoDateTime,
  type LeadEnquiryView,
  type LeadEventView,
  type LeadSettingsView,
  type LeadView,
  type MyEnquiryView,
  type OfferAcceptanceNoticeView,
  type OfferView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import type { ContactDisclosureRecord } from '../application/disclosure.use-cases';
import type { ConversationRecord } from '../application/conversation.use-cases';
import type { EnquiryRecord } from '../application/enquiry.use-cases';
import type { LeadRecord, LeadSettings } from '../application/lead.use-cases';
import type { OfferRecord } from '../application/offer.use-cases';
import { isOpenLead } from '../domain/lead-rules';
import type {
  ConversationMessageEntity,
  EnquiryEntity,
  LeadEntity,
  LeadEventEntity,
  OfferAcceptanceNoticeEntity,
} from '../infrastructure/lead.entities';

/**
 * Explicit allowlists. Nothing here names a reservation, a hold or a
 * booking, because an enquiry, a lead and an offer are none of those
 * (LEAD-005).
 */

export const uuid = (value: string): Uuid => value as Uuid;
export const instant = (value: Date | null): IsoDateTime | null =>
  value ? asIsoDateTime(value) : null;

export function presentEnquiry(record: EnquiryRecord): EnquiryView {
  const { enquiry } = record;
  return {
    id: uuid(enquiry.id),
    listingId: uuid(enquiry.listingId),
    conversationId: uuid(record.conversationId),
    listingVersion: enquiry.listingVersion,
    channel: enquiry.channel,
    referralCode: enquiry.referralCode,
    message: enquiry.message,
    contactCheck: record.contactCheck,
    joinedEarlierEnquiry: record.joinedEarlierEnquiry,
    createdAt: asIsoDateTime(enquiry.createdAt),
  };
}

export function presentMyEnquiry(row: {
  lead: LeadEntity;
  conversationId: string;
  listingTitle: string;
}): MyEnquiryView {
  return {
    listingId: uuid(row.lead.listingId),
    listingTitle: row.listingTitle,
    conversationId: uuid(row.conversationId),
    enquiryCount: row.lead.enquiryCount,
    firstEnquiredAt: asIsoDateTime(row.lead.firstEnquiredAt),
    lastEnquiredAt: asIsoDateTime(row.lead.lastEnquiredAt),
    open: isOpenLead(row.lead.status),
  };
}

export function presentLeadEnquiry(enquiry: EnquiryEntity): LeadEnquiryView {
  return {
    id: uuid(enquiry.id),
    listingVersion: enquiry.listingVersion,
    channel: enquiry.channel,
    referralCode: enquiry.referralCode,
    message: enquiry.message,
    createdAt: asIsoDateTime(enquiry.createdAt),
  };
}

export function presentLead(record: LeadRecord): LeadView {
  const { lead } = record;
  return {
    id: uuid(lead.id),
    organizationId: uuid(lead.organizationId),
    listingId: uuid(lead.listingId),
    listingTitle: record.listingTitle,
    intent: lead.intent,
    status: lead.status,
    lostReason: lead.lostReason,
    seeker: { userId: uuid(lead.seekerUserId), displayName: record.seekerDisplayName },
    assigneeUserId: lead.assigneeUserId ? uuid(lead.assigneeUserId) : null,
    channel: lead.channel,
    referralCode: lead.referralCode,
    enquiryCount: lead.enquiryCount,
    firstEnquiredAt: asIsoDateTime(lead.firstEnquiredAt),
    lastEnquiredAt: asIsoDateTime(lead.lastEnquiredAt),
    firstResponseDueAt: asIsoDateTime(lead.firstResponseDueAt),
    firstRespondedAt: instant(lead.firstRespondedAt),
    escalatedAt: instant(lead.escalatedAt),
    conversationId: uuid(record.conversationId),
    createdAt: asIsoDateTime(lead.createdAt),
    updatedAt: asIsoDateTime(lead.updatedAt),
    version: lead.version,
  };
}

export function presentLeadEvent(event: LeadEventEntity): LeadEventView {
  return {
    id: uuid(event.id),
    type: event.type,
    fromStatus: event.fromStatus,
    toStatus: event.toStatus,
    lostReason: event.lostReason,
    assigneeUserId: event.assigneeUserId ? uuid(event.assigneeUserId) : null,
    actorUserId: event.actorUserId ? uuid(event.actorUserId) : null,
    occurredAt: asIsoDateTime(event.occurredAt),
  };
}

export function presentLeadSettings(settings: LeadSettings): LeadSettingsView {
  return {
    organizationId: uuid(settings.organizationId),
    routingMode: settings.routingMode,
    firstResponseMinutes: settings.firstResponseMinutes,
    updatedAt: instant(settings.updatedAt),
  };
}

export function presentConversation(record: ConversationRecord): ConversationView {
  return {
    id: uuid(record.conversation.id),
    context:
      record.conversation.bookingId === null
        ? ConversationContext.Enquiry
        : ConversationContext.Booking,
    bookingId: record.conversation.bookingId === null ? null : uuid(record.conversation.bookingId),
    listingId: uuid(record.conversation.listingId),
    listingTitle: record.listingTitle,
    side: record.side,
    counterpartName: record.counterpartName,
    messageCount: record.conversation.messageCount,
    unreadCount: record.unreadCount,
    lastMessageAt: instant(record.conversation.lastMessageAt),
    lastMessage: record.latest
      ? {
          side: record.latest.side,
          sequence: record.latest.sequence,
          excerpt: excerpt(record.latest.body),
        }
      : null,
  };
}

const EXCERPT_LENGTH = 160;

/** By character rather than code unit, so an emoji is never cut in half. */
function excerpt(body: string): string {
  const characters = [...body];
  return characters.length <= EXCERPT_LENGTH
    ? body
    : `${characters.slice(0, EXCERPT_LENGTH - 1).join('')}…`;
}

export function presentMessage(message: ConversationMessageEntity): ConversationMessageView {
  return {
    id: uuid(message.id),
    conversationId: uuid(message.conversationId),
    sequence: message.sequence,
    side: message.side,
    authorUserId: uuid(message.authorUserId),
    body: message.body,
    sentAt: asIsoDateTime(message.sentAt),
  };
}

export function presentNotice(notice: OfferAcceptanceNoticeEntity): OfferAcceptanceNoticeView {
  return {
    version: notice.version,
    text: notice.text,
    isPlaceholder: notice.isPlaceholder,
    createdAt: asIsoDateTime(notice.createdAt),
  };
}

export function presentOffer(record: OfferRecord): OfferView {
  const { offer } = record;
  return {
    id: uuid(offer.id),
    listingId: uuid(offer.listingId),
    organizationId: uuid(offer.organizationId),
    offerorUserId: uuid(offer.offerorUserId),
    madeBy: offer.madeBy,
    amount: { amountMinor: Number(offer.amountMinor), currency: asCurrencyCode(offer.currency) },
    conditions: offer.conditions,
    expiresAt: asIsoDateTime(offer.expiresAt),
    status: record.status,
    previousOfferId: offer.previousOfferId ? uuid(offer.previousOfferId) : null,
    counteredByOfferId: record.counteredByOfferId ? uuid(record.counteredByOfferId) : null,
    respondedAt: instant(offer.respondedAt),
    acceptance:
      record.notice && offer.respondedAt
        ? { acceptedAt: asIsoDateTime(offer.respondedAt), notice: presentNotice(record.notice) }
        : null,
    createdAt: asIsoDateTime(offer.createdAt),
  };
}

export function presentDisclosure(record: ContactDisclosureRecord): ContactDisclosureView {
  return {
    id: uuid(record.disclosure.id),
    listingId: uuid(record.disclosure.listingId),
    disclosedAt: asIsoDateTime(record.disclosure.disclosedAt),
    contact: {
      organizationName: record.organizationName,
      agentDisplayName: record.agentDisplayName,
      email: record.email,
    },
  };
}
