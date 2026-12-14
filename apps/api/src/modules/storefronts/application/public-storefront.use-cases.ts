import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  VerificationSubjectType,
  type CursorPage,
  type CursorPageQuery,
  type PublicListing,
  type VerificationSummary,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { notFound } from '@/common/errors/app-error';
import { encodeCursor, pageLimit } from '@/common/pagination/cursor';
import { OrganizationScope } from '@/modules/authorization/public';
import { ProfileImageFiles } from '@/modules/identity/public';
import { ListingDirectory, PublishedListingReader } from '@/modules/listings/public';
import type { AgentProfileRecord, OrganizationStanding } from '@/modules/organizations/public';
import { VerificationQueries } from '@/modules/verification/public';
import type { StorefrontRevisionEntity } from '../infrastructure/storefront.entities';
import { StorefrontTables } from '../infrastructure/storefront-tables';
import { serve, type ServedImage } from './storefront-assets.use-cases';
import { StorefrontVisibility, holderOf } from './storefront-visibility';

/** What the public may see of a storefront, read at one instant. */
export interface PublicStorefrontRecord {
  readonly slug: string;
  readonly organizationId: string;
  readonly standing: OrganizationStanding;
  readonly content: StorefrontRevisionEntity;
  readonly trustSignals: readonly VerificationSummary[];
  readonly licenceRequired: boolean;
  readonly licences: readonly AgentProfileRecord[];
}

/** The verifications shown publicly as trust signals: what the organization is, as on its public profile. */
const SHOWN_PUBLICLY = [VerificationSubjectType.OrganizationLegal] as const;

/**
 * The storefront at `slug` if it is public at `at`, or null. One function,
 * so the page, its listings and its images cannot disagree about whether it
 * exists.
 */
async function liveStorefront(
  manager: EntityManager,
  visibility: StorefrontVisibility,
  verification: VerificationQueries,
  slug: string,
  at: Date,
): Promise<PublicStorefrontRecord | null> {
  const organizationId = await holderOf(manager, slug);
  if (organizationId === null) {
    return null;
  }
  const evaluated = await visibility.evaluate(manager, organizationId, at);
  if (evaluated.unmet.length > 0 || !evaluated.standing || !evaluated.approved) {
    return null;
  }
  const trustSignals: VerificationSummary[] = [];
  for (const subjectType of SHOWN_PUBLICLY) {
    const current = await verification.currentApprovalOf(manager, subjectType, organizationId, at);
    if (current) {
      trustSignals.push(current);
    }
  }
  return {
    slug,
    organizationId,
    standing: evaluated.standing,
    content: evaluated.approved,
    trustSignals,
    licenceRequired: evaluated.licenceRequired,
    licences: evaluated.licences,
  };
}

/**
 * `GET /storefronts/{slug}`. Public. ADS-001 to ADS-004. `404` unless the
 * storefront is public at this instant: its organization active and
 * legally verified now (the publish gate's conditions), its content
 * approved, a licence to show where the market requires one, and its
 * profile not taken down. Everything shown comes from an allowlist in the
 * presenter.
 */
@Injectable()
export class GetPublicStorefrontUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly visibility: StorefrontVisibility,
    private readonly verification: VerificationQueries,
  ) {}

  async execute(slug: string): Promise<PublicStorefrontRecord> {
    const live = await liveStorefront(
      this.dataSource.manager,
      this.visibility,
      this.verification,
      slug,
      this.clock.now(),
    );
    if (!live) {
      throw notFound('Storefront');
    }
    return live;
  }
}

/**
 * `GET /storefronts/{slug}/listings`. Public. The organization's published
 * listings, newest first, each read by the published-listing read itself:
 * shown only while it is public, at the precision its address policy
 * allows, never with a title reference or evidence (PROP-035, INV-D7). A
 * page may hold fewer items than its limit, when listings in it are not
 * public now; follow `nextCursor` until it is null.
 */
@Injectable()
export class ListStorefrontListingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly visibility: StorefrontVisibility,
    private readonly verification: VerificationQueries,
    private readonly directory: ListingDirectory,
    private readonly reader: PublishedListingReader,
  ) {}

  async execute(slug: string, query: CursorPageQuery): Promise<CursorPage<PublicListing>> {
    const manager = this.dataSource.manager;
    const live = await liveStorefront(
      manager,
      this.visibility,
      this.verification,
      slug,
      this.clock.now(),
    );
    if (!live) {
      throw notFound('Storefront');
    }
    const limit = pageLimit(query);
    const candidates = await this.directory.publishedPageOf(manager, live.organizationId, query);
    const hasNextPage = candidates.length > limit;
    const page = candidates.slice(0, limit);
    const items: PublicListing[] = [];
    for (const candidate of page) {
      const listing = await this.reader.read(manager, candidate.id);
      if (listing) {
        items.push(listing);
      }
    }
    const last = page[page.length - 1];
    return {
      items,
      pageInfo: {
        nextCursor:
          hasNextPage && last ? encodeCursor({ at: last.publishedAt, id: last.id }) : null,
        hasNextPage,
        limit,
      },
    };
  }
}

/**
 * `GET /storefronts/{slug}/assets/{assetId}`. Public. Only an image the
 * approved content of a public storefront shows: never one waiting for
 * review, rejected or replaced.
 */
@Injectable()
export class ServePublicStorefrontAssetUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly visibility: StorefrontVisibility,
    private readonly verification: VerificationQueries,
    private readonly files: ProfileImageFiles,
  ) {}

  async execute(slug: string, assetId: string): Promise<ServedImage> {
    const manager = this.dataSource.manager;
    const live = await liveStorefront(
      manager,
      this.visibility,
      this.verification,
      slug,
      this.clock.now(),
    );
    if (!live || ![live.content.logoAssetId, live.content.bannerAssetId].includes(assetId)) {
      throw notFound('Asset');
    }
    const asset = await StorefrontTables.assets.findOne(
      manager,
      OrganizationScope.forSystem('public-read', [live.organizationId]),
      { id: assetId },
    );
    return serve(this.files, asset);
  }
}
