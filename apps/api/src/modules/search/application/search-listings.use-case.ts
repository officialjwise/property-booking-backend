import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AdPlacement,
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
import { AdDelivery, type Viewer } from '@/modules/advertising/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { ListingDirectory, approximateArea } from '@/modules/listings/public';
import { StaySearch, type StayOffer } from '@/modules/rates/public';
import { PlatformSettings } from '@/modules/settings/public';
import { haversineMetres, type GeoPoint } from '../domain/geo';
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
  /** Set on a result an advertiser's campaign delivered (ADS-015). */
  readonly clickToken?: string;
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
 * A search document as a result: located at its policy's precision, and
 * labelled. `placement` is always set, so a promoted result is never told
 * apart by styling alone, and nothing a caller sends removes it (SEA-021,
 * ADS-012).
 */
export function presentSearchResult(
  document: SearchDocumentEntity,
  placement: SearchPlacement,
  near: GeoPoint | null,
  clickToken: string | null,
  shown: {
    readonly coverPhotoUrl: string | null;
    /** Set only by a dated search (SEA-005). */
    readonly offer?: StayOffer;
  },
): ListingSearchResult {
  const location = resultLocation(document);
  const point =
    location.precision === AddressDisplayPolicy.FullAddress ? location.coordinates : location.area;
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
            parcelSizeSqm: document.landParcelSqm === null ? null : Number(document.landParcelSqm),
            tenure: document.landTenure,
          }
        : null,
    location,
    distanceKm: near ? Math.round(haversineMetres(near, point) / 100) / 10 : null,
    stayTotal: shown.offer?.total ?? null,
    unitsLeft: shown.offer?.unitsLeft ?? null,
    coverPhotoUrl: shown.coverPhotoUrl,
    publishedAt: asIsoDateTime(document.publishedAt),
    clickToken,
  };
}

/**
 * `GET /published-listings`. Public search. SEA-001 to SEA-029.
 *
 * Organic results run in the documented order (`ranking.ts`) on a keyset
 * cursor, no deeper than `SEARCH_MAX_RESULTS`: the cursor carries its depth
 * under a signature, so it cannot be wound back (SEA-019, SEA-029). The first page may open with promoted results, each
 * labelled, at most the configured share of the page, matching the same
 * query; payment never moves an organic result (SEA-021, SEA-022). The
 * promoted slots are shared by the platform's own promotions and
 * advertisers' campaigns, under one cap and one label (ADS-012).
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
    private readonly advertising: AdDelivery,
    private readonly stays: StaySearch,
    private readonly settings: PlatformSettings,
  ) {
    this.cursorKey = cursorKey(config.auth.refreshSecret);
  }

  /**
   * `viewer` is who asked, for advertising alone: a campaign is served and
   * counted only for a person (ADS-015). Without one, no campaign is shown.
   */
  async execute(
    criteria: SearchCriteria,
    page: { readonly cursor?: string; readonly limit?: number },
    viewer: Viewer | null = null,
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
      : await this.promoted(manager, criteria, localities, keys, limit, viewer);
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
    const shownIds = [...visible];
    const covers = await this.listings.coverPhotosOf(manager, shownIds);
    // A dated search shows what it can price, and nothing a moment's change
    // has taken since the rows were read (SEA-005).
    const offers = criteria.stay
      ? await this.stays.offers(manager, shownIds, {
          ...criteria.stay,
          guests: criteria.guests ?? 1,
        })
      : null;
    const showable = (row: Row): boolean =>
      visible.has(row.document.listingId) && (!offers || offers.has(row.document.listingId));
    const present = (row: Row, placement: SearchPlacement): ListingSearchResult =>
      presentSearchResult(row.document, placement, criteria.near, row.clickToken ?? null, {
        coverPhotoUrl: covers.get(row.document.listingId) ?? null,
        offer: offers?.get(row.document.listingId),
      });
    const last = examined[examined.length - 1];
    return {
      items: [
        ...promoted.filter(showable).map((row) => present(row, SearchPlacement.Promoted)),
        ...examined.filter(showable).map((row) => present(row, SearchPlacement.Organic)),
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
      criteria.stay ? this.stays.condition(`${D}.listing_id`, criteria.stay) : null,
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
   * The promoted slots, at most the configured share of the page, each a
   * listing that matches the whole query. The platform's own promotions
   * first, in the query's order; then advertisers' campaigns (ADS-012), in
   * the query's order, each shown only to a person, only while its listing
   * is public now (ADS-013), and only when the database accepts its
   * impression under the campaign's budget (ADS-014). A refused campaign
   * gives its slot to the next.
   */
  private async promoted(
    manager: EntityManager,
    criteria: SearchCriteria,
    localities: readonly string[] | null,
    keys: readonly SortKey[],
    limit: number,
    viewer: Viewer | null,
  ): Promise<Row[]> {
    // SEA-022: the cap in force now (ADM-028).
    const cap = await this.settings.wholeNumber('search.promoted_max_percent', manager);
    const slots = Math.floor((limit * cap) / 100);
    if (slots === 0) {
      return [];
    }
    const now = this.clock.now();
    const live = await SearchTables.promotions.find(manager, PUBLIC, {
      where: { endedAt: IsNull(), startsAt: LessThanOrEqual(now), endsAt: MoreThan(now) },
    });
    const houseIds = [...new Set(live.map((promotion) => promotion.listingId))];
    const house =
      houseIds.length > 0
        ? await this.rows(manager, criteria, localities, keys, null, slots, houseIds)
        : [];
    const wanted = slots - house.length;
    if (wanted <= 0 || !this.advertising.servesTo(viewer)) {
      return house;
    }
    const shown = new Set(house.map((row) => row.document.listingId));
    const candidates = (
      await this.advertising.candidates(AdPlacement.SearchResult, now, localities)
    ).filter((candidate) => !shown.has(candidate.listingId));
    if (candidates.length === 0) {
      return house;
    }
    const listingIds = [...new Set(candidates.map((candidate) => candidate.listingId))];
    const matching = await this.rows(
      manager,
      criteria,
      localities,
      keys,
      null,
      listingIds.length,
      listingIds,
    );
    const visible = await this.listings.publicAmong(
      manager,
      matching.map((row) => row.document.listingId),
    );
    const rank = new Map(
      matching
        .filter((row) => visible.has(row.document.listingId))
        .map((row, index) => [row.document.listingId, index]),
    );
    // Stable: a listing's campaigns keep the order delivery gave them.
    const ordered = candidates
      .filter((candidate) => rank.has(candidate.listingId))
      .sort((a, b) => rank.get(a.listingId)! - rank.get(b.listingId)!);
    const served = await this.advertising.serve(AdPlacement.SearchResult, ordered, viewer, wanted);
    const rowOf = new Map(matching.map((row) => [row.document.listingId, row]));
    return [
      ...house,
      ...served.map((promotion) => ({
        ...rowOf.get(promotion.listingId)!,
        clickToken: promotion.clickToken,
      })),
    ];
  }
}
