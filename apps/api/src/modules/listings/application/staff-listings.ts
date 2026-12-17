import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ListingStatus,
  PlatformRole,
  isUuid,
  type CursorPage,
  type ListingsQuery,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { countByValue, waitingSince, type WaitingFigures } from '@/common/database/figures';
import { containing } from '@/common/database/text-match';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';

/** Kept in step with `listing_directory.read`. */
const READERS = [PlatformRole.Administrator, PlatformRole.SupportAgent];

export interface StaffListing {
  readonly listing: ListingEntity;
  readonly organizationName: string | null;
}

/** `GET /admin/listings`. Every listing in any state, newest first. */
@Injectable()
export class StaffListings {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly organizations: OrganizationQueries,
  ) {}

  async list(subject: UserSubject, query: ListingsQuery): Promise<CursorPage<StaffListing>> {
    this.authorization.ensure(subject, Action.ListingDirectoryRead, { type: 'platform_setting' });
    const manager = this.dataSource.manager;
    const everywhere = OrganizationScope.platformWide(subject, READERS);
    const builder = ListingTables.listings.createQueryBuilder(
      manager,
      query.organizationId === undefined ? everywhere : everywhere.narrowTo(query.organizationId),
      'listing',
    );
    if (query.query !== undefined) {
      if (isUuid(query.query)) {
        builder.andWhere('listing.id = :id', { id: query.query });
      } else {
        builder.andWhere('listing.title ILIKE :text', { text: containing(query.query) });
      }
    }
    if (query.status !== undefined) {
      builder.andWhere('listing.status = :status', { status: query.status });
    }
    if (query.intent !== undefined) {
      builder.andWhere('listing.intent = :intent', { intent: query.intent });
    }
    const rows = await keysetPage(builder, 'listing', 'createdAt', query).getMany();
    const names = await this.organizations.displayNamesOf(
      manager,
      rows.map((row) => row.organizationId),
    );
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.createdAt, id: row.id }),
      (listing) => ({ listing, organizationName: names.get(listing.organizationId) ?? null }),
    );
  }

  /** Listings by status, and the published ones by intent. The overview authorizes its caller. */
  async figures(manager: EntityManager): Promise<{
    readonly byStatus: ReadonlyMap<string, number>;
    readonly publishedByIntent: ReadonlyMap<string, number>;
    readonly reviews: WaitingFigures;
  }> {
    const scope = OrganizationScope.forSystem('staff-overview');
    return {
      byStatus: await countByValue(
        ListingTables.listings.createQueryBuilder(manager, scope, 'listing'),
        'listing',
        'status',
      ),
      publishedByIntent: await countByValue(
        ListingTables.listings
          .createQueryBuilder(manager, scope, 'listing')
          .andWhere('listing.status = :published', { published: ListingStatus.Published }),
        'listing',
        'intent',
      ),
      reviews: await waitingSince(
        ListingTables.reviews
          .createQueryBuilder(manager, scope, 'review')
          .andWhere('review.status = :pending', { pending: 'pending' }),
        'review',
        'requestedAt',
      ),
    };
  }
}
