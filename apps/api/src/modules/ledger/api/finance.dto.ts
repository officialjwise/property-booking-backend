import { ApiProperty, ApiPropertyOptional, type ApiPropertyOptions } from '@nestjs/swagger';
import {
  FinanceAlertKind,
  LedgerAccountType,
  LedgerPostingKind,
  type CurrencyCode,
  type CurrencyConversionRequest,
  type CurrencyConversionView,
  type CursorPage,
  type FinanceAlertView,
  type IsoDateTime,
  type LedgerAccountView,
  type LedgerDetailValue,
  type LedgerLineView,
  type LedgerPostingSourceView,
  type LedgerPostingView,
  type LedgerReversalRequest,
  type LedgerSide,
  type Money,
  type TrialBalanceCurrencyView,
  type TrialBalanceLineView,
  type TrialBalanceView,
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
  IsUUID,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A query string's `true` or `false` as a boolean; anything else left for validation to refuse. */
const queryBoolean = ({ value }: { value: unknown }): unknown =>
  value === 'true' ? true : value === 'false' ? false : value;

function detailsSchema(): ApiPropertyOptions {
  return {
    type: 'object',
    additionalProperties: {
      oneOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }],
      nullable: true,
    },
    description: 'Flat: each value a string, a number, a boolean or null.',
  };
}

/* ------------------------------------------------------------------ views */

export class LedgerMoneyViewDto implements Money {
  @ApiProperty({ example: 1_000_00, description: 'Integer minor units. Never a float.' })
  amountMinor!: number;

  @ApiProperty({ example: 'GHS' })
  currency!: CurrencyCode;
}

export class LedgerAccountViewDto implements LedgerAccountView {
  @ApiProperty({ enum: Object.values(LedgerAccountType) }) type!: LedgerAccountType;
  @ApiProperty({ example: 'GHS' }) currency!: CurrencyCode;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) organizationId!: Uuid | null;
}

export class LedgerLineViewDto implements LedgerLineView {
  @ApiProperty({ type: LedgerAccountViewDto }) account!: LedgerAccountViewDto;
  @ApiProperty({ enum: ['debit', 'credit'] }) side!: LedgerSide;
  @ApiProperty({ type: LedgerMoneyViewDto, description: 'Never negative.' })
  amount!: LedgerMoneyViewDto;
}

export class LedgerPostingSourceViewDto implements LedgerPostingSourceView {
  @ApiProperty({ example: 'payment_event' }) type!: string;
  @ApiProperty() id!: string;
}

export class LedgerPostingViewDto implements LedgerPostingView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(LedgerPostingKind) }) kind!: LedgerPostingKind;
  @ApiProperty({ example: 'GHS' }) currency!: CurrencyCode;
  @ApiProperty({ type: LedgerPostingSourceViewDto }) source!: LedgerPostingSourceViewDto;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) bookingId!: Uuid | null;
  @ApiProperty({ nullable: true, type: String }) externalReference!: string | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) reversesPostingId!: Uuid | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  reversedByPostingId!: Uuid | null;
  @ApiProperty() reason!: string;
  @ApiProperty(detailsSchema()) details!: Record<string, LedgerDetailValue>;
  @ApiProperty({ format: 'date-time' }) effectiveAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) recordedAt!: IsoDateTime;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) recordedBy!: Uuid | null;
  @ApiProperty({ type: [LedgerLineViewDto] }) lines!: LedgerLineViewDto[];
}

export class LedgerPostingPageDto implements CursorPage<LedgerPostingView> {
  @ApiProperty({ type: [LedgerPostingViewDto] }) items!: LedgerPostingViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class TrialBalanceLineViewDto implements TrialBalanceLineView {
  @ApiProperty({ enum: Object.values(LedgerAccountType) }) accountType!: LedgerAccountType;
  @ApiProperty({ type: LedgerMoneyViewDto }) debits!: LedgerMoneyViewDto;
  @ApiProperty({ type: LedgerMoneyViewDto }) credits!: LedgerMoneyViewDto;
  @ApiProperty({
    type: LedgerMoneyViewDto,
    description: 'Debits less credits: negative for a credit balance.',
  })
  balance!: LedgerMoneyViewDto;
}

export class TrialBalanceCurrencyViewDto implements TrialBalanceCurrencyView {
  @ApiProperty({ example: 'GHS' }) currency!: CurrencyCode;
  @ApiProperty({ type: LedgerMoneyViewDto }) totalDebits!: LedgerMoneyViewDto;
  @ApiProperty({ type: LedgerMoneyViewDto }) totalCredits!: LedgerMoneyViewDto;
  @ApiProperty() balanced!: boolean;
  @ApiProperty({ type: [TrialBalanceLineViewDto] }) lines!: TrialBalanceLineViewDto[];
}

export class TrialBalanceViewDto implements TrialBalanceView {
  @ApiProperty({ format: 'date-time' }) asOf!: IsoDateTime;
  @ApiProperty() postingCount!: number;
  @ApiProperty() balanced!: boolean;
  @ApiProperty({ type: [TrialBalanceCurrencyViewDto] }) currencies!: TrialBalanceCurrencyViewDto[];
}

export class CurrencyConversionViewDto implements CurrencyConversionView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ type: LedgerMoneyViewDto }) from!: LedgerMoneyViewDto;
  @ApiProperty({ type: LedgerMoneyViewDto }) to!: LedgerMoneyViewDto;
  @ApiProperty({ example: '0.083512' }) rate!: string;
  @ApiProperty({ format: 'date-time' }) rateQuotedAt!: IsoDateTime;
  @ApiProperty() rateSource!: string;
  @ApiProperty({ format: 'uuid' }) fromPostingId!: Uuid;
  @ApiProperty({ format: 'uuid' }) toPostingId!: Uuid;
  @ApiProperty({ format: 'date-time' }) recordedAt!: IsoDateTime;
}

export class FinanceAlertViewDto implements FinanceAlertView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(FinanceAlertKind) }) kind!: FinanceAlertKind;
  @ApiProperty({ example: 'ledger_posting' }) subjectType!: string;
  @ApiProperty() subjectId!: string;
  @ApiProperty() summary!: string;
  @ApiProperty(detailsSchema()) details!: Record<string, LedgerDetailValue>;
  @ApiProperty({ format: 'date-time' }) raisedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  acknowledgedAt!: IsoDateTime | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) acknowledgedBy!: Uuid | null;
}

export class FinanceAlertPageDto implements CursorPage<FinanceAlertView> {
  @ApiProperty({ type: [FinanceAlertViewDto] }) items!: FinanceAlertViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

/* --------------------------------------------------------------- requests */

export class TrialBalanceQueryDto {
  @ApiPropertyOptional({
    format: 'date-time',
    description: 'Every posting effective at or before this instant. Now when absent.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  asOf?: string;
}

export class LedgerPostingListQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  bookingId?: string;

  @ApiPropertyOptional({ enum: Object.values(LedgerPostingKind) })
  @IsOptional()
  @IsIn(Object.values(LedgerPostingKind))
  kind?: LedgerPostingKind;

  @ApiPropertyOptional({ description: 'The provider’s reference, as reconciliation matches it.' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  externalReference?: string;
}

export class FinanceAlertListQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({
    default: false,
    description: 'Include alerts already acknowledged. Open ones only by default.',
  })
  @IsOptional()
  @Transform(queryBoolean)
  @IsBoolean()
  includeAcknowledged?: boolean;
}

export class LedgerReversalRequestDto implements LedgerReversalRequest {
  @ApiProperty({ minLength: 1, maxLength: 500, example: 'Posted against the wrong booking' })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason!: string;
}

export class ConversionMoneyDto implements Money {
  @ApiProperty({ example: 1_000_00, description: 'Integer minor units. Never a float.' })
  @IsInt()
  @Min(1)
  @Max(Number.MAX_SAFE_INTEGER)
  amountMinor!: number;

  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class CurrencyConversionRequestDto implements CurrencyConversionRequest {
  @ApiProperty({ enum: Object.values(LedgerAccountType) })
  @IsIn(Object.values(LedgerAccountType))
  accountType!: LedgerAccountType;

  @ApiPropertyOptional({ format: 'uuid', description: 'Only, and always, for supplier_liability.' })
  @IsOptional()
  @IsUUID()
  organizationId?: Uuid;

  @ApiProperty({ type: ConversionMoneyDto })
  @ValidateNested()
  @Type(() => ConversionMoneyDto)
  from!: ConversionMoneyDto;

  @ApiProperty({ example: 'USD', description: 'ISO 4217.' })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'toCurrency must be an ISO 4217 code' })
  toCurrency!: string;

  @ApiProperty({
    example: '0.083512',
    description:
      'Units of toCurrency per unit of from.currency, as a decimal string, never a float.',
  })
  @IsString()
  @Matches(/^\d{1,12}(\.\d{1,12})?$/, {
    message: 'rate is a decimal string with up to twelve digits either side of the point',
  })
  rate!: string;

  @ApiProperty({ format: 'date-time' })
  @IsISO8601({ strict: true })
  rateQuotedAt!: IsoDateTime;

  @ApiProperty({ minLength: 1, maxLength: 200, example: 'Provider settlement report 2027-03-02' })
  @Transform(trim)
  @IsString()
  @Length(1, 200)
  rateSource!: string;

  @ApiProperty({ minLength: 1, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(1, 500)
  reason!: string;
}
