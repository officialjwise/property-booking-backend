import type {
  ImageContentType,
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationStatus,
  OrganizationType,
  OwnerKind,
  PayoutSchedule,
  ProfileImageStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/*
 * Every table here is organization-owned. None is reachable except through
 * `TenantScopedRepository` (see `organization-tables.ts`): the
 * `pmtp/tenant-scoped-access` lint rule refuses a repository, a query
 * builder or a query runner for them anywhere else. ADR-0008.
 *
 * No TypeORM relations: foreign keys are plain columns, so a relation can
 * never be used to walk from one tenant's row into another's.
 */

@Entity({ name: 'organizations' })
export class OrganizationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ type: 'text' })
  type!: OrganizationType;

  @Column({ type: 'text' })
  status!: OrganizationStatus;

  @Column({ name: 'legal_name', type: 'text' })
  legalName!: string;

  @Column({ name: 'display_name', type: 'text' })
  displayName!: string;

  @Column({ name: 'country_code', type: 'text' })
  countryCode!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'activated_at', type: 'timestamptz', nullable: true })
  activatedAt!: Date | null;

  @Column({ name: 'suspended_at', type: 'timestamptz', nullable: true })
  suspendedAt!: Date | null;

  @Column({ name: 'closed_at', type: 'timestamptz', nullable: true })
  closedAt!: Date | null;
}

@Entity({ name: 'owner_profiles' })
export class OwnerProfileEntity {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'owner_kind', type: 'text' })
  ownerKind!: OwnerKind;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'organization_invitations' })
export class OrganizationInvitationEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  /** Erased once the invitation is answered. */
  @Column({ name: 'email_normalized', type: 'text', nullable: true })
  emailNormalized!: string | null;

  @Column({ type: 'text' })
  role!: OrganizationRole;

  /** `pending`, `accepted` or `revoked`. Expiry is read from `expiresAt`, never stored. */
  @Column({ type: 'text' })
  status!: 'pending' | 'accepted' | 'revoked';

  @Column({ name: 'invited_by', type: 'uuid' })
  invitedBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'responded_at', type: 'timestamptz', nullable: true })
  respondedAt!: Date | null;

  @Column({ name: 'responded_by', type: 'uuid', nullable: true })
  respondedBy!: string | null;
}

@Entity({ name: 'organization_memberships' })
export class OrganizationMembershipEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ type: 'text' })
  role!: OrganizationRole;

  @Column({ type: 'text' })
  status!: 'active' | 'removed';

  @Column({ name: 'invitation_id', type: 'uuid', nullable: true })
  invitationId!: string | null;

  @Column({ name: 'joined_at', type: 'timestamptz' })
  joinedAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;

  @Column({ name: 'removal_reason', type: 'text', nullable: true })
  removalReason!: string | null;
}

@Entity({ name: 'agent_profiles' })
export class AgentProfileEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'licence_number', type: 'text', nullable: true })
  licenceNumber!: string | null;

  @Column({ name: 'licence_class', type: 'text', nullable: true })
  licenceClass!: string | null;

  @Column({ name: 'licence_issuing_authority', type: 'text', nullable: true })
  licenceIssuingAuthority!: string | null;

  /** A calendar date, `YYYY-MM-DD`, as printed on the licence. */
  @Column({ name: 'licence_expires_on', type: 'date', nullable: true })
  licenceExpiresOn!: string | null;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;
}

@Entity({ name: 'branches' })
export class BranchEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  name!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

@Entity({ name: 'organization_notices' })
export class OrganizationNoticeEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  kind!: OrganizationNoticeKind;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'reference_type', type: 'text' })
  referenceType!: string;

  @Column({ name: 'reference_id', type: 'uuid' })
  referenceId!: string;

  /** Identifiers and statuses only. */
  @Column({ type: 'jsonb' })
  details!: Record<string, unknown>;

  /** The outbox event that caused it, so a redelivery writes nothing new. */
  @Column({ name: 'source_event_id', type: 'uuid' })
  sourceEventId!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** ORG-024 to ORG-027: an organization's terms with the platform, as immutable versions. */
@Entity({ name: 'commercial_terms' })
export class CommercialTermsEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'int' })
  version!: number;

  @Column({ name: 'commission_rate_basis_points', type: 'int' })
  commissionRateBasisPoints!: number;

  @Column({ name: 'payout_schedule', type: 'text' })
  payoutSchedule!: PayoutSchedule;

  @Column({ name: 'effective_from', type: 'timestamptz' })
  effectiveFrom!: Date;

  @Column({ name: 'set_by', type: 'uuid' })
  setBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** An organization's one logo. Public while the organization is active. */
@Entity({ name: 'organization_logos' })
export class OrganizationLogoEntity {
  @PrimaryColumn({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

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

/** Registered with the data source by name, never by glob. */
export const ORGANIZATIONS_ENTITIES = [
  OrganizationEntity,
  OwnerProfileEntity,
  OrganizationInvitationEntity,
  OrganizationMembershipEntity,
  AgentProfileEntity,
  BranchEntity,
  OrganizationNoticeEntity,
  CommercialTermsEntity,
  OrganizationLogoEntity,
] as const;
