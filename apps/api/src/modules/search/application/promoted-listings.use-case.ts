import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AD_HOMEPAGE_FEATURE_MAX,
  AD_LOCALITY_FEATURE_MAX,
  AdPlacement,
  SearchPlacement,
  type PromotedListingsPage,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { validationFailed } from '@/common/errors/app-error';
import { AdDelivery, type Viewer } from '@/modules/advertising/public';
import { OrganizationScope } from '@/modules/authorization/public';
import { ListingDirectory } from '@/modules/listings/public';
import { SearchTables } from '../infrastructure/search-tables';
import { presentSearchResult } from './search-listings.use-case';

const PUBLIC = OrganizationScope.forSystem('search-index');

/** The feature slots served here; search results serve their own. */
export type FeaturePlacement =
  typeof AdPlacement.HomepageFeature | typeof AdPlacement.LocalityFeature;

export const FEATURE_MAXIMUM: Readonly<Record<FeaturePlacement, number>> = {
  [AdPlacement.HomepageFeature]: AD_HOMEPAGE_FEATURE_MAX,
  [AdPlacement.LocalityFeature]: AD_LOCALITY_FEATURE_MAX,
};

/**
 * `GET /promoted-listings`. ADS-009, ADS-012, ADS-013: a feature slot's
 * promoted listings, at most its stated maximum, each labelled `promoted`
 * as a search result is, with the token that counts a click. Only for a
 * person (ADS-015); only listings public now; only campaigns whose
 * impression the database accepts under their budget (ADS-014).
 */
@Injectable()
export class PromotedListingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly listings: ListingDirectory,
    private readonly advertising: AdDelivery,
  ) {}

  async execute(
    placement: FeaturePlacement,
    locality: string | null,
    viewer: Viewer | null,
  ): Promise<PromotedListingsPage> {
    if ((placement === AdPlacement.LocalityFeature) !== (locality !== null)) {
      throw validationFailed([
        {
          field: 'locality',
          rule: 'placementLocality',
          message: 'locality is required for locality_feature, and refused for homepage_feature',
        },
      ]);
    }
    const limit = FEATURE_MAXIMUM[placement];
    const page = (items: PromotedListingsPage['items']): PromotedListingsPage => ({
      items,
      pageInfo: { nextCursor: null, hasNextPage: false, limit },
    });
    if (!this.advertising.servesTo(viewer)) {
      return page([]);
    }
    const manager = this.dataSource.manager;
    const candidates = await this.advertising.candidates(
      placement,
      this.clock.now(),
      locality === null ? null : [locality],
    );
    if (candidates.length === 0) {
      return page([]);
    }
    const documents = await SearchTables.documents.find(manager, PUBLIC, {
      where: { listingId: In([...new Set(candidates.map((candidate) => candidate.listingId))]) },
    });
    const visible = await this.listings.publicAmong(
      manager,
      documents.map((document) => document.listingId),
    );
    const documentOf = new Map(
      documents
        .filter((document) => visible.has(document.listingId))
        .map((document) => [document.listingId, document]),
    );
    const served = await this.advertising.serve(
      placement,
      candidates.filter((candidate) => documentOf.has(candidate.listingId)),
      viewer,
      limit,
    );
    const covers = await this.listings.coverPhotosOf(
      manager,
      served.map((promotion) => promotion.listingId),
    );
    return page(
      served.map((promotion) =>
        presentSearchResult(
          documentOf.get(promotion.listingId)!,
          SearchPlacement.Promoted,
          null,
          promotion.clickToken,
          { coverPhotoUrl: covers.get(promotion.listingId) ?? null },
        ),
      ),
    );
  }
}
