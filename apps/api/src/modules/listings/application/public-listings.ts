import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  ModeratedContentType,
  PropertyType,
  asIsoDateTime,
  type PreciseAddressRelease,
  type PublicListing,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope, type UserSubject } from '@/modules/authorization/public';
import { ModeratedContentRegistry } from '@/modules/moderation/public';
import { PropertyDirectory, type PropertyFacts } from '@/modules/properties/public';
import { publicLocation, type LocatedProperty } from '../domain/public-location';
import { ListingTables } from '../infrastructure/listing-tables';
import { ListingDirectory } from './listing-directory';
import { priceOf } from './listing-support';
import { AddressReleaseGrounds, ListingConditionProviders } from './publication-conditions';

const uuid = (value: string): Uuid => value as Uuid;

/** The model a public location is drawn from, or null when the property is not described. */
function located(property: PropertyFacts | null): LocatedProperty | null {
  if (
    !property ||
    property.locality === null ||
    property.administrativeArea === null ||
    property.country === null ||
    property.latitude === null ||
    property.longitude === null
  ) {
    return null;
  }
  return {
    houseNumber: property.houseNumber,
    streetLine: property.streetLine,
    streetLine2: property.streetLine2,
    locality: property.locality,
    administrativeArea: property.administrativeArea,
    postalCode: property.postalCode,
    country: property.country,
    nationalAddressCode: property.nationalAddressCode,
    latitude: property.latitude,
    longitude: property.longitude,
  };
}

/**
 * What anyone may see of a listing, read in the caller's transaction: only
 * while it is public at that instant (published, its organization active,
 * nothing taken down: INV-D4, TRU-029), and its location only at the
 * precision its policy allows (PROP-035). Never a land title reference,
 * never evidence (INV-D7). The direct read and the search index both build
 * from this, so neither can show what the other would not.
 */
@Injectable()
export class PublishedListingReader {
  constructor(
    private readonly listings: ListingDirectory,
    private readonly properties: PropertyDirectory,
    private readonly conditions: ListingConditionProviders,
  ) {}

  async read(manager: EntityManager, listingId: string): Promise<PublicListing | null> {
    if (!(await this.listings.isPublic(manager, listingId))) {
      return null;
    }
    const listing = await ListingTables.listings.findOne(
      manager,
      OrganizationScope.forSystem('public-read'),
      { id: listingId },
    );
    if (!listing) {
      return null;
    }
    const property = await this.properties.describe(manager, listing.propertyId);
    const place = located(property);
    const price = priceOf(listing);
    if (!place || !price || !listing.publishedAt || !listing.expiresAt) {
      return null;
    }
    const unit = listing.unitId ? await this.properties.unitFacts(manager, listing.unitId) : null;
    return {
      id: uuid(listing.id),
      organizationId: uuid(listing.organizationId),
      intent: listing.intent,
      title: listing.title,
      description: listing.description,
      price,
      propertyType: property?.type ?? null,
      unit: unit
        ? {
            type: unit.type,
            bedrooms: unit.bedrooms,
            bathrooms: unit.bathrooms,
            floorArea: unit.floorArea,
            maxOccupancy: unit.maxOccupancy,
          }
        : null,
      land:
        property?.type === PropertyType.Land
          ? { parcelSizeSqm: property.landParcelSizeSqm, tenure: property.landTenure }
          : null,
      location: publicLocation(place, listing.addressDisplayPolicy),
      media: await this.conditions.publicMedia(manager, listing.id),
      publishedAt: asIsoDateTime(listing.publishedAt),
      expiresAt: asIsoDateTime(listing.expiresAt),
    };
  }
}

/** `GET /published-listings/{listingId}`. Public; `404` unless public now. */
@Injectable()
export class GetPublishedListingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly reader: PublishedListingReader,
  ) {}

  async execute(listingId: string): Promise<PublicListing> {
    const listing = await this.reader.read(this.dataSource.manager, listingId);
    if (!listing) {
      throw notFound('Listing');
    }
    return listing;
  }
}

/**
 * `POST /published-listings/{listingId}/address-releases`. The precise
 * address, to the signed-in person, only on an accepted viewing or a
 * confirmed booking, and every release logged (PROP-037). Viewings and
 * bookings arrive in phases 5 and 6; until they register their grounds,
 * every request is refused.
 */
@Injectable()
export class ReleasePreciseAddressUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly listings: ListingDirectory,
    private readonly properties: PropertyDirectory,
    private readonly grounds: AddressReleaseGrounds,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, listingId: string): Promise<PreciseAddressRelease> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await this.listings.facts(manager, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const ground = await this.grounds.groundFor(manager, { listingId, userId: subject.userId });
      if (!ground) {
        throw new AppError(
          ErrorCode.FORBIDDEN,
          'The precise address is released only to someone with an accepted viewing or a confirmed booking.',
        );
      }
      const place = located(await this.properties.describe(manager, listing.propertyId));
      if (!place) {
        throw notFound('Listing');
      }
      const now = this.clock.now();
      await ListingTables.releases.insert(
        manager,
        OrganizationScope.forSystem('event-reaction', [listing.organizationId]),
        {
          id: randomUUID(),
          listingId,
          organizationId: listing.organizationId,
          releasedTo: subject.userId,
          groundType: ground.type,
          groundId: ground.id,
          releasedAt: now,
        },
      );
      await this.audit.record(
        {
          action: AuditAction.ListingAddressReleased,
          actorType: 'user',
          actorId: subject.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listingId,
          // The ground, never the address.
          metadata: { ground: ground.type, groundId: ground.id },
        },
        manager,
      );
      return {
        listingId: uuid(listingId),
        address: {
          houseNumber: place.houseNumber,
          streetLine: place.streetLine,
          streetLine2: place.streetLine2,
          locality: place.locality,
          administrativeArea: place.administrativeArea,
          postalCode: place.postalCode,
          country: place.country,
          nationalAddressCode: place.nationalAddressCode,
        },
        coordinates: { latitude: place.latitude, longitude: place.longitude },
        ground: { type: ground.type, id: uuid(ground.id) },
        releasedAt: asIsoDateTime(now),
      };
    });
  }
}

/**
 * Lets moderators act on listings (TRU-026 to TRU-029): a public listing can
 * be reported and taken down. A takedown hides it at once, since the public
 * read checks for one, and the reaction withdraws it with the reason.
 */
@Injectable()
export class ListingModerationBridge implements OnModuleInit {
  constructor(
    private readonly registry: ModeratedContentRegistry,
    private readonly listings: ListingDirectory,
  ) {}

  onModuleInit(): void {
    this.registry.register(ModeratedContentType.Listing, async (manager, contentId) => {
      if (!(await this.listings.isPublic(manager, contentId))) {
        return null;
      }
      const listing = await this.listings.facts(manager, contentId);
      return listing ? { organizationId: listing.organizationId } : null;
    });
  }
}
