import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AnalyticsDepth,
  MetricName,
  MetricTimeZone,
  MetricTransactionType,
  MetricUnit,
  type CurrencyCode,
  type IsoDate,
  type IsoDateTime,
  type Money,
  type MetricDefinitionView,
  type MetricFigure,
  type OrganizationAnalyticsView,
  type PlatformRevenueView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { IsCalendarDate } from '@/common/validation/calendar-date';

export class AnalyticsPeriodQueryDto {
  @ApiProperty({
    example: '2027-05-01',
    description:
      'The first day, inclusive. Instants are read from its start in UTC; a stay-date figure reads it as the property’s local date.',
  })
  @IsCalendarDate()
  from!: string;

  @ApiProperty({
    example: '2027-06-01',
    description: 'The day after the last, exclusive. At most 366 days after from.',
  })
  @IsCalendarDate()
  until!: string;
}

export class MetricDefinitionViewDto implements MetricDefinitionView {
  @ApiProperty({ enum: Object.values(MetricName) }) name!: MetricName;
  @ApiProperty() title!: string;
  @ApiProperty({ enum: Object.values(MetricUnit) }) unit!: MetricUnit;
  @ApiProperty({ description: 'What is counted or summed; for a conversion, the later stage.' })
  numerator!: string;
  @ApiProperty({
    nullable: true,
    type: String,
    description: 'For a conversion, the earlier stage. Null for a count or a sum.',
  })
  denominator!: string | null;
  @ApiProperty({ type: [String] }) filters!: string[];
  @ApiProperty() timeBasis!: string;
  @ApiProperty({ enum: Object.values(MetricTimeZone) }) timeZone!: MetricTimeZone;
  @ApiProperty() periodBoundary!: string;
  @ApiProperty({ enum: Object.values(MetricTransactionType), isArray: true })
  transactionTypes!: MetricTransactionType[];
  @ApiProperty({
    description:
      'ANL-013: hours after the period ends during which its figure may still change because a later event lands in it.',
  })
  settlingHours!: number;
  @ApiProperty({ enum: Object.values(AnalyticsDepth) }) depth!: AnalyticsDepth;
}

export class ConversionStagesDto {
  @ApiProperty({ description: 'The earlier stage’s count: the cohort.' }) from!: number;
  @ApiProperty({ description: 'Of the cohort, how many reached the later stage.' }) to!: number;
}

export class MetricAmountDto implements Money {
  @ApiProperty({ example: 25000, description: 'Integer minor units.' }) amountMinor!: number;
  @ApiProperty({ example: 'GHS', description: 'ISO 4217.' }) currency!: CurrencyCode;
}

export class MetricFigureDto implements MetricFigure {
  @ApiProperty({ enum: Object.values(MetricName) }) metric!: MetricName;
  @ApiProperty({ enum: Object.values(MetricTransactionType) })
  transactionType!: MetricTransactionType;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'A count, or a share between 0 and 1. Null for a share of nothing, and for money.',
  })
  value!: number | null;
  @ApiPropertyOptional({ type: ConversionStagesDto }) stages?: ConversionStagesDto;
  @ApiPropertyOptional({
    type: MetricAmountDto,
    description: 'For money only: one currency, never summed across currencies (ANL-009).',
  })
  amount?: MetricAmountDto;
  @ApiProperty({
    description: 'True while the period is within its metric’s settling time (ANL-013).',
  })
  provisional!: boolean;
}

export class WithheldMetricDto {
  @ApiProperty({ enum: Object.values(MetricName) }) metric!: MetricName;
  @ApiProperty({ description: 'Why, and the route to a plan that shows it.' }) reason!: string;
}

export class OrganizationAnalyticsViewDto implements OrganizationAnalyticsView {
  @ApiProperty({ format: 'uuid' }) organizationId!: Uuid;
  @ApiProperty({ format: 'date' }) from!: IsoDate;
  @ApiProperty({ format: 'date' }) until!: IsoDate;
  @ApiProperty({ enum: Object.values(AnalyticsDepth) }) depth!: AnalyticsDepth;
  @ApiProperty({ type: [MetricFigureDto] }) figures!: MetricFigureDto[];
  @ApiProperty({ type: [MetricDefinitionViewDto] }) definitions!: MetricDefinitionViewDto[];
  @ApiProperty({ type: [WithheldMetricDto] }) withheld!: WithheldMetricDto[];
  @ApiProperty({ format: 'date-time' }) computedAt!: IsoDateTime;
}

export class PlatformRevenueViewDto implements PlatformRevenueView {
  @ApiProperty({ format: 'date' }) from!: IsoDate;
  @ApiProperty({ format: 'date' }) until!: IsoDate;
  @ApiProperty({ type: [MetricFigureDto] }) figures!: MetricFigureDto[];
  @ApiProperty({ type: [MetricDefinitionViewDto] }) definitions!: MetricDefinitionViewDto[];
  @ApiProperty({ format: 'date-time' }) computedAt!: IsoDateTime;
}
