import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import {
  AuditAction,
  ErrorCode,
  ListingReviewStatus,
  ListingStatus,
  OrganizationNoticeKind,
  PlatformRole,
  asCurrencyCode,
  type ListingIntent,
  type ListingPrice,
  type ListingWithdrawalCause,
} from '@officialjwise/property-booking-contracts';
import type { EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import { OrganizationScope, type UserSubject } from '@/modules/authorization/public';
import { OrganizationNoticeWriter } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { canTransition } from '../domain/listing-rules';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';

/** Staff who read any organization's listings. Kept in step with `catalogue.policies.ts`. */
export const LISTING_STAFF_READERS = [
  PlatformRole.Administrator,
  PlatformRole.SupportAgent,
] as const;

export const LISTING_AGGREGATE = 'listing';

/**
 * What the listings module tells the rest of the system. A listing entering
 * or leaving publication is what search (phase 4) and partner feeds (phase 8)
 * follow; the payload carries identifiers and statuses only.
 */
export const ListingEvent = {
  /** `ListingPublicationPayload`. */
  Published: 'listing.published',
  /** `ListingPublicationPayload`: paused, withdrawn, expired, completed or under review. */
  Unpublished: 'listing.unpublished',
  /**
   * `ListingRevisedPayload`: a published listing's content changed and it
   * stayed published, or its property's address moved under it. What holds
   * a copy of the listing reads it again.
   */
  Revised: 'listing.revised',
} as const;

export interface ListingRevisedPayload {
  readonly listingId: string;
  readonly organizationId: string;
  readonly contentVersion: number;
  readonly changed: readonly string[];
  readonly at: string;
}

export interface ListingPublicationPayload {
  readonly listingId: string;
  readonly organizationId: string;
  readonly propertyId: string;
  readonly status: ListingStatus;
  readonly at: string;
}

/** Locks a listing the subject's memberships reach, or null. */
export function lockListing(
  manager: EntityManager,
  subject: UserSubject,
  listingId: string,
): Promise<ListingEntity | null> {
  return ListingTables.listings.findOne(
    manager,
    OrganizationScope.ofSubject(subject),
    { id: listingId },
    { lock: 'pessimistic_write' },
  );
}

export function priceOf(listing: ListingEntity): ListingPrice | null {
  if (
    listing.priceAmountMinor === null ||
    listing.priceCurrency === null ||
    listing.priceBasis === null
  ) {
    return null;
  }
  return {
    amount: {
      amountMinor: Number(listing.priceAmountMinor),
      currency: asCurrencyCode(listing.priceCurrency),
    },
    basis: listing.priceBasis,
  };
}

export function priceColumns(
  price: ListingPrice | null,
): Pick<ListingEntity, 'priceAmountMinor' | 'priceCurrency' | 'priceBasis'> {
  return price === null
    ? { priceAmountMinor: null, priceCurrency: null, priceBasis: null }
    : {
        priceAmountMinor: String(price.amount.amountMinor),
        priceCurrency: price.amount.currency,
        priceBasis: price.basis,
      };
}

/** Refuses a transition the lifecycle does not permit. PROP-013. */
export function assertTransition(from: ListingStatus, to: ListingStatus): void {
  if (!canTransition(from, to)) {
    throw new AppError(
      ErrorCode.LISTING_STATE_INVALID,
      `A listing that is ${from.replace(/_/g, ' ')} cannot become ${to.replace(/_/g, ' ')}.`,
    );
  }
}

export interface WithdrawalInput {
  readonly cause: ListingWithdrawalCause;
  readonly reason: string;
  /** Null when the system acts on an event. */
  readonly actorId: string | null;
  /** The outbox event being handled, or a fresh id for a direct action. */
  readonly sourceEventId: string;
}

/**
 * The lifecycle moves several callers share: withdrawing a listing, and
 * asking for a review of its current version. Each records its reason, tells
 * the organization, and leaves an audit entry, inside the caller's
 * transaction.
 */
@Injectable()
export class ListingLifecycle {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly notices: OrganizationNoticeWriter,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
  ) {}

  /** Whether publication of this intent waits for a moderator. Gate condition 7. */
  reviewRequired(intent: ListingIntent): boolean {
    return this.config.catalogue.reviewRequiredIntents.includes(intent);
  }

  /**
   * Takes a published or paused listing out of publication, with the cause
   * and reason recorded and the organization told (PROP-022). Anything else
   * is left alone: returns whether it acted. The content stays, so the
   * listing can be restored through the gate without re-entering it
   * (PROP-023).
   */
  async withdraw(
    manager: EntityManager,
    listing: ListingEntity,
    input: WithdrawalInput,
  ): Promise<boolean> {
    if (listing.status !== ListingStatus.Published && listing.status !== ListingStatus.Paused) {
      return false;
    }
    const now = this.clock.now();
    const scope = OrganizationScope.forSystem('event-reaction', [listing.organizationId]);
    const changed = await ListingTables.listings.update(
      manager,
      scope,
      { id: listing.id, status: listing.status },
      {
        status: ListingStatus.Withdrawn,
        withdrawnAt: now,
        withdrawalCause: input.cause,
        withdrawalReason: input.reason,
        updatedAt: now,
      },
    );
    if (changed === 0) {
      return false; // someone else moved it first
    }
    await this.notices.record(manager, {
      organizationId: listing.organizationId,
      kind: OrganizationNoticeKind.ListingWithdrawn,
      reason: input.reason,
      reference: { type: 'listing', id: listing.id },
      details: { cause: input.cause, status: ListingStatus.Withdrawn },
      sourceEventId: input.sourceEventId,
    });
    await this.audit.record(
      {
        action: AuditAction.ListingWithdrawn,
        actorType: input.actorId ? 'user' : 'system',
        actorId: input.actorId,
        organizationId: listing.organizationId,
        targetType: 'listing',
        targetId: listing.id,
        metadata: { cause: input.cause, from: listing.status },
      },
      manager,
    );
    await this.unpublished(manager, listing, ListingStatus.Withdrawn, now);
    return true;
  }

  /**
   * Withdraws a published listing known only by id, for a module that holds
   * no listing of its own: the fee module's lapse job (FEE-011). Locks the
   * row, asks `stillDue` under that lock, and withdraws only if it says so.
   * The lock is `FOR NO KEY UPDATE`: it shuts out every other change to the
   * listing, but not a renewal payment's insert of a period that cites it,
   * so the database's own check at the write decides a lapse that races a
   * renewal (`listings_fee_lapse_only_when_unpaid`).
   */
  async withdrawPublished(
    manager: EntityManager,
    listingId: string,
    input: WithdrawalInput,
    stillDue: (manager: EntityManager) => Promise<boolean>,
  ): Promise<boolean> {
    const listing = await ListingTables.listings.findOne(
      manager,
      OrganizationScope.forSystem('scheduled-sweep'),
      { id: listingId, status: ListingStatus.Published },
      { lock: 'for_no_key_update' },
    );
    if (!listing || !(await stillDue(manager))) {
      return false;
    }
    return this.withdraw(manager, listing, input);
  }

  /** Tells search and feeds a listing is no longer public. */
  async unpublished(
    manager: EntityManager,
    listing: ListingEntity,
    status: ListingStatus,
    at: Date,
  ): Promise<void> {
    const payload: ListingPublicationPayload = {
      listingId: listing.id,
      organizationId: listing.organizationId,
      propertyId: listing.propertyId,
      status,
      at: at.toISOString(),
    };
    await this.outbox.publish(
      {
        aggregateType: LISTING_AGGREGATE,
        aggregateId: listing.id,
        eventType: ListingEvent.Unpublished,
        payload: { ...payload },
      },
      manager,
    );
  }

  /**
   * Opens a review of the listing's current version, replacing any review
   * still pending for an older one (PROP-015, gate condition 7).
   */
  async requestReview(
    manager: EntityManager,
    listing: Pick<ListingEntity, 'id' | 'organizationId' | 'contentVersion'>,
    requestedBy: string | null,
  ): Promise<void> {
    const scope = OrganizationScope.forSystem('event-reaction', [listing.organizationId]);
    await ListingTables.reviews.update(
      manager,
      scope,
      { listingId: listing.id, status: ListingReviewStatus.Pending },
      { status: ListingReviewStatus.Superseded, claimedBy: null, claimedUntil: null },
    );
    await ListingTables.reviews.insert(manager, scope, {
      id: randomUUID(),
      listingId: listing.id,
      organizationId: listing.organizationId,
      contentVersion: listing.contentVersion,
      status: ListingReviewStatus.Pending,
      reason: null,
      requestedBy,
      requestedAt: this.clock.now(),
      claimedBy: null,
      claimedUntil: null,
      decidedBy: null,
      decidedAt: null,
    });
  }

  /**
   * A listing's media set changed: a photo approved or removed, a link
   * added. It is content like any other (PROP-014): the version rises, a
   * published listing gets a revision and stays public, and a reviewed
   * intent waiting to be published needs its new version reviewed.
   */
  async mediaChanged(
    manager: EntityManager,
    listingId: string,
    change: { readonly previous: Record<string, unknown>; readonly actorId: string | null },
  ): Promise<ListingEntity | null> {
    const scope = OrganizationScope.forSystem('event-reaction');
    const listing = await ListingTables.listings.findOne(
      manager,
      scope,
      { id: listingId },
      { lock: 'pessimistic_write' },
    );
    if (
      !listing ||
      listing.status === ListingStatus.Archived ||
      listing.status === ListingStatus.LetOrSold
    ) {
      return listing;
    }
    const version = listing.contentVersion + 1;
    const reviewed = this.reviewRequired(listing.intent);
    const published = listing.status === ListingStatus.Published;
    const toReview = !published && reviewed && listing.status === ListingStatus.Submitted;
    await ListingTables.listings.update(
      manager,
      OrganizationScope.forSystem('event-reaction', [listing.organizationId]),
      { id: listing.id },
      {
        contentVersion: version,
        updatedAt: this.clock.now(),
        ...(published && listing.approvedVersion === listing.contentVersion
          ? { approvedVersion: version }
          : {}),
        ...(toReview ? { status: ListingStatus.InReview } : {}),
      },
    );
    const next = { ...listing, contentVersion: version };
    if (published) {
      await this.revise(manager, next, {
        changed: ['media'],
        material: false,
        previous: change.previous,
        actorId: change.actorId,
      });
    } else if (toReview || (reviewed && listing.status === ListingStatus.InReview)) {
      await this.requestReview(manager, next, change.actorId);
    }
    return next;
  }

  /** Writes a revision of a published listing: what changed, and what was there before. PROP-014. */
  async revise(
    manager: EntityManager,
    listing: Pick<ListingEntity, 'id' | 'organizationId' | 'contentVersion'>,
    revision: {
      readonly changed: readonly string[];
      readonly material: boolean;
      readonly previous: Record<string, unknown>;
      readonly actorId: string | null;
    },
  ): Promise<void> {
    await ListingTables.revisions.insert(
      manager,
      OrganizationScope.forSystem('event-reaction', [listing.organizationId]),
      {
        id: randomUUID(),
        listingId: listing.id,
        organizationId: listing.organizationId,
        actorId: revision.actorId,
        changedAt: this.clock.now(),
        changed: [...revision.changed],
        material: revision.material,
        previous: revision.previous,
        contentVersion: listing.contentVersion,
      },
    );
    await this.announceRevised(manager, listing, revision.changed);
  }

  /**
   * Tells whatever holds a copy of a published listing to read it again:
   * after a revision, and after a change that is not a revision but alters
   * what the public sees, such as its address display policy.
   */
  async announceRevised(
    manager: EntityManager,
    listing: Pick<ListingEntity, 'id' | 'organizationId' | 'contentVersion'>,
    changed: readonly string[],
  ): Promise<void> {
    const payload: ListingRevisedPayload = {
      listingId: listing.id,
      organizationId: listing.organizationId,
      contentVersion: listing.contentVersion,
      changed: [...changed],
      at: this.clock.now().toISOString(),
    };
    await this.outbox.publish(
      {
        aggregateType: LISTING_AGGREGATE,
        aggregateId: listing.id,
        eventType: ListingEvent.Revised,
        payload: { ...payload },
      },
      manager,
    );
  }
}
