import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AdPlacement,
  AnalyticsDepth,
  DunningStep,
  FeeTaxTreatment,
  SubscriptionEndReason,
  SubscriptionInvoiceStatus,
  SubscriptionInvoiceVoidReason,
  SubscriptionStanding,
  SubscriptionState,
  type ChangeSubscriptionRequest,
  type CreateSubscriptionPlanRequest,
  type CurrencyCode,
  type CursorPage,
  type Entitlements,
  type IsoDate,
  type IsoDateTime,
  type Money,
  type OrganizationEntitlementsView,
  type PublishSubscriptionPlanVersionRequest,
  type SandboxSubscriptionPaymentRequest,
  type SubscribeRequest,
  type SubscriptionDunningView,
  type SubscriptionInvoiceView,
  type SubscriptionPlanVersionView,
  type SubscriptionPlanView,
  type SubscriptionView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  Equals,
  IsArray,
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
  ValidateIf,
  ValidateNested,
} from 'class-validator';
import { CursorPageInfoDto } from '@/common/pagination/cursor';
import { MoneyDto } from '@/modules/rates/public';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/* ---------------------------------------------------------------- requests */

export class EntitlementsDto implements Entitlements {
  @ApiProperty({
    enum: Object.values(AdPlacement),
    isArray: true,
    description:
      'The promoted slots the organization’s campaigns may deliver in. Empty: none. Never a number of listings: no plan has one.',
  })
  @IsArray()
  @ArrayMaxSize(Object.values(AdPlacement).length)
  @ArrayUnique()
  @IsIn(Object.values(AdPlacement), { each: true })
  promotedPlacements!: AdPlacement[];

  @ApiProperty({ enum: Object.values(AnalyticsDepth) })
  @IsIn(Object.values(AnalyticsDepth))
  analyticsDepth!: AnalyticsDepth;

  @ApiProperty({
    description: 'Whether the organization’s listings may be offered in partner feeds.',
  })
  @IsBoolean()
  feedAccess!: boolean;

  @ApiProperty({
    type: Number,
    nullable: true,
    minimum: 1,
    maximum: 100_000,
    description:
      'Members plus open invitations it may hold; null for unlimited. Lowering it removes nobody: new invitations stop until the organization is back within it.',
  })
  @ValidateIf((dto: EntitlementsDto) => dto.staffSeats !== null)
  @IsInt()
  @Min(1)
  @Max(100_000)
  staffSeats!: number | null;
}

export class CreateSubscriptionPlanRequestDto implements CreateSubscriptionPlanRequest {
  @ApiProperty({
    example: 'agency-plus',
    description:
      '2 to 40 characters of a-z, 0-9 and single hyphens, starting with a letter. Never reused.',
  })
  @IsString()
  @Length(2, 40)
  @Matches(/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, {
    message: 'code must be lowercase words joined by hyphens',
  })
  code!: string;

  @ApiProperty({ example: 'Agency Plus', minLength: 1, maxLength: 80 })
  @Transform(trim)
  @IsString()
  @Length(1, 80)
  name!: string;
}

/** A plan's monthly price: integer minor units, more than zero, and the billing currency. */
export class PlanPriceDto implements Money {
  @ApiProperty({
    example: 250_00,
    description: 'Integer minor units, more than zero. Never a float.',
  })
  @IsInt()
  @Min(1)
  @Max(100_000_000_000)
  amountMinor!: number;

  @ApiProperty({
    example: 'GHS',
    description: 'ISO 4217: the platform’s billing currency. Any other is refused.',
  })
  @IsString()
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be an ISO 4217 code' })
  currency!: CurrencyCode;
}

export class PublishSubscriptionPlanVersionRequestDto implements PublishSubscriptionPlanVersionRequest {
  @ApiProperty({ type: PlanPriceDto, description: 'Per calendar month.' })
  @ValidateNested()
  @Type(() => PlanPriceDto)
  price!: PlanPriceDto;

  @ApiProperty({ type: EntitlementsDto })
  @ValidateNested()
  @Type(() => EntitlementsDto)
  entitlements!: EntitlementsDto;

  @ApiProperty({
    minimum: 0,
    maximum: 90,
    description:
      'Days granted before the first invoice, once per organization per plan. Zero: none.',
  })
  @IsInt()
  @Min(0)
  @Max(90)
  trialDays!: number;

  @ApiProperty({
    minLength: 20,
    maxLength: 20_000,
    description: 'ADS-025: shown before purchase, and accepted by subscribing.',
  })
  @Transform(trim)
  @IsString()
  @Length(20, 20_000)
  terms!: string;

  @ApiPropertyOptional({ format: 'date-time', description: 'Now if omitted; never in the past.' })
  @IsOptional()
  @IsISO8601({ strict: true })
  availableFrom?: IsoDateTime;

  @ApiPropertyOptional({
    format: 'date-time',
    description:
      'ADS-026: a promotion’s end. A subscriber’s first month to start at or after it is billed at the plan’s standard version, with nobody acting. The plan must have a standard version already.',
  })
  @IsOptional()
  @IsISO8601({ strict: true })
  endsAt?: IsoDateTime;
}

export class SubscribeRequestDto implements SubscribeRequest {
  @ApiProperty({
    format: 'uuid',
    description: 'A version on offer now, from GET /subscription-plans.',
  })
  @IsUUID()
  planVersionId!: Uuid;

  @ApiProperty({
    enum: [true],
    description: 'ADS-025: the version’s terms, shown before purchase, are accepted.',
  })
  @Equals(true, { message: 'acceptTerms must be true: the terms are accepted by subscribing' })
  acceptTerms!: true;
}

export class ChangeSubscriptionRequestDto implements ChangeSubscriptionRequest {
  @ApiPropertyOptional({
    description:
      'true: end when the cover ends, with no refund and no dunning (a pending subscription ends now). false: undo that while the cover lasts.',
  })
  @IsOptional()
  @IsBoolean()
  cancelAtPeriodEnd?: boolean;

  @ApiPropertyOptional({
    format: 'uuid',
    nullable: true,
    type: String,
    description:
      'Change the plan. A version dearer per month is an upgrade: its entitlements apply at once, the month already paid for runs out on it, and its price applies from the next invoice, with no fresh month, no proration and no refund. Any other version applies from the next month. Null clears a change not yet in force.',
  })
  @IsOptional()
  @IsUUID()
  nextPlanVersionId?: Uuid | null;
}

export class SandboxSubscriptionPaymentRequestDto implements SandboxSubscriptionPaymentRequest {
  @ApiProperty({ enum: ['processing', 'succeeded', 'failed'] })
  @IsIn(['processing', 'succeeded', 'failed'])
  outcome!: SandboxSubscriptionPaymentRequest['outcome'];
}

/* ------------------------------------------------------------------- views */

export class SubscriptionPlanVersionViewDto implements SubscriptionPlanVersionView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) planId!: Uuid;
  @ApiProperty({ example: 'agency-plus' }) planCode!: string;
  @ApiProperty({ example: 'Agency Plus' }) planName!: string;
  @ApiProperty({ example: 2 }) version!: number;
  @ApiProperty({ type: MoneyDto, description: 'Per calendar month.' }) price!: MoneyDto;
  @ApiProperty({ enum: Object.values(FeeTaxTreatment) }) taxTreatment!: FeeTaxTreatment;
  @ApiProperty({ type: EntitlementsDto }) entitlements!: EntitlementsDto;
  @ApiProperty() trialDays!: number;
  @ApiProperty({ description: 'ADS-025: shown before purchase.' }) terms!: string;
  @ApiProperty({ enum: [false], description: 'No plan refunds part of a month.' })
  partialPeriodRefund!: false;
  @ApiProperty({ format: 'date-time' }) availableFrom!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) endsAt!: IsoDateTime | null;
}

export class SubscriptionPlanViewDto implements SubscriptionPlanView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty() code!: string;
  @ApiProperty() name!: string;
  @ApiProperty({
    type: [SubscriptionPlanVersionViewDto],
    description: 'On offer now, newest first.',
  })
  offers!: SubscriptionPlanVersionViewDto[];
  @ApiProperty({ format: 'date-time' }) createdAt!: IsoDateTime;
}

export class SubscriptionPlanPageDto implements CursorPage<SubscriptionPlanView> {
  @ApiProperty({ type: [SubscriptionPlanViewDto] }) items!: SubscriptionPlanViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class OrganizationEntitlementsViewDto implements OrganizationEntitlementsView {
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'date-time', description: 'Read at this request; never cached.' })
  asOf!: IsoDateTime;
  @ApiProperty({ enum: ['subscription', 'baseline'] }) source!: 'subscription' | 'baseline';
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) subscriptionId!: Uuid | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) planVersionId!: Uuid | null;
  @ApiProperty({ enum: Object.values(SubscriptionStanding) }) standing!: SubscriptionStanding;
  @ApiProperty({ type: EntitlementsDto }) entitlements!: EntitlementsDto;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  entitledUntil!: IsoDateTime | null;
}

export class SubscriptionDunningViewDto implements SubscriptionDunningView {
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) invoiceId!: Uuid | null;
  @ApiProperty({ format: 'date', description: 'Day 0: the first day the cover does not reach.' })
  startedOn!: IsoDate;
  @ApiProperty({ enum: Object.values(DunningStep), isArray: true }) stepsTaken!: DunningStep[];
  @ApiProperty({
    format: 'date',
    description:
      'Day 14: the entitlements end on this day unless it is paid, at its start unless fee collection was off during the sequence. Time collection was off moves it later; while it is off, it assumes collection resumes now. The exact instant is entitlements.entitledUntil.',
  })
  lapsesOn!: IsoDate;
  @ApiProperty({
    description:
      'True while fee collection is off: the dunning clock is stopped, and nothing can be paid (settled 2026-12-15).',
  })
  paused!: boolean;
}

export class SubscriptionViewDto implements SubscriptionView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ enum: Object.values(SubscriptionState) }) state!: SubscriptionState;
  @ApiProperty({ enum: Object.values(SubscriptionStanding) }) standing!: SubscriptionStanding;
  @ApiProperty({ type: SubscriptionPlanVersionViewDto }) plan!: SubscriptionPlanVersionViewDto;
  @ApiProperty({ type: SubscriptionPlanVersionViewDto, nullable: true })
  nextPlan!: SubscriptionPlanVersionViewDto | null;
  @ApiProperty({
    format: 'date',
    nullable: true,
    type: String,
    description:
      'The first day of the month nextPlan applies from; null with no change. Usually the next month invoiced. After an upgrade no invoice has charged yet, a cheaper version waits one month more: the next invoice is at the upgraded price, and the change applies from the one after (settled 2026-12-15). An upgrade waiting for its invoice applies from the next month invoiced, once that invoice is paid (settled 2026-12-16).',
  })
  nextPlanFrom!: IsoDate | null;
  @ApiProperty() cancelAtPeriodEnd!: boolean;
  @ApiProperty({ format: 'date', nullable: true, type: String }) coveredUntil!: IsoDate | null;
  @ApiProperty({ type: SubscriptionDunningViewDto, nullable: true })
  dunning!: SubscriptionDunningViewDto | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) openInvoiceId!: Uuid | null;
  @ApiProperty({ type: OrganizationEntitlementsViewDto })
  entitlements!: OrganizationEntitlementsViewDto;
  @ApiProperty({
    description:
      'Whether an upgrade asked for now is in force at once. False while the organization has an upgrade it took at once and no invoice at that price has been paid since, on this subscription or an earlier one: its next upgrade then waits for its invoice, and is in force with the month that invoice pays for (settled 2026-12-16). Cancelling and subscribing again does not reset it.',
  })
  immediateUpgradeAvailable!: boolean;
  @ApiProperty({ format: 'date-time' }) termsAcceptedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time' }) startedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) endedAt!: IsoDateTime | null;
  @ApiProperty({ enum: Object.values(SubscriptionEndReason), nullable: true })
  endReason!: SubscriptionEndReason | null;
  @ApiProperty() version!: number;
}

class SubscriptionPeriodDto {
  @ApiProperty({ format: 'date', example: '2027-03-14' }) start!: IsoDate;
  @ApiProperty({ format: 'date', example: '2027-04-14', description: 'Exclusive: one month on.' })
  end!: IsoDate;
}

class SubscriptionPaymentReferenceDto {
  @ApiProperty({ example: 'sandbox' }) provider!: string;
  @ApiProperty({ example: 'sbx_sub_5f2b9c1d7e3a4b6c8d0e1f2a' }) providerReference!: string;
}

export class SubscriptionInvoiceViewDto implements SubscriptionInvoiceView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ format: 'uuid' }) subscriptionId!: Uuid;
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'uuid' }) planVersionId!: Uuid;
  @ApiProperty({ enum: Object.values(SubscriptionInvoiceStatus) })
  status!: SubscriptionInvoiceStatus;
  @ApiProperty({ type: SubscriptionPeriodDto, description: 'One calendar month, UTC dates.' })
  period!: SubscriptionPeriodDto;
  @ApiProperty({ type: MoneyDto }) fee!: MoneyDto;
  @ApiProperty({ enum: Object.values(FeeTaxTreatment) }) taxTreatment!: FeeTaxTreatment;
  @ApiProperty({ type: MoneyDto, description: 'Zero, stated, while the treatment is `none`.' })
  tax!: MoneyDto;
  @ApiProperty({ type: MoneyDto, description: 'Always the fee plus the tax.' }) total!: MoneyDto;
  @ApiProperty({ type: SubscriptionPaymentReferenceDto })
  payment!: SubscriptionPaymentReferenceDto;
  @ApiProperty({ format: 'date-time' }) issuedAt!: IsoDateTime;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) paidAt!: IsoDateTime | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String }) voidedAt!: IsoDateTime | null;
  @ApiProperty({ enum: Object.values(SubscriptionInvoiceVoidReason), nullable: true })
  voidReason!: SubscriptionInvoiceVoidReason | null;
}

export class SubscriptionInvoicePageDto implements CursorPage<SubscriptionInvoiceView> {
  @ApiProperty({ type: [SubscriptionInvoiceViewDto] }) items!: SubscriptionInvoiceViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}
