import type {
  AddressDisplayPolicy,
  AreaUnit,
  LandTenure,
  ListingIntent,
  PriceBasis,
  PropertyType,
} from '@officialjwise/property-booking-contracts';
import { Column, Entity, PrimaryColumn } from 'typeorm';

/**
 * One public listing as search sees it: a derived row, rebuilt from the
 * listing's public projection whenever the listing changes, and removed the
 * moment it stops being public. Located only by its display point. SEA-025
 * to SEA-028.
 */
@Entity({ name: 'search_documents' })
export class SearchDocumentEntity {
  @PrimaryColumn({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ type: 'text' })
  intent!: ListingIntent;

  @Column({ type: 'text' })
  title!: string;

  @Column({ type: 'text', nullable: true })
  description!: string | null;

  /** Integer minor units: bigint comes back as a string. */
  @Column({ name: 'price_amount_minor', type: 'bigint' })
  priceAmountMinor!: string;

  @Column({ name: 'price_currency', type: 'text' })
  priceCurrency!: string;

  @Column({ name: 'price_basis', type: 'text' })
  priceBasis!: PriceBasis;

  @Column({ name: 'property_type', type: 'text', nullable: true })
  propertyType!: PropertyType | null;

  @Column({ type: 'smallint', nullable: true })
  bedrooms!: number | null;

  @Column({ type: 'smallint', nullable: true })
  bathrooms!: number | null;

  @Column({ name: 'floor_area_value', type: 'numeric', nullable: true })
  floorAreaValue!: string | null;

  @Column({ name: 'floor_area_unit', type: 'text', nullable: true })
  floorAreaUnit!: AreaUnit | null;

  @Column({ name: 'floor_area_sqm', type: 'numeric', nullable: true })
  floorAreaSqm!: string | null;

  @Column({ name: 'max_occupancy', type: 'smallint', nullable: true })
  maxOccupancy!: number | null;

  @Column({ name: 'land_parcel_sqm', type: 'numeric', nullable: true })
  landParcelSqm!: string | null;

  @Column({ name: 'land_tenure', type: 'text', nullable: true })
  landTenure!: LandTenure | null;

  @Column({ type: 'text' })
  locality!: string;

  @Column({ name: 'administrative_area', type: 'text' })
  administrativeArea!: string;

  @Column({ type: 'text' })
  country!: string;

  @Column({ name: 'display_precision', type: 'text' })
  displayPrecision!: AddressDisplayPolicy;

  /** The display point: the area's centre unless the policy is `full_address`. */
  @Column({ name: 'display_latitude', type: 'numeric' })
  displayLatitude!: string;

  @Column({ name: 'display_longitude', type: 'numeric' })
  displayLongitude!: string;

  @Column({ name: 'rank_score', type: 'integer' })
  rankScore!: number;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt!: Date;

  @Column({ name: 'indexed_at', type: 'timestamptz' })
  indexedAt!: Date;
}

/** Paid placement of one listing for a period. SEA-021, SEA-022. */
@Entity({ name: 'search_promotions' })
export class SearchPromotionEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'organization_id', type: 'uuid' })
  organizationId!: string;

  @Column({ name: 'starts_at', type: 'timestamptz' })
  startsAt!: Date;

  @Column({ name: 'ends_at', type: 'timestamptz' })
  endsAt!: Date;

  @Column({ type: 'text' })
  reason!: string;

  @Column({ name: 'created_by', type: 'uuid' })
  createdBy!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;

  @Column({ name: 'ended_at', type: 'timestamptz', nullable: true })
  endedAt!: Date | null;

  @Column({ name: 'ended_by', type: 'uuid', nullable: true })
  endedBy!: string | null;
}

/** A listing on one person's shortlist. SEA-034. Deleted outright, and with the account. */
@Entity({ name: 'saved_listings' })
export class SavedListingEntity {
  @PrimaryColumn({ type: 'uuid' })
  id!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Column({ name: 'listing_id', type: 'uuid' })
  listingId!: string;

  @Column({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}

/** Registered with the data source by name, never by glob. */
export const SEARCH_ENTITIES = [
  SearchDocumentEntity,
  SearchPromotionEntity,
  SavedListingEntity,
] as const;
