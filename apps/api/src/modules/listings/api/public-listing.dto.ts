import { ApiProperty, getSchemaPath } from '@nestjs/swagger';
import {
  AddressDisplayPolicy,
  AddressReleaseGround,
  AreaUnit,
  LandTenure,
  ListingIntent,
  MediaKind,
  PropertyType,
  UnitType,
  type ApproximateArea,
  type Coordinates,
  type FloorArea,
  type IsoDateTime,
  type PreciseAddressRelease,
  type PublicLand,
  type PublicListing,
  type PublicLocation,
  type PublicMediaItem,
  type PublicUnit,
  type StructuredAddress,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { ListingPriceViewDto } from './listing.dto';

export class PublicAddressDto implements StructuredAddress {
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

  @ApiProperty()
  country!: string;

  @ApiProperty({ type: String, nullable: true })
  nationalAddressCode!: string | null;
}

export class PublicCoordinatesDto implements Coordinates {
  @ApiProperty()
  latitude!: number;

  @ApiProperty()
  longitude!: number;
}

export class ApproximateAreaDto implements ApproximateArea {
  @ApiProperty({ description: 'The centre of the grid cell the property is in.' })
  latitude!: number;

  @ApiProperty()
  longitude!: number;

  @ApiProperty({ description: 'How far the cell reaches from its centre.' })
  radiusMetres!: number;
}

export class FullAddressLocationDto {
  @ApiProperty({ enum: [AddressDisplayPolicy.FullAddress] })
  precision!: typeof AddressDisplayPolicy.FullAddress;

  @ApiProperty({ type: PublicAddressDto })
  address!: PublicAddressDto;

  @ApiProperty({ type: PublicCoordinatesDto })
  coordinates!: PublicCoordinatesDto;
}

export class StreetOnlyLocationDto {
  @ApiProperty({ enum: [AddressDisplayPolicy.StreetOnly] })
  precision!: typeof AddressDisplayPolicy.StreetOnly;

  @ApiProperty({ type: String, nullable: true, description: 'The street name; never the number.' })
  streetLine!: string | null;

  @ApiProperty()
  locality!: string;

  @ApiProperty()
  administrativeArea!: string;

  @ApiProperty()
  country!: string;

  @ApiProperty({ type: ApproximateAreaDto })
  area!: ApproximateAreaDto;
}

export class ApproximateAreaLocationDto {
  @ApiProperty({ enum: [AddressDisplayPolicy.ApproximateArea] })
  precision!: typeof AddressDisplayPolicy.ApproximateArea;

  @ApiProperty()
  locality!: string;

  @ApiProperty()
  administrativeArea!: string;

  @ApiProperty()
  country!: string;

  @ApiProperty({ type: ApproximateAreaDto })
  area!: ApproximateAreaDto;
}

/**
 * The schema of a public location: one of three shapes, told apart by
 * `precision`. The mapping names the schema for each value, because a
 * discriminator without one leaves generators to guess from schema names,
 * and they guess wrong.
 */
export const PUBLIC_LOCATION_SCHEMA = {
  oneOf: [
    { $ref: getSchemaPath(FullAddressLocationDto) },
    { $ref: getSchemaPath(StreetOnlyLocationDto) },
    { $ref: getSchemaPath(ApproximateAreaLocationDto) },
  ],
  discriminator: {
    propertyName: 'precision',
    mapping: {
      [AddressDisplayPolicy.FullAddress]: getSchemaPath(FullAddressLocationDto),
      [AddressDisplayPolicy.StreetOnly]: getSchemaPath(StreetOnlyLocationDto),
      [AddressDisplayPolicy.ApproximateArea]: getSchemaPath(ApproximateAreaLocationDto),
    },
  },
};

export class PublicFloorAreaDto implements FloorArea {
  @ApiProperty()
  value!: number;

  @ApiProperty({ enum: Object.values(AreaUnit) })
  unit!: AreaUnit;
}

export class PublicUnitDto implements PublicUnit {
  @ApiProperty({ enum: Object.values(UnitType) })
  type!: UnitType;

  @ApiProperty({ type: Number, nullable: true })
  bedrooms!: number | null;

  @ApiProperty({ type: Number, nullable: true })
  bathrooms!: number | null;

  @ApiProperty({ type: PublicFloorAreaDto, nullable: true })
  floorArea!: PublicFloorAreaDto | null;

  @ApiProperty({ type: Number, nullable: true })
  maxOccupancy!: number | null;
}

export class PublicLandDto implements PublicLand {
  @ApiProperty({ type: Number, nullable: true, example: 650.5 })
  parcelSizeSqm!: number | null;

  @ApiProperty({ enum: Object.values(LandTenure), nullable: true })
  tenure!: LandTenure | null;
}

export class PublicMediaItemDto implements PublicMediaItem {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ enum: Object.values(MediaKind) })
  kind!: MediaKind;

  @ApiProperty({ type: String, nullable: true })
  caption!: string | null;

  @ApiProperty({ description: 'A served variant of a photo, or the provider’s URL of a link.' })
  url!: string;
}

export class PublicListingDto implements PublicListing {
  @ApiProperty({ format: 'uuid' })
  id!: Uuid;

  @ApiProperty({ format: 'uuid' })
  organizationId!: Uuid;

  @ApiProperty({ enum: Object.values(ListingIntent) })
  intent!: ListingIntent;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: ListingPriceViewDto, description: 'The figure and its basis, together.' })
  price!: ListingPriceViewDto;

  @ApiProperty({ enum: Object.values(PropertyType), nullable: true })
  propertyType!: PropertyType | null;

  @ApiProperty({ type: PublicUnitDto, nullable: true })
  unit!: PublicUnitDto | null;

  @ApiProperty({ type: PublicLandDto, nullable: true, description: 'Land listings only.' })
  land!: PublicLandDto | null;

  @ApiProperty({
    ...PUBLIC_LOCATION_SCHEMA,
    description: 'Only full_address carries coordinates; the others have no field for one.',
  })
  location!: PublicLocation;

  @ApiProperty({ type: [PublicMediaItemDto] })
  media!: PublicMediaItemDto[];

  @ApiProperty()
  publishedAt!: IsoDateTime;

  @ApiProperty()
  expiresAt!: IsoDateTime;
}

export class AddressReleaseGroundDto {
  @ApiProperty({ enum: Object.values(AddressReleaseGround) })
  type!: AddressReleaseGround;

  @ApiProperty({ format: 'uuid' })
  id!: Uuid;
}

export class PreciseAddressReleaseDto implements PreciseAddressRelease {
  @ApiProperty({ format: 'uuid' })
  listingId!: Uuid;

  @ApiProperty({ type: PublicAddressDto })
  address!: PublicAddressDto;

  @ApiProperty({ type: PublicCoordinatesDto })
  coordinates!: PublicCoordinatesDto;

  @ApiProperty({ type: AddressReleaseGroundDto })
  ground!: AddressReleaseGroundDto;

  @ApiProperty()
  releasedAt!: IsoDateTime;
}
