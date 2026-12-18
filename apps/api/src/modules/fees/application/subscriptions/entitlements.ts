import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AnalyticsDepth,
  EntitlementName,
  ErrorCode,
  SubscriptionStanding,
  type AdPlacement,
  type Entitlements,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { AppError } from '@/common/errors/app-error';
import { StaffSeats } from '@/modules/organizations/public';
import { PlatformSettings } from '@/modules/settings/public';

/** What an organization holds at an instant, and where it comes from. */
export interface HeldEntitlements {
  readonly organizationId: string;
  readonly asOf: Date;
  readonly source: 'subscription' | 'baseline';
  readonly subscriptionId: string | null;
  readonly planVersionId: string | null;
  readonly standing: SubscriptionStanding;
  /** The first day no paid month or trial covers. */
  readonly coveredUntil: string | null;
  /** The instant they end unless the next month is paid. */
  readonly entitledUntil: Date | null;
  readonly entitlements: Entitlements;
}

interface EntitlementRow {
  readonly subscription_id: string;
  readonly plan_version_id: string;
  readonly standing: 'trial' | 'paid' | 'dunning';
  readonly covered_until: string;
  readonly entitled_until: Date;
  readonly promoted_placements: AdPlacement[];
  readonly analytics_depth: AnalyticsDepth;
  readonly feed_access: boolean;
  readonly staff_seats: number | null;
}

/** Where a refusal points: the plans on offer, and the route that takes one. */
export function restoreRoute(organizationId: string): string {
  return `To restore: GET /subscription-plans, then POST or PATCH /organizations/${organizationId}/subscription.`;
}

/**
 * ADS-020, ADS-021: what an organization's subscription grants now.
 *
 * Read from `pmtp_organization_entitlements` on every call, never cached,
 * so a downgrade, a cancellation's end or a lapse takes effect on the next
 * request, whether or not the billing job has run since. The database
 * decides from the subscription's paid months, its trial and the clock:
 * covered, or within the dunning sequence after its cover, its version
 * applies (ADS-024); otherwise the baseline does.
 *
 * Every module that gates a capability asks here, and only here.
 */
@Injectable()
export class OrganizationEntitlements implements OnModuleInit {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly seats: StaffSeats,
    private readonly settings: PlatformSettings,
  ) {}

  onModuleInit(): void {
    this.seats.provide(
      async (manager, organizationId, at) =>
        (await this.of(manager, organizationId, at)).entitlements.staffSeats,
    );
  }

  /**
   * With no subscription in force: what every organization had before
   * subscriptions, and none of what they sell. Staff seats are the
   * platform's `subscriptions.baseline_staff_seats` in force now (ADM-028),
   * from `SUBSCRIPTION_BASELINE_STAFF_SEATS` until it is changed, unlimited
   * when null.
   */
  baseline(staffSeats: number | null): Entitlements {
    return {
      promotedPlacements: [],
      analyticsDepth: AnalyticsDepth.Basic,
      feedAccess: false,
      staffSeats,
    };
  }

  async of(
    manager: EntityManager | null,
    organizationId: string,
    at: Date = this.clock.now(),
  ): Promise<HeldEntitlements> {
    const runner = manager ?? this.dataSource.manager;
    const [row] = await runner.query<EntitlementRow[]>(
      `SELECT subscription_id, plan_version_id, standing,
              to_char(covered_until, 'YYYY-MM-DD') AS covered_until, entitled_until,
              promoted_placements, analytics_depth, feed_access, staff_seats
         FROM pmtp_organization_entitlements($1, $2)`,
      [organizationId, at],
    );
    if (!row) {
      return {
        organizationId,
        asOf: at,
        source: 'baseline',
        subscriptionId: null,
        planVersionId: null,
        standing: SubscriptionStanding.None,
        coveredUntil: null,
        entitledUntil: null,
        entitlements: this.baseline(await this.settings.baselineStaffSeats(runner)),
      };
    }
    // A subscription never holds fewer seats than having none would.
    const baselineSeats = await this.settings.baselineStaffSeats(runner);
    const staffSeats =
      row.staff_seats === null || baselineSeats === null
        ? null
        : Math.max(row.staff_seats, baselineSeats);
    return {
      organizationId,
      asOf: at,
      source: 'subscription',
      subscriptionId: row.subscription_id,
      planVersionId: row.plan_version_id,
      standing: row.standing,
      coveredUntil: row.covered_until,
      entitledUntil: row.entitled_until,
      entitlements: {
        promotedPlacements: row.promoted_placements,
        analyticsDepth: row.analytics_depth,
        feedAccess: row.feed_access,
        staffSeats,
      },
    };
  }

  /**
   * ADS-021, for serving: those of `organizationIds` that hold `placement`
   * at `at`. One statement, which reads each organization's entitlements
   * once, as `of` does, and keeps nothing for the next call. A request
   * weighing many campaigns asks once per advertiser, not once per campaign.
   */
  async holdingPlacement(
    manager: EntityManager | null,
    organizationIds: readonly string[],
    placement: AdPlacement,
    at: Date = this.clock.now(),
  ): Promise<string[]> {
    const distinct = [...new Set(organizationIds)];
    if (distinct.length === 0) return [];
    const runner = manager ?? this.dataSource.manager;
    const rows = await runner.query<Array<{ id: string }>>(
      `SELECT o.id FROM unnest($1::uuid[]) AS o(id)
        WHERE EXISTS (SELECT 1 FROM pmtp_organization_entitlements(o.id, $2) held
                       WHERE $3 = ANY (held.promoted_placements))`,
      [distinct, at, placement],
    );
    return rows.map((row) => row.id);
  }

  /**
   * ADS-021: refuses `ENTITLEMENT_REQUIRED`, naming each placement the
   * organization does not hold now and the route to a plan that has it.
   */
  async ensurePlacements(
    manager: EntityManager,
    organizationId: string,
    placements: readonly AdPlacement[],
    at: Date = this.clock.now(),
  ): Promise<HeldEntitlements> {
    const held = await this.of(manager, organizationId, at);
    const missing = placements.filter(
      (placement) => !held.entitlements.promotedPlacements.includes(placement),
    );
    if (missing.length > 0) {
      throw new AppError(
        ErrorCode.ENTITLEMENT_REQUIRED,
        'The organization’s subscription does not include every placement named. Nothing was changed.',
        {
          details: missing.map((placement) => ({
            field: EntitlementName.PromotedPlacements,
            rule: 'entitlement',
            message: `${placement} is not in the organization’s plan now. ${restoreRoute(organizationId)}`,
          })),
        },
      );
    }
    return held;
  }
}
