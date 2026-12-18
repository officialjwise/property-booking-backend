import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  BookingActor,
  BookingEventType,
  BookingListSort,
  BookingStatus,
  HoldStatus,
  PaymentCollection,
  PaymentState,
  ReconciliationReason,
  RefundStatus,
  ReservationDecision,
  StayProgress,
  type BookingCancellationView,
  type BookingEventView,
  type BookingListQuery,
  type BookingPaymentView,
  type BookingReceiptView,
  type BookingReservationView,
  type BookingView,
  type CancellationTermsView,
  type CreateAmendmentRequest,
  type CreateBookingRequest,
  type CreateCancellationRequest,
  type CreateHoldRequest,
  type CreateQuoteRequest,
  type CreateReservationDecisionRequest,
  type CurrencyCode,
  type CursorPage,
  type HoldView,
  type IsoDate,
  type IsoDateTime,
  type Money,
  type PaymentEventReceiptView,
  type QuoteView,
  type ReconciliationItemView,
  type RecordStayProgressRequest,
  type SandboxPaymentOutcomeRequest,
  type TimeZoneId,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { IsCalendarDate } from '@/common/validation/calendar-date';
import { ListFilter, ListSort } from '@/common/validation/list-filter';
import { IsSearchText } from '@/common/validation/search-text';
import {
  CancellationTierViewDto,
  IsLocalDate,
  MoneyDto,
  StayNightDto,
  StayPriceLineDto,
  StayPriceSnapshotDto,
} from '@/modules/rates/public';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const SANDBOX_OUTCOMES = ['processing', 'succeeded', 'failed', 'timeout'] as const;
const RECEIPT_OUTCOMES = ['confirmed', 'recorded', 'reconciliation', 'ignored', 'pending'] as const;

/* ---------------------------------------------------------------- requests */

/**
 * `GET /me/bookings` and `GET /organizations/{organizationId}/bookings`.
 * Dates are the property's calendar dates: a `From` bound is inclusive, an
 * `Until` bound exclusive.
 */
export class BookingListQueryDto extends CursorPageQueryDto implements BookingListQuery {
  @ListFilter(Object.values(BookingStatus), { example: 'requested,confirmed' })
  status?: BookingStatus[];

  @ApiPropertyOptional({ example: '2027-01-04', description: 'Arriving on or after this date.' })
  @IsOptional()
  @IsCalendarDate()
  arrivalFrom?: IsoDate;

  @ApiPropertyOptional({ example: '2027-01-11', description: 'Arriving before this date.' })
  @IsOptional()
  @IsCalendarDate()
  arrivalUntil?: IsoDate;

  @ApiPropertyOptional({ example: '2027-01-04', description: 'Leaving on or after this date.' })
  @IsOptional()
  @IsCalendarDate()
  departureFrom?: IsoDate;

  @ApiPropertyOptional({ example: '2027-01-11', description: 'Leaving before this date.' })
  @IsOptional()
  @IsCalendarDate()
  departureUntil?: IsoDate;

  @ApiPropertyOptional({ format: 'uuid', description: 'Stays at this listing.' })
  @IsOptional()
  @IsUUID()
  listingId?: Uuid;

  @ApiPropertyOptional({
    example: 'K7QM',
    minLength: 2,
    maxLength: 100,
    description: 'The start of a reference, such as `K7QM-2XRA`, or a whole booking id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;

  @ListSort(
    Object.values(BookingListSort),
    '`newest` reservation first; `arrival_asc`, the soonest arrival first; `arrival_desc`, the latest first.',
  )
  sort?: BookingListSort;
}

export class CreateQuoteRequestDto implements CreateQuoteRequest {
  @ApiProperty({ format: 'uuid', description: 'A published short-stay listing.' })
  @IsUUID()
  listingId!: Uuid;

  @ApiProperty({
    example: '2027-03-12',
    description: 'The first night, on the property’s calendar.',
  })
  @IsLocalDate()
  arrival!: IsoDate;

  @ApiProperty({
    example: '2027-03-15',
    description: 'The morning of leaving. At most 365 nights after arrival.',
  })
  @IsLocalDate()
  departure!: IsoDate;

  @ApiProperty({ minimum: 1, maximum: 100, example: 2 })
  @IsInt()
  @Min(1)
  @Max(100)
  guests!: number;
}

export class CreateHoldRequestDto implements CreateHoldRequest {
  @ApiProperty({ format: 'uuid', description: 'An unexpired quote of yours, not yet held.' })
  @IsUUID()
  quoteId!: Uuid;
}

export class AcknowledgedTotalDto implements Money {
  @ApiProperty({ example: 135_000, description: 'Integer minor units.' })
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class CreateBookingRequestDto implements CreateBookingRequest {
  @ApiProperty({ format: 'uuid', description: 'A live hold of yours.' })
  @IsUUID()
  holdId!: Uuid;

  @ApiPropertyOptional({
    type: AcknowledgedTotalDto,
    description:
      'The total the guest was shown. Optional: the server’s total is the only one used. A ' +
      'different value is refused with PRICE_MISMATCH and logged.',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => AcknowledgedTotalDto)
  acknowledgedTotal?: AcknowledgedTotalDto;
}

export class CreateCancellationRequestDto implements CreateCancellationRequest {
  @ApiProperty({ minimum: 1, description: 'The version you read: a stale one is refused.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Our plans changed.' })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class CreateAmendmentRequestDto implements CreateAmendmentRequest {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({ example: '2027-03-13' })
  @IsLocalDate()
  arrival!: IsoDate;

  @ApiProperty({ example: '2027-03-16' })
  @IsLocalDate()
  departure!: IsoDate;
}

export class CreateReservationDecisionRequestDto implements CreateReservationDecisionRequest {
  @ApiProperty({ minimum: 1, description: 'The version you read: a stale one is refused.' })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({ enum: Object.values(ReservationDecision) })
  @IsIn(Object.values(ReservationDecision))
  decision!: ReservationDecision;

  @ApiPropertyOptional({
    minLength: 1,
    maxLength: 500,
    example: 'The house is closed for repairs that week.',
    description: 'Required to decline, and shown to the guest. Refused with an acceptance.',
  })
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason?: string;
}

export class RecordStayProgressRequestDto implements RecordStayProgressRequest {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  expectedVersion!: number;

  @ApiProperty({ enum: Object.values(StayProgress) })
  @IsIn(Object.values(StayProgress))
  status!: StayProgress;
}

export class SandboxPaymentOutcomeRequestDto implements SandboxPaymentOutcomeRequest {
  @ApiProperty({ enum: SANDBOX_OUTCOMES })
  @IsIn(SANDBOX_OUTCOMES)
  outcome!: (typeof SANDBOX_OUTCOMES)[number];
}

/* ------------------------------------------------------------------- views */

export class QuoteViewDto implements QuoteView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ type: StayPriceSnapshotDto }) price!: StayPriceSnapshotDto;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({
    format: 'date-time',
    description: 'After this it can be neither held nor booked.',
  })
  expiresAt!: IsoDateTime;
}

export class HoldViewDto implements HoldView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) quoteId!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'date' }) arrival!: IsoDate;
  @ApiProperty({ format: 'date' }) departure!: IsoDate;
  @ApiProperty({ enum: Object.values(HoldStatus) }) status!: HoldStatus;
  @ApiProperty({ format: 'date-time' }) expiresAt!: IsoDateTime;
  @ApiProperty({ description: 'Seconds left on the server’s clock; zero once lapsed.' })
  remainingSeconds!: number;
}

export class BookingPaymentViewDto implements BookingPaymentView {
  @ApiProperty({
    enum: Object.values(PaymentCollection),
    description:
      '`off_platform` for a free reservation: the guest settles the price with the listing ' +
      'organization, and the platform records no payment, so the amounts below stay zero.',
  })
  collection!: PaymentCollection;
  @ApiProperty({ enum: Object.values(PaymentState) }) state!: PaymentState;
  @ApiProperty({
    type: MoneyDto,
    description:
      'The quoted price. Collected by the platform only when `collection` is `platform`.',
  })
  amountDue!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Captured, as the ledger records it.' })
  paid!: MoneyDto;
  @ApiProperty({
    type: MoneyDto,
    description: 'Returned to the guest, verified by the provider. Pending refunds are not here.',
  })
  refunded!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Owed back to the guest, not yet returned.' })
  refundPending!: MoneyDto;
  @ApiProperty({ type: String, nullable: true }) providerReference!: string | null;
  @ApiProperty({ type: String, nullable: true }) provider!: string | null;
}

export class BookingCancellationViewDto implements BookingCancellationView {
  @ApiProperty({ format: 'date-time' }) at!: IsoDateTime;
  @ApiProperty({ enum: Object.values(BookingActor) }) by!: BookingActor;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'date', description: 'The date it was on the property’s clock.' })
  localDate!: IsoDate;
  @ApiProperty({ type: MoneyDto, nullable: true, description: 'What the cancellation decided.' })
  refund!: MoneyDto | null;
  @ApiProperty({
    enum: Object.values(RefundStatus),
    nullable: true,
    description: 'Only `settled` means the provider verified it returned the money.',
  })
  refundStatus!: RefundStatus | null;
}

export class BookingReservationViewDto implements BookingReservationView {
  @ApiProperty({
    format: 'date-time',
    description: 'Answer by then, or the request expires and its nights are released.',
  })
  respondBy!: IsoDateTime;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  decidedAt!: IsoDateTime | null;
  @ApiProperty({ type: String, nullable: true }) declineReason!: string | null;
}

export class BookingViewDto implements BookingView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ example: '7KQ4-M2XD' }) reference!: string;
  @ApiProperty({ enum: Object.values(BookingStatus) }) status!: BookingStatus;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty() listingTitle!: string;
  @ApiProperty({ format: 'uuid' }) guestUserId!: Uuid;
  @ApiProperty({
    type: String,
    nullable: true,
    description: 'The guest’s name as their account has it now. Null once the account is closed.',
  })
  guestName!: string | null;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ description: 'The organization that listed the stay and answers for it.' })
  organizationName!: string;
  @ApiProperty({ format: 'date' }) arrival!: IsoDate;
  @ApiProperty({ format: 'date' }) departure!: IsoDate;
  @ApiProperty() guests!: number;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: TimeZoneId;
  @ApiProperty({ type: StayPriceSnapshotDto }) price!: StayPriceSnapshotDto;
  @ApiProperty({ type: BookingPaymentViewDto }) payment!: BookingPaymentViewDto;
  @ApiProperty({
    type: BookingReservationViewDto,
    nullable: true,
    description: 'The request and its answer, for a free reservation.',
  })
  reservation!: BookingReservationViewDto | null;
  @ApiProperty({ type: BookingCancellationViewDto, nullable: true })
  cancellation!: BookingCancellationViewDto | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
  @ApiProperty({ type: String, format: 'date-time', nullable: true })
  confirmedAt!: IsoDateTime | null;
  @ApiProperty() version!: number;
}

export class BookingPageDto implements CursorPage<BookingView> {
  @ApiProperty({ type: [BookingViewDto] }) items!: BookingViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class BookingEventViewDto implements BookingEventView {
  @ApiProperty({ enum: Object.values(BookingEventType) }) type!: BookingEventType;
  @ApiProperty({ enum: Object.values(BookingStatus), nullable: true })
  fromStatus!: BookingStatus | null;
  @ApiProperty({ enum: Object.values(BookingStatus) }) toStatus!: BookingStatus;
  @ApiProperty({ enum: Object.values(BookingActor) }) actor!: BookingActor;
  @ApiProperty() reason!: string;
  @ApiProperty() version!: number;
  @ApiProperty({ format: 'date-time' }) at!: IsoDateTime;
}

export class BookingEventPageDto implements CursorPage<BookingEventView> {
  @ApiProperty({ type: [BookingEventViewDto] }) items!: BookingEventViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class PolicyReferenceDto {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() version!: number;
  @ApiProperty() name!: string;
  @ApiProperty() text!: string;
}

export class CancellationDeadlineDto {
  @ApiProperty({ type: CancellationTierViewDto }) tier!: CancellationTierViewDto;
  @ApiProperty({ format: 'date', description: 'The last local date that still earns the tier.' })
  lastDay!: IsoDate;
}

export class CancellationTermsViewDto implements CancellationTermsView {
  @ApiProperty({ format: 'uuid' }) bookingId!: Uuid;
  @ApiProperty({ type: PolicyReferenceDto }) policy!: PolicyReferenceDto;
  @ApiProperty({ format: 'date', description: 'Today on the property’s clock.' })
  localDate!: IsoDate;
  @ApiProperty() daysBeforeArrival!: number;
  @ApiProperty({
    type: MoneyDto,
    description: 'What a refund could still come from: captured, less every refund already owed.',
  })
  paid!: MoneyDto;
  @ApiProperty({ type: MoneyDto }) refundable!: MoneyDto;
  @ApiProperty({ type: MoneyDto }) retained!: MoneyDto;
  @ApiProperty({ type: CancellationTierViewDto, nullable: true })
  appliedTier!: CancellationTierViewDto | null;
  @ApiProperty({ type: [CancellationDeadlineDto] }) deadlines!: CancellationDeadlineDto[];
  @ApiProperty({ type: String, nullable: true, description: 'Why the policy does not decide.' })
  override!: string | null;
}

export class ReceiptPolicyDto {
  @ApiProperty() name!: string;
  @ApiProperty() version!: number;
  @ApiProperty() text!: string;
}

export class BookingReceiptViewDto implements BookingReceiptView {
  @ApiProperty() reference!: string;
  @ApiProperty() listingTitle!: string;
  @ApiProperty({ enum: Object.values(BookingStatus) }) status!: BookingStatus;
  @ApiProperty({ format: 'date' }) arrival!: IsoDate;
  @ApiProperty({ format: 'date' }) departure!: IsoDate;
  @ApiProperty() guests!: number;
  @ApiProperty({ example: 'Africa/Accra' }) timeZone!: TimeZoneId;
  @ApiProperty({ type: [StayNightDto] }) nights!: StayNightDto[];
  @ApiProperty({ type: [StayPriceLineDto] }) lines!: StayPriceLineDto[];
  @ApiProperty({ type: [StayPriceLineDto] }) includedTaxes!: StayPriceLineDto[];
  @ApiProperty({ type: MoneyDto }) total!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Captured, as the ledger records it.' })
  paid!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Returned to the guest, verified by the provider.' })
  refunded!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Owed back to the guest, not yet returned.' })
  refundPending!: MoneyDto;
  @ApiProperty({ type: ReceiptPolicyDto }) cancellationPolicy!: ReceiptPolicyDto;
  @ApiProperty() rounding!: string;
}

export class PaymentEventReceiptViewDto implements PaymentEventReceiptView {
  @ApiProperty({ enum: RECEIPT_OUTCOMES }) outcome!: (typeof RECEIPT_OUTCOMES)[number];
  @ApiProperty({ description: 'True when this delivery repeated one already received.' })
  duplicate!: boolean;
}

export class ReconciliationItemViewDto implements ReconciliationItemView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(ReconciliationReason) }) reason!: ReconciliationReason;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) bookingId!: Uuid | null;
  @ApiProperty({ type: MoneyDto, nullable: true }) amount!: MoneyDto | null;
  @ApiProperty() note!: string;
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class ReconciliationItemPageDto implements CursorPage<ReconciliationItemView> {
  @ApiProperty({ type: [ReconciliationItemViewDto] }) items!: ReconciliationItemViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}
