import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  ListingListSort,
  ListingReviewStatus,
  ListingStatus,
  ListingWithdrawalCause,
  OrganizationStatus,
  PropertyType,
  isUuid,
  type ApiErrorDetail,
  type CompleteListingRequest,
  type CreateListingRequest,
  type ListingPrice,
  type CursorPage,
  type CursorPageQuery,
  type OrganizationListingsQuery,
  type UpdateListingRequest,
  type WithdrawListingRequest,
} from '@officialjwise/property-booking-contracts';
import { DataSource, In, type EntityManager } from 'typeorm';
import type { QueryDeepPartialEntity } from 'typeorm/query-builder/QueryPartialEntity';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, conflict, notFound, validationFailed } from '@/common/errors/app-error';
import { containing } from '@/common/database/text-match';
import { keysetPage, pageLimit, toCursorPage } from '@/common/pagination/cursor';
import {
  chooseOrder,
  newestFirst,
  orderedPage,
  toOrderedPage,
  type ListOrder,
} from '@/common/pagination/ordered-page';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { AuthorityQueries } from '@/modules/mandates/public';
import { lockOrganization, scopeOf, withCurrentMemberships } from '@/modules/organizations/public';
import { PropertyDirectory } from '@/modules/properties/public';
import {
  EDITABLE,
  INTENTS_BY_PROPERTY_TYPE,
  completenessGaps,
  defaultDisplayPolicy,
  isMaterialPriceChange,
  priceFits,
} from '../domain/listing-rules';
import type {
  ListingEntity,
  ListingReviewEntity,
  ListingRevisionEntity,
} from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';
import {
  LISTING_STAFF_READERS,
  ListingLifecycle,
  assertTransition,
  lockListing,
  priceColumns,
  priceOf,
} from './listing-support';

function samePrice(a: ListingPrice | null, b: ListingPrice | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return (
    a.amount.amountMinor === b.amount.amountMinor &&
    a.amount.currency === b.amount.currency &&
    a.basis === b.basis
  );
}

/** A listing with what its views need beside it. */
export interface ListingRecord {
  readonly listing: ListingEntity;
  readonly propertyType: PropertyType | null;
  readonly review: ListingReviewEntity | null;
}

async function latestReview(
  manager: EntityManager,
  listing: ListingEntity,
): Promise<ListingReviewEntity | null> {
  const [review] = await ListingTables.reviews.find(
    manager,
    OrganizationScope.forSystem('catalogue-presentation', [listing.organizationId]),
    { where: { listingId: listing.id }, order: { requestedAt: 'DESC', id: 'DESC' }, take: 1 },
  );
  return review ?? null;
}

/** `POST /organizations/{organizationId}/listings`. A draft. PROP-010, PROP-012. */
@Injectable()
export class CreateListingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly properties: PropertyDirectory,
    private readonly authority: AuthorityQueries,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    request: CreateListingRequest,
  ): Promise<ListingRecord> {
    const problems: ApiErrorDetail[] =
      request.price && !priceFits(request.intent, request.price)
        ? [
            {
              field: 'price.basis',
              rule: 'basis_for_intent',
              message: `not a basis for ${request.intent}`,
            },
          ]
        : [];
    const scope = OrganizationScope.ofSubject(subject).narrowTo(organizationId);
    return this.dataSource.transaction(async (manager) => {
      const organization = await lockOrganization(manager, scope, organizationId);
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ListingCreate, {
        type: 'organization',
        id: organizationId,
      });
      if (!organization) {
        throw notFound('Organization');
      }
      if (problems.length > 0) {
        throw validationFailed(problems);
      }
      if (organization.status === OrganizationStatus.Closed) {
        throw new AppError(
          ErrorCode.ORGANIZATION_STATE_INVALID,
          'A closed organization cannot list anything.',
        );
      }
      const now = this.clock.now();
      // The owner lists its own property; anyone else needs a mandate over
      // it for this intent. Without either, the property does not exist here.
      const property = await this.properties.describe(manager, request.propertyId);
      const mayList =
        property !== null &&
        (property.organizationId === organizationId ||
          (await this.authority.authorityOver(manager, {
            organizationId,
            propertyId: property.id,
            intent: request.intent,
            at: now,
          })) !== null);
      if (!property || !mayList) {
        throw notFound('Property');
      }
      if (property.archived) {
        throw conflict('An archived property takes no new listing.');
      }
      if (
        property.type !== null &&
        !INTENTS_BY_PROPERTY_TYPE[property.type].includes(request.intent)
      ) {
        throw validationFailed([
          {
            field: 'intent',
            rule: 'intent_for_property_type',
            message: `a ${property.type.replace(/_/g, ' ')} cannot be listed for ${request.intent.replace(/_/g, ' ')}`,
          },
        ]);
      }
      const unitId =
        request.unitId ??
        (property.type === PropertyType.SingleDwelling
          ? await this.properties.singleDwellingUnit(manager, property.id)
          : null);
      if (unitId) {
        const unit = await this.properties.unitFacts(manager, unitId);
        if (!unit || unit.propertyId !== property.id) {
          throw validationFailed([
            { field: 'unitId', rule: 'unit_of_property', message: 'not a unit of this property' },
          ]);
        }
        if (unit.archived) {
          throw conflict('An archived unit takes no new listing.');
        }
      }
      const listing = await ListingTables.listings.insert(manager, scope, {
        id: randomUUID(),
        organizationId,
        propertyId: property.id,
        unitId,
        intent: request.intent,
        status: ListingStatus.Draft,
        title: request.title,
        description: request.description ?? null,
        ...priceColumns(request.price ?? null),
        addressDisplayPolicy: request.addressDisplayPolicy ?? defaultDisplayPolicy(property.type),
        agentUserId: null,
        contentVersion: 1,
        approvedVersion: null,
        createdBy: actor.userId,
        createdAt: now,
        updatedAt: now,
        submittedAt: null,
        publishedAt: null,
        publicationId: null,
        expiresAt: null,
        expiryWarnedAt: null,
        pausedAt: null,
        expiredAt: null,
        withdrawnAt: null,
        withdrawalCause: null,
        withdrawalReason: null,
        completedAt: null,
        outcome: null,
        archivedAt: null,
        archivedBy: null,
      });
      await this.audit.record(
        {
          action: AuditAction.ListingCreated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId,
          targetType: 'listing',
          targetId: listing.id,
          metadata: { propertyId: property.id, intent: request.intent },
        },
        manager,
      );
      return { listing, propertyType: property.type, review: null };
    });
  }
}

/**
 * `PATCH /listings/{listingId}`. There is no status here. On a published
 * listing, a change to its title, description or price writes a revision
 * with the previous values (PROP-014); a material price change takes it out
 * of publication and back to review before the change is public (PROP-015).
 */
@Injectable()
export class UpdateListingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly properties: PropertyDirectory,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  async execute(
    subject: UserSubject,
    listingId: string,
    request: UpdateListingRequest,
  ): Promise<ListingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await lockListing(manager, subject, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ListingUpdate, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if (!EDITABLE.includes(listing.status)) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          'A listing in review, completed or archived cannot change.',
        );
      }
      if (request.price && !priceFits(listing.intent, request.price)) {
        throw validationFailed([
          {
            field: 'price.basis',
            rule: 'basis_for_intent',
            message: `not a basis for ${listing.intent}`,
          },
        ]);
      }
      const published = listing.status === ListingStatus.Published;
      if (published && request.unitId !== undefined && request.unitId !== listing.unitId) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          'A published listing keeps its unit; withdraw it first.',
        );
      }

      const before = priceOf(listing);
      const after = request.price === undefined ? before : request.price;
      const patch: QueryDeepPartialEntity<ListingEntity> = {};
      const changed: string[] = [];
      const previous: Record<string, unknown> = {};
      if (request.title !== undefined && request.title !== listing.title) {
        patch.title = request.title;
        changed.push('title');
        previous.title = listing.title;
      }
      if (request.description !== undefined && request.description !== listing.description) {
        patch.description = request.description;
        changed.push('description');
        previous.description = listing.description;
      }
      if (request.price !== undefined && !samePrice(after, before)) {
        Object.assign(patch, priceColumns(after));
        changed.push('price');
        previous.price = before;
      }
      const policyChanged =
        request.addressDisplayPolicy !== undefined &&
        request.addressDisplayPolicy !== listing.addressDisplayPolicy;
      if (policyChanged) {
        patch.addressDisplayPolicy = request.addressDisplayPolicy;
      }
      let unitChanged = false;
      if (request.unitId !== undefined && request.unitId !== listing.unitId) {
        if (request.unitId !== null) {
          const unit = await this.properties.unitFacts(manager, request.unitId);
          if (!unit || unit.propertyId !== listing.propertyId) {
            throw validationFailed([
              { field: 'unitId', rule: 'unit_of_property', message: 'not a unit of this property' },
            ]);
          }
        }
        patch.unitId = request.unitId;
        unitChanged = true;
      }
      if (published && changed.length > 0) {
        // A published listing stays complete: a change that would leave it
        // short of the gate's condition 5 is refused, not published.
        const property = await this.properties.describe(manager, listing.propertyId);
        const unit = listing.unitId
          ? await this.properties.unitFacts(manager, listing.unitId)
          : null;
        const gaps = completenessGaps({
          intent: listing.intent,
          title: request.title ?? listing.title,
          description:
            request.description !== undefined ? request.description : listing.description,
          price: after,
          property: { type: property?.type ?? null, archived: property?.archived ?? true },
          unit: unit ? { archived: unit.archived, maxOccupancy: unit.maxOccupancy } : null,
        });
        if (gaps.length > 0) {
          throw validationFailed(
            gaps.map((gap) => ({
              field: 'listing',
              rule: gap,
              message: `a published listing stays complete: ${gap.replace(/_/g, ' ')}`,
            })),
          );
        }
      }
      if (changed.length === 0 && !policyChanged && !unitChanged) {
        return { listing, propertyType: null, review: await latestReview(manager, listing) };
      }

      const now = this.clock.now();
      const material =
        published &&
        changed.includes('price') &&
        isMaterialPriceChange(before, after, this.config.catalogue.materialPriceChangePercent);
      const contentChanged = changed.length > 0 || unitChanged;
      const version = contentChanged ? listing.contentVersion + 1 : listing.contentVersion;
      const reviewed = this.lifecycle.reviewRequired(listing.intent);
      patch.contentVersion = version;
      patch.updatedAt = now;
      // Whether this version needs a moderator before it is public (PROP-015,
      // gate condition 7). A published listing's small change goes public as
      // it is, and so counts as approved; a material one goes back to review.
      let needsReview = false;
      if (material) {
        assertTransition(listing.status, ListingStatus.InReview);
        patch.status = ListingStatus.InReview;
        needsReview = true;
      } else if (contentChanged && published) {
        if (listing.approvedVersion === listing.contentVersion) {
          patch.approvedVersion = version;
        }
      } else if (contentChanged && reviewed) {
        needsReview = true;
        if (listing.status === ListingStatus.Submitted) {
          patch.status = ListingStatus.InReview;
        }
      }
      const scope = OrganizationScope.ofSubject(actor);
      await ListingTables.listings.update(manager, scope, { id: listing.id }, patch);
      const updated: ListingEntity = { ...listing, ...(patch as Partial<ListingEntity>) };
      if (published && changed.length > 0) {
        await this.lifecycle.revise(manager, updated, {
          changed,
          material,
          previous,
          actorId: actor.userId,
        });
      }
      if (published && changed.length === 0 && policyChanged) {
        // Not a revision of the content, but it changes what the public sees.
        await this.lifecycle.announceRevised(manager, updated, ['addressDisplayPolicy']);
      }
      if (needsReview && reviewed) {
        await this.lifecycle.requestReview(manager, updated, actor.userId);
      }
      if (material) {
        await this.lifecycle.unpublished(manager, updated, ListingStatus.InReview, now);
      }
      await this.audit.record(
        {
          action: AuditAction.ListingUpdated,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
          metadata: { changed, material, policyChanged, unitChanged },
        },
        manager,
      );
      const fresh = await ListingTables.listings.findOne(manager, scope, { id: listing.id });
      if (!fresh) {
        throw notFound('Listing');
      }
      return { listing: fresh, propertyType: null, review: await latestReview(manager, fresh) };
    });
  }
}

/**
 * `POST /listings/{listingId}/submissions`. A draft is submitted for
 * publication. Where its supply class is reviewed, it goes straight to
 * review; otherwise it waits for the publish gate.
 */
@Injectable()
export class SubmitListingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  async execute(subject: UserSubject, listingId: string): Promise<ListingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await lockListing(manager, subject, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ListingSubmit, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      // A draft is submitted; a listing in review moves on a moderator's
      // decision, not on a second submission.
      if (listing.status !== ListingStatus.Draft) {
        throw new AppError(ErrorCode.LISTING_STATE_INVALID, 'Only a draft is submitted.');
      }
      const reviewed = this.lifecycle.reviewRequired(listing.intent);
      const status = reviewed ? ListingStatus.InReview : ListingStatus.Submitted;
      const now = this.clock.now();
      const scope = OrganizationScope.ofSubject(actor);
      await ListingTables.listings.update(
        manager,
        scope,
        { id: listing.id },
        { status, submittedAt: now, updatedAt: now },
      );
      if (reviewed) {
        await this.lifecycle.requestReview(manager, listing, actor.userId);
      }
      await this.audit.record(
        {
          action: AuditAction.ListingSubmitted,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
          metadata: { reviewed },
        },
        manager,
      );
      const fresh = await ListingTables.listings.findOne(manager, scope, { id: listing.id });
      return { listing: fresh!, propertyType: null, review: await latestReview(manager, fresh!) };
    });
  }
}

/** One of the organization's own moves on a published listing: pause, withdraw, complete. */
abstract class OwnerMove {
  constructor(
    protected readonly dataSource: DataSource,
    protected readonly clock: Clock,
    protected readonly authorization: AuthorizationService,
    protected readonly audit: AuditService,
    protected readonly lifecycle: ListingLifecycle,
  ) {}

  protected async move(
    subject: UserSubject,
    listingId: string,
    action: Action,
    apply: (manager: EntityManager, listing: ListingEntity, actor: UserSubject) => Promise<void>,
  ): Promise<ListingRecord> {
    return this.dataSource.transaction(async (manager) => {
      const listing = await lockListing(manager, subject, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, action, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      await apply(manager, listing, actor);
      const fresh = await ListingTables.listings.findOne(
        manager,
        OrganizationScope.ofSubject(actor),
        { id: listing.id },
      );
      return { listing: fresh!, propertyType: null, review: await latestReview(manager, fresh!) };
    });
  }
}

/** `POST /listings/{listingId}/pauses`. Out of public view until republished through the gate. */
@Injectable()
export class PauseListingUseCase extends OwnerMove {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    @Inject(CLOCK) clock: Clock,
    authorization: AuthorizationService,
    audit: AuditService,
    lifecycle: ListingLifecycle,
  ) {
    super(dataSource, clock, authorization, audit, lifecycle);
  }

  execute(subject: UserSubject, listingId: string): Promise<ListingRecord> {
    return this.move(subject, listingId, Action.ListingPause, async (manager, listing, actor) => {
      assertTransition(listing.status, ListingStatus.Paused);
      const now = this.clock.now();
      await ListingTables.listings.update(
        manager,
        OrganizationScope.ofSubject(actor),
        { id: listing.id },
        { status: ListingStatus.Paused, pausedAt: now, updatedAt: now },
      );
      await this.lifecycle.unpublished(manager, listing, ListingStatus.Paused, now);
      await this.audit.record(
        {
          action: AuditAction.ListingPaused,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
        },
        manager,
      );
    });
  }
}

/** `POST /listings/{listingId}/withdrawals`. The organization takes it down, with a reason. */
@Injectable()
export class WithdrawListingUseCase extends OwnerMove {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    @Inject(CLOCK) clock: Clock,
    authorization: AuthorizationService,
    audit: AuditService,
    lifecycle: ListingLifecycle,
  ) {
    super(dataSource, clock, authorization, audit, lifecycle);
  }

  execute(
    subject: UserSubject,
    listingId: string,
    request: WithdrawListingRequest,
  ): Promise<ListingRecord> {
    return this.move(
      subject,
      listingId,
      Action.ListingWithdraw,
      async (manager, listing, actor) => {
        assertTransition(listing.status, ListingStatus.Withdrawn);
        await this.lifecycle.withdraw(manager, listing, {
          cause: ListingWithdrawalCause.Owner,
          reason: request.reason,
          actorId: actor.userId,
          sourceEventId: randomUUID(),
        });
      },
    );
  }
}

/** `POST /listings/{listingId}/completions`. It was let or sold. */
@Injectable()
export class CompleteListingUseCase extends OwnerMove {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    @Inject(CLOCK) clock: Clock,
    authorization: AuthorizationService,
    audit: AuditService,
    lifecycle: ListingLifecycle,
  ) {
    super(dataSource, clock, authorization, audit, lifecycle);
  }

  execute(
    subject: UserSubject,
    listingId: string,
    request: CompleteListingRequest,
  ): Promise<ListingRecord> {
    return this.move(
      subject,
      listingId,
      Action.ListingComplete,
      async (manager, listing, actor) => {
        assertTransition(listing.status, ListingStatus.LetOrSold);
        const now = this.clock.now();
        await ListingTables.listings.update(
          manager,
          OrganizationScope.ofSubject(actor),
          { id: listing.id },
          {
            status: ListingStatus.LetOrSold,
            completedAt: now,
            outcome: request.outcome,
            updatedAt: now,
          },
        );
        await this.lifecycle.unpublished(manager, listing, ListingStatus.LetOrSold, now);
        await this.audit.record(
          {
            action: AuditAction.ListingCompleted,
            actorType: 'user',
            actorId: actor.userId,
            organizationId: listing.organizationId,
            targetType: 'listing',
            targetId: listing.id,
            metadata: { outcome: request.outcome },
          },
          manager,
        );
      },
    );
  }
}

/**
 * `DELETE /listings/{listingId}`. Archives, never deletes; the database
 * refuses a DELETE (`listings_no_delete`). A published listing is withdrawn
 * or completed first. PROP-009.
 */
@Injectable()
export class ArchiveListingUseCase extends OwnerMove {
  constructor(
    @InjectDataSource() dataSource: DataSource,
    @Inject(CLOCK) clock: Clock,
    authorization: AuthorizationService,
    audit: AuditService,
    lifecycle: ListingLifecycle,
  ) {
    super(dataSource, clock, authorization, audit, lifecycle);
  }

  async execute(subject: UserSubject, listingId: string): Promise<void> {
    await this.move(subject, listingId, Action.ListingArchive, async (manager, listing, actor) => {
      if (listing.status === ListingStatus.Archived) {
        return;
      }
      assertTransition(listing.status, ListingStatus.Archived);
      const now = this.clock.now();
      const scope = OrganizationScope.ofSubject(actor);
      await ListingTables.listings.update(
        manager,
        scope,
        { id: listing.id },
        {
          status: ListingStatus.Archived,
          archivedAt: now,
          archivedBy: actor.userId,
          updatedAt: now,
        },
      );
      await ListingTables.reviews.update(
        manager,
        scope,
        { listingId: listing.id, status: ListingReviewStatus.Pending },
        { status: ListingReviewStatus.Superseded, claimedBy: null, claimedUntil: null },
      );
      await this.audit.record(
        {
          action: AuditAction.ListingArchived,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
        },
        manager,
      );
    });
  }
}

/** `GET /listings/{listingId}`. Members of the publishing organization, and support. */
@Injectable()
export class GetListingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(subject: UserSubject, listingId: string): Promise<ListingRecord> {
    const manager = this.dataSource.manager;
    const listing = await ListingTables.listings.findOne(
      manager,
      scopeOf(subject, LISTING_STAFF_READERS),
      { id: listingId },
    );
    if (!listing) {
      throw notFound('Listing');
    }
    this.authorization.ensure(subject, Action.ListingRead, {
      type: 'listing',
      organizationId: listing.organizationId,
    });
    const property = await this.properties.describe(manager, listing.propertyId);
    return {
      listing,
      propertyType: property?.type ?? null,
      review: await latestReview(manager, listing),
    };
  }
}

/** `GET /organizations/{organizationId}/listings`. Newest first, archived included. */
@Injectable()
export class ListListingsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
    private readonly properties: PropertyDirectory,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    query: OrganizationListingsQuery,
  ): Promise<CursorPage<ListingRecord>> {
    this.authorization.ensure(subject, Action.ListingList, {
      type: 'organization',
      id: organizationId,
    });
    const manager = this.dataSource.manager;
    const scope = scopeOf(subject, LISTING_STAFF_READERS).narrowTo(organizationId);
    const builder = ListingTables.listings.createQueryBuilder(manager, scope, 'listing');
    if (query.status !== undefined) {
      builder.andWhere('listing.status IN (:...statuses)', { statuses: query.status });
    }
    if (query.intent !== undefined) {
      builder.andWhere('listing.intent = :intent', { intent: query.intent });
    }
    if (query.propertyId !== undefined) {
      builder.andWhere('listing.propertyId = :propertyId', { propertyId: query.propertyId });
    }
    if (query.query !== undefined) {
      if (isUuid(query.query)) {
        builder.andWhere('listing.id = :listingId', { listingId: query.query });
      } else {
        builder.andWhere('listing.title ILIKE :title', { title: containing(query.query) });
      }
    }
    const order = chooseOrder(query.sort, LISTING_ORDERS);
    const rows = await orderedPage(builder, 'listing', order, query).getMany();
    const limit = pageLimit(query);
    const shown = rows.slice(0, limit);
    const types = new Map<string, PropertyType | null>();
    for (const propertyId of new Set(shown.map((row) => row.propertyId))) {
      types.set(propertyId, (await this.properties.describe(manager, propertyId))?.type ?? null);
    }
    const reviews = shown.length
      ? await ListingTables.reviews.find(manager, scope, {
          where: { listingId: In(shown.map((row) => row.id)) },
          order: { requestedAt: 'DESC', id: 'DESC' },
        })
      : [];
    return toOrderedPage(rows, query, order, (row) => ({
      listing: row,
      propertyType: types.get(row.propertyId) ?? null,
      review: reviews.find((review) => review.listingId === row.id) ?? null,
    }));
  }
}

/**
 * The orders an organization's listing list offers; the first is the
 * default. `updatedAt` is written from the application clock, in whole
 * milliseconds, as a cursor carries it.
 */
const LISTING_ORDERS: readonly ListOrder<ListingEntity>[] = [
  newestFirst<ListingEntity>(),
  {
    name: ListingListSort.RecentlyChanged,
    property: 'updatedAt',
    direction: 'DESC',
    type: 'timestamptz',
    valueOf: (row) => row.updatedAt.toISOString(),
  },
  {
    name: ListingListSort.Title,
    property: 'title',
    direction: 'ASC',
    type: 'text',
    valueOf: (row) => row.title,
  },
];

/** `GET /listings/{listingId}/revisions`. Oldest first. PROP-014. */
@Injectable()
export class ListListingRevisionsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly authorization: AuthorizationService,
  ) {}

  async execute(
    subject: UserSubject,
    listingId: string,
    query: CursorPageQuery,
  ): Promise<CursorPage<ListingRevisionEntity>> {
    const manager = this.dataSource.manager;
    const scope = scopeOf(subject, LISTING_STAFF_READERS);
    const listing = await ListingTables.listings.findOne(manager, scope, { id: listingId });
    if (!listing) {
      throw notFound('Listing');
    }
    this.authorization.ensure(subject, Action.ListingRevisionList, {
      type: 'listing',
      organizationId: listing.organizationId,
    });
    const rows = await keysetPage(
      ListingTables.revisions
        .createQueryBuilder(manager, scope.narrowTo(listing.organizationId), 'revision')
        .andWhere('revision.listingId = :listingId', { listingId }),
      'revision',
      'changedAt',
      query,
      'ASC',
    ).getMany();
    return toCursorPage(
      rows,
      pageLimit(query),
      (row) => ({ at: row.changedAt, id: row.id }),
      (row) => row,
    );
  }
}
