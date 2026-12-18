import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  InvitationStatus,
  LicenceStatus,
  MembershipStatus,
  OrganizationNoticeKind,
  OrganizationRole,
  OrganizationStatus,
  OrganizationType,
  OwnerKind,
  VerificationLevel,
  VerificationSubjectType,
  isIsoDate,
  type AgentProfileRequest,
  type AgentProfileView,
  type BranchView,
  type ChangeMembershipRoleRequest,
  type CreateBranchRequest,
  type CreateInvitationRequest,
  type CreateOrganizationRequest,
  type CursorPage,
  type InvitationView,
  type IsoDate,
  type IsoDateTime,
  type LicenceView,
  type MembershipView,
  type OrganizationListItem,
  type OrganizationNoticeView,
  type OrganizationStatusChangeRequest,
  type OrganizationStatusChangeResponse,
  type OrganizationsQuery,
  type OrganizationView,
  type PublicOrganizationProfile,
  type TrustSignal,
  type Uuid,
  type MembershipsQuery,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsIn,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  ValidateBy,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { ListFilter } from '@/common/validation/list-filter';
import { IsSearchText } from '@/common/validation/search-text';

/* -------------------------------------------------------------- validators */

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** Free text with its length counted after trimming. */
export const IsTrimmedText = (min: number, max: number) =>
  applyDecorators(Transform(trim), IsString(), Length(min, max));

/** Why staff took an action, for the audit trail. */
export const IsReason = () => IsTrimmedText(3, 500);

/** A calendar date, `YYYY-MM-DD`, that exists. */
export const IsCalendarDate = () =>
  applyDecorators(
    IsString(),
    ValidateBy({
      name: 'isCalendarDate',
      validator: {
        validate: (value: unknown) => typeof value === 'string' && isIsoDate(value),
        defaultMessage: () => '$property must be a calendar date, YYYY-MM-DD',
      },
    }),
  );

const ROLES = Object.values(OrganizationRole);

/* ------------------------------------------------------------ organizations */

export class CreateOrganizationRequestDto implements CreateOrganizationRequest {
  @ApiProperty({ enum: Object.values(OrganizationType) })
  @IsIn(Object.values(OrganizationType))
  type!: OrganizationType;

  @ApiProperty({ example: 'Accra Homes Limited', minLength: 1, maxLength: 200 })
  @IsTrimmedText(1, 200)
  legalName!: string;

  @ApiProperty({ example: 'Accra Homes', minLength: 1, maxLength: 100 })
  @IsTrimmedText(1, 100)
  displayName!: string;

  @ApiProperty({ example: 'GH', description: 'ISO 3166-1 alpha-2, upper case.' })
  @IsString()
  @Matches(/^[A-Z]{2}$/, { message: 'countryCode must be an ISO 3166-1 alpha-2 code, such as GH' })
  countryCode!: string;

  @ApiPropertyOptional({
    enum: Object.values(OwnerKind),
    description: 'Required for an owner organization, refused for any other type.',
  })
  @IsOptional()
  @IsIn(Object.values(OwnerKind))
  ownerKind?: OwnerKind;
}

export class OrganizationViewDto implements OrganizationView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(OrganizationType) })
  type!: OrganizationType;

  @ApiProperty({ enum: Object.values(OrganizationStatus) })
  status!: OrganizationStatus;

  @ApiProperty()
  legalName!: string;

  @ApiProperty()
  displayName!: string;

  @ApiProperty({ example: 'GH' })
  countryCode!: string;

  @ApiProperty({ enum: Object.values(OwnerKind), nullable: true })
  ownerKind!: OwnerKind | null;

  @ApiProperty({
    enum: ROLES,
    nullable: true,
    description: 'Your role in it. Null for platform staff reading it from outside.',
  })
  myRole!: OrganizationRole | null;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  activatedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  suspendedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  closedAt!: IsoDateTime | null;
}

export class OrganizationPageDto implements CursorPage<OrganizationView> {
  @ApiProperty({ type: [OrganizationViewDto] })
  items!: OrganizationViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class OrganizationStatusChangeRequestDto implements OrganizationStatusChangeRequest {
  @ApiProperty({
    example: 'Listings reported as fraudulent, case 2041.',
    minLength: 3,
    maxLength: 500,
  })
  @IsReason()
  reason!: string;
}

export class OrganizationStatusChangeResponseDto implements OrganizationStatusChangeResponse {
  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(OrganizationStatus) })
  status!: OrganizationStatus;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  changedAt!: IsoDateTime;
}

/* ------------------------------------------------------- agent profiles */

export class LicenceViewDto implements LicenceView {
  @ApiProperty({ example: 'REAC/B/2026/00412' })
  number!: string;

  @ApiProperty({ example: 'broker' })
  class!: string;

  @ApiProperty({ example: 'Real Estate Agency Council' })
  issuingAuthority!: string;

  @ApiProperty({ example: '2027-06-30' })
  expiresOn!: IsoDate;

  @ApiProperty({
    enum: Object.values(LicenceStatus),
    description: 'Derived on every read from the licence verification and the expiry date.',
  })
  status!: LicenceStatus;
}

export class AgentProfileViewDto implements AgentProfileView {
  @ApiProperty({ format: 'uuid', description: 'The subject of the licence verification.' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  userId!: Uuid;

  @ApiProperty({ type: LicenceViewDto, nullable: true })
  licence!: LicenceViewDto | null;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  updatedAt!: IsoDateTime;
}

export class AgentProfileRequestDto implements AgentProfileRequest {
  @ApiProperty({ example: 'REAC/B/2026/00412', minLength: 1, maxLength: 64 })
  @IsTrimmedText(1, 64)
  licenceNumber!: string;

  @ApiProperty({ example: 'broker', minLength: 1, maxLength: 64 })
  @IsTrimmedText(1, 64)
  licenceClass!: string;

  @ApiProperty({ example: 'Real Estate Agency Council', minLength: 1, maxLength: 200 })
  @IsTrimmedText(1, 200)
  issuingAuthority!: string;

  @ApiProperty({ example: '2027-06-30', description: 'The last day the licence is valid.' })
  @IsCalendarDate()
  licenceExpiresOn!: IsoDate;
}

/* -------------------------------------------------------------- memberships */

export class MembershipViewDto implements MembershipView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  userId!: Uuid;

  @ApiProperty({ nullable: true, type: String })
  displayName!: string | null;

  @ApiProperty({ enum: ROLES })
  role!: OrganizationRole;

  @ApiProperty({ enum: Object.values(MembershipStatus) })
  status!: MembershipStatus;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  joinedAt!: IsoDateTime;

  @ApiProperty({ type: AgentProfileViewDto, nullable: true })
  agentProfile!: AgentProfileViewDto | null;
}

export class MembershipPageDto implements CursorPage<MembershipView> {
  @ApiProperty({ type: [MembershipViewDto] })
  items!: MembershipViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class ChangeMembershipRoleRequestDto implements ChangeMembershipRoleRequest {
  @ApiProperty({ enum: ROLES })
  @IsIn(ROLES)
  role!: OrganizationRole;
}

/* -------------------------------------------------------------- invitations */

export class CreateInvitationRequestDto implements CreateInvitationRequest {
  @ApiProperty({ example: 'kwame@example.test', maxLength: 254 })
  @IsString()
  @MaxLength(254)
  @IsEmail({}, { message: 'email must be an email address' })
  email!: string;

  @ApiProperty({ enum: ROLES })
  @IsIn(ROLES)
  role!: OrganizationRole;
}

export class InvitationViewDto implements InvitationView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty()
  organizationDisplayName!: string;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Erased once the invitation is answered.',
  })
  email!: string | null;

  @ApiProperty({ enum: ROLES })
  role!: OrganizationRole;

  @ApiProperty({ enum: Object.values(InvitationStatus) })
  status!: InvitationStatus;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ example: '2026-12-16T09:41:00.000Z' })
  expiresAt!: IsoDateTime;
}

export class InvitationPageDto implements CursorPage<InvitationView> {
  @ApiProperty({ type: [InvitationViewDto] })
  items!: InvitationViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/* ------------------------------------------------------------------ notices */

class NoticeReferenceDto {
  @ApiProperty({ example: 'mandate' })
  type!: string;

  @ApiProperty({ format: 'uuid' })
  id!: Uuid;
}

export class OrganizationNoticeViewDto implements OrganizationNoticeView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(OrganizationNoticeKind) })
  kind!: OrganizationNoticeKind;

  @ApiProperty({ example: 'Revoked by the owner: sold privately.' })
  reason!: string;

  @ApiProperty({ type: NoticeReferenceDto })
  reference!: NoticeReferenceDto;

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Identifiers and statuses only.',
  })
  details!: Record<string, unknown>;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;
}

export class OrganizationNoticePageDto implements CursorPage<OrganizationNoticeView> {
  @ApiProperty({ type: [OrganizationNoticeViewDto] })
  items!: OrganizationNoticeViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/* ----------------------------------------------------------------- branches */

export class CreateBranchRequestDto implements CreateBranchRequest {
  @ApiProperty({ example: 'East Legon', minLength: 1, maxLength: 100 })
  @IsTrimmedText(1, 100)
  name!: string;
}

export class BranchViewDto implements BranchView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;
}

export class BranchPageDto implements CursorPage<BranchView> {
  @ApiProperty({ type: [BranchViewDto] })
  items!: BranchViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/* ----------------------------------------------------------- public profile */

export class TrustSignalDto implements TrustSignal {
  @ApiProperty({ enum: Object.values(VerificationSubjectType), example: 'organization_legal' })
  subjectType!: VerificationSubjectType;

  @ApiProperty({ enum: Object.values(VerificationLevel) })
  level!: VerificationLevel;

  @ApiProperty({
    example: '2027-12-02T00:00:00.000Z',
    description: 'The verification lapses at this instant, and the signal with it.',
  })
  validUntil!: IsoDateTime;
}

export class PublicOrganizationProfileDto implements PublicOrganizationProfile {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ example: 'Accra Homes' })
  displayName!: string;

  @ApiProperty({ enum: Object.values(OrganizationType) })
  type!: OrganizationType;

  @ApiProperty({ example: 'GH' })
  countryCode!: string;

  @ApiProperty({
    type: [TrustSignalDto],
    description: 'Verifications in force now: kind, level and end of validity, nothing else.',
  })
  trustSignals!: TrustSignalDto[];
}

/* --------------------------------------------------------- staff directory */

export class OrganizationsQueryDto extends CursorPageQueryDto implements OrganizationsQuery {
  @ApiPropertyOptional({
    example: 'harbour',
    minLength: 2,
    maxLength: 100,
    description: 'Part of a legal or display name, or a whole organization id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ApiPropertyOptional({ enum: Object.values(OrganizationStatus) })
  @IsOptional()
  @IsIn(Object.values(OrganizationStatus))
  status?: OrganizationStatus;

  @ApiPropertyOptional({ enum: Object.values(OrganizationType) })
  @IsOptional()
  @IsIn(Object.values(OrganizationType))
  type?: OrganizationType;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Organizations this person is an active member of.',
  })
  @IsOptional()
  @IsUUID()
  memberId?: string;
}

export class OrganizationListItemDto implements OrganizationListItem {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(OrganizationType) })
  type!: OrganizationType;

  @ApiProperty({ enum: Object.values(OrganizationStatus) })
  status!: OrganizationStatus;

  @ApiProperty({ example: 'Accra Homes Limited' })
  legalName!: string;

  @ApiProperty({ example: 'Accra Homes' })
  displayName!: string;

  @ApiProperty({ example: 'GH' })
  countryCode!: string;

  @ApiProperty({ enum: Object.values(OwnerKind), nullable: true })
  ownerKind!: OwnerKind | null;

  @ApiProperty({ example: 4, description: 'Active members.' })
  memberCount!: number;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  activatedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  suspendedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  closedAt!: IsoDateTime | null;
}

export class OrganizationListPageDto implements CursorPage<OrganizationListItem> {
  @ApiProperty({ type: [OrganizationListItemDto] })
  items!: OrganizationListItemDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/** `GET /organizations/{organizationId}/memberships`. */
export class MembershipsQueryDto extends CursorPageQueryDto implements MembershipsQuery {
  @ListFilter(ROLES, { example: 'org_agent,org_administrator' })
  role?: OrganizationRole[];
}
