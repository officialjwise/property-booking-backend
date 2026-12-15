import type {
  ListingIntent,
  PartnerEnvironment,
  PartnerFeedChangeKind,
  PartnerFeedField,
  PartnerState,
  PartnerType,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';

/*
 * Partners and the partner feed (PRT-001 to PRT-014). No table here holds
 * an organization's data: the feed's items are built at the read from the
 * public view of a listing, so nothing a partner is given is stored here.
 */

/** PRT-001: a partner. Born with no contract, so with no access. */
@Entity({ name: 'partners' })
export class PartnerEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'legal_name', type: 'text' })
  legalName!: string;

  @Column({ type: 'text' })
  type!: PartnerType;

  @Column({ name: 'contact_name', type: 'text' })
  contactName!: string;

  @Column({ name: 'contact_email', type: 'text' })
  contactEmail!: string;

  @Column({ name: 'contract_reference', type: 'text', nullable: true })
  contractReference!: string | null;

  @Column({ name: 'contract_starts_at', type: 'timestamptz', nullable: true })
  contractStartsAt!: Date | null;

  @Column({ name: 'contract_ends_at', type: 'timestamptz', nullable: true })
  contractEndsAt!: Date | null;

  @Column({ name: 'rate_limit_per_minute', type: 'integer' })
  rateLimitPerMinute!: number;

  @Column({ name: 'daily_item_volume', type: 'integer' })
  dailyItemVolume!: number;

  @Column({ type: 'text' })
  state!: PartnerState;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ type: 'integer' })
  version!: number;
}

/** A scope approved for a partner: append-only, numbered; the highest is in force. */
@Entity({ name: 'partner_scopes' })
export class PartnerScopeEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ type: 'text', array: true })
  fields!: PartnerFeedField[];

  @Column({ type: 'text', array: true })
  intents!: ListingIntent[];

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'approved_by', type: 'uuid' })
  approvedBy!: string;

  @Column({ name: 'approved_at', type: 'timestamptz' })
  approvedAt!: Date;
}

/** A credential: the secret's SHA-256 only, never the secret (PRT-002, PRT-003). */
@Entity({ name: 'partner_credentials' })
export class PartnerCredentialEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ type: 'text' })
  environment!: PartnerEnvironment;

  @Column({ type: 'text' })
  integration!: string;

  @Column({ name: 'key_id', type: 'text' })
  keyId!: string;

  @Column({ name: 'secret_hash', type: 'text' })
  secretHash!: string;

  @Column({ name: 'replaces_credential_id', type: 'uuid', nullable: true })
  replacesCredentialId!: string | null;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'retires_at', type: 'timestamptz', nullable: true })
  retiresAt!: Date | null;

  @Column({ name: 'revoked_at', type: 'timestamptz', nullable: true })
  revokedAt!: Date | null;

  @Column({ name: 'revoked_by', type: 'uuid', nullable: true })
  revokedBy!: string | null;
}

/** One request a partner was identified on, served or refused (PRT-004). Append-only. */
@Entity({ name: 'partner_access_log' })
export class PartnerAccessLogEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ name: 'credential_id', type: 'uuid', nullable: true })
  credentialId!: string | null;

  @Column({ type: 'text' })
  method!: string;

  @Column({ type: 'text' })
  route!: string;

  @Column({ name: 'status_code', type: 'integer' })
  statusCode!: number;

  @Column({ type: 'text', nullable: true })
  refusal!: string | null;

  @Column({ name: 'items_served', type: 'integer' })
  itemsServed!: number;

  @Column({ name: 'correlation_id', type: 'text' })
  correlationId!: string;

  @Column({ type: 'timestamptz' })
  at!: Date;
}

/** What a partner was last told about a listing: the digest of its item, or that it is gone. */
@Entity({ name: 'partner_feed_items' })
export class PartnerFeedItemEntity {
  @PrimaryColumn({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @PrimaryColumn({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'item_hash', type: 'text', nullable: true })
  itemHash!: string | null;

  @Column({ type: 'boolean' })
  present!: boolean;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

/** One change in a partner's feed, in order (PRT-012). Append-only. */
@Entity({ name: 'partner_feed_changes' })
export class PartnerFeedChangeEntity {
  /** bigserial, read as a string so no position passes through a float. */
  @PrimaryGeneratedColumn({ type: 'bigint' })
  sequence!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ type: 'text' })
  change!: PartnerFeedChangeKind;

  @Column({ name: 'recorded_at', type: 'timestamptz' })
  recordedAt!: Date;
}

/** A partner reading past its agreed volume, once a day (PRT-013). */
@Entity({ name: 'partner_alerts' })
export class PartnerAlertEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'partner_id', type: 'uuid' })
  partnerId!: string;

  @Column({ type: 'text' })
  kind!: 'volume_exceeded';

  @Column({ type: 'date' })
  day!: string;

  @Column({ type: 'text' })
  summary!: string;

  @Column({ name: 'raised_at', type: 'timestamptz' })
  raisedAt!: Date;
}

export const PARTNER_ENTITIES = [
  PartnerEntity,
  PartnerScopeEntity,
  PartnerCredentialEntity,
  PartnerAccessLogEntity,
  PartnerFeedItemEntity,
  PartnerFeedChangeEntity,
  PartnerAlertEntity,
];
