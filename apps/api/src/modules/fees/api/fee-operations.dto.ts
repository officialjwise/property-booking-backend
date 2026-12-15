import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  FeeReconciliationKind,
  FeeReconciliationOutcome,
  ListingFeeDisputeStatus,
  ListingFeeStandingState,
  type CursorPage,
  type FeeReconciliationItemListQuery,
  type FeeReconciliationItemView,
  type FeeReconciliationResolutionView,
  type FeeReconciliationRunView,
  type IsoDate,
  type IsoDateTime,
  type ListingFeeCurrentPeriodView,
  type ListingFeeDisputeDetailView,
  type ListingFeeDisputeEvidenceView,
  type ListingFeeDisputeListQuery,
  type ListingFeeDisputeView,
  type ListingFeeOverdueView,
  type ListingFeeResponseWindowView,
  type ListingFeeStandingView,
  type ResolveFeeReconciliationItemRequest,
  type SandboxListingFeeDisputeRequest,
  type StartFeeReconciliationRunRequest,
  type SubmitListingFeeDisputeEvidenceRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsISO8601, IsOptional, IsString, Length } from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { MoneyDto } from '@/modules/rates/public';
import { ListingFeeInvoiceViewDto, ListingFeePeriodViewDto } from './fees.dto';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const queryBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

/* ------------------------------------------------------------ fee standing */

export class ListingFeeCurrentPeriodViewDto
  extends ListingFeePeriodViewDto
  implements ListingFeeCurrentPeriodView
{
  @ApiProperty({ format: 'uuid', description: 'The invoice that bought it.' }) invoiceId!: Uuid;
}

export class ListingFeeResponseWindowViewDto implements ListingFeeResponseWindowView {
  @ApiProperty({
    format: 'date',
    description:
      'The date its window ends, in the property’s calendar: a calendar month after the first ' +
      'fee’s day, at its start, unless fee collection was off during the window, which moves it ' +
      'later.',
  })
  endsOn!: IsoDate;
  @ApiProperty({
    format: 'date-time',
    description:
      'The instant the window ends: the start of `endsOn` where the property is, later by the ' +
      'time collection was off. While collection is off, as if it resumed now.',
  })
  endsAt!: IsoDateTime;
  @ApiProperty({ minimum: 0, description: 'Whole seconds left, never negative.' })
  secondsLeft!: number;
  @ApiProperty({
    description: 'True while fee collection is off: the clock is stopped, and nothing can be paid.',
  })
  paused!: boolean;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: string;
}

export class ListingFeeOverdueViewDto implements ListingFeeOverdueView {
  @ApiProperty({
    format: 'date',
    description: 'The first date no paid period covered, in the property’s calendar.',
  })
  coverEndedOn!: IsoDate;
  @ApiProperty({
    format: 'date-time',
    description:
      'When it lapses unless the next period is paid: the start of `coverEndedOn`, later by the ' +
      'time fee collection was off during the month before it. While collection is off, as if ' +
      'it resumed now.',
  })
  lapsesAt!: IsoDateTime;
  @ApiProperty({ minimum: 0, description: 'Whole seconds left, never negative.' })
  secondsLeft!: number;
  @ApiProperty({
    description: 'True while fee collection is off: the clock is stopped, and nothing can be paid.',
  })
  paused!: boolean;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: string;
}

class ListingFeeOpenInvoiceDto {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ type: MoneyDto }) total!: MoneyDto;
  @ApiProperty({ type: ListingFeePeriodViewDto }) period!: ListingFeePeriodViewDto;
}

export class ListingFeeStandingViewDto implements ListingFeeStandingView {
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'date-time', description: 'Every figure is as of this instant.' })
  asOf!: IsoDateTime;
  @ApiProperty({
    enum: Object.values(ListingFeeStandingState),
    description:
      '`not_owed`: no fee for its intent. `paid`: a paid period covers today. `response_window`: ' +
      'published before the first fee and still within that fee’s first month. `overdue`: ' +
      'published, its paid period over, and not yet lapsed because fee collection was off during ' +
      'the month before it ended. `unpaid`: none of these; it may not publish, and lapses if ' +
      'published. Time collection is off never counts towards a lapse.',
  })
  standing!: ListingFeeStandingState;
  @ApiProperty({ description: 'False exactly when `standing` is `not_owed`.' }) owed!: boolean;
  @ApiProperty({
    type: MoneyDto,
    nullable: true,
    description:
      'The fee in force for its intent, in the billing currency; its next invoice’s fee.',
  })
  fee!: MoneyDto | null;
  @ApiProperty({ type: ListingFeeCurrentPeriodViewDto, nullable: true })
  currentPeriod!: ListingFeeCurrentPeriodViewDto | null;
  @ApiProperty({
    format: 'date',
    nullable: true,
    type: String,
    description:
      'The first date no paid period covers, from today; null when nothing covers today.',
  })
  paidUntil!: IsoDate | null;
  @ApiProperty({ type: ListingFeeResponseWindowViewDto, nullable: true })
  responseWindow!: ListingFeeResponseWindowViewDto | null;
  @ApiProperty({
    type: ListingFeeOverdueViewDto,
    nullable: true,
    description: 'Set only while `standing` is `overdue`.',
  })
  overdue!: ListingFeeOverdueViewDto | null;
  @ApiProperty({ type: ListingFeeOpenInvoiceDto, nullable: true })
  openInvoice!: ListingFeeOpenInvoiceDto | null;
}

/* ---------------------------------------------------------------- disputes */

export class ListingFeeDisputeListQueryDto
  extends CursorPageQueryDto
  implements ListingFeeDisputeListQuery
{
  @ApiPropertyOptional({ enum: Object.values(ListingFeeDisputeStatus) })
  @IsOptional()
  @IsIn(Object.values(ListingFeeDisputeStatus))
  status?: ListingFeeDisputeStatus;
}

export class SubmitListingFeeDisputeEvidenceRequestDto implements SubmitListingFeeDisputeEvidenceRequest {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Contesting: the period was delivered.' })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  note!: string;
}

export class SandboxListingFeeDisputeRequestDto implements SandboxListingFeeDisputeRequest {
  @ApiProperty({ enum: ['opened', 'won', 'lost'] })
  @IsIn(['opened', 'won', 'lost'])
  outcome!: SandboxListingFeeDisputeRequest['outcome'];
}

class DisputePaymentDto {
  @ApiProperty({ example: 'sandbox' }) provider!: string;
  @ApiProperty() providerReference!: string;
}

class DisputeChargebackDto {
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  reversalPostingId!: Uuid | null;
  @ApiProperty({ format: 'date', description: 'The date the period stopped covering.' })
  periodEndedOn!: IsoDate;
  @ApiProperty({ format: 'date-time' }) chargedBackAt!: IsoDateTime;
}

export class ListingFeeDisputeViewDto implements ListingFeeDisputeView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) invoiceId!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ enum: Object.values(ListingFeeDisputeStatus) }) status!: ListingFeeDisputeStatus;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty({ type: DisputePaymentDto }) payment!: DisputePaymentDto;
  @ApiProperty({ format: 'date-time' }) openedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  evidenceSubmittedAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  decidedAt!: IsoDateTime | null;
  @ApiProperty({ type: DisputeChargebackDto, nullable: true })
  chargeback!: DisputeChargebackDto | null;
}

export class ListingFeeDisputePageDto implements CursorPage<ListingFeeDisputeView> {
  @ApiProperty({ type: [ListingFeeDisputeViewDto] }) items!: ListingFeeDisputeViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

class EvidenceFeeDto {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ type: MoneyDto }) fee!: MoneyDto;
  @ApiProperty({ format: 'date-time' }) effectiveFrom!: IsoDateTime;
}

class EvidenceEventDto {
  @ApiProperty() providerEventId!: string;
  @ApiProperty() type!: string;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty({ format: 'date-time' }) occurredAt!: IsoDateTime;
  @ApiProperty() outcome!: string;
}

class EvidencePostingDto {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() kind!: string;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
  @ApiProperty({ format: 'date-time' }) effectiveAt!: IsoDateTime;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) reversesPostingId!: Uuid | null;
}

export class ListingFeeDisputeEvidenceViewDto implements ListingFeeDisputeEvidenceView {
  @ApiProperty({ type: ListingFeeInvoiceViewDto }) invoice!: ListingFeeInvoiceViewDto;
  @ApiProperty({ type: EvidenceFeeDto }) scheduledFee!: EvidenceFeeDto;
  @ApiProperty({ type: [EvidenceEventDto] }) providerEvents!: EvidenceEventDto[];
  @ApiProperty({ type: [EvidencePostingDto] }) ledgerPostings!: EvidencePostingDto[];
  @ApiProperty({ type: ListingFeePeriodViewDto, nullable: true })
  period!: ListingFeePeriodViewDto | null;
  @ApiProperty({ description: 'SHA-256 over the canonical form of the evidence.' }) digest!: string;
}

export class ListingFeeDisputeDetailViewDto
  extends ListingFeeDisputeViewDto
  implements ListingFeeDisputeDetailView
{
  @ApiProperty({
    type: ListingFeeDisputeEvidenceViewDto,
    nullable: true,
    description: 'What was submitted, exactly; null until it is.',
  })
  evidence!: ListingFeeDisputeEvidenceViewDto | null;
}

/* ---------------------------------------------------------- reconciliation */

export class StartFeeReconciliationRunRequestDto implements StartFeeReconciliationRunRequest {
  @ApiProperty({ format: 'date', example: '2027-03-14', description: 'UTC. Not in the future.' })
  @IsISO8601({ strict: true })
  @Length(10, 10, { message: 'settlementDate must be a date, YYYY-MM-DD' })
  settlementDate!: IsoDate;
}

export class FeeReconciliationRunViewDto implements FeeReconciliationRunView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ example: 'sandbox' }) provider!: string;
  @ApiProperty({ format: 'date' }) settlementDate!: IsoDate;
  @ApiProperty() matched!: number;
  @ApiProperty() mismatched!: number;
  @ApiProperty() missing!: number;
  @ApiProperty() unexpected!: number;
  @ApiProperty({ description: 'SHA-256 over the run’s lines: equal digests, equal results.' })
  resultDigest!: string;
  @ApiProperty({ format: 'date-time' }) ranAt!: IsoDateTime;
  @ApiProperty({
    description: 'True when an identical run was already recorded; nothing was written.',
  })
  replayed!: boolean;
}

export class FeeReconciliationItemListQueryDto
  extends CursorPageQueryDto
  implements FeeReconciliationItemListQuery
{
  @ApiPropertyOptional({
    default: true,
    description: 'The open queue by default. `false` lists matched and resolved items too.',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  open?: boolean;
}

export class ResolveFeeReconciliationItemRequestDto implements ResolveFeeReconciliationItemRequest {
  @ApiProperty({ minLength: 1, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  note!: string;
}

class FeeReconciliationResolutionViewDto implements FeeReconciliationResolutionView {
  @ApiProperty({ format: 'date-time' }) resolvedAt!: IsoDateTime;
  @ApiProperty({ format: 'uuid' }) resolvedBy!: Uuid;
  @ApiProperty() note!: string;
}

export class FeeReconciliationItemViewDto implements FeeReconciliationItemView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: ['provider_event', 'settlement'] }) origin!: 'provider_event' | 'settlement';
  @ApiProperty({ enum: Object.values(FeeReconciliationOutcome) })
  outcome!: FeeReconciliationOutcome;
  @ApiProperty({ enum: Object.values(FeeReconciliationKind) }) kind!: FeeReconciliationKind;
  @ApiProperty() provider!: string;
  @ApiProperty({ nullable: true, type: String }) providerEventId!: string | null;
  @ApiProperty({ nullable: true, type: String }) providerReference!: string | null;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'The listing-fee invoice it concerns, if any.',
  })
  invoiceId!: Uuid | null;
  @ApiProperty({
    format: 'uuid',
    nullable: true,
    type: String,
    description: 'The subscription invoice it concerns, if any. Never set with `invoiceId`.',
  })
  subscriptionInvoiceId!: Uuid | null;
  @ApiProperty({ format: 'date', nullable: true, type: String }) settlementDate!: IsoDate | null;
  @ApiProperty({ type: MoneyDto, nullable: true }) platformAmount!: MoneyDto | null;
  @ApiProperty({ type: MoneyDto, nullable: true }) providerAmount!: MoneyDto | null;
  @ApiProperty() note!: string;
  @ApiProperty({ format: 'date-time' }) foundAt!: IsoDateTime;
  @ApiProperty({ description: 'Whole days since it was found.' }) ageDays!: number;
  @ApiProperty({ type: FeeReconciliationResolutionViewDto, nullable: true })
  resolution!: FeeReconciliationResolutionViewDto | null;
}

export class FeeReconciliationItemPageDto implements CursorPage<FeeReconciliationItemView> {
  @ApiProperty({ type: [FeeReconciliationItemViewDto] }) items!: FeeReconciliationItemViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}
