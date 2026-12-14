import type {
  ImageContentType,
  ProfileImageStatus,
  StorefrontAssetKind,
  StorefrontRevisionStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** An organization's storefront. Whether it is public is never stored: it is read when asked. */
@Entity({ name: 'storefronts' })
export class StorefrontEntity {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/**
 * One claim of a slug, and its release (ADS-005). The database dates both,
 * and holds a released slug for its cooling-off period.
 */
@Entity({ name: 'storefront_slugs' })
export class StorefrontSlugEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  slug!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'claimed_by', type: 'uuid' })
  claimedBy!: string;

  /** Set by the database when the claim is inserted. */
  @Column({ name: 'claimed_at', type: 'timestamptz', insert: false, update: false })
  claimedAt!: Date;

  @Column({ name: 'released_by', type: 'uuid', nullable: true })
  releasedBy!: string | null;

  /** Set by the database when the claim is released. */
  @Column({ name: 'released_at', type: 'timestamptz', nullable: true, insert: false })
  releasedAt!: Date | null;

  /** Set by the database: the end of the cooling-off period. */
  @Column({
    name: 'reserved_until',
    type: 'timestamptz',
    nullable: true,
    insert: false,
    update: false,
  })
  reservedUntil!: Date | null;
}

/** A branding asset (ADS-003). Immutable once stored. */
@Entity({ name: 'storefront_assets' })
export class StorefrontAssetEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  kind!: StorefrontAssetKind;

  @Column({ type: 'text' })
  status!: ProfileImageStatus;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ImageContentType;

  @Column({ name: 'byte_size', type: 'integer' })
  byteSize!: number;

  @Column({ name: 'storage_key', type: 'text' })
  storageKey!: string;

  @Column({ name: 'uploaded_by', type: 'uuid' })
  uploadedBy!: string;

  @Column({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt!: Date;

  @Column({ name: 'scanned_at', type: 'timestamptz', nullable: true })
  scannedAt!: Date | null;
}

/** A revision of a storefront's content, and the moderator's decision on it (ADS-003). */
@Entity({ name: 'storefront_revisions' })
export class StorefrontRevisionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'integer' })
  version!: number;

  @Column({ type: 'text' })
  status!: StorefrontRevisionStatus;

  @Column({ type: 'text', nullable: true })
  tagline!: string | null;

  @Column({ type: 'text', nullable: true })
  about!: string | null;

  @Column({ name: 'accent_colour', type: 'text', nullable: true })
  accentColour!: string | null;

  @Column({ name: 'logo_asset_id', type: 'uuid', nullable: true })
  logoAssetId!: string | null;

  @Column({ name: 'banner_asset_id', type: 'uuid', nullable: true })
  bannerAssetId!: string | null;

  @Column({ name: 'content_standard_version', type: 'text' })
  contentStandardVersion!: string;

  @Column({ name: 'submitted_by', type: 'uuid' })
  submittedBy!: string;

  @Column({ name: 'submitted_at', type: 'timestamptz' })
  submittedAt!: Date;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy!: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt!: Date | null;

  @Column({ name: 'decision_reason', type: 'text', nullable: true })
  decisionReason!: string | null;
}

/**
 * A version of the storefront content standard (ADS-006, `[GATE-LEGAL]`).
 * Platform-wide: no organization owns one.
 */
@Entity({ name: 'storefront_content_standards' })
export class StorefrontContentStandardEntity {
  @PrimaryColumn({ type: 'text' })
  version!: string;

  @Column({ type: 'text' })
  text!: string;

  @Column({ name: 'screened_phrases', type: 'text', array: true })
  screenedPhrases!: string[];

  @Column({ name: 'is_placeholder', type: 'boolean' })
  isPlaceholder!: boolean;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'created_by', type: 'uuid', nullable: true })
  createdBy!: string | null;
}

/** Registered with the data source by name, never by glob. */
export const STOREFRONTS_ENTITIES = [
  StorefrontEntity,
  StorefrontSlugEntity,
  StorefrontAssetEntity,
  StorefrontRevisionEntity,
  StorefrontContentStandardEntity,
] as const;
