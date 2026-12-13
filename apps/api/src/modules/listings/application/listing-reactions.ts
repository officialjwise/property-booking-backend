import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  ListingStatus,
  ListingWithdrawalCause,
  ModeratedContentType,
  OrganizationStatus,
  VerificationSubjectType,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type FindOptionsWhere } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { OrganizationScope } from '@/modules/authorization/public';
import { MandateEvent, type MandateEndedPayload } from '@/modules/mandates/public';
import { ModerationEvent, type ContentTakenDownPayload } from '@/modules/moderation/public';
import {
  OrganizationEvent,
  type OrganizationStatusChangedPayload,
} from '@/modules/organizations/public';
import { OutboxHandlerRegistry, type OutboxEventEntity } from '@/modules/outbox/public';
import {
  VerificationEvent,
  type VerificationApprovalEndedPayload,
} from '@/modules/verification/public';
import type { ListingEntity } from '../infrastructure/listing.entities';
import { ListingTables } from '../infrastructure/listing-tables';
import { derivedId } from './derived-id';
import { ListingLifecycle } from './listing-support';
import { PublishGate, lostConditions } from './publish-gate';

/**
 * PROP-022, INV-D2, INV-D3: when a condition of publication is lost, the
 * listings that depended on it leave publication within the outbox's
 * delivery time, with the reason recorded and the organization told. Driven
 * by phase 2's events, as the phase 3 prompt requires:
 *
 * - `mandate.revoked` and `mandate.expired`: the holder's listings of each
 *   covered property and intent;
 * - `verification.approval_ended`: the property's listings for an ownership
 *   approval, the organization's for anything else;
 * - `organization.status_changed` away from `active`: all its listings;
 * - `moderation.content_taken_down` of a listing: that listing.
 *
 * Each affected listing is re-evaluated against the whole gate, so one that
 * still qualifies another way (a second mandate, say) stays published. The
 * public read checks standing and takedowns at the instant of reading, so a
 * listing is hidden before this reaction runs, not only after.
 */
@Injectable()
export class ListingGateReactions implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly registry: OutboxHandlerRegistry,
    private readonly gate: PublishGate,
    private readonly lifecycle: ListingLifecycle,
  ) {}

  onModuleInit(): void {
    for (const type of [MandateEvent.Revoked, MandateEvent.Expired]) {
      this.registry.register(type, (event) => this.mandateEnded(event));
    }
    this.registry.register(VerificationEvent.ApprovalEnded, (event) => this.approvalEnded(event));
    this.registry.register(OrganizationEvent.StatusChanged, (event) =>
      this.organizationChanged(event),
    );
    this.registry.register(ModerationEvent.ContentTakenDown, (event) => this.takenDown(event));
  }

  private mandateEnded(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as MandateEndedPayload;
    return this.reevaluate(
      event,
      OrganizationScope.forSystem('event-reaction', [payload.receivingOrganizationId]),
      payload.coverage.map((covered) => ({
        propertyId: covered.propertyId,
        intent: covered.intent,
        status: ListingStatus.Published,
      })),
      `The mandate ended: ${payload.reason}`,
    );
  }

  private approvalEnded(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as VerificationApprovalEndedPayload;
    // An ownership approval ending touches every organization listing the
    // property; anything else, the organization whose approval it was.
    const ownership = payload.subjectType === VerificationSubjectType.PropertyAuthority;
    return this.reevaluate(
      event,
      ownership
        ? OrganizationScope.forSystem('event-reaction')
        : OrganizationScope.forSystem('event-reaction', [payload.organizationId]),
      [
        ownership
          ? { propertyId: payload.subjectId, status: ListingStatus.Published }
          : { status: ListingStatus.Published },
      ],
      `A verification ended: ${payload.reason}`,
    );
  }

  private organizationChanged(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as OrganizationStatusChangedPayload;
    if (payload.to === OrganizationStatus.Active) {
      return Promise.resolve();
    }
    return this.reevaluate(
      event,
      OrganizationScope.forSystem('event-reaction', [payload.organizationId]),
      [{ status: ListingStatus.Published }],
      `The organization is ${payload.to}: ${payload.reason}`,
    );
  }

  private async takenDown(event: OutboxEventEntity): Promise<void> {
    const payload = event.payload as unknown as ContentTakenDownPayload;
    if (payload.contentType !== ModeratedContentType.Listing) {
      return;
    }
    await this.dataSource.transaction(async (manager) => {
      const listing = await ListingTables.listings.findOne(
        manager,
        OrganizationScope.forSystem('event-reaction', [payload.organizationId]),
        { id: payload.contentId },
        { lock: 'pessimistic_write' },
      );
      if (listing) {
        await this.lifecycle.withdraw(manager, listing, {
          cause: ListingWithdrawalCause.Moderation,
          reason: payload.reason,
          actorId: null,
          sourceEventId: derivedId(event.id, listing.id),
        });
      }
    });
  }

  /**
   * Re-evaluates every listing `where` matches inside `scope`, and withdraws
   * those the gate now refuses. The organization is the scope's, never a
   * filter in the where clause (ADR-0008).
   */
  async reevaluate(
    event: Pick<OutboxEventEntity, 'id'>,
    scope: OrganizationScope,
    where: FindOptionsWhere<ListingEntity>[],
    reason: string,
  ): Promise<void> {
    if (where.length === 0) {
      return;
    }
    await this.dataSource.transaction(async (manager) => {
      const listings = await ListingTables.listings.find(manager, scope, {
        where,
        order: { id: 'ASC' },
        lock: 'pessimistic_write',
      });
      const now = this.clock.now();
      for (const listing of listings) {
        const evaluation = await this.gate.evaluate(
          manager,
          listing,
          listing.agentUserId ?? listing.createdBy,
          now,
        );
        if (!evaluation.eligible && lostConditions(evaluation.unmet).length > 0) {
          await this.lifecycle.withdraw(manager, listing, {
            cause: ListingWithdrawalCause.GateFailure,
            reason: `${reason} Unmet: ${evaluation.unmet.join(', ')}.`,
            actorId: null,
            sourceEventId: derivedId(event.id, listing.id),
          });
        }
      }
    });
  }
}
