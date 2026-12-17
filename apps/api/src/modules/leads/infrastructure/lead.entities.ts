import type {
  ContactDisclosurePoint,
  ConversationSide,
  EnquiryChannel,
  LeadEventType,
  LeadLostReason,
  LeadRoutingMode,
  LeadStatus,
  ListingIntent,
  OfferSide,
  OfferStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** How an organization routes its leads and how fast it answers them. LEAD-009, LEAD-012. */
@Entity({ name: 'lead_settings' })
export class LeadSettingsEntity {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'routing_mode', type: 'text' })
  routingMode!: LeadRoutingMode;

  @Column({ name: 'first_response_minutes', type: 'integer' })
  firstResponseMinutes!: number;

  @Column({ name: 'round_robin_last_user_id', type: 'uuid', nullable: true })
  roundRobinLastUserId!: string | null;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'updated_by', type: 'uuid', nullable: true })
  updatedBy!: string | null;
}

/** One person's interest in one listing, as the organization works it. LEAD-006, LEAD-007. */
@Entity({ name: 'leads' })
export class LeadEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'seeker_user_id', type: 'uuid' })
  seekerUserId!: string;

  @Column({ type: 'text' })
  intent!: ListingIntent;

  @Column({ type: 'text' })
  status!: LeadStatus;

  @Column({ name: 'lost_reason', type: 'text', nullable: true })
  lostReason!: LeadLostReason | null;

  @Column({ name: 'assignee_user_id', type: 'uuid', nullable: true })
  assigneeUserId!: string | null;

  @Column({ type: 'text' })
  channel!: EnquiryChannel;

  @Column({ name: 'referral_code', type: 'text', nullable: true })
  referralCode!: string | null;

  @Column({ name: 'enquiry_count', type: 'integer' })
  enquiryCount!: number;

  @Column({ name: 'first_enquired_at', type: 'timestamptz' })
  firstEnquiredAt!: Date;

  @Column({ name: 'last_enquired_at', type: 'timestamptz' })
  lastEnquiredAt!: Date;

  @Column({ name: 'first_response_due_at', type: 'timestamptz' })
  firstResponseDueAt!: Date;

  @Column({ name: 'first_responded_at', type: 'timestamptz', nullable: true })
  firstRespondedAt!: Date | null;

  @Column({ name: 'escalated_at', type: 'timestamptz', nullable: true })
  escalatedAt!: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ type: 'integer' })
  version!: number;
}

/** One enquiry, with the listing version in force when it was made. LEAD-003. Append-only. */
@Entity({ name: 'enquiries' })
export class EnquiryEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'lead_id', type: 'uuid' })
  leadId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'listing_version', type: 'integer' })
  listingVersion!: number;

  @Column({ name: 'seeker_user_id', type: 'uuid' })
  seekerUserId!: string;

  @Column({ type: 'text' })
  channel!: EnquiryChannel;

  @Column({ name: 'referral_code', type: 'text', nullable: true })
  referralCode!: string | null;

  @Column({ type: 'text' })
  message!: string;

  @Column({ name: 'contact_detected', type: 'boolean' })
  contactDetected!: boolean;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** A lead's history. Append-only. */
@Entity({ name: 'lead_events' })
export class LeadEventEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'lead_id', type: 'uuid' })
  leadId!: string;

  @Column({ type: 'text' })
  type!: LeadEventType;

  @Column({ name: 'from_status', type: 'text', nullable: true })
  fromStatus!: LeadStatus | null;

  @Column({ name: 'to_status', type: 'text', nullable: true })
  toStatus!: LeadStatus | null;

  @Column({ name: 'lost_reason', type: 'text', nullable: true })
  lostReason!: LeadLostReason | null;

  @Column({ name: 'assignee_user_id', type: 'uuid', nullable: true })
  assigneeUserId!: string | null;

  @Column({ name: 'actor_user_id', type: 'uuid', nullable: true })
  actorUserId!: string | null;

  @Column({ name: 'occurred_at', type: 'timestamptz' })
  occurredAt!: Date;
}

/** The conversation of one lead or one booking, never both. MSG-001. */
@Entity({ name: 'conversations' })
export class ConversationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** Set on a conversation an enquiry opened; null on one about a booking (MSG-001). */
  @Column({ name: 'lead_id', type: 'uuid', nullable: true })
  leadId!: string | null;

  /** Set on a conversation about a booking; null on one an enquiry opened (MSG-001). */
  @Column({ name: 'booking_id', type: 'uuid', nullable: true })
  bookingId!: string | null;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'seeker_user_id', type: 'uuid' })
  seekerUserId!: string;

  /** Also the sequence of the latest message: every message is numbered, with no gap. */
  @Column({ name: 'message_count', type: 'integer' })
  messageCount!: number;

  @Column({ name: 'last_message_at', type: 'timestamptz', nullable: true })
  lastMessageAt!: Date | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** A message, never edited or deleted. MSG-003. */
@Entity({ name: 'conversation_messages' })
export class ConversationMessageEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'conversation_id', type: 'uuid' })
  conversationId!: string;

  /** Its place in the conversation, from 1, given by the server (MSG-004). */
  @Column({ type: 'integer' })
  sequence!: number;

  @Column({ name: 'author_user_id', type: 'uuid' })
  authorUserId!: string;

  @Column({ type: 'text' })
  side!: ConversationSide;

  @Column({ type: 'text' })
  body!: string;

  @Column({ name: 'contact_detected', type: 'boolean' })
  contactDetected!: boolean;

  @Column({ name: 'sent_at', type: 'timestamptz' })
  sentAt!: Date;
}

/** How far one participant has read. MSG-005. */
@Entity({ name: 'conversation_read_markers' })
export class ConversationReadMarkerEntity {
  @PrimaryColumn({ name: 'conversation_id', type: 'uuid' })
  conversationId!: string;

  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'last_read_message_id', type: 'uuid' })
  lastReadMessageId!: string;

  @Column({ name: 'last_read_sequence', type: 'integer' })
  lastReadSequence!: number;

  @Column({ name: 'last_read_sent_at', type: 'timestamptz' })
  lastReadSentAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** The words shown with an accepted offer, by version. LEAD-018. Platform-wide, append-only. */
@Entity({ name: 'offer_acceptance_notices' })
export class OfferAcceptanceNoticeEntity {
  @PrimaryColumn({ type: 'text' })
  version!: string;

  @Column({ type: 'text' })
  text!: string;

  @Column({ name: 'is_placeholder', type: 'boolean' })
  isPlaceholder!: boolean;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;
}

/**
 * An offer, or a counter-offer linked to the one it answers (LEAD-015,
 * LEAD-017). Belongs to the organization handling the listing and to the
 * property's owner, who both see it (LEAD-022). The amount is a `bigint` of
 * minor units, a string here so nothing rounds.
 */
@Entity({ name: 'offers' })
export class OfferEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'owner_organization_id', type: 'uuid' })
  ownerOrganizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'lead_id', type: 'uuid' })
  leadId!: string;

  @Column({ name: 'offeror_user_id', type: 'uuid' })
  offerorUserId!: string;

  @Column({ name: 'made_by', type: 'text' })
  madeBy!: OfferSide;

  @Column({ name: 'made_by_user_id', type: 'uuid' })
  madeByUserId!: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor!: string;

  @Column({ type: 'text' })
  currency!: string;

  @Column({ type: 'text', nullable: true })
  conditions!: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ type: 'text' })
  status!: OfferStatus;

  @Column({ name: 'previous_offer_id', type: 'uuid', nullable: true })
  previousOfferId!: string | null;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;

  @Column({ name: 'responded_by', type: 'uuid', nullable: true })
  respondedBy!: string | null;

  @Column({ name: 'acceptance_notice_version', type: 'text', nullable: true })
  acceptanceNoticeVersion!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** Each time a listing's contact details were given to someone. LEAD-024. Append-only. */
@Entity({ name: 'contact_disclosures' })
export class ContactDisclosureEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'recipient_user_id', type: 'uuid' })
  recipientUserId!: string;

  @Column({ name: 'disclosed_user_id', type: 'uuid' })
  disclosedUserId!: string;

  @Column({ name: 'disclosure_point', type: 'text' })
  disclosurePoint!: ContactDisclosurePoint;

  @Column({ name: 'disclosed_at', type: 'timestamptz' })
  disclosedAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const LEADS_ENTITIES = [
  LeadSettingsEntity,
  LeadEntity,
  EnquiryEntity,
  LeadEventEntity,
  ConversationEntity,
  ConversationMessageEntity,
  ConversationReadMarkerEntity,
  OfferAcceptanceNoticeEntity,
  OfferEntity,
  ContactDisclosureEntity,
] as const;
