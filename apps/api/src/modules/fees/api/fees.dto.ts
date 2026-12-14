import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  FeeTaxTreatment,
  ListingFeeInvoiceStatus,
  ListingFeeStanding,
  ListingIntent,
  type CurrencyCode,
  type CursorPage,
  type IsoDate,
  type IsoDateTime,
  type IssueListingFeeInvoiceRequest,
  type ListingFeeInvoiceView,
  type ListingFeeListQuery,
  type ListingFeePeriodView,
  type ListingFeeReceiptLine,
  type ListingFeeReceiptView,
  type ListingFeeView,
  type Money,
  type SandboxListingFeePaymentRequest,
  type ScheduleListingFeeRequest,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsISO8601,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';
import { MoneyDto } from '@/modules/rates/public';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A query string's `true` or `false` as a boolean; anything else left for validation to refuse. */
const queryBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

/* ---------------------------------------------------------------- requests */

export class FeeMoneyDto implements Money {
  @ApiProperty({
    example: 150_00,
    description: 'Integer minor units, more than zero. Never a float.',
  })
  @IsInt()
  @Min(1)
  @Max(9_000_000_000_000_000)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class ScheduleListingFeeRequestDto implements ScheduleListingFeeRequest {
  @ApiProperty({ enum: Object.values(ListingIntent) })
  @IsIn(Object.values(ListingIntent))
  intent!: ListingIntent;

  @ApiProperty({ type: FeeMoneyDto, description: 'For one month of one listing.' })
  @ValidateNested()
  @Type(() => FeeMoneyDto)
  fee!: FeeMoneyDto;

  @ApiProperty({
    enum: Object.values(FeeTaxTreatment),
    description: 'Stated, not assumed. `none` is the only treatment: no tax is charged on fees.',
  })
  @IsIn(Object.values(FeeTaxTreatment))
  taxTreatment!: FeeTaxTreatment;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'When the fee takes effect: now if omitted, never in the past. It applies to invoices issued from ' +
      'then on, never to one already issued.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  effectiveFrom?: IsoDateTime;

  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Annual review of listing fees' })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class ListingFeeListQueryDto extends CursorPageQueryDto implements ListingFeeListQuery {
  @ApiPropertyOptional({
    default: false,
    description: 'Include superseded fees. Only those in force and those scheduled by default.',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  history?: boolean;
}

/** Empty by design: anything sent in it is refused as an unknown field. */
export class IssueListingFeeInvoiceRequestDto implements IssueListingFeeInvoiceRequest {
  [key: string]: never;
}

export class SandboxListingFeePaymentRequestDto implements SandboxListingFeePaymentRequest {
  @ApiProperty({ enum: ['processing', 'succeeded', 'failed'] })
  @IsIn(['processing', 'succeeded', 'failed'])
  outcome!: SandboxListingFeePaymentRequest['outcome'];
}

/* ------------------------------------------------------------------- views */

export class ListingFeeViewDto implements ListingFeeView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(ListingIntent) }) intent!: ListingIntent;
  @ApiProperty({ type: MoneyDto, description: 'For one month of one listing.' }) fee!: MoneyDto;
  @ApiProperty({ enum: Object.values(FeeTaxTreatment) }) taxTreatment!: FeeTaxTreatment;
  @ApiProperty({ format: 'date-time' }) effectiveFrom!: IsoDateTime;
  @ApiProperty({ enum: Object.values(ListingFeeStanding) }) standing!: ListingFeeStanding;
  @ApiProperty({ format: 'date-time' }) recordedAt!: IsoDateTime;
}

export class ListingFeePageDto implements CursorPage<ListingFeeView> {
  @ApiProperty({ type: [ListingFeeViewDto] }) items!: ListingFeeViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ListingFeePeriodViewDto implements ListingFeePeriodView {
  @ApiProperty({ format: 'date', example: '2027-03-14' }) start!: IsoDate;
  @ApiProperty({
    format: 'date',
    example: '2027-04-14',
    description:
      'Exclusive: the first date after the period. Usually a month after `start`; sooner when the period bills dates a chargeback left uncovered before a period already paid, at the full monthly fee (FEE-021).',
  })
  end!: IsoDate;
  @ApiProperty({ example: 'Africa/Accra', description: 'The property’s time zone.' })
  timeZone!: string;
}

class ListingFeePaymentReferenceDto {
  @ApiProperty({ example: 'sandbox' }) provider!: string;
  @ApiProperty({ example: 'sbx_fee_5f2b9c1d7e3a4b6c8d0e1f2a' }) providerReference!: string;
}

export class ListingFeeInvoiceViewDto implements ListingFeeInvoiceView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ enum: Object.values(ListingIntent) }) intent!: ListingIntent;
  @ApiProperty({ enum: Object.values(ListingFeeInvoiceStatus) }) status!: ListingFeeInvoiceStatus;
  @ApiProperty({ type: ListingFeePeriodViewDto }) period!: ListingFeePeriodViewDto;
  @ApiProperty({ format: 'uuid', description: 'The schedule entry the fee came from.' })
  listingFeeId!: Uuid;
  @ApiProperty({ type: MoneyDto }) fee!: MoneyDto;
  @ApiProperty({ enum: Object.values(FeeTaxTreatment) }) taxTreatment!: FeeTaxTreatment;
  @ApiProperty({ type: MoneyDto, description: 'Zero, stated, while the treatment is `none`.' })
  tax!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Always the fee plus the tax.' }) total!: MoneyDto;
  @ApiProperty({ type: ListingFeePaymentReferenceDto })
  payment!: ListingFeePaymentReferenceDto;
  @ApiProperty({ format: 'date-time' }) issuedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) paidAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) voidedAt!: IsoDateTime | null;
}

export class ListingFeeInvoicePageDto implements CursorPage<ListingFeeInvoiceView> {
  @ApiProperty({ type: [ListingFeeInvoiceViewDto] }) items!: ListingFeeInvoiceViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class ListingFeeReceiptLineDto implements ListingFeeReceiptLine {
  @ApiProperty({ example: 'Listing fee, long-term rent, 2027-03-14 to 2027-04-13' })
  description!: string;
  @ApiProperty({ type: MoneyDto }) amount!: MoneyDto;
}

export class ListingFeeReceiptViewDto implements ListingFeeReceiptView {
  @ApiProperty({ format: 'uuid' }) invoiceId!: Uuid;
  @ApiProperty({ format: 'uuid' }) listingId!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ type: ListingFeePeriodViewDto }) period!: ListingFeePeriodViewDto;
  @ApiProperty({
    type: [ListingFeeReceiptLineDto],
    description: 'The fee. A tax line appears only when a tax was charged; none is.',
  })
  lines!: ListingFeeReceiptLineDto[];
  @ApiProperty({ type: MoneyDto }) total!: MoneyDto;
  @ApiProperty({ format: 'date-time' }) paidAt!: IsoDateTime;
  @ApiProperty({ format: 'uuid' }) ledgerPostingId!: Uuid;
  @ApiProperty() providerReference!: string;
}
