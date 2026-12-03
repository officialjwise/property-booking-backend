import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  ListingReviewOutcome,
  ListingReviewStatus,
  ListingStatus,
  OrganizationNoticeKind,
  PlatformRole,
  type CursorPage,
  type CursorPageQuery,
  type DecideListingReviewRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound, validationFailed } from '@/common/errors/app-error';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import { claimLapsesAt, claimableBy, holdsClaim } from '@/common/queues/work-claims';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationNoticeWriter } from '@/modules/organizations/public';
import { PropertyDirectory, type PropertyFacts } from '@/modules/properties/public';
import type { ListingEntity, ListingReviewEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';

/** A review, with what is to be reviewed beside it. */
export interface ReviewRecord {
  readonly review: ListingReviewEntity;
  readonly listing: ListingEntity;
  readonly property: PropertyFacts | null;
}

function moderatorScope(subject: UserSubject): OrganizationScope {
  return OrganizationScope.platformWide(subject, [PlatformRole.Moderator]);
}

/**
 * `GET /listing-reviews`. Moderators: the listings waiting for review, oldest
 * first, each with what is to be reviewed. ADM-006.
 */
@Injectable()
export class ListingReviewQueueUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(subject: UserSubject, query: CursorPageQuery): Promise<CursorPage<ReviewRecord>> {
    this.authorization.ensure(subject, Action.ListingReviewQueueRead, {
      type: 'work_queue',
      queue: 'listing_review',
    });
    const manager = this.dataSource.manager;
    const scope = moderatorScope(subject);
    const rows = await keysetPage(
      ListingTables.reviews
        .createQueryBuilder(manager, scope, 'review')
        .andWhere('review.status = :pending', { pending: ListingReviewStatus.Pending }),
      'review',
      'requestedAt',
      query,
      'ASC',
    ).getMany();
    const limit = pageLimit(query);
    const shown = rows.slice(0, limit);
    const listings = shown.length
      ? await ListingTables.listings.find(manager, scope, {
          where: { id: In(shown.map((review) => review.listingId)) },
        })
      : [];
    const facts = new Map<string, PropertyFacts | null>();
    for (const listing of listings) {
      if (!facts.has(listing.propertyId)) {
        facts.set(listing.propertyId, await this.properties.describe(manager, listing.propertyId));
      }
    }
    return toCursorPage(
      rows,
      limit,
      (row) => ({ at: row.requestedAt, id: row.id }),
      (review) => {
        const listing = listings.find((candidate) => candidate.id === review.listingId)!;
        return { review, listing, property: facts.get(listing.propertyId) ?? null };
      },
    );
  }
}

/** `POST /listing-reviews/{reviewId}/claims`. ADM-007, ADM-008: exclusive while it lasts. */
@Injectable()
export class ClaimListingReviewUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(subject: UserSubject, reviewId: string): Promise<ReviewRecord> {
    const scope = moderatorScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const review = await ListingTables.reviews.findOne(manager, scope, { id: reviewId });
      if (!review) {
        throw notFound('Review');
      }
      this.authorization.ensure(subject, Action.ListingReviewClaim, {
        type: 'listing_review',
        organizationId: review.organizationId,
      });
      if (review.status !== ListingReviewStatus.Pending) {
        throw new AppError(ErrorCode.CONFLICT, 'Only a pending review can be claimed.');
      }
      const now = this.clock.now();
      const claimedUntil = claimLapsesAt(now);
      const claimed = await ListingTables.reviews.update(
        manager,
        scope,
        claimableBy<ListingReviewEntity>(
          { id: reviewId, status: ListingReviewStatus.Pending },
          subject.userId,
          now,
        ),
        { claimedBy: subject.userId, claimedUntil },
      );
      if (claimed === 0) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Another moderator holds this review.');
      }
      await this.audit.record(
        {
          action: AuditAction.ListingReviewClaimed,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: review.organizationId,
          targetType: 'listing_review',
          targetId: review.id,
          metadata: { claimedUntil: claimedUntil.toISOString() },
        },
        manager,
      );
      const listing = await ListingTables.listings.findOne(manager, scope, {
        id: review.listingId,
      });
      return {
        review: { ...review, claimedBy: subject.userId, claimedUntil },
        listing: listing!,
        property: await this.properties.describe(manager, listing!.propertyId),
      };
    });
  }
}

/** `DELETE /listing-reviews/{reviewId}/claims/current`. ADM-009: back to the queue. */
@Injectable()
export class ReleaseListingReviewUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
  ) {}

  async execute(subject: UserSubject, reviewId: string): Promise<void> {
    const scope = moderatorScope(subject);
    await this.dataSource.transaction(async (manager) => {
      const review = await ListingTables.reviews.findOne(manager, scope, { id: reviewId });
      if (!review) {
        throw notFound('Review');
      }
      this.authorization.ensure(subject, Action.ListingReviewClaim, {
        type: 'listing_review',
        organizationId: review.organizationId,
      });
      if (!holdsClaim(review, subject.userId, this.clock.now())) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'You do not hold this review.');
      }
      await ListingTables.reviews.update(
        manager,
        scope,
        { id: reviewId, claimedBy: subject.userId },
        { claimedBy: null, claimedUntil: null },
      );
      await this.audit.record(
        {
          action: AuditAction.ListingReviewReleased,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: review.organizationId,
          targetType: 'listing_review',
          targetId: review.id,
        },
        manager,
      );
    });
  }
}

/**
 * `POST /listing-reviews/{reviewId}/decisions`. By the moderator holding the
 * claim (ADM-010). An approval records the version as approved, which is
 * the gate's condition 7, and returns a listing in review to `submitted`,
 * ready for the gate. A rejection returns it to `draft` with the reason,
 * which the organization is told.
 */
@Injectable()
export class DecideListingReviewUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly notices: OrganizationNoticeWriter,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    reviewId: string,
    request: DecideListingReviewRequest,
  ): Promise<ReviewRecord> {
    if (request.outcome === ListingReviewOutcome.Rejected && !request.reason?.trim()) {
      throw validationFailed([
        { field: 'reason', rule: 'required', message: 'a rejection needs a reason' },
      ]);
    }
    const scope = moderatorScope(subject);
    return this.dataSource.transaction(async (manager) => {
      const review = await ListingTables.reviews.findOne(
        manager,
        scope,
        { id: reviewId },
        { lock: 'pessimistic_write' },
      );
      if (!review) {
        throw notFound('Review');
      }
      this.authorization.ensure(subject, Action.ListingReviewDecide, {
        type: 'listing_review',
        organizationId: review.organizationId,
      });
      const now = this.clock.now();
      if (review.status !== ListingReviewStatus.Pending) {
        throw new AppError(ErrorCode.CONFLICT, 'This review is no longer pending.');
      }
      if (!holdsClaim(review, subject.userId, now)) {
        throw new AppError(ErrorCode.QUEUE_ITEM_CLAIMED, 'Claim the review before deciding it.');
      }
      const listing = await ListingTables.listings.findOne(
        manager,
        scope,
        { id: review.listingId },
        { lock: 'pessimistic_write' },
      );
      if (!listing) {
        throw notFound('Review');
      }
      if (listing.contentVersion !== review.contentVersion) {
        await ListingTables.reviews.update(
          manager,
          scope,
          { id: review.id },
          { status: ListingReviewStatus.Superseded, claimedBy: null, claimedUntil: null },
        );
        throw new AppError(
          ErrorCode.CONFLICT,
          'The listing changed since this review was requested; its newer version is reviewed instead.',
        );
      }
      const approved = request.outcome === ListingReviewOutcome.Approved;
      const reason = approved ? (request.reason?.trim() ?? null) : request.reason!.trim();
      await ListingTables.reviews.update(
        manager,
        scope,
        { id: review.id },
        {
          status: approved ? ListingReviewStatus.Approved : ListingReviewStatus.Rejected,
          reason,
          decidedBy: subject.userId,
          decidedAt: now,
          claimedBy: null,
          claimedUntil: null,
        },
      );
      const inReview = listing.status === ListingStatus.InReview;
      await ListingTables.listings.update(
        manager,
        scope,
        { id: listing.id },
        approved
          ? {
              approvedVersion: listing.contentVersion,
              updatedAt: now,
              ...(inReview ? { status: ListingStatus.Submitted } : {}),
            }
          : { updatedAt: now, ...(inReview ? { status: ListingStatus.Draft } : {}) },
      );
      await this.notices.record(manager, {
        organizationId: listing.organizationId,
        kind: OrganizationNoticeKind.ListingReviewDecided,
        reason: approved
          ? 'A moderator approved the listing. It can now be published.'
          : `A moderator rejected the listing: ${reason}`,
        reference: { type: 'listing', id: listing.id },
        details: { outcome: request.outcome, contentVersion: review.contentVersion },
        sourceEventId: review.id,
      });
      await this.audit.record(
        {
          action: AuditAction.ListingReviewDecided,
          actorType: 'user',
          actorId: subject.userId,
          actorRole: PlatformRole.Moderator,
          organizationId: listing.organizationId,
          targetType: 'listing_review',
          targetId: review.id,
          metadata: { outcome: request.outcome, listingId: listing.id },
        },
        manager,
      );
      const decided = await ListingTables.reviews.findOne(manager, scope, { id: review.id });
      const fresh = await ListingTables.listings.findOne(manager, scope, { id: listing.id });
      return {
        review: decided!,
        listing: fresh!,
        property: await this.properties.describe(manager, listing.propertyId),
      };
    });
  }
}
