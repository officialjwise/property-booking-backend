import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  MfaResetStatus,
  PlatformRole,
  ReportReason,
  UserStatus,
  type AccountStatusChangeRequest,
  type AccountWarningRequest,
  type AccountWarningView,
  type AccountWarningWithdrawalRequest,
  type AccountWarningsQuery,
  type MyWarningView,
  type MfaResetApproval,
  type MfaResetRefusal,
  type MfaResetRequest,
  type MfaResetsQuery,
  type MfaResetView,
  type AccountStatusChangeResponse,
  type CursorPage,
  type IsoDateTime,
  type PeopleQuery,
  type PersonDetailView,
  type PersonView,
  type PlatformRoleAssignmentView,
  type PlatformRoleGrantRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsUUID } from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { IsSearchText } from '@/common/validation/search-text';
import { IsStaffReason } from './validators';

export class AccountStatusChangeRequestDto implements AccountStatusChangeRequest {
  @ApiProperty({
    example: 'Repeated fraudulent listings, report 2041.',
    minLength: 3,
    maxLength: 500,
    description: 'Recorded in the audit trail. Never shown to the person.',
  })
  @IsStaffReason()
  reason!: string;
}

export class AccountStatusChangeResponseDto implements AccountStatusChangeResponse {
  @ApiProperty({ format: 'uuid' })
  userId!: Uuid;

  @ApiProperty({ enum: Object.values(UserStatus) })
  status!: UserStatus;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  changedAt!: IsoDateTime;
}

export class PlatformRoleGrantRequestDto implements PlatformRoleGrantRequest {
  @ApiProperty({ enum: Object.values(PlatformRole) })
  @IsIn(Object.values(PlatformRole))
  role!: PlatformRole;
}

export class PlatformRoleAssignmentViewDto implements PlatformRoleAssignmentView {
  @ApiProperty({ format: 'uuid' })
  userId!: Uuid;

  @ApiProperty({ enum: Object.values(PlatformRole) })
  role!: PlatformRole;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  grantedAt!: IsoDateTime;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  grantedBy!: Uuid | null;
}

export class PeopleQueryDto extends CursorPageQueryDto implements PeopleQuery {
  @ApiPropertyOptional({
    example: 'mensah',
    minLength: 2,
    maxLength: 100,
    description: 'Part of a name or an address, or a whole account id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ApiPropertyOptional({ enum: Object.values(UserStatus) })
  @IsOptional()
  @IsIn(Object.values(UserStatus))
  status?: UserStatus;

  @ApiPropertyOptional({
    enum: Object.values(PlatformRole),
    description: 'People holding this staff role.',
  })
  @IsOptional()
  @IsIn(Object.values(PlatformRole))
  role?: PlatformRole;
}

export class PersonViewDto implements PersonView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({
    nullable: true,
    type: String,
    example: 'Ama Mensah',
    description: 'Null until the address is verified, and once the account is closed.',
  })
  displayName!: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'Null once the account is closed.' })
  email!: string | null;

  @ApiProperty({ enum: Object.values(UserStatus) })
  status!: UserStatus;

  @ApiProperty({ nullable: true, type: String, example: '2026-12-02T09:41:00.000Z' })
  emailVerifiedAt!: IsoDateTime | null;

  @ApiProperty({ enum: Object.values(PlatformRole), isArray: true })
  platformRoles!: readonly PlatformRole[];

  @ApiProperty()
  hasTwoStepVerification!: boolean;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String, example: null })
  suspendedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String, example: null })
  closedAt!: IsoDateTime | null;
}

export class PersonDetailViewDto extends PersonViewDto implements PersonDetailView {
  @ApiProperty({
    nullable: true,
    type: String,
    example: '2026-12-17T08:12:00.000Z',
    description: 'The last time the account signed in. Null if it never has.',
  })
  lastSignedInAt!: IsoDateTime | null;

  @ApiProperty({ example: 2, description: 'Sessions open now: active and unexpired.' })
  openSessions!: number;
}

export class PersonPageDto implements CursorPage<PersonView> {
  @ApiProperty({ type: [PersonViewDto] })
  items!: PersonViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/* ----------------------------------------------- resetting two-step verification */

export class MfaResetRequestDto implements MfaResetRequest {
  @ApiProperty({
    example: 'Lost phone and recovery codes. Support case opened by phone, 18 December.',
    minLength: 3,
    maxLength: 500,
    description: 'Recorded in the audit trail. Never shown to the person.',
  })
  @IsStaffReason()
  reason!: string;
}

export class MfaResetApprovalDto implements MfaResetApproval {
  @ApiProperty({
    example: 'Video call 18 December 14:10 UTC; passport matched the account name and photograph.',
    minLength: 3,
    maxLength: 500,
    description:
      'How you checked who the person is, by a route other than this account, and when. Recorded in the ' +
      'audit trail. Never shown to the person.',
  })
  @IsStaffReason()
  identityCheck!: string;
}

export class MfaResetRefusalDto implements MfaResetRefusal {
  @ApiProperty({
    example: 'Could not confirm the caller’s identity.',
    minLength: 3,
    maxLength: 500,
    description: 'Recorded in the audit trail. Never shown to the person.',
  })
  @IsStaffReason()
  reason!: string;
}

export class MfaResetsQueryDto extends CursorPageQueryDto implements MfaResetsQuery {
  @ApiPropertyOptional({
    enum: Object.values(MfaResetStatus),
    description: '`pending` is the second administrator’s queue.',
  })
  @IsOptional()
  @IsIn(Object.values(MfaResetStatus))
  status?: MfaResetStatus;

  @ApiPropertyOptional({ format: 'uuid', description: 'One person’s requests.' })
  @IsOptional()
  @IsUUID()
  userId?: Uuid;
}

export class MfaResetViewDto implements MfaResetView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid', description: 'Whose two-step verification.' })
  userId!: Uuid;

  @ApiProperty({ enum: Object.values(MfaResetStatus) })
  status!: MfaResetStatus;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ format: 'uuid' })
  requestedBy!: Uuid;

  @ApiProperty({ format: 'date-time' })
  requestedAt!: IsoDateTime;

  @ApiProperty({ format: 'date-time', description: 'A pending request lapses at this instant.' })
  expiresAt!: IsoDateTime;

  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'Who completed or refused it. Null while pending, and for a request that lapsed.',
  })
  decidedBy!: Uuid | null;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  decidedAt!: IsoDateTime | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'How the second administrator checked the person. Set when completed.',
  })
  identityCheck!: string | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'Why it was refused. Set when refused.',
  })
  refusalReason!: string | null;
}

export class MfaResetPageDto implements CursorPage<MfaResetView> {
  @ApiProperty({ type: [MfaResetViewDto] })
  items!: MfaResetViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/* ---------------------------------------------------------------- warnings */

export class AccountWarningRequestDto implements AccountWarningRequest {
  @ApiProperty({
    enum: Object.values(ReportReason),
    description: 'The category the person is told (ADM-022).',
  })
  @IsIn(Object.values(ReportReason))
  reasonCode!: ReportReason;

  @ApiProperty({
    example: 'Your listing photographs showed a different flat from the one you advertise.',
    minLength: 3,
    maxLength: 500,
    description:
      'Written to the person, who reads it in their account. Recorded in the audit trail.',
  })
  @IsStaffReason()
  reason!: string;
}

export class AccountWarningWithdrawalRequestDto implements AccountWarningWithdrawalRequest {
  @ApiProperty({
    example: 'Upheld on appeal: the photographs were of the right flat.',
    minLength: 3,
    maxLength: 500,
    description: 'The person reads it beside the withdrawn warning. Recorded in the audit trail.',
  })
  @IsStaffReason()
  reason!: string;
}

export class AccountWarningsQueryDto extends CursorPageQueryDto implements AccountWarningsQuery {
  @ApiPropertyOptional({ format: 'uuid', description: 'One person’s warnings.' })
  @IsOptional()
  @IsUUID()
  userId?: Uuid;

  @ApiPropertyOptional({
    type: Boolean,
    description: '`false`: only warnings still standing; `true`: only withdrawn ones.',
  })
  @IsOptional()
  // A query string says `true`, never true.
  @Transform(({ obj }: { obj: Record<string, unknown> }) =>
    obj.withdrawn === 'true' ? true : obj.withdrawn === 'false' ? false : obj.withdrawn,
  )
  @IsBoolean()
  withdrawn?: boolean;
}

export class AccountWarningViewDto implements AccountWarningView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid', description: 'Who was warned.' })
  userId!: Uuid;

  @ApiProperty({ enum: Object.values(ReportReason) })
  reasonCode!: ReportReason;

  @ApiProperty({ description: 'As the person reads it.' })
  reason!: string;

  @ApiProperty({ format: 'uuid' })
  issuedBy!: Uuid;

  @ApiProperty({ format: 'date-time' })
  issuedAt!: IsoDateTime;

  @ApiProperty({
    format: 'date-time',
    nullable: true,
    type: String,
    description: 'Set once withdrawn. A withdrawn warning stays in the record.',
  })
  withdrawnAt!: IsoDateTime | null;

  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  withdrawnBy!: Uuid | null;

  @ApiProperty({ nullable: true, type: String })
  withdrawalReason!: string | null;
}

export class AccountWarningPageDto implements CursorPage<AccountWarningView> {
  @ApiProperty({ type: [AccountWarningViewDto] })
  items!: AccountWarningViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class MyWarningViewDto implements MyWarningView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(ReportReason) })
  reasonCode!: ReportReason;

  @ApiProperty()
  reason!: string;

  @ApiProperty({ format: 'date-time' })
  issuedAt!: IsoDateTime;

  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  withdrawnAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  withdrawalReason!: string | null;
}

export class MyWarningPageDto implements CursorPage<MyWarningView> {
  @ApiProperty({ type: [MyWarningViewDto] })
  items!: MyWarningViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}
