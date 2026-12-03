import type {
  AddressDisplayPolicy,
  AddressReleaseGround,
  ListingIntent,
  ListingOutcome,
  ListingReviewStatus,
  ListingStatus,
  ListingWithdrawalCause,
  PriceBasis,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A listing: one intent, its own lifecycle. PROP-010 to PROP-024. The price
 * is three columns that exist together or not at all (`listings_price_whole`);
 * the amount is a `bigint` of minor units, a string here so nothing rounds.
 */
@Entity({ name: 'listings' })
export class ListingEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  /** The publishing organization: the owner, or the holder of a mandate. */
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'property_id', type: 'uuid' })
  propertyId!: string;

  @Column({ name: 'unit_id', type: 'uuid', nullable: true })
  unitId!: string | null;

  @Column({ type: 'text' })
  intent!: ListingIntent;

  @Column({ type: 'text' })
  status!: ListingStatus;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  @Column({ name: 'price_amount_minor', type: 'bigint', nullable: true })
  priceAmountMinor!: string | null;

  @Column({ name: 'price_currency', type: 'text', nullable: true })
  priceCurrency!: string | null;

  @Column({ name: 'price_basis', type: 'text', nullable: true })
  priceBasis!: PriceBasis | null;

  @Column({ name: 'address_display_policy', type: 'text' })
  addressDisplayPolicy!: AddressDisplayPolicy;

  /** The member whose licence the current publication relies on. */
  @Column({ name: 'agent_user_id', type: 'uuid', nullable: true })
  agentUserId!: string | null;

  @Column({ name: 'content_version', type: 'integer' })
  contentVersion!: number;

  /**
   * The content version a moderator approved, or that went public under a
   * change too small to need review. Where the intent is reviewed, the gate
   * publishes only when it equals `contentVersion`.
   */
  @Column({ name: 'approved_version', type: 'integer', nullable: true })
  approvedVersion!: number | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'submitted_at', type: 'timestamptz', nullable: true })
  submittedAt!: Date | null;

  @Column({ name: 'published_at', type: 'timestamptz', nullable: true })
  publishedAt!: Date | null;

  @Column({ name: 'publication_id', type: 'uuid', nullable: true })
  publicationId!: string | null;

  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt!: Date | null;

  @Column({ name: 'expiry_warned_at', type: 'timestamptz', nullable: true })
  expiryWarnedAt!: Date | null;

  @Column({ name: 'paused_at', type: 'timestamptz', nullable: true })
  pausedAt!: Date | null;

  @Column({ name: 'expired_at', type: 'timestamptz', nullable: true })
  expiredAt!: Date | null;

  @Column({ name: 'withdrawn_at', type: 'timestamptz', nullable: true })
  withdrawnAt!: Date | null;

  @Column({ name: 'withdrawal_cause', type: 'text', nullable: true })
  withdrawalCause!: ListingWithdrawalCause | null;

  @Column({ name: 'withdrawal_reason', type: 'text', nullable: true })
  withdrawalReason!: string | null;

  @Column({ name: 'completed_at', type: 'timestamptz', nullable: true })
  completedAt!: Date | null;

  @Column({ type: 'text', nullable: true })
  outcome!: ListingOutcome | null;

  @Column({ name: 'archived_at', type: 'timestamptz', nullable: true })
  archivedAt!: Date | null;

  @Column({ name: 'archived_by', type: 'uuid', nullable: true })
  archivedBy!: string | null;
}

/** One pass of the publish gate. Append-only. PROP-020, PROP-021. */
@Entity({ name: 'listing_publications' })
export class ListingPublicationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'content_version', type: 'integer' })
  contentVersion!: number;

  @Column({ name: 'authority_basis', type: 'text' })
  authorityBasis!: 'ownership' | 'mandate';

  @Column({ name: 'mandate_id', type: 'uuid', nullable: true })
  mandateId!: string | null;

  @Column({ name: 'agent_user_id', type: 'uuid' })
  agentUserId!: string;

  @Column({ name: 'published_by', type: 'uuid' })
  publishedBy!: string;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;
}

/** A change to a published listing, with what was there before. Append-only. PROP-014. */
@Entity({ name: 'listing_revisions' })
export class ListingRevisionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'actor_id', type: 'uuid', nullable: true })
  actorId!: string | null;

  @Column({ name: 'changed_at', type: 'timestamptz' })
  changedAt!: Date;

  @Column({ type: 'text', array: true })
  changed!: string[];

  @Column({ type: 'boolean' })
  material!: boolean;

  @Column({ type: 'jsonb' })
  previous!: Record<string, unknown>;

  @Column({ name: 'content_version', type: 'integer' })
  contentVersion!: number;
}

/** A moderator's review of one version of a listing. Gate condition 7, PROP-015. */
@Entity({ name: 'listing_reviews' })
export class ListingReviewEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'content_version', type: 'integer' })
  contentVersion!: number;

  @Column({ type: 'text' })
  status!: ListingReviewStatus;

  @Column({ type: 'text', nullable: true })
  reason!: string | null;

  @Column({ name: 'requested_by', type: 'uuid', nullable: true })
  requestedBy!: string | null;

  @Column({ name: 'requested_at', type: 'timestamptz' })
  requestedAt!: Date;

  @Column({ name: 'claimed_by', type: 'uuid', nullable: true })
  claimedBy!: string | null;

  @Column({ name: 'claimed_until', type: 'timestamptz', nullable: true })
  claimedUntil!: Date | null;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;
}

/** Each release of a listing's precise address to one person. Append-only. PROP-037. */
@Entity({ name: 'listing_address_releases' })
export class ListingAddressReleaseEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'released_to', type: 'uuid' })
  releasedTo!: string;

  @Column({ name: 'ground_type', type: 'text' })
  groundType!: AddressReleaseGround;

  @Column({ name: 'ground_id', type: 'uuid' })
  groundId!: string;

  @Column({ name: 'released_at', type: 'timestamptz' })
  releasedAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const LISTINGS_ENTITIES = [
  ListingEntity,
  ListingPublicationEntity,
  ListingRevisionEntity,
  ListingReviewEntity,
  ListingAddressReleaseEntity,
] as const;
