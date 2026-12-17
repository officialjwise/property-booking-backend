import { Inject, Injectable } from '@nestjs/common';
import {
  ListingStatus,
  ModeratedContentType,
  OrganizationStatus,
  type CursorPageQuery,
  type ListingIntent,
} from '@officialjwise/property-booking-contracts';
import { In, LessThanOrEqual, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { keysetPage } from '@/common/pagination/cursor';
import { OrganizationScope, type UserSubject } from '@/modules/authorization/public';
import { ModerationQueries } from '@/modules/moderation/public';
import { OrganizationQueries } from '@/modules/organizations/public';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';
import { ListingConditionProviders } from './publication-conditions';

/** What another module may know of a listing. */
export interface ListingFacts {
  readonly id: string;
  readonly organizationId: string;
  readonly propertyId: string;
  readonly unitId: string | null;
  readonly intent: ListingIntent;
  readonly status: ListingStatus;
  readonly title: string;
  /** The revision in force: what an enquiry was about (LEAD-003). */
  readonly contentVersion: number;
  /** The member whose licence the current publication relies on. */
  readonly agentUserId: string | null;
  /** The currency the listing is priced in, if it has a price: what its listing fee is invoiced in. */
  readonly priceCurrency: string | null;
}

function factsOf(listing: ListingEntity): ListingFacts {
  return {
    id: listing.id,
    organizationId: listing.organizationId,
    propertyId: listing.propertyId,
    unitId: listing.unitId,
    intent: listing.intent,
    status: listing.status,
    title: listing.title,
    contentVersion: listing.contentVersion,
    agentUserId: listing.agentUserId,
    priceCurrency: listing.priceCurrency,
  };
}

/**
 * Listings as other modules see them: media attaches to one, and serves only
 * while it is public.
 */
@Injectable()
export class ListingDirectory {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly organizations: OrganizationQueries,
    private readonly moderation: ModerationQueries,
    private readonly conditions: ListingConditionProviders,
  ) {}

  /** A listing the subject's memberships reach, locked for the caller's transaction. */
  async lockForSubject(
    manager: EntityManager,
    subject: UserSubject,
    listingId: string,
  ): Promise<ListingFacts | null> {
    const listing = await ListingTables.listings.findOne(
      manager,
      OrganizationScope.ofSubject(subject),
      { id: listingId },
      { lock: 'pessimistic_write' },
    );
    return listing ? factsOf(listing) : null;
  }

  /** A listing by id, for a reaction or a public read. */
  async facts(manager: EntityManager, listingId: string): Promise<ListingFacts | null> {
    const listing = await ListingTables.listings.findOne(
      manager,
      OrganizationScope.forSystem('catalogue-presentation'),
      { id: listingId },
    );
    return listing ? factsOf(listing) : null;
  }

  /**
   * The mandate the listing was published under at `at`: its latest pass of
   * the publish gate at or before that instant. Null when that pass rested
   * on ownership, or there was none. Commission is settled on it (PAY-038).
   */
  async mandateAt(manager: EntityManager, listingId: string, at: Date): Promise<string | null> {
    const listing = await this.facts(manager, listingId);
    if (!listing) {
      return null;
    }
    const [publication] = await ListingTables.publications.find(
      manager,
      OrganizationScope.forSystem('event-reaction', [listing.organizationId]),
      {
        where: { listingId, publishedAt: LessThanOrEqual(at) },
        order: { publishedAt: 'DESC', id: 'DESC' },
        take: 1,
      },
    );
    return publication?.mandateId ?? null;
  }

  /** Titles by listing id, for naming a listing in a conversation or a lead. */
  async titlesOf(
    manager: EntityManager,
    listingIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    if (listingIds.length === 0) {
      return new Map();
    }
    const listings = await ListingTables.listings.find(
      manager,
      OrganizationScope.forSystem('catalogue-presentation'),
      { where: { id: In([...new Set(listingIds)]) } },
    );
    return new Map(listings.map((listing) => [listing.id, listing.title]));
  }

  /**
   * The photograph each listing is shown by, by listing id: its first
   * approved one. A listing without one is absent. Whether the listings are
   * public is the caller's to have asked.
   */
  coverPhotosOf(
    manager: EntityManager,
    listingIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    return this.conditions.coverPhotos(manager, listingIds);
  }

  /**
   * One page of the organization's published listings, newest publication
   * first, with one row more than the page so the caller can tell whether
   * another follows. Whether each is public at this instant is left to
   * `PublishedListingReader.read`, so a storefront shows a listing exactly
   * when the public read would, at the precision its policy allows
   * (ADS-001, PROP-035).
   */
  async publishedPageOf(
    manager: EntityManager,
    organizationId: string,
    query: CursorPageQuery,
  ): Promise<ReadonlyArray<{ readonly id: string; readonly publishedAt: Date }>> {
    const builder = ListingTables.listings
      .createQueryBuilder(
        manager,
        OrganizationScope.forSystem('public-read', [organizationId]),
        'listing',
      )
      .andWhere('listing.status = :pmtpPublished', { pmtpPublished: ListingStatus.Published });
    const rows = await keysetPage(builder, 'listing', 'publishedAt', query).getMany();
    return rows.flatMap((row) =>
      row.publishedAt ? [{ id: row.id, publishedAt: row.publishedAt }] : [],
    );
  }

  /**
   * One page of published listings across every organization, in id order
   * after `afterId`, for the partner feed's sync (PRT-011). Whether each is
   * public at this instant is `isPublic`'s, asked by the caller.
   */
  async publishedAfter(
    manager: EntityManager,
    afterId: string | null,
    limit: number,
  ): Promise<ReadonlyArray<{ readonly id: string }>> {
    const builder = ListingTables.listings
      .createQueryBuilder(manager, OrganizationScope.forSystem('partner-feed'), 'listing')
      .select(['listing.id'])
      .andWhere('listing.status = :pmtpPublished', { pmtpPublished: ListingStatus.Published });
    if (afterId !== null) {
      builder.andWhere('listing.id > :pmtpAfter', { pmtpAfter: afterId });
    }
    const rows = await builder.orderBy('listing.id', 'ASC').limit(limit).getMany();
    return rows.map((row) => ({ id: row.id }));
  }

  /**
   * Whether anyone may see the listing right now: published, its
   * organization active, not taken down, and in standing for its listing
   * fee. Read at the moment of asking, so a suspension, a takedown or a
   * period ending unpaid hides it at once, before any reaction or job has
   * run (INV-D4, TRU-029, INV-D8).
   */
  async isPublic(manager: EntityManager, listingId: string): Promise<boolean> {
    const listing = await this.facts(manager, listingId);
    if (!listing || listing.status !== ListingStatus.Published) {
      return false;
    }
    const standing = await this.organizations.standingOf(manager, listing.organizationId);
    if (standing?.status !== OrganizationStatus.Active) {
      return false;
    }
    if (await this.moderation.isTakenDown(manager, ModeratedContentType.Listing, listing.id)) {
      return false;
    }
    return (await this.conditions.inFeeStanding(manager, [listing.id], this.clock.now())).has(
      listing.id,
    );
  }

  /**
   * Which of `listingIds` anyone may see right now, by the same test as
   * `isPublic`, in four queries however many are asked about: for a
   * surface serving a page of listings from a copy that may trail by the
   * outbox's delivery time (search, SEA-025).
   */
  async publicAmong(
    manager: EntityManager,
    listingIds: readonly string[],
  ): Promise<ReadonlySet<string>> {
    if (listingIds.length === 0) {
      return new Set();
    }
    const published = await ListingTables.listings.find(
      manager,
      OrganizationScope.forSystem('catalogue-presentation'),
      { where: { id: In([...listingIds]), status: ListingStatus.Published } },
    );
    const standing = new Map<string, boolean>();
    for (const organizationId of new Set(published.map((listing) => listing.organizationId))) {
      const found = await this.organizations.standingOf(manager, organizationId);
      standing.set(organizationId, found?.status === OrganizationStatus.Active);
    }
    const takenDown = await this.moderation.takenDownAmong(
      manager,
      ModeratedContentType.Listing,
      published.map((listing) => listing.id),
    );
    const visible = published
      .filter((listing) => standing.get(listing.organizationId) === true)
      .filter((listing) => !takenDown.has(listing.id))
      .map((listing) => listing.id);
    return this.conditions.inFeeStanding(manager, visible, this.clock.now());
  }
}
