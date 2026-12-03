import type {
  ImageContentType,
  MediaKind,
  MediaRejection,
  MediaStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/** One media item of a listing. PROP-025 to PROP-033. */
@Entity({ name: 'media_items' })
export class MediaItemEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ type: 'text' })
  kind!: MediaKind;

  @Column({ type: 'text' })
  status!: MediaStatus;

  @Column({ name: 'content_type', type: 'text', nullable: true })
  contentType!: ImageContentType | null;

  @Column({ name: 'byte_size', type: 'integer', nullable: true })
  byteSize!: number | null;

  /** The private, metadata-stripped original. Never served. */
  @Column({ name: 'storage_key', type: 'text', nullable: true })
  storageKey!: string | null;

  @Column({ name: 'link_url', type: 'text', nullable: true })
  linkUrl!: string | null;

  @Column({ name: 'link_provider', type: 'text', nullable: true })
  linkProvider!: string | null;

  @Column({ type: 'text', nullable: true })
  caption!: string | null;

  @Column({ type: 'integer' })
  position!: number;

  @Column({ name: 'rejection_reason', type: 'text', nullable: true })
  rejectionReason!: MediaRejection | null;

  /** SHA-256 of the single-use upload token; the token is never stored. */
  @Column({ name: 'upload_token_digest', type: 'text', nullable: true })
  uploadTokenDigest!: string | null;

  @Column({ name: 'upload_expires_at', type: 'timestamptz', nullable: true })
  uploadExpiresAt!: Date | null;

  /** PROP-030: who confirmed the right to publish it, and when. */
  @Column({ name: 'rights_confirmed_by', type: 'uuid' })
  rightsConfirmedBy!: string;

  @Column({ name: 'rights_confirmed_at', type: 'timestamptz' })
  rightsConfirmedAt!: Date;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'uploaded_at', type: 'timestamptz', nullable: true })
  uploadedAt!: Date | null;

  @Column({ name: 'scanned_at', type: 'timestamptz', nullable: true })
  scannedAt!: Date | null;

  @Column({ name: 'approved_at', type: 'timestamptz', nullable: true })
  approvedAt!: Date | null;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;
}

/** A served variant of an approved photo. PROP-028. */
@Entity({ name: 'media_variants' })
export class MediaVariantEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'media_id', type: 'uuid' })
  mediaId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  name!: 'display';

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ImageContentType;

  @Column({ name: 'byte_size', type: 'integer' })
  byteSize!: number;

  @Column({ name: 'storage_key', type: 'text' })
  storageKey!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const MEDIA_ENTITIES = [MediaItemEntity, MediaVariantEntity] as const;
