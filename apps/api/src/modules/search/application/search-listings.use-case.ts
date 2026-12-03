import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AddressDisplayPolicy,
  SEARCH_DEFAULT_LIMIT,
  SearchPlacement,
  asIsoDateTime,
  type CurrencyCode,
  type ListingSearchPage,
  type ListingSearchResult,
  type SearchResultLocation,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, IsNull, LessThanOrEqual, MoreThan, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { OrganizationScope } from '@/modules/authorization/public';
import { ListingDirectory, approximateArea } from '@/modules/listings/public';
import { haversineMetres } from '../domain/geo';
import type { SearchCriteria } from '../domain/search-criteria';
import { cursorKey, decodeSearchCursor, encodeSearchCursor } from '../domain/search-cursor';
import type { SearchDocumentEntity } from '../infrastructure/search.entities';
import { SearchTables } from '../infrastructure/search-tables';
import { GeoStrategies } from './geo-strategies';
import {
  D,
  applyCriteria,
  keyset,
  orderBy,
  resolveLocalities,
  sortKeys,
  type SortKey,
} from './search-query';

const uuid = (value: string): Uuid => value as Uuid;
const PUBLIC = OrganizationScope.forSystem('search-index');

interface Row {
  readonly document: SearchDocumentEntity;
  readonly values: readonly string[];
}

/** Where a result is, at its policy's precision: coordinates only for `full_address`. */
export function resultLocation(document: SearchDocumentEntity): SearchResultLocation {
  const latitude = Number(document.displayLatitude);
  const longitude = Number(document.displayLongitude);
  const place = {
    locality: document.locality,
    administrativeArea: document.administrativeArea,
    country: document.country,
  };
  return document.displayPrecision === AddressDisplayPolicy.FullAddress
    ? {
        precision: AddressDisplayPolicy.FullAddress,
        ...place,
        coordinates: { latitude, longitude },
      }
    : {
        precision: document.displayPrecision,
        ...place,
        // The display point is already the area's centre: this recomputes
        // its radius, and returns the same centre.
        area: approximateArea(latitude, longitude),
      };
}

/**
 * `GET /published-listings`. Public search. SEA-001 to SEA-029.
 *
 * Organic results run in the documented order (`ranking.ts`) on a keyset
 * cursor, no deeper than `SEARCH_MAX_RESULTS`: the cursor carries its depth
 * under a signature, so it cannot be wound back (SEA-019, SEA-029). The first page may open with promoted results, each
 * labelled, at most the configured share of the page, matching the same
 * query; payment never moves an organic result (SEA-021, SEA-022).
 */
@Injectable()
export class SearchListingsUseCase {
  private readonly cursorKey: Buffer;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly geo: GeoStrategies,
    private readonly listings: ListingDirectory,
  ) {
    this.cursorKey = cursorKey(config.auth.refreshSecret);
  }

  async execute(
    criteria: SearchCriteria,
    page: { readonly cursor?: string; readonly limit?: number },
  ): Promise<ListingSearchPage> {
    const manager = this.dataSource.manager;
    const limit = page.limit ?? SEARCH_DEFAULT_LIMIT;
    const keys = sortKeys(criteria, this.geo.active);
    const position = page.cursor
      ? decodeSearchCursor(
          this.cursorKey,
          page.cursor,
          criteria,
          keys.map((key) => key.cast),
        )
      : null;
    const max = this.config.search.maxResults;
    const depth = position?.depth ?? 0;
    const remaining = max - depth;
    const localities = await resolveLocalities(manager, criteria);
    if (remaining <= 0 || localities?.length === 0) {
      return { items: [], pageInfo: { nextCursor: null, hasNextPage: false, limit } };
    }

    const promoted = position
      ? []
      : await this.promoted(manager, criteria, localities, keys, limit);
    const organicLimit = Math.min(limit - promoted.length, remaining);
    const rows = await this.rows(manager, criteria, localities, keys, position, organicLimit + 1);
    const hasMore = rows.length > organicLimit && depth + organicLimit < max;
    const examined = rows.slice(0, organicLimit);

    // The index may trail a withdrawal by the outbox's delivery time; the
    // listings' own standing is read now, so that window never shows.
    const visible = await this.listings.publicAmong(manager, [
      ...promoted.map((row) => row.document.listingId),
      ...examined.map((row) => row.document.listingId),
    ]);
    const present = (row: Row, placement: SearchPlacement): ListingSearchResult =>
      this.present(row.document, placement, criteria);
    const last = examined[examined.length - 1];
    return {
      items: [
        ...promoted
          .filter((row) => visible.has(row.document.listingId))
          .map((row) => present(row, SearchPlacement.Promoted)),
        ...examined
          .filter((row) => visible.has(row.document.listingId))
          .map((row) => present(row, SearchPlacement.Organic)),
      ],
      pageInfo: {
        nextCursor:
          hasMore && last
            ? encodeSearchCursor(this.cursorKey, criteria, {
                values: last.values,
                id: last.document.listingId,
                depth: depth + examined.length,
              })
            : null,
        hasNextPage: hasMore && last !== undefined,
        limit,
      },
    };
  }

  private async rows(
    manager: EntityManager,
    criteria: SearchCriteria,
    localities: readonly string[] | null,
    keys: readonly SortKey[],
    position: { readonly values: readonly string[]; readonly id: string } | null,
    take: number,
    only?: readonly string[],
  ): Promise<Row[]> {
    if (take <= 0) {
      return [];
    }
    const builder = applyCriteria(
      SearchTables.documents.createQueryBuilder(manager, PUBLIC, D),
      criteria,
      this.geo.active,
      localities,
    );
    if (position) {
      builder.andWhere(keyset(keys, position));
    }
    if (only) {
      builder.andWhere(`${D}.listing_id IN (:...onlyIds)`, { onlyIds: [...only] });
    }
    orderBy(builder, keys).limit(take);
    const { entities, raw } = await builder.getRawAndEntities<Record<string, string>>();
    const rawById = new Map(raw.map((row) => [row[`${D}_listing_id`]!, row]));
    return entities.map((document) => {
      const values = rawById.get(document.listingId)!;
      return { document, values: keys.map((key) => values[key.alias]!) };
    });
  }

  /**
   * The promoted slots: listings with a live promotion that match the whole
   * query, in the query's own order, at most the configured share of the
   * page.
   */
  private async promoted(
    manager: EntityManager,
    criteria: SearchCriteria,
    localities: readonly string[] | null,
    keys: readonly SortKey[],
    limit: number,
  ): Promise<Row[]> {
    const slots = Math.floor((limit * this.config.search.promotedMaxPercent) / 100);
    if (slots === 0) {
      return [];
    }
    const now = this.clock.now();
    const live = await SearchTables.promotions.find(manager, PUBLIC, {
      where: { endedAt: IsNull(), startsAt: LessThanOrEqual(now), endsAt: MoreThan(now) },
    });
    if (live.length === 0) {
      return [];
    }
    const ids = [...new Set(live.map((promotion) => promotion.listingId))];
    return this.rows(manager, criteria, localities, keys, null, slots, ids);
  }

  private present(
    document: SearchDocumentEntity,
    placement: SearchPlacement,
    criteria: SearchCriteria,
  ): ListingSearchResult {
    const location = resultLocation(document);
    const point =
      location.precision === AddressDisplayPolicy.FullAddress
        ? location.coordinates
        : location.area;
    return {
      listingId: uuid(document.listingId),
      placement,
      intent: document.intent,
      title: document.title,
      price: {
        amount: {
          amountMinor: Number(document.priceAmountMinor),
          currency: document.priceCurrency as CurrencyCode,
        },
        basis: document.priceBasis,
      },
      propertyType: document.propertyType,
      bedrooms: document.bedrooms,
      bathrooms: document.bathrooms,
      floorArea:
        document.floorAreaValue !== null && document.floorAreaUnit !== null
          ? { value: Number(document.floorAreaValue), unit: document.floorAreaUnit }
          : null,
      maxOccupancy: document.maxOccupancy,
      land:
        document.landParcelSqm !== null || document.landTenure !== null
          ? {
              parcelSizeSqm:
                document.landParcelSqm === null ? null : Number(document.landParcelSqm),
              tenure: document.landTenure,
            }
          : null,
      location,
      distanceKm: criteria.near
        ? Math.round(haversineMetres(criteria.near, point) / 100) / 10
        : null,
      stayTotal: null,
      publishedAt: asIsoDateTime(document.publishedAt),
    };
  }
}
