import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AreaUnit,
  LandTenure,
  PropertyType,
  UnitType,
  type Coordinates,
  type CreatePropertyRequest,
  type CreateUnitRequest,
  type CursorPage,
  type FloorArea,
  type IsoDateTime,
  type LandDetails,
  type LandDetailsInput,
  type PropertyView,
  type StructuredAddress,
  type StructuredAddressInput,
  type TimeZoneId,
  type UnitView,
  type UpdatePropertyRequest,
  type UpdateUnitRequest,
  type Uuid,
  type OrganizationPropertiesQuery,
} from '@officialjwise/property-booking-contracts';
import { Transform, Type } from 'class-transformer';
import {
  IsDefined,
  IsIn,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { CursorPageQueryDto } from '@/common/pagination/cursor';
import { IsSearchText } from '@/common/validation/search-text';
import { CursorPageInfoDto } from '@/common/pagination/cursor';

/* -------------------------------------------------------------- validators */

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;
const upper = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim().toUpperCase() : value;

/** Free text with its length counted after trimming. */
const IsTrimmedText = (min: number, max: number) =>
  applyDecorators(Transform(trim), IsString(), Length(min, max));

/** A finite number: never NaN, never infinite. */
const IsFiniteNumber = () => IsNumber({ allowNaN: false, allowInfinity: false });

/* ------------------------------------------------------------------ inputs */

export class StructuredAddressInputDto implements StructuredAddressInput {
  @ApiPropertyOptional({
    example: '14',
    nullable: true,
    maxLength: 20,
    description: 'The house or plot number. Needs a street.',
  })
  @IsOptional()
  @IsTrimmedText(1, 20)
  houseNumber?: string | null;

  @ApiPropertyOptional({
    example: 'Liberation Road',
    nullable: true,
    maxLength: 200,
    description: 'The street name, without the number.',
  })
  @IsOptional()
  @IsTrimmedText(1, 200)
  streetLine?: string | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 200 })
  @IsOptional()
  @IsTrimmedText(1, 200)
  streetLine2?: string | null;

  @ApiProperty({ example: 'Airport Residential Area', maxLength: 100 })
  @IsTrimmedText(1, 100)
  locality!: string;

  @ApiProperty({ example: 'Greater Accra', maxLength: 100 })
  @IsTrimmedText(1, 100)
  administrativeArea!: string;

  @ApiPropertyOptional({ nullable: true, maxLength: 20 })
  @IsOptional()
  @IsTrimmedText(1, 20)
  postalCode?: string | null;

  @ApiProperty({ example: 'GH', description: 'ISO 3166-1 alpha-2.' })
  @Transform(upper)
  @IsString()
  @Matches(/^[A-Z]{2}$/, { message: 'country must be an ISO 3166-1 alpha-2 code' })
  country!: string;

  @ApiPropertyOptional({
    example: 'GA-183-8164',
    nullable: true,
    description: "The national addressing identifier, such as Ghana's digital address code.",
  })
  @IsOptional()
  @Transform(upper)
  @IsString()
  @Length(1, 32)
  nationalAddressCode?: string | null;
}

export class CoordinatesDto implements Coordinates {
  @ApiProperty({
    example: 5.603717,
    minimum: -90,
    maximum: 90,
    description: 'At most six decimals.',
  })
  @IsFiniteNumber()
  @Min(-90)
  @Max(90)
  latitude!: number;

  @ApiProperty({
    example: -0.186964,
    minimum: -180,
    maximum: 180,
    description: 'At most six decimals.',
  })
  @IsFiniteNumber()
  @Min(-180)
  @Max(180)
  longitude!: number;
}

export class LandDetailsInputDto implements LandDetailsInput {
  @ApiPropertyOptional({ example: 650.5, nullable: true, description: 'Square metres.' })
  @IsOptional()
  @IsFiniteNumber()
  @Min(0.01)
  @Max(1_000_000_000)
  parcelSizeSqm?: number | null;

  @ApiPropertyOptional({ nullable: true, maxLength: 2000 })
  @IsOptional()
  @IsTrimmedText(1, 2000)
  boundaryDescription?: string | null;

  @ApiPropertyOptional({ enum: Object.values(LandTenure), nullable: true })
  @IsOptional()
  @IsIn(Object.values(LandTenure))
  tenure?: LandTenure | null;

  @ApiPropertyOptional({
    nullable: true,
    maxLength: 200,
    description: 'Never displayed publicly, nor to a moderator.',
  })
  @IsOptional()
  @IsTrimmedText(1, 200)
  titleReference?: string | null;
}

export class CreatePropertyRequestDto implements CreatePropertyRequest {
  @ApiProperty({ enum: Object.values(PropertyType), example: PropertyType.SingleDwelling })
  @IsIn(Object.values(PropertyType))
  type!: PropertyType;

  @ApiProperty({ type: StructuredAddressInputDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => StructuredAddressInputDto)
  address!: StructuredAddressInputDto;

  @ApiProperty({ type: CoordinatesDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => CoordinatesDto)
  coordinates!: CoordinatesDto;

  @ApiProperty({ example: 'Africa/Accra', description: 'IANA time zone of the property.' })
  @IsString()
  @Length(1, 64)
  timeZone!: string;

  @ApiPropertyOptional({ type: LandDetailsInputDto, description: 'Land only.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => LandDetailsInputDto)
  land?: LandDetailsInputDto;
}

export class UpdatePropertyRequestDto implements UpdatePropertyRequest {
  @ApiPropertyOptional({ type: StructuredAddressInputDto, description: 'Replaces the address.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => StructuredAddressInputDto)
  address?: StructuredAddressInputDto;

  @ApiPropertyOptional({ type: CoordinatesDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => CoordinatesDto)
  coordinates?: CoordinatesDto;

  @ApiPropertyOptional({ example: 'Africa/Accra' })
  @IsOptional()
  @IsString()
  @Length(1, 64)
  timeZone?: string;

  @ApiPropertyOptional({ type: LandDetailsInputDto, description: 'Only what is given changes.' })
  @IsOptional()
  @ValidateNested()
  @Type(() => LandDetailsInputDto)
  land?: LandDetailsInputDto;
}

export class FloorAreaDto implements FloorArea {
  @ApiProperty({ example: 84.5, description: 'At most two decimals.' })
  @IsFiniteNumber()
  @Min(0.01)
  @Max(10_000_000)
  value!: number;

  @ApiProperty({ enum: Object.values(AreaUnit) })
  @IsIn(Object.values(AreaUnit))
  unit!: AreaUnit;
}

export class CreateUnitRequestDto implements CreateUnitRequest {
  @ApiProperty({ example: 'Flat 2B', maxLength: 50 })
  @IsTrimmedText(1, 50)
  reference!: string;

  @ApiProperty({ enum: Object.values(UnitType) })
  @IsIn(Object.values(UnitType))
  type!: UnitType;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  bedrooms?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  bathrooms?: number | null;

  @ApiPropertyOptional({ type: FloorAreaDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => FloorAreaDto)
  floorArea?: FloorAreaDto | null;

  @ApiPropertyOptional({ nullable: true, minimum: -20, maximum: 300, description: 'Ground is 0.' })
  @IsOptional()
  @IsInt()
  @Min(-20)
  @Max(300)
  floorLevel?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: 1000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxOccupancy?: number | null;

  @ApiPropertyOptional({
    minimum: 1,
    maximum: 10_000,
    default: 1,
    description: 'How many identical units this record pools. PROP-007.',
  })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  capacity?: number;
}

export class UpdateUnitRequestDto implements UpdateUnitRequest {
  @ApiPropertyOptional({ maxLength: 50 })
  @IsOptional()
  @IsTrimmedText(1, 50)
  reference?: string;

  @ApiPropertyOptional({ enum: Object.values(UnitType) })
  @IsOptional()
  @IsIn(Object.values(UnitType))
  type?: UnitType;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  bedrooms?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 0, maximum: 100 })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(100)
  bathrooms?: number | null;

  @ApiPropertyOptional({ type: FloorAreaDto, nullable: true })
  @IsOptional()
  @ValidateNested()
  @Type(() => FloorAreaDto)
  floorArea?: FloorAreaDto | null;

  @ApiPropertyOptional({ nullable: true, minimum: -20, maximum: 300 })
  @IsOptional()
  @IsInt()
  @Min(-20)
  @Max(300)
  floorLevel?: number | null;

  @ApiPropertyOptional({ nullable: true, minimum: 1, maximum: 1000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  maxOccupancy?: number | null;

  @ApiPropertyOptional({ minimum: 1, maximum: 10_000 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(10_000)
  capacity?: number;
}

/* ------------------------------------------------------------------- views */

export class StructuredAddressDto implements StructuredAddress {
  @ApiProperty({ type: String, nullable: true })
  houseNumber!: string | null;

  @ApiProperty({ type: String, nullable: true })
  streetLine!: string | null;

  @ApiProperty({ type: String, nullable: true })
  streetLine2!: string | null;

  @ApiProperty()
  locality!: string;

  @ApiProperty()
  administrativeArea!: string;

  @ApiProperty({ type: String, nullable: true })
  postalCode!: string | null;

  @ApiProperty({ example: 'GH' })
  country!: string;

  @ApiProperty({ type: String, nullable: true, example: 'GA-183-8164' })
  nationalAddressCode!: string | null;
}

export class CoordinatesViewDto implements Coordinates {
  @ApiProperty({ example: 5.603717 })
  latitude!: number;

  @ApiProperty({ example: -0.186964 })
  longitude!: number;
}

export class LandDetailsDto implements LandDetails {
  @ApiProperty({ type: Number, nullable: true })
  parcelSizeSqm!: number | null;

  @ApiProperty({ type: String, nullable: true })
  boundaryDescription!: string | null;

  @ApiProperty({ enum: Object.values(LandTenure), nullable: true })
  tenure!: LandTenure | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Shown to the owning organization only.',
  })
  titleReference!: string | null;
}

export class PropertyViewDto implements PropertyView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(PropertyType), nullable: true })
  type!: PropertyType | null;

  @ApiProperty({ type: StructuredAddressDto, nullable: true })
  address!: StructuredAddressDto | null;

  @ApiProperty({ type: CoordinatesViewDto, nullable: true })
  coordinates!: CoordinatesViewDto | null;

  @ApiProperty({ type: String, nullable: true, example: 'Africa/Accra' })
  timeZone!: TimeZoneId | null;

  @ApiProperty({ type: LandDetailsDto, nullable: true })
  land!: LandDetailsDto | null;

  @ApiProperty({ format: 'uuid' })
  createdBy!: Uuid;

  @ApiProperty({ example: '2026-12-02T09:41:00.000Z' })
  createdAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  updatedAt!: IsoDateTime | null;

  @ApiProperty({ type: String, nullable: true })
  archivedAt!: IsoDateTime | null;
}

export class PropertyPageDto implements CursorPage<PropertyView> {
  @ApiProperty({ type: [PropertyViewDto] })
  items!: PropertyViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

export class FloorAreaViewDto implements FloorArea {
  @ApiProperty({ example: 84.5 })
  value!: number;

  @ApiProperty({ enum: Object.values(AreaUnit) })
  unit!: AreaUnit;
}

export class UnitViewDto implements UnitView {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  propertyId!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty()
  reference!: string;

  @ApiProperty({ enum: Object.values(UnitType) })
  type!: UnitType;

  @ApiProperty({ type: Number, nullable: true })
  bedrooms!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bathrooms!: number | null;

  @ApiProperty({ type: FloorAreaViewDto, nullable: true })
  floorArea!: FloorAreaViewDto | null;

  @ApiProperty({ type: Number, nullable: true })
  floorLevel!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  maxOccupancy!: number | null;

  @ApiProperty({ example: 1 })
  capacity!: number;

  @ApiProperty()
  createdAt!: IsoDateTime;

  @ApiProperty()
  updatedAt!: IsoDateTime;

  @ApiProperty({ type: String, nullable: true })
  archivedAt!: IsoDateTime | null;
}

export class UnitPageDto implements CursorPage<UnitView> {
  @ApiProperty({ type: [UnitViewDto] })
  items!: UnitViewDto[];

  @ApiProperty({ type: CursorPageInfoDto })
  pageInfo!: CursorPageInfoDto;
}

/** `GET /organizations/{organizationId}/properties`. A property has no name: it is found by its address. */
export class OrganizationPropertiesQueryDto
  extends CursorPageQueryDto
  implements OrganizationPropertiesQuery
{
  @ApiPropertyOptional({
    example: 'Oxford Street',
    minLength: 2,
    maxLength: 100,
    description:
      'Part of the address as it reads: house number, street, locality, postal code or national address ' +
      'code. Or a whole property id.',
  })
  @IsOptional()
  @IsSearchText()
  query?: string;
}
