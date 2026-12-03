import type {
  AreaUnit,
  LandTenure,
  PropertyType,
  UnitType,
  ImageContentType,
  PropertyImageStatus,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * A property: identity and ownership (phase 2), and the physical fact at an
 * address (phase 3, PROP-001 to PROP-009). Every model column is null for a
 * row recorded before the catalogue existed; `properties_model_complete`
 * makes a row either that or the whole model.
 *
 * `numeric` columns arrive from the driver as strings and are kept that way
 * here, so nothing is rounded on the way through. The PostGIS `location`
 * column, where it exists, is derived by a trigger and deliberately not
 * mapped.
 */
@Entity({ name: 'properties' })
export class PropertyEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  /** The owning organization. */
  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ type: 'text', nullable: true })
  type!: PropertyType | null;

  /** The house or plot number, apart from the street. PROP-034. */
  @Column({ name: 'house_number', type: 'text', nullable: true })
  houseNumber!: string | null;

  @Column({ name: 'street_line', type: 'text', nullable: true })
  streetLine!: string | null;

  @Column({ name: 'street_line_2', type: 'text', nullable: true })
  streetLine2!: string | null;

  @Column({ type: 'text', nullable: true })
  locality!: string | null;

  @Column({ name: 'administrative_area', type: 'text', nullable: true })
  administrativeArea!: string | null;

  @Column({ name: 'postal_code', type: 'text', nullable: true })
  postalCode!: string | null;

  @Column({ type: 'text', nullable: true })
  country!: string | null;

  @Column({ name: 'national_address_code', type: 'text', nullable: true })
  nationalAddressCode!: string | null;

  /** numeric(9,6), as a string. */
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true })
  latitude!: string | null;

  /** numeric(9,6), as a string. */
  @Column({ type: 'numeric', precision: 9, scale: 6, nullable: true })
  longitude!: string | null;

  @Column({ name: 'time_zone', type: 'text', nullable: true })
  timeZone!: string | null;

  /** numeric(14,2), as a string. Land only. */
  @Column({
    name: 'land_parcel_size_sqm',
    type: 'numeric',
    precision: 14,
    scale: 2,
    nullable: true,
  })
  landParcelSizeSqm!: string | null;

  @Column({ name: 'land_boundary_description', type: 'text', nullable: true })
  landBoundaryDescription!: string | null;

  @Column({ name: 'land_tenure', type: 'text', nullable: true })
  landTenure!: LandTenure | null;

  /** Never in a public or moderator response. PROP-008, INV-D7. */
  @Column({ name: 'land_title_reference', type: 'text', nullable: true })
  landTitleReference!: string | null;

  @Column({ name: 'updated_at', type: 'timestamptz', nullable: true })
  updatedAt!: Date | null;

  @Column({ name: 'archived_at', type: 'timestamptz', nullable: true })
  archivedAt!: Date | null;

  @Column({ name: 'archived_by', type: 'uuid', nullable: true })
  archivedBy!: string | null;
}

/** What inventory and occupancy attach to. PROP-006, PROP-007. */
@Entity({ name: 'units' })
export class UnitEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'property_id', type: 'uuid' })
  propertyId!: string;

  @Column({ type: 'text' })
  reference!: string;

  @Column({ type: 'text' })
  type!: UnitType;

  @Column({ type: 'smallint', nullable: true })
  bedrooms!: number | null;

  @Column({ type: 'smallint', nullable: true })
  bathrooms!: number | null;

  /** numeric(10,2), as a string. */
  @Column({ name: 'floor_area', type: 'numeric', precision: 10, scale: 2, nullable: true })
  floorArea!: string | null;

  @Column({ name: 'floor_area_unit', type: 'text', nullable: true })
  floorAreaUnit!: AreaUnit | null;

  @Column({ name: 'floor_level', type: 'smallint', nullable: true })
  floorLevel!: number | null;

  @Column({ name: 'max_occupancy', type: 'smallint', nullable: true })
  maxOccupancy!: number | null;

  /** How many identical units this row pools. PROP-007. */
  @Column({ type: 'integer' })
  capacity!: number;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'updated_at', type: 'timestamptz' })
  updatedAt!: Date;

  @Column({ name: 'archived_at', type: 'timestamptz', nullable: true })
  archivedAt!: Date | null;

  @Column({ name: 'archived_by', type: 'uuid', nullable: true })
  archivedBy!: string | null;
}

/** A photo in a property's or a unit's private gallery. */
@Entity({ name: 'property_images' })
export class PropertyImageEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'property_id', type: 'uuid' })
  propertyId!: string;

  /** Null for a photo of the property as a whole. */
  @Column({ name: 'unit_id', type: 'uuid', nullable: true })
  unitId!: string | null;

  @Column({ type: 'text' })
  status!: PropertyImageStatus;

  @Column({ name: 'content_type', type: 'text' })
  contentType!: ImageContentType;

  @Column({ name: 'byte_size', type: 'integer' })
  byteSize!: number;

  @Column({ type: 'text', nullable: true })
  caption!: string | null;

  /** Null once removed: the file is deleted with the removal. */
  @Column({ name: 'storage_key', type: 'text', nullable: true })
  storageKey!: string | null;

  @Column({ name: 'uploaded_by', type: 'uuid' })
  uploadedBy!: string;

  @Column({ name: 'uploaded_at', type: 'timestamptz' })
  uploadedAt!: Date;

  @Column({ name: 'scanned_at', type: 'timestamptz', nullable: true })
  scannedAt!: Date | null;

  @Column({ name: 'removed_at', type: 'timestamptz', nullable: true })
  removedAt!: Date | null;

  @Column({ name: 'removed_by', type: 'uuid', nullable: true })
  removedBy!: string | null;
}

/** Registered with the data source by name, never by glob. */
export const PROPERTIES_ENTITIES = [PropertyEntity, UnitEntity, PropertyImageEntity] as const;
