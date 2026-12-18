import { ApiProperty, ApiPropertyOptional, type ApiPropertyOptions } from '@nestjs/swagger';
import {
  FeatureFlag,
  SettingCategory,
  SettingChangeState,
  SettingKey,
  SettingKind,
  type CursorPage,
  type FeatureFlagView,
  type IsoDateTime,
  type SettingChangeDecisionRequest,
  type SettingChangeRequest,
  type SettingChangesQuery,
  type SettingChangeView,
  type SettingValue,
  type SettingView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, IsUUID, Length, ValidateBy } from 'class-validator';
import { CursorPageInfoDto, CursorPageQueryDto } from '@/common/pagination/cursor';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/** A number, `true`, `false` or `null`. Whether the setting takes it is the use-case's to say. */
const IsSettingValue = () =>
  ValidateBy({
    name: 'isSettingValue',
    validator: {
      validate: (value: unknown) =>
        value === null ||
        typeof value === 'boolean' ||
        (typeof value === 'number' && Number.isFinite(value)),
      defaultMessage: () => 'value is a number, true, false or null',
    },
  });

const VALUE_SCHEMA: Pick<ApiPropertyOptions, 'oneOf' | 'nullable'> = {
  oneOf: [{ type: 'integer' }, { type: 'boolean' }],
  nullable: true,
};

export class SettingChangeRequestDto implements SettingChangeRequest {
  @ApiPropertyOptional({
    ...VALUE_SCHEMA,
    description:
      'A whole number in the setting’s range; `null` where the setting takes no limit; `false` to turn a switch’s feature off. A switch takes nothing else.',
  })
  @IsOptional()
  @IsSettingValue()
  value?: SettingValue;

  @ApiPropertyOptional({
    enum: [true],
    description: 'Back to the environment’s value, or for a switch, to what the environment says.',
  })
  @IsOptional()
  @IsIn([true])
  followEnvironment?: true;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'An earlier applied change of this setting, whose value this restores.',
  })
  @IsOptional()
  @IsUUID()
  restoresChangeId?: Uuid;

  @ApiProperty({
    minLength: 3,
    maxLength: 500,
    description: 'Why. Kept with the change and in the audit trail.',
  })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class SettingChangeDecisionRequestDto implements SettingChangeDecisionRequest {
  @ApiProperty({ minLength: 3, maxLength: 500 })
  @Transform(trim)
  @IsString()
  @Length(3, 500)
  reason!: string;
}

export class SettingChangesQueryDto extends CursorPageQueryDto implements SettingChangesQuery {
  @ApiPropertyOptional({ enum: Object.values(SettingChangeState) })
  @IsOptional()
  @IsIn(Object.values(SettingChangeState))
  state?: SettingChangeState;

  @ApiPropertyOptional({ enum: Object.values(SettingKey) })
  @IsOptional()
  @IsIn(Object.values(SettingKey))
  key?: SettingKey;
}

export class SettingHistoryQueryDto extends CursorPageQueryDto {
  @ApiPropertyOptional({ enum: Object.values(SettingChangeState) })
  @IsOptional()
  @IsIn(Object.values(SettingChangeState))
  state?: SettingChangeState;
}

export class SettingChangeViewDto implements SettingChangeView {
  @ApiProperty({ format: 'uuid' }) id!: Uuid;
  @ApiProperty({ enum: Object.values(SettingKey) }) key!: SettingKey;
  @ApiProperty({
    ...VALUE_SCHEMA,
    description: 'The value asked for; null with `followsEnvironment`.',
  })
  value!: SettingValue;
  @ApiProperty() followsEnvironment!: boolean;
  @ApiProperty() reason!: string;
  @ApiProperty({ format: 'uuid' }) requestedBy!: Uuid;
  @ApiProperty({ format: 'date-time' }) requestedAt!: IsoDateTime;
  @ApiProperty() secondPersonRequired!: boolean;
  @ApiProperty({ enum: Object.values(SettingChangeState) }) state!: SettingChangeState;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) decidedBy!: Uuid | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  decidedAt!: IsoDateTime | null;
  @ApiProperty({ nullable: true, type: String }) decisionReason!: string | null;
  @ApiProperty({
    nullable: true,
    type: Number,
    description: 'The version it became, once applied.',
  })
  version!: number | null;
  @ApiProperty({ format: 'uuid', nullable: true, type: String })
  restoresChangeId!: Uuid | null;
}

export class SettingChangePageDto implements CursorPage<SettingChangeView> {
  @ApiProperty({ type: [SettingChangeViewDto] }) items!: SettingChangeViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class SettingViewDto implements SettingView {
  @ApiProperty({ enum: Object.values(SettingKey) }) key!: SettingKey;
  @ApiProperty({ enum: Object.values(SettingKind) }) kind!: SettingKind;
  @ApiProperty({
    enum: Object.values(SettingCategory),
    description:
      'A change to `money`, `retention` or `legal_compliance` needs a second administrator.',
  })
  category!: SettingCategory;
  @ApiProperty() description!: string;
  @ApiProperty({ nullable: true, type: String }) unit!: string | null;
  @ApiProperty({ nullable: true, type: Number }) minimum!: number | null;
  @ApiProperty({ nullable: true, type: Number }) maximum!: number | null;
  @ApiProperty() nullable!: boolean;
  @ApiProperty({ ...VALUE_SCHEMA, description: 'The value from the environment.' })
  environmentValue!: SettingValue;
  @ApiProperty({
    ...VALUE_SCHEMA,
    description: 'The value in force. A switch reads `false` while it holds its feature off.',
  })
  value!: SettingValue;
  @ApiProperty() followsEnvironment!: boolean;
  @ApiProperty({
    ...VALUE_SCHEMA,
    description:
      'For a switch, whether its feature is on now: on in the environment and not switched off.',
  })
  effective!: SettingValue;
  @ApiProperty({ description: 'The applied change in force; 0 when none.' }) version!: number;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) changedBy!: Uuid | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  changedAt!: IsoDateTime | null;
  @ApiProperty() secondPersonRequired!: boolean;
  @ApiProperty({ type: SettingChangeViewDto, nullable: true })
  pendingChange!: SettingChangeViewDto | null;
}

export class SettingPageDto implements CursorPage<SettingView> {
  @ApiProperty({ type: [SettingViewDto] }) items!: SettingViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}

export class FeatureFlagViewDto implements FeatureFlagView {
  @ApiProperty({ enum: Object.values(FeatureFlag) }) flag!: FeatureFlag;
  @ApiProperty({ example: 'FEATURE_PARTNER_FEED' }) variable!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ nullable: true, type: String, example: 'GATE-PARTNER' }) gate!: string | null;
  @ApiProperty({ description: 'Production refuses to start with it on.' })
  refusedInProduction!: boolean;
  @ApiProperty({ description: 'On in this deployment’s environment.' })
  environmentEnabled!: boolean;
  @ApiProperty({
    enum: Object.values(SettingKey),
    nullable: true,
    description: 'The setting that switches it off at runtime; null when only a deployment does.',
  })
  switchKey!: SettingKey | null;
  @ApiProperty({ description: 'On now: on in the environment and not switched off.' })
  enabled!: boolean;
  @ApiProperty({ format: 'uuid', nullable: true, type: String }) switchedBy!: Uuid | null;
  @ApiProperty({ format: 'date-time', nullable: true, type: String })
  switchedAt!: IsoDateTime | null;
}

export class FeatureFlagPageDto implements CursorPage<FeatureFlagView> {
  @ApiProperty({ type: [FeatureFlagViewDto] }) items!: FeatureFlagViewDto[];
  @ApiProperty({ type: CursorPageInfoDto }) pageInfo!: CursorPageInfoDto;
}
