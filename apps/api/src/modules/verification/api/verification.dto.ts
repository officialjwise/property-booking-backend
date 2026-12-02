import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  EvidenceKind,
  EvidenceStatus,
  PrecheckOutcome,
  VerificationLevel,
  VerificationOutcome,
  VerificationStatus,
  VerificationSubjectType,
  type CursorPage,
  type EvidenceAccessGrantView,
  type EvidenceView,
  type IsoDateTime,
  type OpenVerificationCaseRequest,
  type PrecheckView,
  type QueueClaimView,
  type Uuid,
  type VerificationCaseView,
  type VerificationDecisionRequest,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Min,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class OpenVerificationCaseRequestDto implements OpenVerificationCaseRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'organizationId must be a UUID' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(VerificationSubjectType) })
  @IsIn(Object.values(VerificationSubjectType))
  subjectType!: VerificationSubjectType;

  @ApiProperty({
    format: 'uuid',
    description:
      'The organization itself for organization_legal and payout_beneficiary; the agent profile for agency_licence; the member’s user id for individual_identity; the property for property_authority.',
  })
  @IsUUID('all', { message: 'subjectId must be a UUID' })
  subjectId!: Uuid;
}

export class ListVerificationCasesQueryDto extends CursorPageQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all', { message: 'organizationId must be a UUID' })
  organizationId!: string;
}

export class QueueClaimViewDto implements QueueClaimView {
  @ApiProperty({ format: 'uuid' })
  claimedBy!: Uuid;

  @ApiProperty({ example: '2026-12-02T10:11:00.000Z' })
  claimedUntil!: IsoDateTime;
}

export class PrecheckViewDto implements PrecheckView {
  @ApiProperty({ example: 'licence_register' })
  check!: string;

  @ApiProperty({ enum: Object.values(PrecheckOutcome) })
  outcome!: PrecheckOutcome;

  @ApiProperty()
  detail!: string;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  ranAt!: IsoDateTime;
}

export class VerificationCaseViewDto implements VerificationCaseView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(VerificationSubjectType) })
  subjectType!: VerificationSubjectType;

  @ApiProperty({ format: 'uuid' })
  subjectId!: Uuid;

  @ApiProperty({ enum: Object.values(VerificationStatus) })
  status!: VerificationStatus;

  @ApiProperty({ enum: Object.values(VerificationLevel), nullable: true })
  level!: VerificationLevel | null;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  openedAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  submittedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  decidedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  validFrom!: IsoDateTime | null;

  @ApiProperty({
    nullable: true,
    type: String,
    description: 'The approval lapses at this instant.',
  })
  validUntil!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  decisionReason!: string | null;

  @ApiProperty({
    type: QueueClaimViewDto,
    nullable: true,
    description: 'Verification officers only; null for applicants.',
  })
  claim!: QueueClaimViewDto | null;

  @ApiProperty({
    type: [PrecheckViewDto],
    nullable: true,
    description: 'Advisory pre-checks. Verification officers only; null for applicants.',
  })
  prechecks!: PrecheckViewDto[] | null;
}

export class VerificationCasePageDto implements CursorPage<VerificationCaseView> {
  @ApiProperty({ type: [VerificationCaseViewDto] })
  items!: VerificationCaseViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class UploadEvidenceRequestDto {
  @ApiProperty({ enum: Object.values(EvidenceKind) })
  @IsIn(Object.values(EvidenceKind))
  kind!: EvidenceKind;
}

export class EvidenceViewDto implements EvidenceView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  caseId!: Uuid;

  @ApiProperty({ enum: Object.values(EvidenceKind) })
  kind!: EvidenceKind;

  @ApiProperty({ enum: Object.values(EvidenceStatus) })
  status!: EvidenceStatus;

  @ApiProperty({ enum: ['application/pdf', 'image/jpeg', 'image/png'] })
  contentType!: string;

  @ApiProperty({ example: 182044 })
  sizeBytes!: number;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  uploadedAt!: IsoDateTime;

  @ApiProperty({ nullable: true, type: String })
  scannedAt!: IsoDateTime | null;

  @ApiProperty({ nullable: true, type: String })
  rejectionReason!: string | null;
}

export class EvidenceAccessGrantViewDto implements EvidenceAccessGrantView {
  @ApiProperty({ description: 'Works for two minutes. Its issuance is logged.' })
  url!: string;

  @ApiProperty({ example: '2026-12-02T09:43:00.000Z' })
  expiresAt!: IsoDateTime;
}

export class EvidenceContentQueryDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID('all')
  grant!: string;

  @ApiProperty({ description: 'Milliseconds since the epoch.' })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  expires!: number;

  @ApiProperty({ pattern: '^[0-9a-f]{64}$' })
  @IsString()
  @Matches(/^[0-9a-f]{64}$/)
  signature!: string;
}

export class VerificationDecisionRequestDto implements VerificationDecisionRequest {
  @ApiProperty({ enum: Object.values(VerificationOutcome) })
  @IsIn(Object.values(VerificationOutcome))
  outcome!: VerificationOutcome;

  @ApiProperty({ minLength: 3, maxLength: 500, description: 'Shown to the applicant.' })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;

  @ApiPropertyOptional({
    enum: Object.values(VerificationLevel),
    description: 'Required to approve.',
  })
  @IsOptional()
  @IsIn(Object.values(VerificationLevel))
  level?: VerificationLevel;

  @ApiPropertyOptional({
    example: '2027-12-02T00:00:00.000Z',
    description: 'Required to approve. For a licence, no later than the licence lapses.',
  })
  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'validUntil must be an RFC 3339 instant' })
  validUntil?: IsoDateTime;
}
