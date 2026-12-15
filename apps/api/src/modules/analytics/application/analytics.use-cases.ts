import { Inject, Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AnalyticsDepth,
  AnalyticsEventName,
  LedgerPostingKind,
  OrganizationRole,
  MetricName,
  MetricTransactionType,
  asIsoDate,
  asIsoDateTime,
  money,
  type MetricFigure,
  type OrganizationAnalyticsView,
  type PlatformRevenueView,
  type Uuid,
} from '@officialjwise/property-booking-contracts';
import { DataSource, type EntityManager } from 'typeorm';
import { CLOCK, type Clock } from '@/common/clock/clock';
import { validationFailed } from '@/common/errors/app-error';
import {
  Action,
  AuthorizationService,
  OrganizationScope,
  type UserSubject,
} from '@/modules/authorization/public';
import { OrganizationEntitlements } from '@/modules/fees/public';
import { LedgerQueries } from '@/modules/ledger/public';
import {
  METRICS,
  definitionOf,
  definitionView,
  provisional,
  share,
  type MetricDefinition,
} from '../domain/metric-definitions';
import { AnalyticsTables } from '../infrastructure/analytics-tables';

/** ANL-008: how long after a lead opens a confirmed viewing counts towards its conversion. */
const CONVERSION_DAYS = 30;

/** The longest period a figure covers: a year, and a day for a leap year. */
const MAX_PERIOD_DAYS = 366;

/** A period of local calendar dates, `[from, until)`. */
export interface AnalyticsPeriod {
  readonly from: string;
  readonly until: string;
}

/** The period's bounds as UTC instants, after checking it is a period at all. */
function bounds(period: AnalyticsPeriod): { readonly start: Date; readonly end: Date } {
  const start = new Date(`${period.from}T00:00:00.000Z`);
  const end = new Date(`${period.until}T00:00:00.000Z`);
  const days = (end.getTime() - start.getTime()) / 86_400_000;
  if (!(days > 0)) {
    throw validationFailed([
      { field: 'until', rule: 'afterFrom', message: 'until must be after from' },
    ]);
  }
  if (days > MAX_PERIOD_DAYS) {
    throw validationFailed([
      {
        field: 'until',
        rule: 'maxPeriod',
        message: `A period is at most ${MAX_PERIOD_DAYS} days`,
      },
    ]);
  }
  return { start, end };
}

const LONG_TERM: readonly MetricTransactionType[] = [
  MetricTransactionType.Sale,
  MetricTransactionType.LongTermRent,
  MetricTransactionType.CommercialLease,
];
const COUNTED_EVENTS: Readonly<Partial<Record<MetricName, AnalyticsEventName>>> = {
  [MetricName.ListingsPublished]: AnalyticsEventName.ListingPublished,
  [MetricName.EnquiriesReceived]: AnalyticsEventName.EnquiryReceived,
  [MetricName.ViewingsConfirmed]: AnalyticsEventName.ViewingConfirmed,
  [MetricName.BookingRequestsReceived]: AnalyticsEventName.BookingRequested,
  [MetricName.BookingsAccepted]: AnalyticsEventName.BookingAccepted,
};

/**
 * `GET /organizations/{organizationId}/analytics` (ANL-007, ANL-008,
 * ANL-012, ANL-014, ANL-019).
 *
 * The organization's own figures, each one metric of one transaction type,
 * each with its definition. Authorized before anything is read, and every
 * statement is filtered by the organization's id, so no figure includes
 * another tenant's events. A conversion is shown only at the advanced
 * analytics depth of the organization's plan; at the basic depth it is
 * withheld with the reason and the route to a plan that shows it, never
 * silently left out (ADS-022).
 */
@Injectable()
export class GetOrganizationAnalyticsUseCase {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly entitlements: OrganizationEntitlements,
  ) {}

  async execute(
    subject: UserSubject,
    organizationId: string,
    period: AnalyticsPeriod,
  ): Promise<OrganizationAnalyticsView> {
    this.authorization.ensure(subject, Action.OrganizationAnalyticsRead, {
      type: 'organization',
      id: organizationId,
    });
    const { start, end } = bounds(period);
    const now = this.clock.now();
    // The scope a transactional read of the organization's rows carries
    // (ANL-019): its administrators', narrowed to it.
    const scope = OrganizationScope.ofSubject(subject, [OrganizationRole.Administrator]).narrowTo(
      organizationId,
    );
    const manager = this.dataSource.manager;
    const held = await this.entitlements.of(null, organizationId, now);
    const depth = held.entitlements.analyticsDepth;
    const shown = METRICS.filter(
      (metric) =>
        metric.name !== MetricName.PlatformRevenue &&
        (metric.depth === AnalyticsDepth.Basic || depth === AnalyticsDepth.Advanced),
    );
    const withheld = METRICS.filter(
      (metric) => metric.name !== MetricName.PlatformRevenue && !shown.includes(metric),
    ).map((metric) => ({
      metric: metric.name,
      reason:
        'Shown at the advanced analytics depth. The organization’s plan gives the basic depth: a plan that gives the advanced depth shows it (GET /api/v1/subscription-plans).',
    }));

    const figures: MetricFigure[] = [];
    const counts = await this.counts(manager, scope, start, end);
    for (const metric of shown) {
      const event = COUNTED_EVENTS[metric.name];
      if (event === undefined) continue;
      for (const transactionType of metric.transactionTypes) {
        figures.push({
          metric: metric.name,
          transactionType,
          value: countOf(counts, event, transactionType),
          provisional: provisional(metric, end, now),
        });
      }
    }
    if (shown.some((metric) => metric.name === MetricName.LeadToViewingConversion)) {
      const metric = definitionOf(MetricName.LeadToViewingConversion);
      const cohorts = await this.leadCohorts(manager, scope, start, end);
      for (const transactionType of LONG_TERM) {
        const cohort = cohorts.get(transactionType) ?? { from: 0, to: 0 };
        figures.push({
          metric: metric.name,
          transactionType,
          value: share(cohort.from, cohort.to),
          stages: cohort,
          provisional: provisional(metric, end, now),
        });
      }
    }
    if (shown.some((metric) => metric.name === MetricName.BookingRequestToAcceptanceConversion)) {
      const metric = definitionOf(MetricName.BookingRequestToAcceptanceConversion);
      const cohort = await this.requestCohort(manager, scope, start, end);
      figures.push({
        metric: metric.name,
        transactionType: MetricTransactionType.ShortStay,
        value: share(cohort.from, cohort.to),
        stages: cohort,
        provisional: provisional(metric, end, now),
      });
    }
    if (shown.some((metric) => metric.name === MetricName.NightsAcceptedByStayDate)) {
      const metric = definitionOf(MetricName.NightsAcceptedByStayDate);
      figures.push({
        metric: metric.name,
        transactionType: MetricTransactionType.ShortStay,
        value: await this.nights(manager, scope, period),
        provisional: provisional(metric, end, now),
      });
    }

    const used = new Set(figures.map((figure) => figure.metric));
    return {
      organizationId: organizationId as Uuid,
      from: asIsoDate(period.from),
      until: asIsoDate(period.until),
      depth,
      figures,
      definitions: METRICS.filter((metric) => used.has(metric.name)).map(definitionView),
      withheld,
      computedAt: asIsoDateTime(now.toISOString()),
    };
  }

  private async counts(
    manager: EntityManager,
    scope: OrganizationScope,
    start: Date,
    end: Date,
  ): Promise<Array<{ name: string; intent: string; n: number }>> {
    return AnalyticsTables.events
      .createQueryBuilder(manager, scope, 'event')
      .select('event.name', 'name')
      .addSelect(`coalesce(event.properties ->> 'intent', '')`, 'intent')
      .addSelect('count(*)::int', 'n')
      .andWhere('event.occurredAt >= :start', { start })
      .andWhere('event.occurredAt < :end', { end })
      .andWhere('event.name IN (:...names)', { names: Object.values(COUNTED_EVENTS) })
      .groupBy('event.name')
      .addGroupBy(`coalesce(event.properties ->> 'intent', '')`)
      .getRawMany<{ name: string; intent: string; n: number }>();
  }

  /**
   * Leads opened in the period, and of them those with a viewing confirmed
   * within 30 days of the lead opening, by intent. Both stages are read in
   * the same scope.
   */
  private async leadCohorts(
    manager: EntityManager,
    scope: OrganizationScope,
    start: Date,
    end: Date,
  ): Promise<Map<string, { from: number; to: number }>> {
    const viewed = AnalyticsTables.events
      .createQueryBuilder(manager, scope, 'viewing')
      .select('1')
      .andWhere('viewing.name = :viewingConfirmed')
      .andWhere(`viewing.properties ->> 'leadId' = opened.properties ->> 'leadId'`)
      .andWhere('viewing.occurredAt >= opened.occurredAt')
      .andWhere(
        `viewing.occurredAt < opened.occurredAt + make_interval(days => ${CONVERSION_DAYS})`,
      );
    const rows = await AnalyticsTables.events
      .createQueryBuilder(manager, scope, 'opened')
      .select(`opened.properties ->> 'intent'`, 'intent')
      .addSelect('count(*)::int', 'opened')
      .addSelect(`(count(*) FILTER (WHERE EXISTS (${viewed.getQuery()})))::int`, 'viewed')
      .andWhere('opened.name = :enquiryReceived')
      .andWhere(`(opened.properties ->> 'newLead')::boolean`)
      .andWhere('opened.occurredAt >= :start', { start })
      .andWhere('opened.occurredAt < :end', { end })
      .setParameters({
        viewingConfirmed: AnalyticsEventName.ViewingConfirmed,
        enquiryReceived: AnalyticsEventName.EnquiryReceived,
      })
      .groupBy(`opened.properties ->> 'intent'`)
      .getRawMany<{ intent: string; opened: number; viewed: number }>();
    return new Map(rows.map((row) => [row.intent, { from: row.opened, to: row.viewed }]));
  }

  /** Stay requests made in the period, and of them those accepted. */
  private async requestCohort(
    manager: EntityManager,
    scope: OrganizationScope,
    start: Date,
    end: Date,
  ): Promise<{ from: number; to: number }> {
    const accepted = AnalyticsTables.events
      .createQueryBuilder(manager, scope, 'accepted')
      .select('1')
      .andWhere('accepted.name = :bookingAccepted')
      .andWhere(`accepted.properties ->> 'bookingId' = requested.properties ->> 'bookingId'`);
    const row = await AnalyticsTables.events
      .createQueryBuilder(manager, scope, 'requested')
      .select('count(*)::int', 'requested')
      .addSelect(`(count(*) FILTER (WHERE EXISTS (${accepted.getQuery()})))::int`, 'accepted')
      .andWhere('requested.name = :bookingRequested')
      .andWhere('requested.occurredAt >= :start', { start })
      .andWhere('requested.occurredAt < :end', { end })
      .setParameters({
        bookingAccepted: AnalyticsEventName.BookingAccepted,
        bookingRequested: AnalyticsEventName.BookingRequested,
      })
      .getRawOne<{ requested: number; accepted: number }>();
    return { from: row!.requested, to: row!.accepted };
  }

  /**
   * ANL-012: nights of accepted stays whose stay date falls in the period.
   * Date arithmetic on the property's local calendar dates alone: no
   * instant, and no time zone, is involved. A stay's nights are
   * `[arrival, departure)`; those inside `[from, until)` are counted.
   */
  private async nights(
    manager: EntityManager,
    scope: OrganizationScope,
    period: AnalyticsPeriod,
  ): Promise<number> {
    const arrival = `CAST(event.properties ->> 'arrival' AS date)`;
    const departure = `CAST(event.properties ->> 'departure' AS date)`;
    const row = await AnalyticsTables.events
      .createQueryBuilder(manager, scope, 'event')
      .select(
        `coalesce(sum(least(${departure}, CAST(:until AS date)) - greatest(${arrival}, CAST(:from AS date))), 0)::int`,
        'nights',
      )
      .andWhere('event.name = :bookingAccepted', {
        bookingAccepted: AnalyticsEventName.BookingAccepted,
      })
      .andWhere(`${arrival} < CAST(:until AS date)`, { until: period.until })
      .andWhere(`${departure} > CAST(:from AS date)`, { from: period.from })
      .getRawOne<{ nights: number }>();
    return row!.nights;
  }
}

function countOf(
  rows: ReadonlyArray<{ name: string; intent: string; n: number }>,
  event: AnalyticsEventName,
  transactionType: MetricTransactionType,
): number {
  // Catalogue and stay events carry no intent: their figure is the event's whole count.
  const byIntent = LONG_TERM.includes(transactionType);
  return rows
    .filter((row) => row.name === event && (!byIntent || row.intent === transactionType))
    .reduce((sum, row) => sum + row.n, 0);
}

const REVENUE_TYPES: Readonly<Partial<Record<LedgerPostingKind, MetricTransactionType>>> = {
  [LedgerPostingKind.ListingFeePaid]: MetricTransactionType.ListingFee,
  [LedgerPostingKind.SubscriptionPaid]: MetricTransactionType.Subscription,
  [LedgerPostingKind.AdvertisingBilled]: MetricTransactionType.Advertising,
};

/**
 * `GET /admin/analytics/revenue` (ANL-009, ANL-010). The platform's revenue
 * from the ledger, one figure per currency and kind, never summed across
 * currencies, with its definition.
 */
@Injectable()
export class GetPlatformRevenueUseCase {
  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly authorization: AuthorizationService,
    private readonly ledger: LedgerQueries,
  ) {}

  async execute(subject: UserSubject, period: AnalyticsPeriod): Promise<PlatformRevenueView> {
    this.authorization.ensure(subject, Action.PlatformRevenueRead, { type: 'platform_setting' });
    const { start, end } = bounds(period);
    const now = this.clock.now();
    const metric: MetricDefinition = definitionOf(MetricName.PlatformRevenue);
    const rows = await this.ledger.platformRevenue(start, end);
    const figures: MetricFigure[] = rows.map((row) => ({
      metric: metric.name,
      transactionType: REVENUE_TYPES[row.kind]!,
      value: null,
      amount: money(Number(row.amountMinor), row.currency),
      provisional: provisional(metric, end, now),
    }));
    return {
      from: asIsoDate(period.from),
      until: asIsoDate(period.until),
      figures,
      definitions: [definitionView(metric)],
      computedAt: asIsoDateTime(now.toISOString()),
    };
  }
}
