import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  ReferralConversionKind,
  ReferralExclusion,
  ReferralTargetKind,
  type ApproveReferralTermsRequest,
  type ClaimReferralArrivalRequest,
  type IssueReferralLinkRequest,
  type IsoDateTime,
  type PartnerReferralReport,
  type RecordReferralArrivalRequest,
  type ReferralArrivalView,
  type ReferralClaimView,
  type ReferralLinkView,
  type ReferralTermsView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { IsCalendarDate } from '@/common/validation/calendar-date';

const CAMPAIGN = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const CAMPAIGN_RULE =
  'lower-case letters, digits, `-` and `_`, at most 40, starting with a letter or digit';

export class ApproveReferralTermsRequestDto implements ApproveReferralTermsRequest {
  @ApiProperty({
    enum: Object.values(ReferralConversionKind),
    description:
      'What the partner’s agreement counts as a conversion: an enquiry, a viewing both sides confirmed, ' +
      'or a reservation the listing organization accepted.',
  })
  @IsIn(Object.values(ReferralConversionKind))
  conversionKind!: ReferralConversionKind;
}

export class ReferralTermsViewDto implements ReferralTermsView {
  @ApiProperty({ format: 'uuid' })
  partnerId!: Uuid;

  @ApiProperty({ example: 1, description: 'Numbered from 1; a version is never changed.' })
  version!: number;

  @ApiProperty({ enum: Object.values(ReferralConversionKind) })
  conversionKind!: ReferralConversionKind;

  @ApiProperty({ format: 'date-time', description: 'In force from this instant.' })
  approvedAt!: IsoDateTime;
}

export class IssueReferralLinkRequestDto implements IssueReferralLinkRequest {
  @ApiProperty({ enum: Object.values(ReferralTargetKind) })
  @IsIn(Object.values(ReferralTargetKind))
  targetKind!: ReferralTargetKind;

  @ApiProperty({
    example: '3b1f8a52-6c1d-4e0a-9f2b-7d8e9a0b1c2d',
    description:
      'A listing’s id, or an organization’s for its storefront; for a search, the query string the ' +
      'link reproduces, without `?`, at most 500 characters.',
  })
  @IsString()
  @Length(1, 500)
  target!: string;

  @ApiPropertyOptional({ example: 'spring-2027', description: CAMPAIGN_RULE })
  @IsOptional()
  @IsString()
  @Matches(CAMPAIGN, { message: `campaign must be ${CAMPAIGN_RULE}` })
  campaign?: string;
}

export class ReferralLinkViewDto implements ReferralLinkView {
  @ApiProperty({ format: 'uuid' })
  partnerId!: Uuid;

  @ApiProperty({ enum: Object.values(ReferralTargetKind) })
  targetKind!: ReferralTargetKind;

  @ApiProperty()
  target!: string;

  @ApiProperty({ type: String, nullable: true })
  campaign!: string | null;

  @ApiProperty({
    description: 'HMAC-SHA256, hex, over the partner, target kind, target and campaign.',
  })
  signature!: string;

  @ApiProperty({
    example:
      'ref=0b3c3c1e-5f6a-4d8e-9a1b-2c3d4e5f6a7b&rt=listing&rtk=3b1f8a52-6c1d-4e0a-9f2b-7d8e9a0b1c2d&sig=…',
    description: 'Appended to the target’s URL. Sent back unchanged on arrival.',
  })
  query!: string;
}

export class RecordReferralArrivalRequestDto implements RecordReferralArrivalRequest {
  @ApiProperty({ format: 'uuid', description: 'The link’s `ref`.' })
  @IsUUID('4')
  partnerId!: Uuid;

  @ApiProperty({ enum: Object.values(ReferralTargetKind), description: 'The link’s `rt`.' })
  @IsIn(Object.values(ReferralTargetKind))
  targetKind!: ReferralTargetKind;

  @ApiProperty({ description: 'The link’s `rtk`.' })
  @IsString()
  @Length(1, 500)
  target!: string;

  @ApiPropertyOptional({ description: 'The link’s `cmp`, when it has one.' })
  @IsOptional()
  @IsString()
  @Matches(CAMPAIGN, { message: `campaign must be ${CAMPAIGN_RULE}` })
  campaign?: string;

  @ApiProperty({ description: 'The link’s `sig`.' })
  @IsString()
  @Length(1, 128)
  signature!: string;
}

export class ReferralArrivalViewDto implements ReferralArrivalView {
  @ApiProperty({
    description: 'False when an exclusion applied: nothing will be credited from it.',
  })
  counted!: boolean;

  @ApiProperty({ enum: Object.values(ReferralExclusion), nullable: true })
  exclusion!: ReferralExclusion | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      'Keep in first-party storage and claim once the visitor is signed in. Null when not counted, or ' +
      'when the visitor was signed in already.',
  })
  attributionToken!: string | null;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: IsoDateTime;
}

export class ClaimReferralArrivalRequestDto implements ClaimReferralArrivalRequest {
  @ApiProperty({ description: 'The token `POST /referral-arrivals` returned.' })
  @IsString()
  @Length(1, 128)
  attributionToken!: string;
}

export class ReferralClaimViewDto implements ReferralClaimView {
  @ApiProperty({ enum: [true] })
  claimed!: true;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: IsoDateTime;
}

export class ReferralReportQueryDto {
  @ApiPropertyOptional({
    example: '2027-05-01',
    description: 'The first day, UTC. Without it, thirty days before `until`.',
  })
  @IsOptional()
  @IsCalendarDate()
  from?: string;

  @ApiPropertyOptional({
    example: '2027-06-01',
    description:
      'The day after the last, UTC, at most 366 days after `from`. Without it, tomorrow: the period ends with today.',
  })
  @IsOptional()
  @IsCalendarDate()
  until?: string;
}

class ReferralExclusionCountsDto {
  @ApiProperty() bot!: number;
  @ApiProperty() internal!: number;
  @ApiProperty() self_referral!: number;
}

class ReferralConversionCountsDto {
  @ApiProperty() enquiry!: number;
  @ApiProperty() viewing!: number;
  @ApiProperty() booking!: number;
}

export class PartnerReferralReportDto implements PartnerReferralReport {
  @ApiProperty({ format: 'uuid' })
  partnerId!: Uuid;

  @ApiProperty({ format: 'date-time' })
  from!: IsoDateTime;

  @ApiProperty({ format: 'date-time' })
  until!: IsoDateTime;

  @ApiProperty({ description: 'Arrivals counted for attribution: the referred sessions.' })
  arrivalsCounted!: number;

  @ApiProperty({ type: ReferralExclusionCountsDto, description: 'Arrivals recorded and excluded.' })
  arrivalsExcluded!: ReferralExclusionCountsDto;

  @ApiProperty({ type: ReferralConversionCountsDto, description: 'Conversions credited, by kind.' })
  conversions!: ReferralConversionCountsDto;

  @ApiProperty({
    type: 'null',
    nullable: true,
    description:
      'Always null: no commission agreement is modelled and no referral money passes through the ' +
      'ledger, so none is reported.',
  })
  earnedCommission!: null;

  @ApiProperty({ enum: ['last_touch'] })
  attributionModel!: 'last_touch';

  @ApiProperty({ example: 30 })
  attributionWindowDays!: number;
}
