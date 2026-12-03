import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AddressDisplayPolicy,
  AreaUnit,
  MediaKind,
  ModeratedContentType,
  OrganizationStatus,
  type PublicListing,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import {
  ListingEvent,
  PublishedListingReader,
  type ListingPublicationPayload,
  type ListingRevisedPayload,
} from '@/modules/listings/public';
import { TakedownHooks, lockContent } from '@/modules/moderation/public';
import { OrganizationStatusHooks, lockOrganization } from '@/modules/organizations/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import { rankScore } from '../domain/ranking';
import { SearchTables } from '../infrastructure/search-tables';

const SQUARE_METRES_PER_SQUARE_FOOT = 0.09290304;

/** The point a listing is displayed at: its own only for `full_address`. */
export function displayPoint(listing: PublicListing): { latitude: number; longitude: number } {
  return listing.location.precision === AddressDisplayPolicy.FullAddress
    ? listing.location.coordinates
    : { latitude: listing.location.area.latitude, longitude: listing.location.area.longitude };
}

/**
 * Keeps `search_documents` in step with publication. SEA-025 to SEA-028,
 * NFR-007.
 *
 * Additions and changes follow the outbox: `listing.published` and
 * `listing.revised` re-read the listing's public projection and write its
 * document; `listing.unpublished` removes it. The relay polls every two
 * seconds, so a change reaches search within that interval of its commit,
 * and a failed delivery retries with backoff.
 *
 * Removals that must not wait run inside the removing transaction instead:
 * a take-down of a listing (SEA-027) and an organization leaving `active`
 * (INV-D4) delete its documents before they commit, through the hooks
 * those modules expose. And every page of results is checked against the
 * listings' current standing as it is served, so a withdrawal still in the
 * outbox is never shown either.
 *
 * Re-indexing takes the listing's moderation lock and its organization's
 * row lock, the same locks a take-down and a suspension hold, so an index
 * write cannot slip in beside either and restore what it removed.
 */
@Injectable()
export class SearchIndexer implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
    private readonly reader: PublishedListingReader,
    private readonly takedowns: TakedownHooks,
    private readonly organizationStatus: OrganizationStatusHooks,
  ) {}

  onModuleInit(): void {
    const reindex = (event: OutboxEventEntity): Promise<void> => {
      const payload = event.payload as unknown as ListingPublicationPayload | ListingRevisedPayload;
      return this.dataSource.transaction(async (manager) => {
        await this.reindex(manager, payload.listingId, payload.organizationId);
      });
    };
    this.registry.register(ListingEvent.Published, reindex);
    this.registry.register(ListingEvent.Revised, reindex);
    this.registry.register(ListingEvent.Unpublished, reindex);
    this.takedowns.onTakedown(async (manager, takenDown) => {
      if (takenDown.contentType === ModeratedContentType.Listing) {
        await this.remove(manager, takenDown.contentId, takenDown.organizationId);
      }
    });
    this.organizationStatus.onStatusChange(async (manager, change) => {
      if (change.to !== OrganizationStatus.Active) {
        await SearchTables.documents.delete(
          manager,
          OrganizationScope.forSystem('search-index', [change.organizationId]),
          {},
        );
      }
    });
  }

  /**
   * Writes the listing's document if it is public now, and removes it if
   * not. Idempotent, so a redelivered event changes nothing.
   */
  async reindex(
    manager: EntityManager,
    listingId: string,
    organizationId: string,
  ): Promise<'indexed' | 'removed'> {
    await lockContent(manager, ModeratedContentType.Listing, listingId);
    await lockOrganization(
      manager,
      OrganizationScope.forSystem('search-index', [organizationId]),
      organizationId,
    );
    const listing = await this.reader.read(manager, listingId);
    if (!listing) {
      await this.remove(manager, listingId, organizationId);
      return 'removed';
    }
    await SearchTables.documents.insert(
      manager,
      OrganizationScope.forSystem('search-index', [listing.organizationId]),
      documentOf(listing, this.clock.now()),
    );
    return 'indexed';
  }

  async remove(manager: EntityManager, listingId: string, organizationId: string): Promise<void> {
    await SearchTables.documents.delete(
      manager,
      OrganizationScope.forSystem('search-index', [organizationId]),
      { listingId },
    );
  }
}

function documentOf(listing: PublicListing, now: Date) {
  const point = displayPoint(listing);
  const place =
    listing.location.precision === AddressDisplayPolicy.FullAddress
      ? listing.location.address
      : listing.location;
  const floorArea = listing.unit?.floorArea ?? null;
  const floorAreaSqm =
    floorArea === null
      ? null
      : floorArea.unit === AreaUnit.SquareFoot
        ? Math.round(floorArea.value * SQUARE_METRES_PER_SQUARE_FOOT * 100) / 100
        : floorArea.value;
  return {
    listingId: listing.id,
    organizationId: listing.organizationId,
    intent: listing.intent,
    title: listing.title,
    description: listing.description,
    priceAmountMinor: String(listing.price.amount.amountMinor),
    priceCurrency: listing.price.amount.currency,
    priceBasis: listing.price.basis,
    propertyType: listing.propertyType,
    bedrooms: listing.unit?.bedrooms ?? null,
    bathrooms: listing.unit?.bathrooms ?? null,
    floorAreaValue: floorArea === null ? null : String(floorArea.value),
    floorAreaUnit: floorArea?.unit ?? null,
    floorAreaSqm: floorAreaSqm === null ? null : String(floorAreaSqm),
    maxOccupancy: listing.unit?.maxOccupancy ?? null,
    landParcelSqm:
      listing.land?.parcelSizeSqm === null || listing.land === null
        ? null
        : String(listing.land.parcelSizeSqm),
    landTenure: listing.land?.tenure ?? null,
    locality: place.locality,
    administrativeArea: place.administrativeArea,
    country: place.country,
    displayPrecision: listing.location.precision,
    displayLatitude: point.latitude.toFixed(6),
    displayLongitude: point.longitude.toFixed(6),
    rankScore: rankScore({
      descriptionLength: listing.description?.length ?? 0,
      bedrooms: listing.unit?.bedrooms != null,
      bathrooms: listing.unit?.bathrooms != null,
      floorArea: floorArea !== null,
      land:
        listing.land !== null &&
        (listing.land.parcelSizeSqm !== null || listing.land.tenure !== null),
      photos: listing.media.filter((item) => item.kind === MediaKind.Image).length,
      links: listing.media.filter((item) => item.kind !== MediaKind.Image).length,
      // Public means the publish gate's verification conditions hold.
      verified: true,
      engagement: 0,
    }),
    publishedAt: new Date(listing.publishedAt),
    indexedAt: now,
  };
}
