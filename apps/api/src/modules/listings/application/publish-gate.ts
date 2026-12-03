import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AuditAction,
  ErrorCode,
  ListingIntent,
  ListingStatus,
  ModeratedContentType,
  PublishCondition,
  type CompletenessGap,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError, notFound } from '@/common/errors/app-error';
import { APP_CONFIG, type AppConfig } from '@/config/app-config';
import { AuditService } from '@/modules/audit/public';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { EligibilityQueries, type Authority } from '@/modules/mandates/public';
import { ModerationQueries } from '@/modules/moderation/public';
import { withCurrentMemberships } from '@/modules/organizations/public';
import { OutboxService } from '@/modules/outbox/public';
import { PropertyDirectory } from '@/modules/properties/public';
import { PUBLISHABLE_FROM, completenessGaps } from '../domain/listing-rules';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';
import type { ListingRecord } from './listing.use-cases';
import {
  LISTING_AGGREGATE,
  ListingEvent,
  ListingLifecycle,
  lockListing,
  priceOf,
  type ListingPublicationPayload,
} from './listing-support';
import { ListingConditionProviders } from './publication-conditions';

export interface GateEvaluation {
  readonly eligible: boolean;
  /** Every unmet condition, never only the first. */
  readonly unmet: readonly PublishCondition[];
  /** What `listing_complete` lacks, when it is unmet. */
  readonly gaps: readonly CompletenessGap[];
  readonly authority: Authority | null;
}

/**
 * The publish gate (PROP-020, PROP-021, INV-D1): one evaluation of every
 * condition, so no caller can satisfy some and skip the rest.
 *
 * 1-4. The organization is active and verified, the licence is valid where
 *      the market requires one, and the publisher holds ownership or an
 *      active in-date mandate for the property and intent (phase 2's
 *      eligibility, read at this instant).
 * 5.   The listing is complete for its intent and property type.
 * 6.   At least one approved media item.
 * 7.   A moderator approved this version, where the intent is reviewed, and
 *      no moderator has taken it down.
 *      Short stay also needs an active rate plan and bookable availability,
 *      which phase 6 provides; until then it fails closed (PROP-018).
 */
@Injectable()
export class PublishGate {
  constructor(
    private readonly eligibility: EligibilityQueries,
    private readonly properties: PropertyDirectory,
    private readonly conditions: ListingConditionProviders,
    private readonly moderation: ModerationQueries,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  async evaluate(
    manager: EntityManager,
    listing: ListingEntity,
    agentUserId: string,
    at: Date,
  ): Promise<GateEvaluation> {
    const unmet: PublishCondition[] = [];
    const eligibility = await this.eligibility.forPublishing(manager, {
      organizationId: listing.organizationId,
      propertyId: listing.propertyId,
      intent: listing.intent,
      at,
      agentUserId,
    });
    unmet.push(...eligibility.unmetConditions);

    const property = await this.properties.describe(manager, listing.propertyId);
    const unit = listing.unitId ? await this.properties.unitFacts(manager, listing.unitId) : null;
    const gaps = completenessGaps({
      intent: listing.intent,
      title: listing.title,
      description: listing.description,
      price: priceOf(listing),
      property: { type: property?.type ?? null, archived: property?.archived ?? true },
      unit: unit ? { archived: unit.archived, maxOccupancy: unit.maxOccupancy } : null,
    });
    if (gaps.length > 0) {
      unmet.push(PublishCondition.ListingComplete);
    }
    if ((await this.conditions.approvedMediaCount(manager, listing.id)) === 0) {
      unmet.push(PublishCondition.MediaApproved);
    }
    if (
      this.lifecycle.reviewRequired(listing.intent) &&
      listing.approvedVersion !== listing.contentVersion
    ) {
      unmet.push(PublishCondition.ReviewPassed);
    }
    if (await this.moderation.isTakenDown(manager, ModeratedContentType.Listing, listing.id)) {
      unmet.push(PublishCondition.NotTakenDown);
    }
    if (
      listing.intent === ListingIntent.ShortStay &&
      !(await this.conditions.shortStayBookable(manager, listing))
    ) {
      unmet.push(PublishCondition.ShortStayBookable);
    }
    return { eligible: unmet.length === 0, unmet, gaps, authority: eligibility.authority };
  }
}

/**
 * `POST /listings/{listingId}/publications`: the only way to `published`.
 * Evaluated inside one transaction holding the listing's lock; on success the
 * gate's transaction-local setting names this listing, which is the one
 * thing the database accepts a publication under (INV-D5). Restores a
 * withdrawn, paused or expired listing without re-entering it (PROP-023).
 */
@Injectable()
export class PublishListingUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    private readonly authorization: AuthorizationService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly gate: PublishGate,
  ) {}

  async execute(subject: UserSubject, listingId: string): Promise<ListingRecord> {
    const outcome = await this.dataSource.transaction(async (manager) => {
      const listing = await lockListing(manager, subject, listingId);
      if (!listing) {
        throw notFound('Listing');
      }
      const actor = await withCurrentMemberships(manager, subject);
      this.authorization.ensure(actor, Action.ListingPublish, {
        type: 'listing',
        organizationId: listing.organizationId,
      });
      if (!PUBLISHABLE_FROM.includes(listing.status)) {
        throw new AppError(
          ErrorCode.LISTING_STATE_INVALID,
          `A listing that is ${listing.status.replace(/_/g, ' ')} cannot be published.`,
        );
      }
      const now = this.clock.now();
      const evaluation = await this.gate.evaluate(manager, listing, actor.userId, now);
      if (!evaluation.eligible) {
        return { kind: 'refused', refused: evaluation, listing, actorId: actor.userId } as const;
      }

      const publicationId = randomUUID();
      const expiresAt = new Date(
        now.getTime() + this.config.catalogue.publicationDays * 86_400_000,
      );
      const scope = OrganizationScope.ofSubject(actor);
      await ListingTables.publications.insert(manager, scope, {
        id: publicationId,
        listingId: listing.id,
        organizationId: listing.organizationId,
        contentVersion: listing.contentVersion,
        authorityBasis: evaluation.authority!.basis,
        mandateId: evaluation.authority!.mandateId,
        agentUserId: actor.userId,
        publishedBy: actor.userId,
        publishedAt: now,
        expiresAt,
      });
      // INV-D5: the one setting the database publishes a listing under,
      // local to this transaction and naming only this listing.
      await manager.query(`SELECT set_config('pmtp.publish_gate', $1, true)`, [listing.id]);
      await ListingTables.listings.update(
        manager,
        scope,
        { id: listing.id, status: listing.status },
        {
          status: ListingStatus.Published,
          publishedAt: now,
          publicationId,
          expiresAt,
          expiryWarnedAt: null,
          agentUserId: actor.userId,
          approvedVersion: listing.contentVersion,
          withdrawalCause: null,
          withdrawalReason: null,
          updatedAt: now,
        },
      );
      await manager.query(`SELECT set_config('pmtp.publish_gate', '', true)`);
      const payload: ListingPublicationPayload = {
        listingId: listing.id,
        organizationId: listing.organizationId,
        propertyId: listing.propertyId,
        status: ListingStatus.Published,
        at: now.toISOString(),
      };
      await this.outbox.publish(
        {
          aggregateType: LISTING_AGGREGATE,
          aggregateId: listing.id,
          eventType: ListingEvent.Published,
          payload: { ...payload },
        },
        manager,
      );
      await this.audit.record(
        {
          action: AuditAction.ListingPublished,
          actorType: 'user',
          actorId: actor.userId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
          metadata: {
            publicationId,
            authority: evaluation.authority!.basis,
            mandateId: evaluation.authority!.mandateId,
            from: listing.status,
          },
        },
        manager,
      );
      const fresh = await ListingTables.listings.findOne(manager, scope, { id: listing.id });
      return { kind: 'published', published: fresh! } as const;
    });

    if (outcome.kind === 'published') {
      return { listing: outcome.published, propertyType: null, review: null };
    }
    const { refused, listing, actorId } = outcome;
    await this.dataSource.transaction(async (manager) => {
      await this.audit.record(
        {
          action: AuditAction.ListingPublicationRefused,
          actorType: 'user',
          actorId,
          organizationId: listing.organizationId,
          targetType: 'listing',
          targetId: listing.id,
          metadata: { unmetConditions: refused.unmet, gaps: refused.gaps },
        },
        manager,
      );
    });
    throw new AppError(
      ErrorCode.PUBLISH_GATE_FAILED,
      'Publication refused: every unmet condition is listed.',
      {
        unmetConditions: [...refused.unmet],
        details: refused.gaps.map((gap) => ({
          field: 'listing',
          rule: gap,
          message: `incomplete: ${gap.replace(/_/g, ' ')}`,
        })),
      },
    );
  }
}
