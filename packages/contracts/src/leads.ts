import type { IsoDateTime, Uuid } from './common/branded';
import type { Money } from './common/money';
import type { CursorPageQuery } from './common/pagination';
import type { LeadStatus, ListingIntent, OfferStatus } from './enums';

/**
 * Enquiries, leads, conversations, offers and contact disclosure. LEAD-001 to
 * LEAD-026, MSG-001 to MSG-011. Every path is relative to `/api/v1`.
 *
 * An enquiry is a question about a listing for sale, long-term rent or
 * commercial lease. It sets nothing aside for the person who sends it
 * (LEAD-005): no field, status or notice here says or implies otherwise, and
 * a client must not present one as if it did.
 */

/** Where an enquiry came from (LEAD-003). */
export const EnquiryChannel = {
  Web: 'web',
  App: 'app',
  Partner: 'partner',
} as const;
export type EnquiryChannel = (typeof EnquiryChannel)[keyof typeof EnquiryChannel];

/** Why a lead was lost. Required when a lead becomes `lost` (LEAD-007). */
export const LeadLostReason = {
  NoResponse: 'no_response',
  NotInterested: 'not_interested',
  PriceMismatch: 'price_mismatch',
  ChoseAnotherProperty: 'chose_another_property',
  ListingUnavailable: 'listing_unavailable',
  Duplicate: 'duplicate',
  Spam: 'spam',
  Other: 'other',
} as const;
export type LeadLostReason = (typeof LeadLostReason)[keyof typeof LeadLostReason];

/** How an organization's new leads find an assignee (LEAD-009). */
export const LeadRoutingMode = {
  /** Nobody until an administrator assigns one. */
  Manual: 'manual',
  /** The listing's own agent, when eligible; otherwise nobody. */
  ListingAgent: 'listing_agent',
  /** The next eligible agent in turn. */
  RoundRobin: 'round_robin',
} as const;
export type LeadRoutingMode = (typeof LeadRoutingMode)[keyof typeof LeadRoutingMode];

/** What happened to a lead, in its append-only history. */
export const LeadEventType = {
  Created: 'created',
  EnquiryAdded: 'enquiry_added',
  Assigned: 'assigned',
  StatusChanged: 'status_changed',
  FirstResponse: 'first_response',
  Escalated: 'escalated',
  /** Its assignee left the organization: the lead waits for someone new (ORG-012). */
  Unassigned: 'unassigned',
} as const;
export type LeadEventType = (typeof LeadEventType)[keyof typeof LeadEventType];

/**
 * What happens to contact details written into free text: an enquiry, a
 * message, an offer's conditions (LEAD-025). Configured per market.
 */
export const ContactTextPolicy = {
  /** Replaced with a marker before anyone else reads it. */
  Mask: 'mask',
  /** Kept, and the writer is told the details were seen. */
  Warn: 'warn',
  /** Kept as written. */
  Allow: 'allow',
} as const;
export type ContactTextPolicy = (typeof ContactTextPolicy)[keyof typeof ContactTextPolicy];

/**
 * When a listing's contact details may be given to a person (LEAD-023).
 * Configured per market; search results and listing pages never carry them.
 */
export const ContactDisclosurePoint = {
  /** Never: conversation through the platform only. */
  Never: 'never',
  /** Once the person has made an enquiry about the listing. */
  AfterEnquiry: 'after_enquiry',
  /** To any signed-in person who asks. */
  OnRequest: 'on_request',
} as const;
export type ContactDisclosurePoint =
  (typeof ContactDisclosurePoint)[keyof typeof ContactDisclosurePoint];

/** What the contact check found in a piece of free text. */
export interface ContactTextCheck {
  readonly policy: ContactTextPolicy;
  readonly detected: boolean;
  /** Under `warn`, the sentence to show the writer; otherwise null. */
  readonly warning: string | null;
}

/* ---------------------------------------------------------------- enquiries */

/**
 * `POST /enquiries`. Needs a signed-in account with a verified address
 * (LEAD-002). A second enquiry about the same listing while the first is open,
 * or within the repeat window, joins it rather than starting another (LEAD-004).
 */
export interface CreateEnquiryRequest {
  readonly listingId: Uuid;
  /** 1 to 2,000 characters. Contact details in it are handled by the market's policy. */
  readonly message: string;
  readonly channel: EnquiryChannel;
  /** A partner or campaign reference, recorded as given (LEAD-003). */
  readonly referralCode?: string | null;
}

/** The answer to `POST /enquiries`, for the person who sent it. */
export interface EnquiryView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  /** The conversation the enquiry opened or joined (MSG-001). */
  readonly conversationId: Uuid;
  /** The listing's content version when the enquiry was made (LEAD-003). */
  readonly listingVersion: number;
  readonly channel: EnquiryChannel;
  readonly referralCode: string | null;
  /** As stored and as the organization reads it: masked where the policy masks. */
  readonly message: string;
  readonly contactCheck: ContactTextCheck;
  /** True when this enquiry joined an earlier one about the same listing (LEAD-004). */
  readonly joinedEarlierEnquiry: boolean;
  readonly createdAt: IsoDateTime;
}

/** `GET /me/enquiries`: the asking person's side of each conversation. */
export interface MyEnquiryView {
  readonly listingId: Uuid;
  readonly listingTitle: string;
  readonly conversationId: Uuid;
  readonly enquiryCount: number;
  readonly firstEnquiredAt: IsoDateTime;
  readonly lastEnquiredAt: IsoDateTime;
  /** Whether the organization is still dealing with it. Its internal pipeline stage is its own. */
  readonly open: boolean;
}

/** One enquiry within a lead, as the organization reads it. */
export interface LeadEnquiryView {
  readonly id: Uuid;
  readonly listingVersion: number;
  readonly channel: EnquiryChannel;
  readonly referralCode: string | null;
  readonly message: string;
  readonly createdAt: IsoDateTime;
}

/* -------------------------------------------------------------------- leads */

/** An organization's view of one person's interest in one listing (LEAD-006). */
export interface LeadView {
  readonly id: Uuid;
  readonly organizationId: Uuid;
  readonly listingId: Uuid;
  readonly listingTitle: string;
  readonly intent: ListingIntent;
  readonly status: LeadStatus;
  readonly lostReason: LeadLostReason | null;
  readonly seeker: { readonly userId: Uuid; readonly displayName: string | null };
  readonly assigneeUserId: Uuid | null;
  readonly channel: EnquiryChannel;
  readonly referralCode: string | null;
  readonly enquiryCount: number;
  readonly firstEnquiredAt: IsoDateTime;
  readonly lastEnquiredAt: IsoDateTime;
  /** The first-response target (LEAD-012). */
  readonly firstResponseDueAt: IsoDateTime;
  readonly firstRespondedAt: IsoDateTime | null;
  /** When the target was missed and the organization's administrators were told. */
  readonly escalatedAt: IsoDateTime | null;
  readonly conversationId: Uuid;
  readonly createdAt: IsoDateTime;
  readonly updatedAt: IsoDateTime;
  readonly version: number;
}

/**
 * `PATCH /leads/{leadId}`. Moves a lead along its lifecycle (LEAD-007); a
 * reason is required on `lost`. `version` is the one read, refused with `409`
 * if the lead changed since.
 */
export interface UpdateLeadRequest {
  readonly status: LeadStatus;
  readonly lostReason?: LeadLostReason | null;
  readonly version: number;
}

/** `PUT /leads/{leadId}/assignment`. Only an eligible member (LEAD-010, LEAD-011). */
export interface AssignLeadRequest {
  readonly userId: Uuid;
}

export interface LeadEventView {
  readonly id: Uuid;
  readonly type: LeadEventType;
  readonly fromStatus: LeadStatus | null;
  readonly toStatus: LeadStatus | null;
  readonly lostReason: LeadLostReason | null;
  readonly assigneeUserId: Uuid | null;
  /** Null for the system: routing, escalation. */
  readonly actorUserId: Uuid | null;
  readonly occurredAt: IsoDateTime;
}

/** `GET` and `PUT /organizations/{organizationId}/lead-settings`. */
export interface LeadSettingsView {
  readonly organizationId: Uuid;
  readonly routingMode: LeadRoutingMode;
  /** Minutes from a lead's first enquiry to its first response (LEAD-012). */
  readonly firstResponseMinutes: number;
  readonly updatedAt: IsoDateTime | null;
}

export interface UpdateLeadSettingsRequest {
  readonly routingMode: LeadRoutingMode;
  readonly firstResponseMinutes: number;
}

/**
 * `GET /organizations/{organizationId}/lead-statistics`. Leads and enquiries
 * only. No figure here counts, or is ever combined with, anything else the
 * organization does on the platform (LEAD-014, ANL-008).
 */
export interface LeadStatisticsView {
  readonly organizationId: Uuid;
  readonly from: IsoDateTime;
  readonly to: IsoDateTime;
  readonly leads: {
    readonly created: number;
    readonly byStatus: Readonly<Record<LeadStatus, number>>;
    readonly byChannel: Readonly<Record<EnquiryChannel, number>>;
  };
  readonly enquiries: { readonly received: number };
  readonly firstResponse: {
    /** Leads created in the period that have had a first response. */
    readonly responded: number;
    readonly withinTarget: number;
    readonly escalated: number;
    readonly medianMinutes: number | null;
  };
}

/* ------------------------------------------------------------ conversations */

/** Which side of a conversation wrote a message (MSG-001). */
export const ConversationSide = {
  /** The person who enquired. */
  Seeker: 'seeker',
  /** A member of the organization handling the lead. */
  Organization: 'organization',
} as const;
export type ConversationSide = (typeof ConversationSide)[keyof typeof ConversationSide];

/** `GET /conversations/{conversationId}`. */
export interface ConversationView {
  readonly id: Uuid;
  /** What opened it, and stays true of it (MSG-001). */
  readonly context: ConversationContext;
  /** The booking it is about; null when an enquiry opened it. */
  readonly bookingId: Uuid | null;
  readonly listingId: Uuid;
  readonly listingTitle: string;
  /** The side the caller is on. */
  readonly side: ConversationSide;
  /**
   * Who the caller is talking to: the organization's name for the person who
   * enquired or booked, that person's display name for a member. Null for a
   * person who has closed their account.
   */
  readonly counterpartName: string | null;
  readonly messageCount: number;
  /** Messages from the other side past the caller's read marker (MSG-005). */
  readonly unreadCount: number;
  readonly lastMessageAt: IsoDateTime | null;
  /** The latest message, shortened to 160 characters for an inbox; null before the first. */
  readonly lastMessage: ConversationPreview | null;
}

/** What a conversation is about (MSG-001). */
export const ConversationContext = {
  Enquiry: 'enquiry',
  Booking: 'booking',
} as const;
export type ConversationContext = (typeof ConversationContext)[keyof typeof ConversationContext];

export interface ConversationPreview {
  readonly side: ConversationSide;
  readonly sequence: number;
  readonly excerpt: string;
}

/**
 * `GET /conversations/{conversationId}/messages`. Oldest first, unless
 * `order=desc`, which opens a chat at its latest messages and pages back.
 */
export interface ConversationMessagesQuery extends CursorPageQuery {
  readonly order?: 'asc' | 'desc';
  /** Only messages after this sequence: what a client missed while it was away (MSG-004). */
  readonly afterSequence?: number;
}

export interface ConversationMessageView {
  readonly id: Uuid;
  readonly conversationId: Uuid;
  /** Its place in the conversation, from 1 with no gaps, given by the server (MSG-004). */
  readonly sequence: number;
  readonly side: ConversationSide;
  readonly authorUserId: Uuid;
  /** Masked where the market's policy masks (LEAD-025, MSG-004). Never edited afterwards (MSG-003). */
  readonly body: string;
  readonly sentAt: IsoDateTime;
}

/** `POST /conversations/{conversationId}/messages`: 1 to 2,000 characters of plain text (MSG-007). */
export interface SendMessageRequest {
  readonly body: string;
}

/** The answer to sending: the message, and what the contact check found in it. */
export interface SentMessageView extends ConversationMessageView {
  readonly contactCheck: ContactTextCheck;
}

/** `POST /conversations/{conversationId}/read-markers` (MSG-005). */
export interface ReadMarkerRequest {
  readonly lastReadMessageId: Uuid;
}

/* ------------------------------------------------------------------- offers */

/** Who made an offer in a chain (LEAD-017). */
export const OfferSide = {
  /** The person making the offer for the property. */
  Offeror: 'offeror',
  /** The organization handling the listing. */
  Organization: 'organization',
} as const;
export type OfferSide = (typeof OfferSide)[keyof typeof OfferSide];

/**
 * `POST /offers`. Against a published listing for sale or commercial lease
 * (LEAD-015). The amount is in minor units and the listing's currency.
 */
export interface CreateOfferRequest {
  readonly listingId: Uuid;
  readonly amount: Money;
  /** Up to 2,000 characters. Contact details in it are handled by the market's policy. */
  readonly conditions?: string | null;
  /** After now, and within 90 days. */
  readonly expiresAt: IsoDateTime;
}

/**
 * `POST /offers/{offerId}/responses`. The side that did not make the offer
 * answers it (LEAD-016, LEAD-017). Accepting begins a process that remains
 * subject to contract; nothing is final until that process completes
 * (LEAD-018), and the answer carries the notice saying so.
 */
export const OfferResponse = {
  UnderConsideration: 'under_consideration',
  Accepted: 'accepted',
  Declined: 'declined',
} as const;
export type OfferResponse = (typeof OfferResponse)[keyof typeof OfferResponse];

export interface RespondToOfferRequest {
  readonly response: OfferResponse;
}

/** `POST /offers/{offerId}/counter-offers`. A new offer, linked to the one it answers (LEAD-017). */
export interface CounterOfferRequest {
  readonly amount: Money;
  readonly conditions?: string | null;
  readonly expiresAt: IsoDateTime;
}

/**
 * The words shown wherever an accepted offer is shown (LEAD-018). Versioned,
 * so counsel's wording replaces the text without a code change. While
 * `isPlaceholder` is true the text has not been reviewed and must not reach a
 * real user; the server refuses to start in production with a placeholder.
 */
export interface OfferAcceptanceNoticeView {
  readonly version: string;
  readonly text: string;
  readonly isPlaceholder: boolean;
  readonly createdAt: IsoDateTime;
}

/** `POST /admin/offer-acceptance-notices`. A platform administrator records a new version. */
export interface CreateOfferAcceptanceNoticeRequest {
  /** Letters, digits, dots and hyphens; unique. */
  readonly version: string;
  readonly text: string;
}

export interface OfferView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly organizationId: Uuid;
  readonly offerorUserId: Uuid;
  readonly madeBy: OfferSide;
  readonly amount: Money;
  readonly conditions: string | null;
  readonly expiresAt: IsoDateTime;
  readonly status: OfferStatus;
  /** The offer this one answers, when it is a counter-offer. */
  readonly previousOfferId: Uuid | null;
  /** The counter-offer that answered this one, if any. */
  readonly counteredByOfferId: Uuid | null;
  readonly respondedAt: IsoDateTime | null;
  /**
   * Present once accepted: when, and what acceptance means (LEAD-018). An
   * accepted offer begins a process that remains subject to contract, due
   * diligence and legal completion; the notice says so in the reviewed words.
   */
  readonly acceptance: {
    readonly acceptedAt: IsoDateTime;
    readonly notice: OfferAcceptanceNoticeView;
  } | null;
  readonly createdAt: IsoDateTime;
}

/* -------------------------------------------------------- contact disclosure */

/** `POST /contact-disclosures` (LEAD-023, LEAD-024). Every disclosure is logged. */
export interface CreateContactDisclosureRequest {
  readonly listingId: Uuid;
}

export interface ContactDisclosureView {
  readonly id: Uuid;
  readonly listingId: Uuid;
  readonly disclosedAt: IsoDateTime;
  readonly contact: {
    readonly organizationName: string;
    readonly agentDisplayName: string | null;
    readonly email: string;
  };
}
